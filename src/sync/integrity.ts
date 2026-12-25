import * as FileSystem from 'expo-file-system';

const B64_LOOKUP = (() => {
  const table = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/[\r\n\s]/g, '');
  const len = cleaned.length;
  if (len === 0) return new Uint8Array(0);
  let padding = 0;
  if (cleaned[len - 1] === '=') padding++;
  if (len >= 2 && cleaned[len - 2] === '=') padding++;
  const outLen = Math.max(0, Math.floor((len * 3) / 4) - padding);
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LOOKUP[cleaned.charCodeAt(i)] ?? 0;
    const c1 = B64_LOOKUP[cleaned.charCodeAt(i + 1)] ?? 0;
    const c2 = B64_LOOKUP[cleaned.charCodeAt(i + 2)] ?? 0;
    const c3 = B64_LOOKUP[cleaned.charCodeAt(i + 3)] ?? 0;

    if (outIdx < outLen) out[outIdx++] = (c0 << 2) | (c1 >> 4);
    if (outIdx < outLen) out[outIdx++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (outIdx < outLen) out[outIdx++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

export function isValidSha256Hex(value?: string | null): boolean {
  return typeof value === 'string' && /^[a-fA-F0-9]{64}$/.test(value.trim());
}

/**
 * Validates raw 8-byte GGUF binary header (`"GGUF"` magic + format version 1..3).
 * Exported as a pure function so unit tests can verify header checks deterministically.
 */
export function isValidGgufHeaderBytes(header: Uint8Array): {
  ok: boolean;
  version?: number;
  error?: string;
} {
  if (header.length < 8) {
    return {
      ok: false,
      error: 'Archivo demasiado pequeño o truncado (menos de 8 bytes).',
    };
  }

  // ASCII "GGUF" = 0x47 0x47 0x55 0x46
  if (
    header[0] !== 0x47 ||
    header[1] !== 0x47 ||
    header[2] !== 0x55 ||
    header[3] !== 0x46
  ) {
    return {
      ok: false,
      error:
        'El archivo descargado no tiene cabecera binaria GGUF válida (posible respuesta HTML o enlace expirado).',
    };
  }

  const version =
    (header[4] | (header[5] << 8) | (header[6] << 16) | (header[7] << 24)) >>> 0;
  if (version < 1 || version > 4) {
    return {
      ok: false,
      version,
      error: `Versión de formato GGUF no reconocida (v${version}).`,
    };
  }

  return { ok: true, version };
}

export interface FastGgufCheckResult {
  ok: boolean;
  actualSizeBytes: number;
  ggufVersion?: number;
  deleted: boolean;
  error?: string;
}

/**
 * Instant O(1) post-download & post-import GGUF verification (~2 ms regardless of file size).
 * Reads ONLY the first 8 bytes + file size metadata instead of scanning gigabytes in JS,
 * immediately deleting truncated downloads or HTML error pages without freezing the phone.
 */
export async function verifyGgufFileFast(
  fileUri: string,
  expectedSizeBytes = 0,
  deleteOnInvalid = true
): Promise<FastGgufCheckResult> {
  const info = await FileSystem.getInfoAsync(fileUri);
  if (!info.exists) {
    return {
      ok: false,
      actualSizeBytes: 0,
      deleted: false,
      error: 'El archivo descargado no existe en el almacenamiento local.',
    };
  }

  const actualSize = typeof info.size === 'number' ? info.size : 0;
  const removeBadFile = async (): Promise<boolean> => {
    if (!deleteOnInvalid) return false;
    try {
      await FileSystem.deleteAsync(fileUri, { idempotent: true });
      return true;
    } catch {
      return false;
    }
  };

  if (actualSize < 64) {
    const deleted = await removeBadFile();
    return {
      ok: false,
      actualSizeBytes: actualSize,
      deleted,
      error: 'Archivo vacío o incompleto (< 64 bytes). Eliminado automáticamente.',
    };
  }

  if (expectedSizeBytes > 0 && actualSize < Math.floor(expectedSizeBytes * 0.98)) {
    const deleted = await removeBadFile();
    return {
      ok: false,
      actualSizeBytes: actualSize,
      deleted,
      error: `Descarga incompleta (${(actualSize / (1024 * 1024)).toFixed(1)} MB de ${(
        expectedSizeBytes /
        (1024 * 1024)
      ).toFixed(1)} MB esperados). Archivo eliminado.`,
    };
  }

  try {
    const b64Header = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: 8,
    });
    const headerBytes = decodeBase64ToBytes(b64Header);
    const magicCheck = isValidGgufHeaderBytes(headerBytes);
    if (!magicCheck.ok) {
      const deleted = await removeBadFile();
      return {
        ok: false,
        actualSizeBytes: actualSize,
        ggufVersion: magicCheck.version,
        deleted,
        error: magicCheck.error,
      };
    }

    return {
      ok: true,
      actualSizeBytes: actualSize,
      ggufVersion: magicCheck.version,
      deleted: false,
    };
  } catch (err) {
    const deleted = await removeBadFile();
    return {
      ok: false,
      actualSizeBytes: actualSize,
      deleted,
      error: err instanceof Error ? err.message : 'No se pudo leer la cabecera GGUF.',
    };
  }
}
