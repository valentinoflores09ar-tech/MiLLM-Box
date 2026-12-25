import type { ChatMessageInput } from '../engine/types';

export type ChatTemplateName = 'auto' | 'millm' | 'chatml' | 'llama3' | 'gemma' | 'qwen';

export interface ChatTemplateOption {
  id: ChatTemplateName;
  label: string;
  hint: string;
}

export const CHAT_TEMPLATE_OPTIONS: ChatTemplateOption[] = [
  { id: 'auto', label: 'Auto (GGUF)', hint: 'Usa la plantilla Jinja embebida del archivo .gguf' },
  { id: 'millm', label: 'MiLLM-ES', hint: 'Formato nativo B2 / MiLLM Studio (<|user|> / <|assistant|> / <|end|>)' },
  { id: 'chatml', label: 'ChatML', hint: '<|im_start|>role ... <|im_end|> (SmolLM, Yi, OpenHermes)' },
  { id: 'qwen', label: 'Qwen', hint: 'Familia Qwen2.5 / DeepSeek-R1-Distill-Qwen' },
  { id: 'llama3', label: 'Llama 3', hint: '<|begin_of_text|><|start_header_id|>...<|eot_id|>' },
  { id: 'gemma', label: 'Gemma', hint: '<start_of_turn>user / model<end_of_turn>' },
];

export function normalizeChatTemplate(template?: string | null): ChatTemplateName {
  const raw = (template ?? '').trim().toLowerCase();
  if (!raw || raw === 'auto' || raw === 'jinja' || raw === 'native') return 'auto';
  if (raw === 'millm' || raw.includes('millm')) return 'millm';
  if (raw === 'llama3' || raw === 'llama-3' || raw.includes('llama3')) return 'llama3';
  if (raw === 'gemma' || raw.includes('gemma')) return 'gemma';
  if (raw === 'qwen' || raw.includes('qwen')) return 'qwen';
  if (raw === 'chatml') return 'chatml';
  return 'auto';
}

/**
 * Resolves a concrete manual template when a GGUF file lacks an embedded Jinja
 * template or when manual prompt assembly is needed as fallback.
 */
export function inferManualFallbackTemplate(
  nameOrFilename: string
): Exclude<ChatTemplateName, 'auto'> {
  const lower = nameOrFilename.toLowerCase();
  if (lower.includes('millm')) return 'millm';
  if (lower.includes('llama-3') || lower.includes('llama3')) return 'llama3';
  if (lower.includes('gemma')) return 'gemma';
  if (lower.includes('qwen') || lower.includes('deepseek-r1-distill-qwen')) return 'qwen';
  return 'chatml';
}

/**
 * Default template assigned on import/download:
 * - Official/custom MiLLM Studio models MUST use 'millm' because `export_gguf.py`
 *   does not embed `tokenizer.chat_template` in GGUF metadata.
 * - External Hugging Face / local GGUF models default to 'auto' so `llama.rn`
 *   applies their exact GGUF-embedded Jinja template (Phi, Mistral, Llama, Qwen, LFM2, etc.).
 */
export function inferChatTemplate(nameOrFilename: string): ChatTemplateName {
  if (nameOrFilename.toLowerCase().includes('millm')) {
    return 'millm';
  }
  return 'auto';
}

export function getStopTokens(template: ChatTemplateName): string[] {
  switch (template) {
    case 'millm':
      return ['<|end|>', '<|eos|>', '<|user|>', '<|system|>', '</s>'];
    case 'llama3':
      return ['<|eot_id|>', '<|end_of_text|>', '<|start_header_id|>'];
    case 'gemma':
      return ['<end_of_turn>', '<eos>', '<start_of_turn>'];
    case 'qwen':
      return ['<|im_end|>', '<|endoftext|>', '<|im_start|>'];
    case 'auto':
      return [
        '<|im_end|>',
        '<|eot_id|>',
        '<end_of_turn>',
        '<|end|>',
        '<|eos|>',
        '<|endoftext|>',
        '</s>',
      ];
    case 'chatml':
    default:
      return ['<|im_end|>', '<|im_start|>', '</s>'];
  }
}

/**
 * Formats chat messages into a raw prompt string for local GGUF inference.
 * Matches MiLLM Studio's exact SFT training & Modelfile format:
 *   <|system|>\n{content}\n
 *   <|user|>\n{content}\n
 *   <|assistant|>\n{content}\n<|end|>\n
 * alongside ChatML, Llama 3, Gemma, and Qwen fallbacks.
 */
export function formatChatPrompt(
  messages: ChatMessageInput[],
  template: ChatTemplateName,
  fallbackHintName = ''
): string {
  const effective: Exclude<ChatTemplateName, 'auto'> =
    template === 'auto' ? inferManualFallbackTemplate(fallbackHintName) : template;

  switch (effective) {
    case 'millm': {
      let out = '';
      for (const msg of messages) {
        const text = msg.content.trim();
        if (!text) continue;
        if (msg.role === 'system') {
          out += `<|system|>\n${text}\n`;
        } else if (msg.role === 'user') {
          out += `<|user|>\n${text}\n`;
        } else {
          out += `<|assistant|>\n${text}\n<|end|>\n`;
        }
      }
      return `${out}<|assistant|>\n`;
    }

    case 'llama3': {
      let out = '<|begin_of_text|>';
      for (const msg of messages) {
        out += `<|start_header_id|>${msg.role}<|end_header_id|>\n\n${msg.content}<|eot_id|>`;
      }
      return `${out}<|start_header_id|>assistant<|end_header_id|>\n\n`;
    }

    case 'gemma': {
      let systemPrefix = '';
      let out = '';
      for (const msg of messages) {
        if (msg.role === 'system') {
          systemPrefix += `${msg.content}\n\n`;
        } else if (msg.role === 'user') {
          const content = systemPrefix ? `${systemPrefix}${msg.content}` : msg.content;
          systemPrefix = '';
          out += `<start_of_turn>user\n${content}<end_of_turn>\n`;
        } else {
          out += `<start_of_turn>model\n${msg.content}<end_of_turn>\n`;
        }
      }
      if (systemPrefix) {
        out += `<start_of_turn>user\n${systemPrefix.trim()}<end_of_turn>\n`;
      }
      return `${out}<start_of_turn>model\n`;
    }

    case 'qwen':
    case 'chatml':
    default: {
      let out = '';
      for (const msg of messages) {
        out += `<|im_start|>${msg.role}\n${msg.content}<|im_end|>\n`;
      }
      return `${out}<|im_start|>assistant\n`;
    }
  }
}
