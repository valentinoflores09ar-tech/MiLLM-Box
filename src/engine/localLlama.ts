import { initLlama, type LlamaContext } from 'llama.rn';
import { getModelById, insertBenchmark, type ModelRow } from '../services/database';
import {
  formatChatPrompt,
  getStopTokens,
  normalizeChatTemplate,
  type ChatTemplateName,
} from '../utils/chatTemplates';
import { getCurrentRamUsedMb } from '../utils/hardware';
import type {
  ChatMessageInput,
  GenerationParams,
  GenerationStats,
  InferenceEngine,
} from './types';

function ensureFileUri(path: string): string {
  const trimmed = path.trim();
  if (trimmed.startsWith('file://') || trimmed.startsWith('content://')) {
    return trimmed;
  }
  return `file://${trimmed}`;
}

export const BENCHMARK_PROMPT =
  'Explica de forma técnica y concisa cómo funciona la cuantización GGUF (Q4_K_M y Q8_0) en dispositivos móviles ARM64, cubriendo uso de memoria mmap, KV cache cuantizado y rendimiento de tokens por segundo.';

/**
 * Local GGUF inference engine powered natively by llama.rn (llama.cpp).
 *
 * Strictly enforces SPEC §4 rules:
 * 1. Always `use_mmap: true` and `use_mlock: false` on Android.
 * 2. Always calls `unload()` before loading a new model (never 2 models in RAM).
 * 3. Automatically initializes `mmproj` multimodal projector when present and releases it cleanly.
 * 4. Immediate cancellation via `stopCompletion()` hooked to AbortSignal & stop().
 * 5. Serialized load/unload mutex + native GGUF Jinja template (`auto`) with fallback.
 */
export class LocalLlamaEngine implements InferenceEngine {
  public readonly kind = 'local' as const;

  private context: LlamaContext | null = null;
  private activeModel: ModelRow | null = null;
  private activeParams: GenerationParams | null = null;
  private multimodalReady = false;
  private isGenerating = false;
  private lifecycleLock: Promise<void> = Promise.resolve();

  private enqueueLifecycle<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lifecycleLock.then(fn, fn);
    this.lifecycleLock = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  public getLoadedModelId(): string | null {
    return this.activeModel?.id ?? null;
  }

  public getLoadedModel(): ModelRow | null {
    return this.activeModel;
  }

  public getActiveParams(): GenerationParams | null {
    return this.activeParams;
  }

  public isMultimodalReady(): boolean {
    return this.multimodalReady;
  }

  public isBusy(): boolean {
    return this.isGenerating;
  }

  public updateActiveChatTemplate(chatTemplate: string): void {
    if (this.activeModel) {
      this.activeModel = {
        ...this.activeModel,
        chat_template: chatTemplate,
      };
    }
  }

  public async load(modelId: string, params: GenerationParams): Promise<void> {
    return this.enqueueLifecycle(async () => {
      const model = await getModelById(modelId);
      if (!model) {
        throw new Error(`Modelo "${modelId}" no encontrado en la base de datos local.`);
      }
      if (!model.file_path) {
        throw new Error(`El modelo "${model.name}" no tiene un archivo .gguf local asociado.`);
      }

      // SPEC §4 Rule 2: Mandatory unload before mounting any new local model
      await this.unloadInternal();

      const hasMmproj = Boolean(model.mmproj_path && model.mmproj_path.trim().length > 0);
      const modelUri = ensureFileUri(model.file_path);

      const ctx = await initLlama({
        model: modelUri,
        n_ctx: params.n_ctx,
        n_threads: params.n_threads,
        n_batch: params.n_ctx >= 4096 ? 512 : 256,
        n_gpu_layers: 0, // Safe universal CPU/NEON/dotprod default across Android 10-16 SoCs
        use_mmap: true,  // SPEC §4 Rule 1: mandatory mmap
        use_mlock: false, // SPEC §4 Rule 1: never lock physical RAM on Android
        cache_type_k: params.cache_type_k,
        cache_type_v: params.cache_type_v,
        ctx_shift: hasMmproj ? false : true,
      });

      this.context = ctx;
      this.activeModel = model;
      this.activeParams = { ...params };
      this.multimodalReady = false;

      // SPEC §4 Rule 3: Auto-initialize mmproj vision projector when available
      if (hasMmproj && model.mmproj_path) {
        try {
          const mmprojUri = ensureFileUri(model.mmproj_path);
          const initialized = await ctx.initMultimodal({
            path: mmprojUri,
            use_gpu: false,
          });
          this.multimodalReady = Boolean(initialized && (await ctx.isMultimodalEnabled()));
        } catch (err) {
          // Keep text inference usable even if projector fails to attach
          this.multimodalReady = false;
          console.warn('[MiLLM-Box] No se pudo inicializar mmproj:', err);
        }
      }
    });
  }

  private async unloadInternal(): Promise<void> {
    if (this.context) {
      const ctx = this.context;
      const hadMultimodal = this.multimodalReady;
      try {
        if (this.isGenerating) {
          await ctx.stopCompletion().catch(() => undefined);
        }
        if (hadMultimodal) {
          const maybeMm = ctx as unknown as {
            releaseMultimodal?: () => Promise<void>;
          };
          if (typeof maybeMm.releaseMultimodal === 'function') {
            await maybeMm.releaseMultimodal().catch(() => undefined);
          }
        }
        await ctx.release();
      } catch (err) {
        console.warn('[MiLLM-Box] Error liberando contexto llama.rn:', err);
      }
    }
    this.context = null;
    this.activeModel = null;
    this.activeParams = null;
    this.multimodalReady = false;
    this.isGenerating = false;
  }

  public async unload(): Promise<void> {
    return this.enqueueLifecycle(async () => {
      await this.unloadInternal();
    });
  }

  public async stop(): Promise<void> {
    if (this.context && this.isGenerating) {
      await this.context.stopCompletion().catch(() => undefined);
    }
  }

  public async streamChat(
    messages: ChatMessageInput[],
    params: Partial<GenerationParams>,
    onToken: (token: string) => void,
    signal?: AbortSignal
  ): Promise<GenerationStats> {
    if (!this.context || !this.activeModel || !this.activeParams) {
      throw new Error('No hay ningún modelo local cargado en RAM. Carga un GGUF desde Modelos.');
    }

    if (this.isGenerating) {
      await this.stop();
      // Brief yield to allow active JSI completion callback to unwind cleanly
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (this.isGenerating) {
        throw new Error('El motor local sigue cerrando la generación previa. Intenta de nuevo.');
      }
    }

    if (signal?.aborted) {
      throw new Error('Generación cancelada antes de iniciar.');
    }

    const ctx = this.context;
    const modelSnapshot = this.activeModel;
    const merged: GenerationParams = {
      ...this.activeParams,
      ...params,
    };

    const template: ChatTemplateName = normalizeChatTemplate(modelSnapshot.chat_template);
    const stopWords = getStopTokens(template);
    const hasImages = messages.some((m) => Boolean(m.imageUri));
    const useNativeMessages =
      (hasImages && this.multimodalReady) || (!hasImages && template === 'auto');

    const startTime = Date.now();
    let firstTokenTime: number | null = null;
    let streamedTokens = 0;

    const onAbort = () => {
      ctx.stopCompletion().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const handleToken = (partial: { token?: string }) => {
      if (partial.token) {
        if (firstTokenTime === null) {
          firstTokenTime = Date.now();
        }
        streamedTokens += 1;
        onToken(partial.token);
      }
    };

    const commonSampling = {
      n_predict: merged.max_tokens,
      temperature: merged.temperature,
      top_p: merged.top_p,
      min_p: merged.min_p,
      penalty_repeat: merged.repeat_penalty,
      stop: stopWords,
    };

    this.isGenerating = true;
    try {
      let result: Awaited<ReturnType<LlamaContext['completion']>>;

      if (useNativeMessages) {
        const formattedMessages = messages.map((m) => {
          if (m.imageUri && this.multimodalReady) {
            return {
              role: m.role,
              content: [
                { type: 'text' as const, text: m.content },
                {
                  type: 'image_url' as const,
                  image_url: { url: ensureFileUri(m.imageUri) },
                },
              ],
            };
          }
          return { role: m.role, content: m.content };
        });

        try {
          result = await ctx.completion(
            {
              messages: formattedMessages,
              ...commonSampling,
            },
            handleToken
          );
        } catch (nativeErr) {
          // Fallback to manual prompt formatting if a text-only GGUF lacks embedded chat_template
          if (!hasImages && streamedTokens === 0 && !signal?.aborted) {
            result = await ctx.completion(
              {
                prompt: formatChatPrompt(messages, 'auto', modelSnapshot.name),
                ...commonSampling,
              },
              handleToken
            );
          } else {
            throw nativeErr;
          }
        }
      } else {
        result = await ctx.completion(
          {
            prompt: formatChatPrompt(messages, template, modelSnapshot.name),
            ...commonSampling,
          },
          handleToken
        );
      }

      if (signal?.aborted) {
        const abortErr = new Error('Generación detenida por el usuario.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const endTime = Date.now();
      const timings = result.timings;
      const ttftMs =
        firstTokenTime !== null
          ? Math.max(1, firstTokenTime - startTime)
          : Math.round(timings?.prompt_ms ?? Math.max(1, endTime - startTime));

      const totalTokens = timings?.predicted_n ?? result.tokens_predicted ?? streamedTokens;
      const generationSec = Math.max(
        0.001,
        ((timings?.predicted_ms ?? Math.max(1, endTime - (firstTokenTime ?? startTime))) / 1000)
      );
      const tokensPerSecond = Number(
        (timings?.predicted_per_second ?? totalTokens / generationSec).toFixed(2)
      );
      const ramUsedMb = await getCurrentRamUsedMb();

      return {
        tokensPerSecond: Number.isFinite(tokensPerSecond) ? tokensPerSecond : 0,
        ttftMs,
        totalTokens,
        ramUsedMb,
      };
    } finally {
      this.isGenerating = false;
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * SPEC §9.5: Standard 128-token benchmark saved to SQLite `benchmarks` table.
   */
  public async runStandardBenchmark(
    onToken?: (token: string) => void,
    signal?: AbortSignal
  ): Promise<GenerationStats> {
    if (!this.activeModel || !this.activeParams) {
      throw new Error('Carga un modelo local antes de ejecutar el benchmark de 128 tokens.');
    }

    const modelId = this.activeModel.id;
    const nCtx = this.activeParams.n_ctx;

    const stats = await this.streamChat(
      [
        {
          role: 'system',
          content: 'Responde en español con precisión técnica.',
        },
        {
          role: 'user',
          content: BENCHMARK_PROMPT,
        },
      ],
      {
        max_tokens: 128,
        temperature: 0.2,
      },
      (tok) => onToken?.(tok),
      signal
    );

    await insertBenchmark({
      id: `bench-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      model_id: modelId,
      tok_per_sec: stats.tokensPerSecond,
      ttft_ms: stats.ttftMs,
      ram_used_mb: stats.ramUsedMb,
      n_ctx: nCtx,
      created_at: Date.now(),
    });

    return stats;
  }
}

export const localLlamaEngine = new LocalLlamaEngine();
