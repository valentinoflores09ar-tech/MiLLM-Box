import * as FileSystem from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { getCurrentRamUsedMb } from '../utils/hardware';
import type {
  ChatMessageInput,
  GenerationParams,
  GenerationStats,
  InferenceEngine,
  RemoteProviderConfig,
  RemoteProviderId,
} from './types';

export const DEFAULT_REMOTE_PROVIDERS: Record<RemoteProviderId, RemoteProviderConfig> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    modelName: 'gpt-4o-mini',
    requiresApiKey: true,
    supportsVision: true,
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modelName: 'gemini-2.5-flash',
    requiresApiKey: true,
    supportsVision: true,
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    modelName: 'deepseek-chat',
    requiresApiKey: true,
    supportsVision: false,
  },
  'millm-lan': {
    id: 'millm-lan',
    label: 'MiLLM Studio LAN (millm.exe)',
    baseUrl: 'http://192.168.1.100:7860/v1',
    modelName: 'millm-es-150m',
    // millm.exe serve --allow-lan strictly enforces bearer auth (`millm.exe keygen`)
    requiresApiKey: true,
    supportsVision: false,
  },
  custom: {
    id: 'custom',
    label: 'Endpoint OpenAI Compatible',
    baseUrl: 'https://api.openai.com/v1',
    modelName: 'gpt-4o-mini',
    requiresApiKey: true,
    supportsVision: false,
  },
};

function keyStorageName(providerId: RemoteProviderId): string {
  return `millmbox_api_key_${providerId.replace(/[^a-z0-9_]/gi, '_')}`;
}

const HF_TOKEN_STORAGE_KEY = 'millmbox_hf_token';

export async function saveProviderApiKey(
  providerId: RemoteProviderId,
  apiKey: string
): Promise<void> {
  const cleaned = apiKey.trim();
  if (!cleaned) {
    await deleteProviderApiKey(providerId);
    return;
  }
  await SecureStore.setItemAsync(keyStorageName(providerId), cleaned);
}

export async function getProviderApiKey(providerId: RemoteProviderId): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(keyStorageName(providerId));
  } catch {
    return null;
  }
}

export async function deleteProviderApiKey(providerId: RemoteProviderId): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(keyStorageName(providerId));
  } catch {
    // Ignore missing entry
  }
}

export async function saveHfToken(token: string): Promise<void> {
  const cleaned = token.trim();
  if (!cleaned) {
    await SecureStore.deleteItemAsync(HF_TOKEN_STORAGE_KEY).catch(() => undefined);
    return;
  }
  await SecureStore.setItemAsync(HF_TOKEN_STORAGE_KEY, cleaned);
}

export async function getHfToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(HF_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function buildCompletionsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  if (clean.endsWith('/v1') || clean.endsWith('/openai')) {
    return `${clean}/chat/completions`;
  }
  return `${clean}/v1/chat/completions`;
}

async function encodeImageAsDataUrl(imageUri: string): Promise<string> {
  const b64 = await FileSystem.readAsStringAsync(imageUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  const lower = imageUri.toLowerCase();
  const mime = lower.endsWith('.png')
    ? 'image/png'
    : lower.endsWith('.webp')
      ? 'image/webp'
      : 'image/jpeg';
  return `data:${mime};base64,${b64}`;
}

interface SseDeltaPayload {
  choices?: Array<{
    delta?: { content?: string; reasoning_content?: string };
    message?: { content?: string };
  }>;
  usage?: { completion_tokens?: number };
}

interface StreamReaderLike {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
}

interface Utf8StreamDecoder {
  decode: (bytes: Uint8Array) => string;
  flush: () => string;
}

function createUtf8StreamDecoder(): Utf8StreamDecoder {
  const TD = (
    globalThis as unknown as {
      TextDecoder?: new (label?: string) => {
        decode: (input?: Uint8Array, options?: { stream?: boolean }) => string;
      };
    }
  ).TextDecoder;
  if (TD) {
    const decoder = new TD('utf-8');
    return {
      decode: (bytes: Uint8Array) => decoder.decode(bytes, { stream: true }),
      flush: () => decoder.decode(),
    };
  }
  // Stateful pure JS UTF-8 fallback preserving incomplete trailing multibyte sequences
  let pending: number[] = [];
  const consume = (bytes: Uint8Array, isFinal: boolean): string => {
    const merged = pending.length > 0 ? new Uint8Array(pending.length + bytes.length) : bytes;
    if (pending.length > 0) {
      merged.set(pending, 0);
      merged.set(bytes, pending.length);
      pending = [];
    }
    let out = '';
    let i = 0;
    while (i < merged.length) {
      const b0 = merged[i];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
        i += 1;
      } else if ((b0 & 0xe0) === 0xc0) {
        if (i + 1 >= merged.length) {
          if (!isFinal) {
            pending = Array.from(merged.slice(i));
            break;
          }
          out += '\ufffd';
          break;
        }
        const b1 = merged[i + 1];
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        i += 2;
      } else if ((b0 & 0xf0) === 0xe0) {
        if (i + 2 >= merged.length) {
          if (!isFinal) {
            pending = Array.from(merged.slice(i));
            break;
          }
          out += '\ufffd';
          break;
        }
        const b1 = merged[i + 1];
        const b2 = merged[i + 2];
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
        i += 3;
      } else if ((b0 & 0xf8) === 0xf0) {
        if (i + 3 >= merged.length) {
          if (!isFinal) {
            pending = Array.from(merged.slice(i));
            break;
          }
          out += '\ufffd';
          break;
        }
        const b1 = merged[i + 1];
        const b2 = merged[i + 2];
        const b3 = merged[i + 3];
        const cp =
          (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) -
          0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        i += 4;
      } else {
        out += '\ufffd';
        i += 1;
      }
    }
    return out;
  };
  return {
    decode: (bytes: Uint8Array) => consume(bytes, false),
    flush: () => (pending.length > 0 ? consume(new Uint8Array(0), true) : ''),
  };
}

/**
 * OpenAI-compatible remote engine supporting OpenAI, Gemini, DeepSeek, Custom endpoints,
 * and local LAN `millm.exe serve --allow-lan`. API keys live strictly in expo-secure-store.
 */
export class RemoteApiEngine implements InferenceEngine {
  public readonly kind = 'remote' as const;

  private activeConfig: RemoteProviderConfig = DEFAULT_REMOTE_PROVIDERS.openai;
  private activeModelOverride: string | null = null;

  public configure(config: RemoteProviderConfig): void {
    this.activeConfig = { ...config };
  }

  public getConfig(): RemoteProviderConfig {
    return this.activeConfig;
  }

  public async load(modelId: string, _params: GenerationParams): Promise<void> {
    if (modelId.startsWith('remote:')) {
      const [, providerKey, ...modelParts] = modelId.split(':');
      const providerId = providerKey as RemoteProviderId;
      if (providerId in DEFAULT_REMOTE_PROVIDERS) {
        const modelOverride = modelParts.join(':');
        if (this.activeConfig.id !== providerId) {
          this.activeConfig = { ...DEFAULT_REMOTE_PROVIDERS[providerId] };
        }
        this.activeModelOverride = modelOverride || this.activeConfig.modelName;
        return;
      }
    }
    this.activeModelOverride = modelId || this.activeConfig.modelName;
  }

  public async unload(): Promise<void> {
    this.activeModelOverride = null;
  }

  public async streamChat(
    messages: ChatMessageInput[],
    params: Partial<GenerationParams>,
    onToken: (token: string) => void,
    signal?: AbortSignal
  ): Promise<GenerationStats> {
    const config = this.activeConfig;
    const apiKey = await getProviderApiKey(config.id);

    if (config.requiresApiKey && !apiKey) {
      const hint =
        config.id === 'millm-lan'
          ? 'Falta la clave de millm.exe LAN. Ejecuta "millm.exe keygen" en tu PC y guarda la clave millm_sk_... en Lab.'
          : `Falta la API Key de ${config.label}. Configúrala de forma segura en la pestaña Lab.`;
      throw new Error(hint);
    }

    const endpoint = buildCompletionsEndpoint(config.baseUrl);
    const modelName = this.activeModelOverride || config.modelName;

    const payloadMessages = await Promise.all(
      messages.map(async (m) => {
        if (m.imageUri && config.supportsVision) {
          const dataUrl = await encodeImageAsDataUrl(m.imageUri);
          return {
            role: m.role,
            content: [
              { type: 'text', text: m.content },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          };
        }
        return { role: m.role, content: m.content };
      })
    );

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream, application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const startTime = Date.now();
    let firstTokenTime: number | null = null;
    let approxTokens = 0;

    const payloadObj: Record<string, unknown> = {
      model: modelName,
      messages: payloadMessages,
      temperature: params.temperature ?? 0.7,
      top_p: params.top_p ?? 0.9,
      max_tokens: params.max_tokens ?? 1024,
      stream: true,
    };
    // millm.exe server natively supports `repeat_penalty` in ChatCompletionRequest
    if (config.id === 'millm-lan') {
      payloadObj.repeat_penalty = params.repeat_penalty ?? 1.15;
    }

    const connectController = new AbortController();
    const onCallerAbort = () => connectController.abort();
    signal?.addEventListener('abort', onCallerAbort, { once: true });
    const connectTimer = setTimeout(() => {
      if (firstTokenTime === null) {
        connectController.abort();
      }
    }, 45000);

    try {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payloadObj),
          signal: connectController.signal,
        });
      } catch (fetchErr) {
        if (!signal?.aborted && connectController.signal.aborted) {
          throw new Error(
            `Tiempo de espera agotado (45 s) conectando con ${config.label} (${endpoint}). Verifica la IP o conexión.`
          );
        }
        throw fetchErr;
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        if (response.status === 401 && config.id === 'millm-lan') {
          throw new Error(
            'HTTP 401 en millm.exe LAN: genera una clave con "millm.exe keygen" en tu PC y pégala en Lab.'
          );
        }
        throw new Error(
          `Error HTTP ${response.status} de ${config.label}: ${errText.slice(0, 220) || response.statusText}`
        );
      }

      clearTimeout(connectTimer);

      const contentType = response.headers.get('content-type') ?? '';
      const responseBody = (
        response as unknown as { body?: { getReader?: () => StreamReaderLike } }
      ).body;
      const reader = responseBody?.getReader?.();

      if (reader && contentType.includes('text/event-stream')) {
        const utf8Decoder = createUtf8StreamDecoder();
        let buffer = '';
        let insideThink = false;

        const processSseLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) return;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') return;

          try {
            const parsed = JSON.parse(dataStr) as SseDeltaPayload;
            const delta = parsed.choices?.[0]?.delta;
            if (!delta) return;

            if (delta.reasoning_content) {
              if (!insideThink) {
                insideThink = true;
                onToken('<think>');
              }
              if (firstTokenTime === null) firstTokenTime = Date.now();
              approxTokens += 1;
              onToken(delta.reasoning_content);
            }

            if (delta.content) {
              if (insideThink) {
                insideThink = false;
                onToken('</think>\n');
              }
              if (firstTokenTime === null) firstTokenTime = Date.now();
              approxTokens += 1;
              onToken(delta.content);
            }
          } catch {
            // Skip malformed SSE keepalive frames
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            buffer += utf8Decoder.decode(value);
          }

          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            processSseLine(rawLine);
          }
        }

        buffer += utf8Decoder.flush();
        if (buffer.trim()) {
          processSseLine(buffer);
        }

        if (insideThink) {
          onToken('</think>\n');
        }
      } else {
        // Fallback for RN Android builds where fetch response.body does not expose ReadableStream
        const rawText = await response.text();
        if (rawText.includes('data:')) {
          let insideThink = false;
          for (const rawLine of rawText.split('\n')) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === '[DONE]') continue;
            try {
              const parsed = JSON.parse(dataStr) as SseDeltaPayload;
              const delta = parsed.choices?.[0]?.delta;
              if (!delta) continue;
              if (delta.reasoning_content) {
                if (!insideThink) {
                  insideThink = true;
                  onToken('<think>');
                }
                if (firstTokenTime === null) firstTokenTime = Date.now();
                approxTokens += 1;
                onToken(delta.reasoning_content);
              }
              if (delta.content) {
                if (insideThink) {
                  insideThink = false;
                  onToken('</think>\n');
                }
                if (firstTokenTime === null) firstTokenTime = Date.now();
                approxTokens += 1;
                onToken(delta.content);
              }
            } catch {
              // Ignore partial lines
            }
          }
          if (insideThink) {
            onToken('</think>\n');
          }
        } else {
          const json = JSON.parse(rawText) as SseDeltaPayload;
          const fullText = json.choices?.[0]?.message?.content ?? '';
          if (fullText) {
            firstTokenTime = Date.now();
            approxTokens =
              json.usage?.completion_tokens ?? Math.max(1, Math.ceil(fullText.length / 4));
            onToken(fullText);
          }
        }
      }

      const endTime = Date.now();
      const ttftMs = Math.max(1, (firstTokenTime ?? endTime) - startTime);
      const elapsedSec = Math.max(0.001, (endTime - (firstTokenTime ?? startTime)) / 1000);
      const tokensPerSecond = Number((approxTokens / elapsedSec).toFixed(2));
      const ramUsedMb = await getCurrentRamUsedMb();

      return {
        tokensPerSecond: Number.isFinite(tokensPerSecond) ? tokensPerSecond : 0,
        ttftMs,
        totalTokens: approxTokens,
        ramUsedMb,
      };
    } finally {
      clearTimeout(connectTimer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }
}

export const remoteApiEngine = new RemoteApiEngine();
