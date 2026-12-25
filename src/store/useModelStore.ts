import * as FileSystem from 'expo-file-system';
import { create } from 'zustand';
import { localLlamaEngine } from '../engine/localLlama';
import { remoteApiEngine } from '../engine/remoteApi';
import type { GenerationParams, RemoteProviderId } from '../engine/types';
import {
  deleteModelRow,
  listModels,
  updateModelChatTemplate,
  updateModelMmproj,
  updateModelParams,
  upsertModel,
  type ModelRow,
} from '../services/database';
import {
  downloadManager,
  type DownloadRequest,
  type DownloadTaskState,
} from '../services/downloadManager';
import { inferQuantFromText } from '../sync/deepLinkHandler';
import { verifyGgufFileFast } from '../sync/integrity';
import {
  FALLBACK_STUDIO_CATALOG,
  findCatalogUpdates,
  syncStudioCatalog,
} from '../sync/studioCatalog';
import type { CatalogDocument, CatalogModel } from '../sync/types';
import { inferChatTemplate, type ChatTemplateName } from '../utils/chatTemplates';
import { ensureEnoughDiskSpace } from '../utils/hardware';
import { useSettingsStore } from './useSettingsStore';

const MODELS_DIR = `${FileSystem.documentDirectory ?? ''}models/`;

async function ensureModelsDir(): Promise<void> {
  const info = await FileSystem.getInfoAsync(MODELS_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(MODELS_DIR, { intermediates: true });
  }
}

function safeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
}

/**
 * Moves a DocumentPicker temporary file out of `cacheDirectory` into `MODELS_DIR`
 * without duplicating gigabytes on disk. Falls back to copy + immediate cache cleanup
 * if cross-filesystem rename is unsupported on a specific Android ROM.
 */
async function relocatePickedGguf(
  fromUri: string,
  destUri: string,
  sizeHintBytes = 0
): Promise<void> {
  const cacheDir = FileSystem.cacheDirectory ?? '';
  const isFromAppCache = Boolean(cacheDir && fromUri.startsWith(cacheDir));

  if (isFromAppCache) {
    try {
      await FileSystem.moveAsync({ from: fromUri, to: destUri });
      return;
    } catch {
      // Cross-mount fallback below
    }
  }

  await ensureEnoughDiskSpace(sizeHintBytes);
  try {
    await FileSystem.copyAsync({ from: fromUri, to: destUri });
  } finally {
    if (isFromAppCache) {
      await FileSystem.deleteAsync(fromUri, { idempotent: true }).catch(() => undefined);
    }
  }
}

interface ModelStoreState {
  models: ModelRow[];
  loadedModelId: string | null;
  loadedKind: 'local' | 'remote' | null;
  loadedLabel: string | null;
  isMultimodal: boolean;
  isLoadingModel: boolean;
  loadError: string | null;

  downloads: DownloadTaskState[];
  studioCatalog: CatalogDocument;
  catalogSource: 'network' | 'etag-304' | 'offline-cache' | 'builtin-fallback';
  catalogSyncedAt: number;
  catalogError: string | null;
  isSyncingCatalog: boolean;
  updatesAvailable: Record<string, CatalogModel>;

  init: () => Promise<void>;
  refreshModels: () => Promise<void>;
  syncFromEngine: () => void;
  loadLocalModel: (modelId: string, overrideParams?: Partial<GenerationParams>) => Promise<void>;
  unloadLocalModel: () => Promise<void>;
  activateRemoteModel: (providerId: RemoteProviderId) => Promise<void>;
  activatePreferredModelId: (preferredId: string) => Promise<void>;
  importLocalGguf: (uri: string, filename: string, sizeBytes?: number) => Promise<ModelRow>;
  attachMmproj: (
    modelId: string,
    uri: string,
    filename: string,
    sizeBytes?: number
  ) => Promise<void>;
  saveModelRecommendedParams: (modelId: string, params: Partial<GenerationParams>) => Promise<void>;
  saveModelChatTemplate: (modelId: string, template: ChatTemplateName) => Promise<void>;
  deleteModel: (modelId: string) => Promise<void>;
  enqueueDownload: (request: DownloadRequest) => DownloadTaskState;
  syncCatalog: (force?: boolean) => Promise<void>;
}

let downloadUnsubscribe: (() => void) | null = null;
const completedIdsSeen = new Set<string>();

export const useModelStore = create<ModelStoreState>((set, get) => ({
  models: [],
  loadedModelId: null,
  loadedKind: null,
  loadedLabel: null,
  isMultimodal: false,
  isLoadingModel: false,
  loadError: null,

  downloads: [],
  studioCatalog: FALLBACK_STUDIO_CATALOG,
  catalogSource: 'builtin-fallback',
  catalogSyncedAt: 0,
  catalogError: null,
  isSyncingCatalog: false,
  updatesAvailable: {},

  init: async () => {
    await downloadManager.hydrate();

    if (!downloadUnsubscribe) {
      downloadUnsubscribe = downloadManager.subscribe((tasks) => {
        set({ downloads: tasks });
        let needsRefresh = false;
        for (const t of tasks) {
          if (t.status === 'completed' && !completedIdsSeen.has(t.id)) {
            completedIdsSeen.add(t.id);
            needsRefresh = true;
          }
        }
        if (needsRefresh) {
          void get().refreshModels();
          void useSettingsStore.getState().refreshHardware();
        }
      });
    }

    await get().refreshModels();
    void get().syncCatalog(false);
  },

  refreshModels: async () => {
    const rawModels = await listModels();
    // Backfill mmproj_size_bytes transparently if a v1.1.0 row had mmproj_path without recorded size
    const hydratedModels = await Promise.all(
      rawModels.map(async (row) => {
        if (row.mmproj_path && (!row.mmproj_size_bytes || row.mmproj_size_bytes <= 0)) {
          try {
            const info = await FileSystem.getInfoAsync(row.mmproj_path);
            if (info.exists && typeof info.size === 'number' && info.size > 0) {
              await updateModelMmproj(row.id, row.mmproj_path, info.size);
              return { ...row, mmproj_size_bytes: info.size };
            }
          } catch {
            // Keep existing row
          }
        }
        return row;
      })
    );
    const updates = findCatalogUpdates(get().studioCatalog.models, hydratedModels);
    set({ models: hydratedModels, updatesAvailable: updates });
  },

  syncFromEngine: () => {
    const activeLocal = localLlamaEngine.getLoadedModel();
    if (activeLocal) {
      set({
        loadedModelId: activeLocal.id,
        loadedKind: 'local',
        loadedLabel: activeLocal.name,
        isMultimodal: localLlamaEngine.isMultimodalReady(),
      });
    } else if (get().loadedKind === 'local') {
      set({
        loadedModelId: null,
        loadedKind: null,
        loadedLabel: null,
        isMultimodal: false,
      });
    }
  },

  loadLocalModel: async (modelId, overrideParams) => {
    const model = get().models.find((m) => m.id === modelId);
    if (!model) {
      set({ loadError: 'Modelo no encontrado en la biblioteca local.' });
      return;
    }

    set({ isLoadingModel: true, loadError: null });
    try {
      await useSettingsStore.getState().refreshHardware();
      const baseParams = useSettingsStore.getState().generationParams;
      let modelSpecific: Partial<GenerationParams> = {};
      if (model.recommended_params_json) {
        try {
          modelSpecific = JSON.parse(model.recommended_params_json) as Partial<GenerationParams>;
        } catch {
          modelSpecific = {};
        }
      }
      const effectiveParams: GenerationParams = {
        ...baseParams,
        ...modelSpecific,
        ...overrideParams,
      };

      await localLlamaEngine.load(modelId, effectiveParams);
      await useSettingsStore.getState().refreshHardware();
      set({
        loadedModelId: model.id,
        loadedKind: 'local',
        loadedLabel: model.name,
        isMultimodal: localLlamaEngine.isMultimodalReady(),
        isLoadingModel: false,
        loadError: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al cargar el modelo GGUF en RAM.';
      set({
        isLoadingModel: false,
        loadError: msg,
      });
      throw err;
    }
  },

  unloadLocalModel: async () => {
    set({ isLoadingModel: true });
    try {
      await localLlamaEngine.unload();
      await useSettingsStore.getState().refreshHardware();
      set({
        loadedModelId: null,
        loadedKind: null,
        loadedLabel: null,
        isMultimodal: false,
        isLoadingModel: false,
        loadError: null,
      });
    } finally {
      set({ isLoadingModel: false });
    }
  },

  activateRemoteModel: async (providerId) => {
    const settings = useSettingsStore.getState();
    const config = settings.remoteProviders[providerId];
    if (!config) return;

    // Release any local model from RAM before switching to cloud/LAN remote inference
    if (get().loadedKind === 'local') {
      await localLlamaEngine.unload();
      await settings.refreshHardware();
    }

    remoteApiEngine.configure(config);
    await remoteApiEngine.load(
      `remote:${providerId}:${config.modelName}`,
      settings.generationParams
    );
    settings.setActiveRemoteProvider(providerId);

    set({
      loadedModelId: `remote:${providerId}:${config.modelName}`,
      loadedKind: 'remote',
      loadedLabel: `${config.label} · ${config.modelName}`,
      isMultimodal: config.supportsVision,
      loadError: null,
    });
  },

  activatePreferredModelId: async (preferredId) => {
    if (!preferredId) return;
    if (preferredId.startsWith('remote:')) {
      const providerId = preferredId.split(':')[1] as RemoteProviderId;
      if (providerId) {
        await get().activateRemoteModel(providerId);
      }
      return;
    }
    const localExists = get().models.some((m) => m.id === preferredId);
    if (localExists && !(get().loadedKind === 'local' && get().loadedModelId === preferredId)) {
      await get().loadLocalModel(preferredId);
    }
  },

  importLocalGguf: async (uri, filename, sizeBytes) => {
    if (!filename.toLowerCase().endsWith('.gguf')) {
      throw new Error('Selecciona un archivo con extensión .gguf.');
    }

    await ensureModelsDir();
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const destUri = `${MODELS_DIR}${id}_${safeFileName(filename)}`;

    await relocatePickedGguf(uri, destUri, sizeBytes ?? 0);

    const check = await verifyGgufFileFast(destUri, 0, true);
    if (!check.ok) {
      throw new Error(check.error ?? 'El archivo seleccionado no es un GGUF binario válido.');
    }

    const cleanName = filename.replace(/\.gguf$/i, '');
    const row: ModelRow = {
      id,
      name: cleanName,
      version: '1.0.0',
      origin: 'local-file',
      quant: inferQuantFromText(filename),
      file_path: destUri,
      mmproj_path: null,
      mmproj_size_bytes: 0,
      size_bytes: check.actualSizeBytes || sizeBytes || 0,
      sha256: null,
      chat_template: inferChatTemplate(filename),
      recommended_params_json: null,
      created_at: Date.now(),
    };

    await upsertModel(row);
    await get().refreshModels();
    await useSettingsStore.getState().refreshHardware();
    return row;
  },

  attachMmproj: async (modelId, uri, filename, sizeBytes) => {
    if (!filename.toLowerCase().endsWith('.gguf')) {
      throw new Error('El proyector de visión mmproj debe ser un archivo .gguf.');
    }
    await ensureModelsDir();
    const destUri = `${MODELS_DIR}${modelId}_mmproj_${safeFileName(filename)}`;
    await relocatePickedGguf(uri, destUri, sizeBytes ?? 0);

    const check = await verifyGgufFileFast(destUri, 0, true);
    if (!check.ok) {
      throw new Error(check.error ?? 'El archivo mmproj seleccionado no es un GGUF válido.');
    }

    await updateModelMmproj(modelId, destUri, check.actualSizeBytes);
    await get().refreshModels();
    await useSettingsStore.getState().refreshHardware();
  },

  saveModelRecommendedParams: async (modelId, params) => {
    await updateModelParams(modelId, JSON.stringify(params));
    await get().refreshModels();
  },

  saveModelChatTemplate: async (modelId, template) => {
    await updateModelChatTemplate(modelId, template);
    if (get().loadedKind === 'local' && get().loadedModelId === modelId) {
      localLlamaEngine.updateActiveChatTemplate(template);
    }
    await get().refreshModels();
  },

  deleteModel: async (modelId) => {
    const model = get().models.find((m) => m.id === modelId);
    if (get().loadedModelId === modelId && get().loadedKind === 'local') {
      await get().unloadLocalModel();
    }

    if (model?.file_path) {
      await FileSystem.deleteAsync(model.file_path, { idempotent: true }).catch(() => undefined);
    }
    if (model?.mmproj_path) {
      await FileSystem.deleteAsync(model.mmproj_path, { idempotent: true }).catch(() => undefined);
    }

    await deleteModelRow(modelId);
    await get().refreshModels();
    await useSettingsStore.getState().refreshHardware();
  },

  enqueueDownload: (request) => {
    completedIdsSeen.delete(request.modelId);
    return downloadManager.enqueue(request);
  },

  syncCatalog: async (force = false) => {
    set({ isSyncingCatalog: true, catalogError: null });
    try {
      const result = await syncStudioCatalog(force);
      const updates = findCatalogUpdates(result.catalog.models, get().models);
      set({
        studioCatalog: result.catalog,
        catalogSource: result.source,
        catalogSyncedAt: result.syncedAt,
        catalogError: result.error ?? null,
        updatesAvailable: updates,
        isSyncingCatalog: false,
      });
    } catch (err) {
      set({
        isSyncingCatalog: false,
        catalogError: err instanceof Error ? err.message : 'Error sincronizando catálogo.',
      });
    }
  },
}));
