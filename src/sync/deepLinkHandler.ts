import { DEEP_LINK_SCHEME } from '../constants/theme';
import { normalizeChatTemplate } from '../utils/chatTemplates';
import { isValidSha256Hex } from './integrity';
import type { ColabImportPayload, DeepLinkOutcome } from './types';

function decodeQueryComponent(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

function parseManualQuery(queryString: string): Map<string, string> {
  const map = new Map<string, string>();
  const clean = queryString.startsWith('?') ? queryString.slice(1) : queryString;
  if (!clean) return map;

  for (const pair of clean.split('&')) {
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) {
      map.set(decodeQueryComponent(pair), '');
    } else {
      const key = decodeQueryComponent(pair.slice(0, eqIdx));
      const val = decodeQueryComponent(pair.slice(eqIdx + 1));
      map.set(key, val);
    }
  }
  return map;
}

/**
 * Validates that a download URL strictly uses HTTPS (`https://`) per SPEC §7 Security Rule 1.
 * Rejects http://, file://, javascript:, data:, and malformed URLs without relying on
 * incomplete React Native URLSearchParams polyfills.
 */
export function validateHttpsDownloadUrl(
  rawUrl: string
): { ok: true; url: string; domain: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'La URL de descarga está vacía.' };
  }

  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (!schemeMatch) {
    return { ok: false, error: 'La URL de descarga no tiene un esquema válido (se requiere https://).' };
  }

  const protocol = `${schemeMatch[1].toLowerCase()}:`;
  if (protocol !== 'https:') {
    return {
      ok: false,
      error: `Solo se permiten descargas seguras por HTTPS (se rechazó "${protocol}").`,
    };
  }

  const afterScheme = trimmed.slice(schemeMatch[0].length);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  const hostPort = authority.includes('@') ? authority.split('@').pop() ?? '' : authority;
  const domain = hostPort.split(':')[0].trim().toLowerCase();

  if (!domain || !domain.includes('.') && domain !== 'localhost') {
    return { ok: false, error: 'La URL HTTPS no contiene un dominio válido.' };
  }

  return {
    ok: true,
    url: trimmed,
    domain,
  };
}

function parseQueryParams(rawUrl: string): { host: string; params: Map<string, string> } | null {
  const trimmed = rawUrl.trim();
  const prefix = `${DEEP_LINK_SCHEME}://`;
  if (!trimmed.toLowerCase().startsWith(prefix)) {
    return null;
  }

  const remainder = trimmed.slice(prefix.length);
  const qIdx = remainder.indexOf('?');
  const pathPart = qIdx === -1 ? remainder : remainder.slice(0, qIdx);
  const queryPart = qIdx === -1 ? '' : remainder.slice(qIdx + 1).split('#')[0];
  const host = pathPart.replace(/^\/+|\/+$/g, '').split('/')[0].toLowerCase();
  if (!host) return null;

  return {
    host,
    params: parseManualQuery(queryPart),
  };
}

function sanitizeDisplayName(input: string, fallbackUrl: string): string {
  const cleaned = input.replace(/[\r\n\t<>]/g, '').trim();
  if (cleaned.length > 0) return cleaned.slice(0, 120);
  const withoutQuery = fallbackUrl.split(/[?#]/)[0];
  const segment = withoutQuery.split('/').filter(Boolean).pop() ?? 'modelo.gguf';
  return decodeQueryComponent(segment).slice(0, 120);
}

/**
 * Parses MiLLM-Box deep links:
 * 1) millmbox://import?name={name}&quant={quant}&url={https_url}&size={bytes}&sha256={hash}&template={chat_template}&source=colab-live
 * 2) millmbox://catalog?modelId={id}&quant={quant}
 *
 * Also supports pasting a direct https://*.gguf URL into the Colab Import modal.
 */
export function parseMillmDeepLink(rawInput: string): DeepLinkOutcome {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enlace o código QR vacío.' };
  }

  // Convenience: allow direct HTTPS GGUF URL inside manual import field
  if (trimmed.startsWith('https://')) {
    const checked = validateHttpsDownloadUrl(trimmed);
    if (!checked.ok) return { ok: false, error: checked.error };
    const name = sanitizeDisplayName('', checked.url);
    const payload: ColabImportPayload = {
      kind: 'import',
      name,
      quant: inferQuantFromText(name),
      url: checked.url,
      domain: checked.domain,
      sizeBytes: 0,
      sha256: '',
      template: normalizeChatTemplate(name),
      source: 'url',
      version: '1.0.0',
    };
    return { ok: true, payload };
  }

  if (trimmed.startsWith('http://')) {
    return {
      ok: false,
      error: 'Solo se permiten descargas HTTPS (se rechazó URL http:// insegura).',
    };
  }

  const parsed = parseQueryParams(trimmed);
  if (!parsed) {
    return {
      ok: false,
      error: `Esquema no soportado. Se esperaba "${DEEP_LINK_SCHEME}://import?..." o "${DEEP_LINK_SCHEME}://catalog?...".`,
    };
  }

  if (parsed.host === 'catalog') {
    const modelId = (parsed.params.get('modelId') ?? '').trim();
    if (!modelId) {
      return { ok: false, error: 'El deep link millmbox://catalog requiere el parámetro modelId.' };
    }
    const quant = (parsed.params.get('quant') ?? '').trim() || undefined;
    return {
      ok: true,
      payload: {
        kind: 'catalog',
        modelId,
        quant,
      },
    };
  }

  if (parsed.host === 'import') {
    const rawDownloadUrl = parsed.params.get('url') ?? '';
    const checkedUrl = validateHttpsDownloadUrl(rawDownloadUrl);
    if (!checkedUrl.ok) {
      return { ok: false, error: checkedUrl.error };
    }

    const rawMmprojUrl = (parsed.params.get('mmproj_url') ?? '').trim();
    let mmprojUrl: string | undefined;
    if (rawMmprojUrl) {
      const checkedMmproj = validateHttpsDownloadUrl(rawMmprojUrl);
      if (!checkedMmproj.ok) {
        return { ok: false, error: `mmproj_url inválida: ${checkedMmproj.error}` };
      }
      mmprojUrl = checkedMmproj.url;
    }

    const rawSha = (parsed.params.get('sha256') ?? '').trim().toLowerCase();
    if (rawSha && !isValidSha256Hex(rawSha)) {
      return {
        ok: false,
        error: 'El parámetro sha256 del QR/enlace no es un hash SHA-256 válido de 64 hex.',
      };
    }

    const rawMmprojSha = (parsed.params.get('mmproj_sha256') ?? '').trim().toLowerCase();
    if (rawMmprojSha && !isValidSha256Hex(rawMmprojSha)) {
      return {
        ok: false,
        error: 'El parámetro mmproj_sha256 no es un hash SHA-256 válido de 64 hex.',
      };
    }

    const sizeParsed = Number.parseInt(parsed.params.get('size') ?? '0', 10);
    const sizeBytes = Number.isFinite(sizeParsed) && sizeParsed > 0 ? sizeParsed : 0;

    const mmprojSizeParsed = Number.parseInt(parsed.params.get('mmproj_size') ?? '0', 10);
    const mmprojSizeBytes =
      Number.isFinite(mmprojSizeParsed) && mmprojSizeParsed > 0 ? mmprojSizeParsed : undefined;

    const name = sanitizeDisplayName(parsed.params.get('name') ?? '', checkedUrl.url);
    const quant = (parsed.params.get('quant') ?? '').trim() || inferQuantFromText(name);
    const template = normalizeChatTemplate(parsed.params.get('template') ?? 'millm');
    const rawSource = (parsed.params.get('source') ?? 'colab-live').trim().toLowerCase();
    const source: ColabImportPayload['source'] =
      rawSource === 'studio-official'
        ? 'studio-official'
        : rawSource === 'url'
          ? 'url'
          : 'colab-live';
    const version = (parsed.params.get('version') ?? '1.0.0').trim() || '1.0.0';

    return {
      ok: true,
      payload: {
        kind: 'import',
        name,
        quant,
        url: checkedUrl.url,
        domain: checkedUrl.domain,
        sizeBytes,
        sha256: rawSha,
        template,
        source,
        version,
        mmprojUrl,
        mmprojSha256: rawMmprojSha || undefined,
        mmprojSizeBytes,
      },
    };
  }

  return {
    ok: false,
    error: `Ruta millmbox://${parsed.host} desconocida. Usa "import" o "catalog".`,
  };
}

export function inferQuantFromText(text: string): string {
  const match = text.match(/(Q[2-8]_[0-9A-Z_]+|IQ[1-4]_[A-Z]+|F16|BF16|Q8_0|Q4_0|Q4_K_M)/i);
  return match ? match[1].toUpperCase() : 'GGUF';
}
