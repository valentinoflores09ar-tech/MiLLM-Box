import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Pure FIPS 180-4 streaming SHA-256 hasher so multi-GB GGUF files can be verified
 * chunk-by-chunk in constant ~2 MB RAM without risking OOM on 4 GB Android phones.
 */
export class StreamingSha256 {
  private h0 = 0x6a09e667;
  private h1 = 0xbb67ae85;
  private h2 = 0x3c6ef372;
  private h3 = 0xa54ff53a;
  private h4 = 0x510e527f;
  private h5 = 0x9b05688c;
  private h6 = 0x1f83d9ab;
  private h7 = 0x5be0cd19;
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytesLo = 0;
  private totalBytesHi = 0;

  update(chunk: Uint8Array): void {
    const len = chunk.length;
    const prevLo = this.totalBytesLo;
    this.totalBytesLo = (this.totalBytesLo + len) >>> 0;
    if (this.totalBytesLo < prevLo) {
      this.totalBytesHi = (this.totalBytesHi + 1) >>> 0;
    }

    let offset = 0;
    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, len);
      this.block.set(chunk.subarray(0, take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        this.compress(this.block, 0);
        this.blockLen = 0;
      }
    }

    while (offset + 64 <= len) {
      this.compress(chunk, offset);
      offset += 64;
    }

    if (offset < len) {
      this.block.set(chunk.subarray(offset), 0);
      this.blockLen = len - offset;
    }
  }

  digestHex(): string {
    const bitLenHi = ((this.totalBytesHi << 3) | (this.totalBytesLo >>> 29)) >>> 0;
    const bitLenLo = (this.totalBytesLo << 3) >>> 0;

    this.block[this.blockLen++] = 0x80;
    if (this.blockLen > 56) {
      this.block.fill(0, this.blockLen, 64);
      this.compress(this.block, 0);
      this.blockLen = 0;
    }
    this.block.fill(0, this.blockLen, 56);

    const view = new DataView(this.block.buffer, this.block.byteOffset, 64);
    view.setUint32(56, bitLenHi, false);
    view.setUint32(60, bitLenLo, false);
    this.compress(this.block, 0);

    const words = [this.h0, this.h1, this.h2, this.h3, this.h4, this.h5, this.h6, this.h7];
    return words.map((word) => (word >>> 0).toString(16).padStart(8, '0')).join('');
  }

  private compress(buf: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = w[i - 2];
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    let f = this.h5;
    let g = this.h6;
    let h = this.h7;

    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  }
}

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
  const outLen = (len * 3) / 4 - padding;
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LOOKUP[cleaned.charCodeAt(i)] ?? 0;
    const c1 = B64_LOOKUP[cleaned.charCodeAt(i + 1)] ?? 0;
    const c2 = B64_LOOKUP[cleaned.charCodeAt(i + 2)] ?? 0;
    const c3 = B64_LOOKUP[cleaned.charCodeAt(i + 3)] ?? 0;

    out[outIdx++] = (c0 << 2) | (c1 >> 4);
    if (outIdx < outLen) out[outIdx++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (outIdx < outLen) out[outIdx++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

export async function sha256String(input: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input);
}

export interface FileVerificationResult {
  ok: boolean;
  actualSha256: string;
  expectedSha256: string;
  deleted: boolean;
  error?: string;
}

const HASH_CHUNK_BYTES = 1024 * 1024; // 1 MB per slice -> constant low RAM on 4 GB devices

export async function computeFileSha256(
  fileUri: string,
  onProgress?: (fraction: number) => void
): Promise<string> {
  const info = await FileSystem.getInfoAsync(fileUri);
  if (!info.exists) {
    throw new Error('El archivo descargado no existe en el almacenamiento local.');
  }

  const totalSize = info.size ?? 0;
  if (totalSize === 0) {
    const emptyHasher = new StreamingSha256();
    onProgress?.(1);
    return emptyHasher.digestHex();
  }

  const hasher = new StreamingSha256();
  let position = 0;

  while (position < totalSize) {
    const length = Math.min(HASH_CHUNK_BYTES, totalSize - position);
    const b64 = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
      position,
      length,
    });
    const bytes = decodeBase64ToBytes(b64);
    hasher.update(bytes);
    position += length;
    onProgress?.(Math.min(1, position / totalSize));
  }

  return hasher.digestHex();
}

export function isValidSha256Hex(value?: string | null): boolean {
  return typeof value === 'string' && /^[a-fA-F0-9]{64}$/.test(value.trim());
}

/**
 * SPEC §7 Security Rule 3:
 * Verifies SHA-256 post-download; if mismatch, immediately deletes the corrupt file
 * and reports failure so the UI notifies the user.
 */
export async function verifyFileSha256(
  fileUri: string,
  expectedSha256: string,
  onProgress?: (fraction: number) => void
): Promise<FileVerificationResult> {
  const normalizedExpected = expectedSha256.trim().toLowerCase();
  if (!isValidSha256Hex(normalizedExpected)) {
    return {
      ok: false,
      actualSha256: '',
      expectedSha256: normalizedExpected,
      deleted: false,
      error: 'SHA-256 esperado inválido (debe tener 64 caracteres hexadecimales).',
    };
  }

  const actualSha256 = (await computeFileSha256(fileUri, onProgress)).toLowerCase();
  if (actualSha256 === normalizedExpected) {
    return {
      ok: true,
      actualSha256,
      expectedSha256: normalizedExpected,
      deleted: false,
    };
  }

  // Corrupt or tampered file: delete immediately per SPEC §7
  let deleted = false;
  try {
    await FileSystem.deleteAsync(fileUri, { idempotent: true });
    deleted = true;
  } catch {
    deleted = false;
  }

  return {
    ok: false,
    actualSha256,
    expectedSha256: normalizedExpected,
    deleted,
    error: `Verificación SHA-256 fallida. Archivo corrupto eliminado automáticamente.`,
  };
}
