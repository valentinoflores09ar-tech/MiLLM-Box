import { getHfToken } from '../engine/remoteApi';
import { inferQuantFromText } from '../sync/deepLinkHandler';
import { inferChatTemplate, type ChatTemplateName } from '../utils/chatTemplates';

export type HfFilterChipId =
  | 'all'
  | 'under-1gb'
  | '1-2gb'
  | 'vision'
  | 'code'
  | 'thinking'
  | 'uncensored';

export interface HfFilterChip {
  id: HfFilterChipId;
  label: string;
  queryHint: string;
  combineKeyword?: string;
}

/**
 * Exact 6 quick filter chips from SPEC §6 (+ Todos).
 */
export const HF_FILTER_CHIPS: HfFilterChip[] = [
  { id: 'all', label: 'Todos', queryHint: '' },
  { id: 'under-1gb', label: '< 1 GB', queryHint: 'Qwen2.5-0.5B' },
  { id: '1-2gb', label: '1–2 GB', queryHint: 'Llama-3.2-1B' },
  { id: 'vision', label: 'Visión (VL)', queryHint: 'Qwen2.5-VL', combineKeyword: 'VL' },
  { id: 'code', label: 'Código', queryHint: 'Qwen2.5-Coder', combineKeyword: 'Coder' },
  { id: 'thinking', label: 'Thinking', queryHint: 'DeepSeek-R1-Distill', combineKeyword: 'R1' },
  {
    id: 'uncensored',
    label: 'Uncensored / Abliterated',
    queryHint: 'abliterated',
    combineKeyword: 'abliterated',
  },
];

export const STARTER_HF_REPOS: Array<{ repoId: string; label: string; sizeHint: string }> = [
  { repoId: 'Qwen/Qwen2.5-0.5B-Instruct-GGUF', label: 'Qwen2.5 0.5B', sizeHint: '~400 MB' },
  { repoId: 'bartowski/SmolLM2-360M-Instruct-GGUF', label: 'SmolLM2 360M', sizeHint: '~270 MB' },
  { repoId: 'bartowski/Llama-3.2-1B-Instruct-GGUF', label: 'Llama 3.2 1B', sizeHint: '~800 MB' },
];

export interface HfModelSummary {
  id: string;
  author: string;
  modelName: string;
  downloads: number;
  likes: number;
  tags: string[];
  lastModified?: string;
}

export interface HfGgufFile {
  filename: string;
  path: string;
  sizeBytes: number;
  sha256: string;
  quant: string;
  downloadUrl: string;
  isMmproj: boolean;
}

export interface HfRepoInspectResult {
  repoId: string;
  chatTemplate: ChatTemplateName;
  ggufFiles: HfGgufFile[];
  mmprojFiles: HfGgufFile[];
  recommendedMmproj: HfGgufFile | null;
}

interface HfApiSearchItem {
  id?: string;
  modelId?: string;
  downloads?: number;
  likes?: number;
  tags?: string[];
  lastModified?: string;
}

interface HfApiTreeEntry {
  type?: string;
  path?: string;
  size?: number;
  lfs?: {
    oid?: string;
    size?: number;
  };
}

const BYTES_PER_GB = 1024 * 1024 * 1024;

export function buildEffectiveHfQuery(rawQuery: string, chip: HfFilterChipId): string {
  const chipObj = HF_FILTER_CHIPS.find((c) => c.id === chip);
  const trimmed = rawQuery.trim();

  if (!trimmed) {
    return chipObj && chipObj.id !== 'all' ? chipObj.queryHint : 'Qwen2.5-0.5B';
  }

  if (!chipObj || chipObj.id === 'all') {
    return trimmed;
  }

  const lower = trimmed.toLowerCase();
  if (chipObj.combineKeyword && !lower.includes(chipObj.combineKeyword.toLowerCase())) {
    return `${trimmed} ${chipObj.combineKeyword}`;
  }

  return trimmed;
}

export function filterGgufFilesByChip(
  files: HfGgufFile[],
  chip: HfFilterChipId
): HfGgufFile[] {
  if (chip === 'under-1gb') {
    return files.filter((f) => f.sizeBytes > 0 && f.sizeBytes < BYTES_PER_GB);
  }
  if (chip === '1-2gb') {
    return files.filter(
      (f) => f.sizeBytes >= BYTES_PER_GB && f.sizeBytes <= 2 * BYTES_PER_GB
    );
  }
  return files;
}

async function buildHfHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const token = await getHfToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * SPEC §6:
 * GET https://huggingface.co/api/models?search={query}&filter=gguf&sort=downloads&direction=-1&limit=20
 */
export async function searchHuggingFaceGguf(
  rawQuery: string,
  chip: HfFilterChipId = 'all'
): Promise<HfModelSummary[]> {
  const effectiveQuery = buildEffectiveHfQuery(rawQuery, chip);

  const url =
    `https://huggingface.co/api/models?search=${encodeURIComponent(effectiveQuery)}` +
    `&filter=gguf&sort=downloads&direction=-1&limit=20`;

  const response = await fetch(url, {
    method: 'GET',
    headers: await buildHfHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Hugging Face API respondió HTTP ${response.status}.`);
  }

  const items = (await response.json()) as HfApiSearchItem[];
  if (!Array.isArray(items)) return [];

  return items
    .map((item): HfModelSummary | null => {
      const repoId = item.id ?? item.modelId;
      if (!repoId) return null;
      const [author, ...rest] = repoId.split('/');
      return {
        id: repoId,
        author: author || 'hf',
        modelName: rest.join('/') || repoId,
        downloads: item.downloads ?? 0,
        likes: item.likes ?? 0,
        tags: Array.isArray(item.tags) ? item.tags : [],
        lastModified: item.lastModified,
      };
    })
    .filter((entry): entry is HfModelSummary => entry !== null);
}

/**
 * SPEC §6:
 * GET https://huggingface.co/api/models/{repo_id}/tree/main
 * Filters `.gguf` files, detects `mmproj` vision projectors automatically,
 * extracts exact `size` and `lfs.oid`, and returns the full unfiltered list
 * so the UI can switch size chips dynamically without losing cached files.
 */
export async function inspectHuggingFaceRepo(
  repoId: string
): Promise<HfRepoInspectResult> {
  const safeRepoId = repoId.trim();
  const encodedRepo = safeRepoId
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const url = `https://huggingface.co/api/models/${encodedRepo}/tree/main`;

  const response = await fetch(url, {
    method: 'GET',
    headers: await buildHfHeaders(),
  });

  if (!response.ok) {
    throw new Error(`No se pudieron listar archivos de ${safeRepoId} (HTTP ${response.status}).`);
  }

  const entries = (await response.json()) as HfApiTreeEntry[];
  if (!Array.isArray(entries)) {
    return {
      repoId: safeRepoId,
      chatTemplate: inferChatTemplate(safeRepoId),
      ggufFiles: [],
      mmprojFiles: [],
      recommendedMmproj: null,
    };
  }

  const allGguf: HfGgufFile[] = [];
  for (const entry of entries) {
    const filePath = entry.path ?? '';
    if (entry.type !== 'file' || !filePath.toLowerCase().endsWith('.gguf')) continue;

    const filename = filePath.split('/').pop() ?? filePath;
    const sizeBytes = entry.lfs?.size ?? entry.size ?? 0;
    const sha256 = (entry.lfs?.oid ?? '').trim().toLowerCase();
    const isMmproj = filename.toLowerCase().includes('mmproj');
    const encodedPath = filePath
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');

    allGguf.push({
      filename,
      path: filePath,
      sizeBytes,
      sha256,
      quant: isMmproj ? 'MMPROJ' : inferQuantFromText(filename),
      downloadUrl: `https://huggingface.co/${encodedRepo}/resolve/main/${encodedPath}`,
      isMmproj,
    });
  }

  const mmprojFiles = allGguf
    .filter((f) => f.isMmproj)
    .sort((a, b) => a.sizeBytes - b.sizeBytes);

  const ggufFiles = allGguf
    .filter((f) => !f.isMmproj)
    .sort((a, b) => a.sizeBytes - b.sizeBytes);

  // Prefer F16/Q8 mmproj projector when present
  const recommendedMmproj =
    mmprojFiles.find((f) => /f16|q8_0/i.test(f.filename)) ?? mmprojFiles[0] ?? null;

  return {
    repoId: safeRepoId,
    chatTemplate: inferChatTemplate(safeRepoId),
    ggufFiles,
    mmprojFiles,
    recommendedMmproj,
  };
}
