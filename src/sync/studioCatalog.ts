import { STUDIO_CATALOG_URL, STUDIO_WEB_URL } from '../constants/theme';
import { getSyncMeta, setSyncMeta, type ModelRow } from '../services/database';
import type { CatalogDocument, CatalogModel } from './types';

const META_KEY_ETAG = 'studio_catalog_etag';
const META_KEY_JSON = 'studio_catalog_json';
const META_KEY_SYNCED_AT = 'studio_catalog_synced_at';

export interface CatalogSyncResult {
  catalog: CatalogDocument;
  source: 'network' | 'etag-304' | 'offline-cache' | 'builtin-fallback';
  etag: string | null;
  syncedAt: number;
  error?: string;
}

/**
 * Offline fallback catalog matching MiLLM-Web's `catalog.json` schema v1.0
 * so MiLLM-Box displays official Studio models even before first network sync.
 */
export const FALLBACK_STUDIO_CATALOG: CatalogDocument = {
  schema_version: '1.0',
  updated_at: '2026-12-22T22:00:00Z',
  studio_url: STUDIO_WEB_URL,
  models: [
    {
      id: 'millm-es-v2-88m-q8_0',
      name: 'MiLLM-ES v2 88M (Q8_0)',
      version: '2.0.0',
      origin: 'studio-official',
      status: 'available',
      quant: 'Q8_0',
      size_bytes: 105115616,
      sha256: 'e0b8a9fb6558ad4edd53979661e8145c6ec809a483f079141fb172bf4eb15f6c',
      url: 'https://github.com/valentinoflores09ar-tech/MiLLM-Studio/releases/latest/download/millm-es-v2-88m-q8_0.gguf',
      chat_template: 'millm',
      recommended_params: {
        n_ctx: 1024,
        temperature: 0.45,
        top_p: 0.9,
        min_p: 0.05,
        repeat_penalty: 1.12,
        max_tokens: 256,
        cache_type_k: 'q8_0',
        cache_type_v: 'q8_0',
      },
      min_ram_gb: 2,
      description: 'Modelo español compacto de 88M entrenado en MiLLM Studio con cuantización Q8_0.',
      deep_link: 'millmbox://catalog?modelId=millm-es-v2-88m-q8_0&quant=Q8_0',
      tags: ['español', 'compacto', 'studio'],
    },
    {
      id: 'millm-es-v2-88m-q4_k_m',
      name: 'MiLLM-ES v2 88M (Q4_K_M)',
      version: '2.0.0',
      origin: 'studio-official',
      status: 'available',
      quant: 'Q4_K_M',
      size_bytes: 61795328,
      sha256: 'c5aeb516dc7635dab1c54839d827c57d7db791b7f7eb9c6bc2f70edad169dbf0',
      url: 'https://github.com/valentinoflores09ar-tech/MiLLM-Studio/releases/latest/download/millm-es-v2-88m-q4_k_m.gguf',
      chat_template: 'millm',
      recommended_params: {
        n_ctx: 1024,
        temperature: 0.45,
        top_p: 0.9,
        min_p: 0.05,
        repeat_penalty: 1.12,
        max_tokens: 256,
        cache_type_k: 'q8_0',
        cache_type_v: 'q8_0',
      },
      min_ram_gb: 2,
      description: 'Versión ultra-ligera Q4_K_M ideal para teléfonos Android de 4 GB RAM.',
      deep_link: 'millmbox://catalog?modelId=millm-es-v2-88m-q4_k_m&quant=Q4_K_M',
      tags: ['español', 'ligero', '4gb-ram'],
    },
    {
      id: 'millm-es-v3-300m-q8_0',
      name: 'MiLLM-ES v3 300M (Q8_0)',
      version: '3.0.0-alpha',
      origin: 'studio-official',
      status: 'coming_soon',
      quant: 'Q8_0',
      size_bytes: 335544320,
      sha256: '',
      url: '',
      chat_template: 'millm',
      recommended_params: {
        n_ctx: 2048,
        temperature: 0.65,
        top_p: 0.9,
        min_p: 0.05,
        repeat_penalty: 1.1,
        max_tokens: 512,
        cache_type_k: 'q8_0',
        cache_type_v: 'q8_0',
      },
      min_ram_gb: 4,
      description: 'Próxima generación MiLLM-ES 300M (GQA + QK-Norm + WSD + DPO).',
      deep_link: 'millmbox://catalog?modelId=millm-es-v3-300m-q8_0&quant=Q8_0',
      tags: ['español', '300m', 'próximamente'],
    },
  ],
};

function isValidCatalogDocument(data: unknown): data is CatalogDocument {
  if (!data || typeof data !== 'object') return false;
  const candidate = data as Partial<CatalogDocument>;
  return (
    typeof candidate.schema_version === 'string' &&
    Array.isArray(candidate.models)
  );
}

async function readCachedCatalog(): Promise<{
  catalog: CatalogDocument | null;
  etag: string | null;
  syncedAt: number;
}> {
  const [cachedJson, etag, syncedAtStr] = await Promise.all([
    getSyncMeta(META_KEY_JSON),
    getSyncMeta(META_KEY_ETAG),
    getSyncMeta(META_KEY_SYNCED_AT),
  ]);

  let catalog: CatalogDocument | null = null;
  if (cachedJson) {
    try {
      const parsed: unknown = JSON.parse(cachedJson);
      if (isValidCatalogDocument(parsed)) {
        catalog = parsed;
      }
    } catch {
      catalog = null;
    }
  }

  return {
    catalog,
    etag,
    syncedAt: syncedAtStr ? Number.parseInt(syncedAtStr, 10) || 0 : 0,
  };
}

/**
 * SPEC §7 Channel 1:
 * Synchronizes `https://millm-studio-web.web.app/catalog.json` using `If-None-Match` ETag.
 * On HTTP 304 Not Modified or network failure, serves local SQLite offline cache seamlessly.
 */
export async function syncStudioCatalog(forceRefresh = false): Promise<CatalogSyncResult> {
  const cached = await readCachedCatalog();

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (!forceRefresh && cached.etag && cached.catalog) {
    headers['If-None-Match'] = cached.etag;
  }

  try {
    const response = await fetch(STUDIO_CATALOG_URL, {
      method: 'GET',
      headers,
    });

    if (response.status === 304 && cached.catalog) {
      const now = Date.now();
      await setSyncMeta(META_KEY_SYNCED_AT, String(now));
      return {
        catalog: cached.catalog,
        source: 'etag-304',
        etag: cached.etag,
        syncedAt: now,
      };
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} al sincronizar catálogo MiLLM Studio`);
    }

    const parsed: unknown = await response.json();
    if (!isValidCatalogDocument(parsed)) {
      throw new Error('Formato inválido en catalog.json recibido desde MiLLM Studio.');
    }

    const newEtag = response.headers.get('etag') ?? response.headers.get('ETag');
    const now = Date.now();

    await Promise.all([
      setSyncMeta(META_KEY_JSON, JSON.stringify(parsed)),
      setSyncMeta(META_KEY_SYNCED_AT, String(now)),
      newEtag ? setSyncMeta(META_KEY_ETAG, newEtag) : Promise.resolve(),
    ]);

    return {
      catalog: parsed,
      source: 'network',
      etag: newEtag ?? cached.etag,
      syncedAt: now,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sin conexión';
    if (cached.catalog) {
      return {
        catalog: cached.catalog,
        source: 'offline-cache',
        etag: cached.etag,
        syncedAt: cached.syncedAt,
        error: message,
      };
    }
    return {
      catalog: FALLBACK_STUDIO_CATALOG,
      source: 'builtin-fallback',
      etag: null,
      syncedAt: 0,
      error: message,
    };
  }
}

/**
 * SPEC §7 Update Detection:
 * Compares `version` and `sha256` against local models whose origin is
 * `'studio' | 'studio-official' | 'colab-live' | 'colab-custom'` to surface the "Actualizar" badge.
 */
export function findCatalogUpdates(
  catalogModels: CatalogModel[],
  localModels: ModelRow[]
): Record<string, CatalogModel> {
  const updates: Record<string, CatalogModel> = {};
  const localById = new Map<string, ModelRow>();
  for (const m of localModels) {
    localById.set(m.id, m);
  }

  for (const remote of catalogModels) {
    if (remote.status !== 'available' || !remote.url) continue;
    const local = localById.get(remote.id);
    if (!local) continue;

    const isManagedOrigin =
      local.origin === 'studio' ||
      local.origin === 'studio-official' ||
      local.origin === 'colab-live' ||
      local.origin === 'colab-custom';
    if (!isManagedOrigin) continue;

    const versionChanged =
      Boolean(remote.version) && remote.version !== local.version;
    const shaChanged =
      Boolean(remote.sha256) &&
      Boolean(local.sha256) &&
      remote.sha256.toLowerCase() !== (local.sha256 ?? '').toLowerCase();

    if (versionChanged || shaChanged) {
      updates[remote.id] = remote;
    }
  }

  return updates;
}
