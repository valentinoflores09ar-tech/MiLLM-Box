import type { GenerationParams } from '../engine/types';

export type RamStatus = 'optimal' | 'tight' | 'danger';

export interface RamEstimate {
  estimatedRamGb: number;
  availableRamGb: number;
  ratio: number;
  status: RamStatus;
  suggestedParams?: {
    n_ctx: number;
    cache_type_k: 'q8_0' | 'q4_0';
    cache_type_v: 'q8_0' | 'q4_0';
  };
}

export interface RamEstimateOptions {
  n_ctx?: number;
  cache_type_k?: GenerationParams['cache_type_k'];
  cache_type_v?: GenerationParams['cache_type_v'];
  mmprojSizeBytes?: number;
}

const BYTES_PER_GB = 1024 * 1024 * 1024;

/**
 * SPEC §5 KV cache memory overhead in GB.
 * - n_ctx <= 1024: 0.08 GB (q8_0: 0.05 GB, q4_0: 0.03 GB)
 * - n_ctx <= 2048: 0.15 GB (q8_0: 0.08 GB, q4_0: 0.05 GB)
 * - n_ctx == 4096: 0.30 GB (q8_0: 0.16 GB, q4_0: 0.09 GB)
 * - n_ctx >= 8192: 0.60 GB (q8_0: 0.32 GB, q4_0: 0.18 GB)
 */
export function computeKvOverheadGb(
  nCtx: number,
  cacheTypeK: GenerationParams['cache_type_k'] = 'f16',
  cacheTypeV: GenerationParams['cache_type_v'] = 'f16'
): number {
  const isQ4 = cacheTypeK === 'q4_0' && cacheTypeV === 'q4_0';
  const isQ8 =
    !isQ4 &&
    (cacheTypeK === 'q8_0' || cacheTypeK === 'q4_0') &&
    (cacheTypeV === 'q8_0' || cacheTypeV === 'q4_0');

  if (nCtx <= 1024) {
    if (isQ4) return 0.03;
    if (isQ8) return 0.05;
    return 0.08;
  }
  if (nCtx <= 2048) {
    if (isQ4) return 0.05;
    if (isQ8) return 0.08;
    return 0.15;
  }
  if (nCtx <= 4096) {
    if (isQ4) return 0.09;
    if (isQ8) return 0.16;
    return 0.30;
  }
  if (isQ4) return 0.18;
  if (isQ8) return 0.32;
  return 0.60;
}

function buildSmartSuggestion(
  status: 'tight' | 'danger',
  currentCtx: number,
  currentK: GenerationParams['cache_type_k'],
  currentV: GenerationParams['cache_type_v'],
  currentOverhead: number
): RamEstimate['suggestedParams'] {
  const candidates: Array<NonNullable<RamEstimate['suggestedParams']>> =
    status === 'tight'
      ? [
          { n_ctx: 2048, cache_type_k: 'q8_0', cache_type_v: 'q8_0' },
          { n_ctx: 2048, cache_type_k: 'q4_0', cache_type_v: 'q4_0' },
          { n_ctx: 1024, cache_type_k: 'q4_0', cache_type_v: 'q4_0' },
        ]
      : [
          { n_ctx: 2048, cache_type_k: 'q4_0', cache_type_v: 'q4_0' },
          { n_ctx: 1024, cache_type_k: 'q4_0', cache_type_v: 'q4_0' },
        ];

  for (const cand of candidates) {
    const sameAlready =
      currentCtx === cand.n_ctx &&
      currentK === cand.cache_type_k &&
      currentV === cand.cache_type_v;
    if (sameAlready) continue;

    const candOverhead = computeKvOverheadGb(
      cand.n_ctx,
      cand.cache_type_k,
      cand.cache_type_v
    );
    if (candOverhead < currentOverhead) {
      return cand;
    }
  }

  return undefined;
}

/**
 * Exact SPEC §5 RAM Traffic Light estimator:
 *   RAM_estimada_GB = ((gguf_size_GB + mmproj_size_GB) * 1.22) + overhead_kv_gb + 0.35
 *
 * Thresholds over allocatable/available RAM:
 * - optimal (green):  ratio < 0.60
 * - tight   (yellow): 0.60 <= ratio <= 0.82 (suggests Auto-ajustar that genuinely lowers RAM)
 * - danger  (red):    ratio > 0.82 (OOM warning; allows download/load at user's risk)
 */
export function estimateModelRam(
  sizeBytes: number,
  availableRamGb: number,
  options: RamEstimateOptions = {}
): RamEstimate {
  const safeAvailableGb = Math.max(0.5, availableRamGb);
  const nCtx = options.n_ctx ?? 2048;
  const cacheK = options.cache_type_k ?? 'f16';
  const cacheV = options.cache_type_v ?? 'f16';

  const ggufSizeGb = Math.max(0, sizeBytes) / BYTES_PER_GB;
  const mmprojGb = Math.max(0, options.mmprojSizeBytes ?? 0) / BYTES_PER_GB;
  const overheadKvGb = computeKvOverheadGb(nCtx, cacheK, cacheV);

  const estimatedRamGb = Number(
    ((ggufSizeGb + mmprojGb) * 1.22 + overheadKvGb + 0.35).toFixed(2)
  );
  const ratio = Number((estimatedRamGb / safeAvailableGb).toFixed(3));

  if (ratio < 0.60) {
    return {
      estimatedRamGb,
      availableRamGb: Number(safeAvailableGb.toFixed(2)),
      ratio,
      status: 'optimal',
    };
  }

  if (ratio <= 0.82) {
    return {
      estimatedRamGb,
      availableRamGb: Number(safeAvailableGb.toFixed(2)),
      ratio,
      status: 'tight',
      suggestedParams: buildSmartSuggestion('tight', nCtx, cacheK, cacheV, overheadKvGb),
    };
  }

  return {
    estimatedRamGb,
    availableRamGb: Number(safeAvailableGb.toFixed(2)),
    ratio,
    status: 'danger',
    suggestedParams: buildSmartSuggestion('danger', nCtx, cacheK, cacheV, overheadKvGb),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / BYTES_PER_GB;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}
