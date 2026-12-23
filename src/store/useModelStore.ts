import * as FileSystem from 'expo-file-system';
import { create } from 'zustand';
import { localLlamaEngine } from '../engine/localLlama';
import { remoteApiEngine } from '../engine/remoteApi';
import type { GenerationParams, RemoteProviderId } from '../engine/types';
import {
  deleteModelRow,
  listModels,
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
import {
  FALLBACK_STUDIO_CATALOG,
  findCatalogUpdates,
  syncStudioCatalog,
} from '../sync/studioCatalog';
import type { CatalogDocument, CatalogModel } from '../sync/types';
import { inferChatTemplate } from '../utils/chatTemplates';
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
  loadLocalModel: (modelId: string, overrideParams?: Partial<GenerationParams>) => Promise<void>;
  unloadLocalModel: () => Promise<void>;
  activateRemoteModel: (providerId: RemoteProviderId) => Promise<void>;
  importLocalGguf: (uri: string, filename: string, sizeBytes?: number) => Promise<ModelRow>;
  attachMmproj: (modelId: string, uri: string, filename: string) => Promise<void>;
  saveModelRecommendedParams: (modelId: string, params: Partial<GenerationParams>) => Promise<void>;
  deleteModel: (modelId: string) => Promise<void>;
  enqueueDownload: (request: DownloadRequest) => DownloadTaskState;
  syncCatalog: (force?: boolean) => Promise<void>;
}

let downloadUnsubscribe: (() => void) | null = null;
let completedIdsSeen = new Set<string>();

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
        }
      });
    }

    await get().refreshModels();
    void get().syncCatalog(false);
  },

  refreshModels: async () => {
    const models = await listModels();
    const updates = findCatalogUpdates(get().studioCatalog.models, models);
    set({ models, updatesAvailable: updates });
  },

  loadLocalModel: async (modelId, overrideParams) => {
    const model = get().models.find((m) => m.id === modelId);
    if (!model) {
      set({ loadError: 'Modelo no encontrado en la biblioteca local.' });
      return;
    }

    set({ isLoadingModel: true, loadError: null });
    try {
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
    }

    remoteApiEngine.configure(config);
    await remoteApiEngine.load(`remote:${providerId}:${config.modelName}`, settings.generationParams);
    settings.setActiveRemoteProvider(providerId);

    set({
      loadedModelId: `remote:${providerId}:${config.modelName}`,
      loadedKind: 'remote',
      loadedLabel: `${config.label} · ${config.modelName}`,
      isMultimodal: config.supportsVision,
      loadError: null,
    });
  },

  importLocalGguf: async (uri, filename, sizeBytes) => {
    if (!filename.toLowerCase().endsWith('.gguf')) {
      throw new Error('Selecciona un archivo con extensión .gguf.');
    }

    await ensureModelsDir();
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const destUri = `${MODELS_DIR}${id}_${safeFileName(filename)}`;

    await FileSystem.copyAsync({ from: uri, to: destUri });
    const info = await FileSystem.getInfoAsync(destUri);
    const resolvedSize =
      info.exists && typeof info.size === 'number' && info.size > 0
        ? info.size
        : sizeBytes ?? 0;

    const cleanName = filename.replace(/\.gguf$/i, '');
    const row: ModelRow = {
      id,
      name: cleanName,
      version: '1.0.0',
      origin: 'local-file',
      quant: inferQuantFromText(filename),
      file_path: destUri,
      mmproj_path: null,
      size_bytes: resolvedSize,
      sha256: null,
      chat_template: inferChatTemplate(filename),
      recommended_params_json: null,
      created_at: Date.now(),
    };

    await upsertModel(row);
    await get().refreshModels();
    return row;
  },

  attachMmproj: async (modelId, uri, filename) => {
    if (!filename.toLowerCase().endsWith('.gguf')) {
      throw new Error('El proyector de visión mmproj debe ser un archivo .gguf.');
    }
    await ensureModelsDir();
    const destUri = `${MODELS_DIR}${modelId}_mmproj_${safeFileName(filename)}`;
    await FileSystem.copyAsync({ from: uri, to: destUri });
    await updateModelMmproj(modelId, destUri);
    await get().refreshModels();
  },

  saveModelRecommendedParams: async (modelId, params) => {
    await updateModelParams(modelId, JSON.stringify(params));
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
