import * as FileSystem from 'expo-file-system';

export const SUPPORTED_RAG_EXTENSIONS = [
  '.txt',
  '.md',
  '.json',
  '.py',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.rs',
  '.c',
  '.cpp',
  '.h',
  '.csv',
  '.yml',
  '.yaml',
] as const;

const MAX_RAG_FILE_BYTES = 5 * 1024 * 1024; // 5 MB safety cap for 4 GB phones

export interface RagChunk {
  index: number;
  text: string;
  wordCount: number;
}

export interface RagDocumentAttachment {
  name: string;
  uri: string;
  sizeBytes: number;
  totalWords: number;
  chunks: RagChunk[];
}

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'y', 'o',
  'que', 'en', 'por', 'para', 'con', 'sin', 'sobre', 'entre', 'como', 'mas', 'pero',
  'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'es', 'son', 'ser', 'hay', 'si', 'no',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have',
  'has', 'not', 'but', 'you', 'your', 'can', 'will', 'how', 'what', 'when', 'where',
]);

export function isSupportedRagFilename(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  return SUPPORTED_RAG_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '');
}

function extractKeywords(text: string): string[] {
  return text
    .split(/[\s.,;:!?()[\]{}<>"'`/\\|+=*-]+/)
    .map(normalizeToken)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

/**
 * Splits raw document text into ~500-word overlapping chunks (SPEC §9.3).
 */
export function chunkDocumentText(
  rawText: string,
  targetWords = 500,
  overlapWords = 50
): RagChunk[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const words = normalized.split(/\s+/);
  if (words.length <= targetWords) {
    return [{ index: 0, text: normalized, wordCount: words.length }];
  }

  const chunks: RagChunk[] = [];
  const step = Math.max(100, targetWords - overlapWords);
  let idx = 0;

  for (let start = 0; start < words.length; start += step) {
    const slice = words.slice(start, start + targetWords);
    if (slice.length === 0) break;
    chunks.push({
      index: idx++,
      text: slice.join(' '),
      wordCount: slice.length,
    });
    if (start + targetWords >= words.length) break;
  }

  return chunks;
}

/**
 * Reads and chunks a local `.txt/.md/.json/.py/.ts/.rs` file completely offline.
 */
export async function loadRagDocument(
  fileUri: string,
  filename: string
): Promise<RagDocumentAttachment> {
  if (!isSupportedRagFilename(filename)) {
    throw new Error(
      `Extensión no soportada para RAG local. Usa: ${SUPPORTED_RAG_EXTENSIONS.slice(0, 6).join(', ')}.`
    );
  }

  const info = await FileSystem.getInfoAsync(fileUri);
  if (!info.exists) {
    throw new Error('No se encontró el archivo seleccionado.');
  }

  const sizeBytes = info.size ?? 0;
  if (sizeBytes > MAX_RAG_FILE_BYTES) {
    throw new Error('El archivo excede el límite de 5 MB para RAG local en móvil.');
  }

  const content = await FileSystem.readAsStringAsync(fileUri, {
    encoding: FileSystem.EncodingType.UTF8,
  });

  const chunks = chunkDocumentText(content, 500, 50);
  const totalWords = content.trim() ? content.trim().split(/\s+/).length : 0;

  return {
    name: filename,
    uri: fileUri,
    sizeBytes,
    totalWords,
    chunks,
  };
}

/**
 * Selects the top-K most relevant chunks for a user prompt using TF/keyword overlap.
 */
export function selectRelevantChunks(
  doc: RagDocumentAttachment,
  query: string,
  topK = 3
): RagChunk[] {
  if (doc.chunks.length <= topK) {
    return doc.chunks;
  }

  const queryKeywords = extractKeywords(query);
  if (queryKeywords.length === 0) {
    return doc.chunks.slice(0, topK);
  }

  const uniqueQuery = Array.from(new Set(queryKeywords));
  const scored = doc.chunks.map((chunk) => {
    const lowerChunk = chunk.text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    let score = 0;
    for (const kw of uniqueQuery) {
      let pos = lowerChunk.indexOf(kw);
      let hits = 0;
      while (pos !== -1 && hits < 8) {
        hits += 1;
        pos = lowerChunk.indexOf(kw, pos + kw.length);
      }
      if (hits > 0) {
        score += 1 + Math.log2(hits);
      }
    }
    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score || a.chunk.index - b.chunk.index);
  const best = scored.slice(0, topK).map((entry) => entry.chunk);
  best.sort((a, b) => a.index - b.index);
  return best;
}

export function buildRagSystemContext(
  doc: RagDocumentAttachment,
  userQuery: string,
  topK = 3
): string {
  const selected = selectRelevantChunks(doc, userQuery, topK);
  const body = selected
    .map(
      (chunk) =>
        `[Fragmento ${chunk.index + 1}/${doc.chunks.length} — ${doc.name}]\n${chunk.text}`
    )
    .join('\n\n---\n\n');

  return [
    `CONTEXTO ADJUNTO LOCAL (RAG — archivo: ${doc.name}):`,
    'Usa exclusivamente la información verificable de estos fragmentos para responder preguntas sobre el archivo.',
    '',
    body,
  ].join('\n');
}
