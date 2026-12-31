import * as FileSystem from 'expo-file-system';
import { decodeBase64ToBytes } from '../sync/integrity';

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
export const MAX_RAG_PROCESSED_BYTES = 2 * 1024 * 1024; // 2 MB peak processed text budget
export const MAX_RAG_CHUNKS = 250; // Hard cap on retained chunks to limit RAM/GC pressure
const RAG_READ_SLICE_BYTES = 96 * 1024; // 98,304 B (divisible by 3 for padding-free Base64)
const MAX_RAG_CHUNK_CHARS = 8000; // Caps pathological whitespace-free lines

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

function isWhitespaceCode(code: number): boolean {
  if (code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12 || code === 160) {
    return true;
  }
  return code > 127 && /\s/.test(String.fromCharCode(code));
}

function getTrailingIncompleteUtf8Length(bytes: Uint8Array): number {
  const len = bytes.length;
  for (let back = 1; back <= 3 && back <= len; back += 1) {
    const b = bytes[len - back];
    if ((b & 0xc0) === 0x80) continue; // continuation byte
    if ((b & 0xe0) === 0xc0) return back < 2 ? back : 0;
    if ((b & 0xf0) === 0xe0) return back < 3 ? back : 0;
    if ((b & 0xf8) === 0xf0) return back < 4 ? back : 0;
    return 0;
  }
  return 0;
}

function decodeUtf8Slice(
  chunk: Uint8Array,
  carryover: Uint8Array
): { text: string; carryover: Uint8Array } {
  let bytes = chunk;
  if (carryover.length > 0) {
    bytes = new Uint8Array(carryover.length + chunk.length);
    bytes.set(carryover, 0);
    bytes.set(chunk, carryover.length);
  }

  const tailLen = getTrailingIncompleteUtf8Length(bytes);
  const usableEnd = bytes.length - tailLen;
  const nextCarryover = tailLen > 0 ? bytes.slice(usableEnd) : new Uint8Array(0);

  let text = '';
  let codeUnits: number[] = [];
  const flushUnits = () => {
    if (codeUnits.length > 0) {
      text += String.fromCharCode(...codeUnits);
      codeUnits = [];
    }
  };

  let i = 0;
  while (i < usableEnd) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      codeUnits.push(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < usableEnd) {
      const cp = ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
      codeUnits.push(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < usableEnd) {
      const cp =
        ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
      codeUnits.push(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < usableEnd) {
      let cp =
        ((b0 & 0x07) << 18) |
        ((bytes[i + 1] & 0x3f) << 12) |
        ((bytes[i + 2] & 0x3f) << 6) |
        (bytes[i + 3] & 0x3f);
      cp -= 0x10000;
      codeUnits.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      i += 4;
    } else {
      codeUnits.push(0xfffd);
      i += 1;
    }

    if (codeUnits.length >= 4096) {
      flushUnits();
    }
  }
  flushUnits();
  return { text, carryover: nextCarryover };
}

function createChunkAccumulator(
  targetWords: number,
  overlapWords: number,
  maxChunks = MAX_RAG_CHUNKS
) {
  const safeTarget = Math.max(1, targetWords);
  const safeOverlap = Math.max(0, Math.min(overlapWords, Math.max(0, safeTarget - 1)));
  const chunks: RagChunk[] = [];
  let buffer: string[] = [];
  let bufferChars = 0;
  let pendingWord = '';
  let hasNewWordsSinceEmit = false;
  let totalWords = 0;

  const isFull = () => chunks.length >= maxChunks;

  const emitChunk = () => {
    if (buffer.length === 0 || isFull()) return;
    chunks.push({
      index: chunks.length,
      text: buffer.join(' '),
      wordCount: buffer.length,
    });
    hasNewWordsSinceEmit = false;

    if (isFull()) {
      buffer.length = 0;
      bufferChars = 0;
      pendingWord = '';
      return;
    }

    const retained = safeOverlap > 0 ? buffer.slice(-safeOverlap) : [];
    buffer.length = 0;
    buffer = retained;
    bufferChars = 0;
    for (let i = 0; i < buffer.length; i += 1) {
      bufferChars += buffer[i].length + 1;
    }
  };

  const pushWord = (word: string) => {
    if (!word || isFull()) return;
    const bounded = word.length > MAX_RAG_CHUNK_CHARS ? word.slice(0, MAX_RAG_CHUNK_CHARS) : word;
    if (buffer.length > 0 && bufferChars + bounded.length + 1 > MAX_RAG_CHUNK_CHARS) {
      emitChunk();
      if (isFull()) return;
    }
    buffer.push(bounded);
    bufferChars += bounded.length + 1;
    totalWords += 1;
    hasNewWordsSinceEmit = true;

    if (buffer.length >= safeTarget || bufferChars >= MAX_RAG_CHUNK_CHARS) {
      emitChunk();
    }
  };

  return {
    isFull,
    feed(slice: string, isFinalSlice = false) {
      let wordStart = -1;
      for (let i = 0; i < slice.length; i += 1) {
        if (isFull()) {
          pendingWord = '';
          return;
        }
        if (isWhitespaceCode(slice.charCodeAt(i))) {
          if (wordStart !== -1) {
            const segment = slice.slice(wordStart, i);
            const fullWord = pendingWord ? pendingWord + segment : segment;
            pendingWord = '';
            wordStart = -1;
            pushWord(fullWord);
          } else if (pendingWord) {
            const fullWord = pendingWord;
            pendingWord = '';
            pushWord(fullWord);
          }
        } else if (wordStart === -1) {
          wordStart = i;
        }
      }

      if (wordStart !== -1 && !isFull()) {
        const tail = slice.slice(wordStart);
        if (pendingWord.length < MAX_RAG_CHUNK_CHARS) {
          const remaining = MAX_RAG_CHUNK_CHARS - pendingWord.length;
          pendingWord += tail.length > remaining ? tail.slice(0, remaining) : tail;
        }
      }

      if (isFinalSlice) {
        if (pendingWord && !isFull()) {
          const lastWord = pendingWord;
          pendingWord = '';
          pushWord(lastWord);
        }
        if (hasNewWordsSinceEmit && buffer.length > 0 && !isFull()) {
          emitChunk();
        }
        // Promptly release temporary buffers for GC
        buffer.length = 0;
        bufferChars = 0;
        pendingWord = '';
      }
    },
    result() {
      return { chunks, totalWords };
    },
  };
}

/**
 * Incrementally splits raw document text into ~500-word overlapping chunks (SPEC §9.3)
 * without duplicating the full input string or allocating a whole-file word array.
 */
export function chunkDocumentText(
  rawText: string,
  targetWords = 500,
  overlapWords = 50
): RagChunk[] {
  if (!rawText) return [];
  const acc = createChunkAccumulator(targetWords, overlapWords, MAX_RAG_CHUNKS);
  acc.feed(rawText, true);
  return acc.result().chunks;
}

/**
 * Reads and chunks a local `.txt/.md/.json/.py/.ts/.rs` file completely offline
 * using bounded incremental slices to avoid peak 5 MB UTF-8 string duplication.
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

  const acc = createChunkAccumulator(500, 50, MAX_RAG_CHUNKS);

  if (sizeBytes > 0) {
    const budgetBytes = Math.min(sizeBytes, MAX_RAG_PROCESSED_BYTES);
    let offset = 0;
    let carryover = new Uint8Array(0);

    while (offset < budgetBytes && !acc.isFull()) {
      const length = Math.min(RAG_READ_SLICE_BYTES, budgetBytes - offset);
      const b64Slice = await FileSystem.readAsStringAsync(fileUri, {
        encoding: FileSystem.EncodingType.Base64,
        position: offset,
        length,
      });
      if (!b64Slice) break;

      const rawBytes = decodeBase64ToBytes(b64Slice);
      if (rawBytes.length === 0) break;

      const decoded = decodeUtf8Slice(rawBytes, carryover);
      carryover = decoded.carryover;
      offset += length;

      if (decoded.text) {
        acc.feed(decoded.text, false);
      }
    }

    if (carryover.length > 0 && !acc.isFull()) {
      acc.feed('\uFFFD', false);
    }
    carryover = new Uint8Array(0);
    acc.feed('', true);
  } else {
    const content = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    const bounded =
      content.length > MAX_RAG_PROCESSED_BYTES
        ? content.slice(0, MAX_RAG_PROCESSED_BYTES)
        : content;
    acc.feed(bounded, true);
  }

  const { chunks, totalWords } = acc.result();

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
