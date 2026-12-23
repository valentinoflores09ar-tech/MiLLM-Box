export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string;
  imageUri?: string; // Only if model supports mmproj or multimodal API
}

export interface GenerationParams {
  n_ctx: number;          // Default: 2048 (4096 on devices >= 8GB RAM)
  n_threads: number;      // Default: Math.max(2, Math.floor(cpuCores / 2))
  temperature: number;    // Default: 0.7
  top_p: number;          // Default: 0.9
  min_p: number;          // Default: 0.05
  repeat_penalty: number; // Default: 1.1
  max_tokens: number;     // Default: 1024
  cache_type_k: 'f16' | 'q8_0' | 'q4_0';
  cache_type_v: 'f16' | 'q8_0' | 'q4_0';
}

export interface GenerationStats {
  tokensPerSecond: number;
  ttftMs: number;
  totalTokens: number;
  ramUsedMb: number;
}

export interface InferenceEngine {
  readonly kind: 'local' | 'remote';
  load(modelId: string, params: GenerationParams): Promise<void>;
  unload(): Promise<void>;
  streamChat(
    messages: ChatMessageInput[],
    params: Partial<GenerationParams>,
    onToken: (token: string) => void,
    signal?: AbortSignal
  ): Promise<GenerationStats>;
}

export type RemoteProviderId = 'openai' | 'gemini' | 'deepseek' | 'millm-lan' | 'custom';

export interface RemoteProviderConfig {
  id: RemoteProviderId;
  label: string;
  baseUrl: string;
  modelName: string;
  requiresApiKey: boolean;
  supportsVision: boolean;
}
