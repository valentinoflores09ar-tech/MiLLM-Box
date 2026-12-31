import React, { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ImageOff,
  RotateCcw,
  Zap,
} from 'lucide-react-native';
import { COLORS } from '../constants/theme';

export interface MessageBubbleProps {
  role: 'system' | 'user' | 'assistant';
  content: string;
  imageUri?: string | null;
  tokPerSec?: number | null;
  ttftMs?: number | null;
  isStreaming?: boolean;
  onRegenerate?: () => void;
}

interface ParsedBlock {
  kind: 'text' | 'code';
  content: string;
  language?: string;
}

function splitThinkingAndBody(raw: string): { thinkText: string | null; bodyText: string } {
  const openIdx = raw.indexOf('<think>');
  if (openIdx === -1) {
    return { thinkText: null, bodyText: raw };
  }

  const closeIdx = raw.indexOf('</think>', openIdx + 7);
  if (closeIdx === -1) {
    // Still streaming inside <think>
    const before = raw.slice(0, openIdx).trim();
    const thinking = raw.slice(openIdx + 7).trim();
    return { thinkText: thinking, bodyText: before };
  }

  const before = raw.slice(0, openIdx).trim();
  const thinking = raw.slice(openIdx + 7, closeIdx).trim();
  const after = raw.slice(closeIdx + 8).trim();
  const bodyText = [before, after].filter(Boolean).join('\n\n');
  return { thinkText: thinking, bodyText };
}

function parseMarkdownBlocks(text: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = fenceRegex.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      const textPart = text.slice(lastIndex, match.index).trim();
      if (textPart) blocks.push({ kind: 'text', content: textPart });
    }
    blocks.push({
      kind: 'code',
      language: match[1] || 'code',
      content: match[2].replace(/\n$/, ''),
    });
    lastIndex = fenceRegex.lastIndex;
    match = fenceRegex.exec(text);
  }

  if (lastIndex < text.length) {
    const rest = text.slice(lastIndex).trim();
    if (rest) blocks.push({ kind: 'text', content: rest });
  }

  return blocks;
}

function renderInlineMarkdown(line: string, baseColor: string, keyPrefix: string): React.ReactNode {
  // Handle **bold** and `inline code` cleanly without heavy external deps
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((segment, idx) => {
    if (segment.startsWith('**') && segment.endsWith('**') && segment.length > 4) {
      return (
        <Text key={`${keyPrefix}-b-${idx}`} style={{ fontWeight: '700', color: baseColor }}>
          {segment.slice(2, -2)}
        </Text>
      );
    }
    if (segment.startsWith('`') && segment.endsWith('`') && segment.length > 2) {
      return (
        <Text
          key={`${keyPrefix}-c-${idx}`}
          style={{
            fontFamily: 'monospace',
            backgroundColor: COLORS.bgElevated,
            color: COLORS.accentCyan,
          }}
        >
          {` ${segment.slice(1, -1)} `}
        </Text>
      );
    }
    return (
      <Text key={`${keyPrefix}-t-${idx}`} style={{ color: baseColor }}>
        {segment}
      </Text>
    );
  });
}

function MarkdownTextBlock({ content, textColor }: { content: string; textColor: string }) {
  const lines = content.split('\n');
  return (
    <View className="gap-1">
      {lines.map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return <View key={`sp-${index}`} className="h-1.5" />;
        }
        if (trimmed.startsWith('### ')) {
          return (
            <Text
              key={`h3-${index}`}
              className="mt-1 text-sm font-bold"
              style={{ color: COLORS.accentCyan }}
            >
              {trimmed.slice(4)}
            </Text>
          );
        }
        if (trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
          return (
            <Text
              key={`h2-${index}`}
              className="mt-1 text-base font-bold"
              style={{ color: COLORS.textPrimary }}
            >
              {trimmed.replace(/^#+\s*/, '')}
            </Text>
          );
        }
        if (/^[-*•]\s+/.test(trimmed)) {
          return (
            <View key={`li-${index}`} className="flex-row pl-1">
              <Text className="mr-2 text-sm" style={{ color: COLORS.accentCyan }}>
                •
              </Text>
              <Text className="flex-1 text-sm leading-5" style={{ color: textColor }}>
                {renderInlineMarkdown(trimmed.replace(/^[-*•]\s+/, ''), textColor, `li-${index}`)}
              </Text>
            </View>
          );
        }
        return (
          <Text key={`p-${index}`} className="text-sm leading-5" style={{ color: textColor }}>
            {renderInlineMarkdown(line, textColor, `p-${index}`)}
          </Text>
        );
      })}
    </View>
  );
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <View
      className="my-2 overflow-hidden rounded-xl"
      style={{
        backgroundColor: COLORS.bgPrimary,
        borderWidth: 1,
        borderColor: COLORS.borderSubtle,
      }}
    >
      <View
        className="flex-row items-center justify-between px-3 py-1.5"
        style={{ backgroundColor: COLORS.bgElevated }}
      >
        <Text className="text-xs font-mono uppercase" style={{ color: COLORS.textSecondary }}>
          {language}
        </Text>
        <Pressable
          onPress={() => void handleCopy()}
          className="flex-row items-center rounded px-2 py-0.5"
        >
          {copied ? (
            <Check size={12} color={COLORS.statusGreen} />
          ) : (
            <Copy size={12} color={COLORS.accentCyan} />
          )}
          <Text
            className="ml-1 text-xs font-semibold"
            style={{ color: copied ? COLORS.statusGreen : COLORS.accentCyan }}
          >
            {copied ? 'Copiado' : 'Copiar'}
          </Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} className="p-3">
        <Text
          selectable
          className="text-xs font-mono leading-5"
          style={{ color: COLORS.textPrimary }}
        >
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

function areMessageBubblePropsEqual(
  prev: MessageBubbleProps,
  next: MessageBubbleProps
): boolean {
  return (
    prev.role === next.role &&
    prev.content === next.content &&
    prev.imageUri === next.imageUri &&
    prev.tokPerSec === next.tokPerSec &&
    prev.ttftMs === next.ttftMs &&
    (prev.isStreaming ?? false) === (next.isStreaming ?? false) &&
    prev.onRegenerate === next.onRegenerate
  );
}

export const MessageBubble = React.memo(function MessageBubble({
  role,
  content,
  imageUri,
  tokPerSec,
  ttftMs,
  isStreaming = false,
  onRegenerate,
}: MessageBubbleProps) {
  const isUser = role === 'user';
  const [thinkOpen, setThinkOpen] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const [imageMissing, setImageMissing] = useState(false);

  const { thinkText, bodyText } = useMemo(() => splitThinkingAndBody(content), [content]);
  const blocks = useMemo(() => parseMarkdownBlocks(bodyText), [bodyText]);

  const handleCopyFull = async () => {
    await Clipboard.setStringAsync(bodyText || content);
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 1600);
  };

  return (
    <View className={`mb-3 w-full ${isUser ? 'items-end' : 'items-start'}`}>
      <View
        className="max-w-[92%] rounded-2xl px-3.5 py-3"
        style={{
          backgroundColor: isUser ? COLORS.bgElevated : COLORS.bgSurface,
          borderWidth: 1,
          borderColor: isUser ? 'rgba(0, 229, 255, 0.28)' : COLORS.borderSubtle,
        }}
      >
        {imageUri ? (
          imageMissing ? (
            <View
              className="mb-2 flex-row items-center rounded-xl px-3 py-2"
              style={{ backgroundColor: COLORS.bgPrimary }}
            >
              <ImageOff size={14} color={COLORS.textSecondary} />
              <Text className="ml-2 text-xs" style={{ color: COLORS.textSecondary }}>
                Imagen adjunta ya no disponible en el dispositivo
              </Text>
            </View>
          ) : (
            <Image
              source={{ uri: imageUri }}
              onError={() => setImageMissing(true)}
              className="mb-2 h-40 w-56 rounded-xl"
              resizeMode="cover"
            />
          )
        ) : null}

        {thinkText !== null ? (
          <View
            className="mb-2.5 overflow-hidden rounded-xl"
            style={{
              backgroundColor: COLORS.bgPrimary,
              borderWidth: 1,
              borderColor: 'rgba(255, 107, 43, 0.32)',
            }}
          >
            <Pressable
              onPress={() => setThinkOpen((prev) => !prev)}
              className="flex-row items-center justify-between px-3 py-2"
            >
              <View className="flex-row items-center">
                <Brain size={14} color={COLORS.accentOrange} />
                <Text
                  className="ml-1.5 text-xs font-semibold"
                  style={{ color: COLORS.accentOrange }}
                >
                  Razonamiento (&lt;think&gt;)
                </Text>
              </View>
              {thinkOpen ? (
                <ChevronDown size={14} color={COLORS.textSecondary} />
              ) : (
                <ChevronRight size={14} color={COLORS.textSecondary} />
              )}
            </Pressable>
            {thinkOpen ? (
              <View className="px-3 pb-2.5">
                <Text
                  selectable
                  className="text-xs leading-5"
                  style={{ color: COLORS.textSecondary }}
                >
                  {thinkText}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {blocks.length > 0 ? (
          blocks.map((block, idx) =>
            block.kind === 'code' ? (
              <CodeBlock
                key={`code-${idx}`}
                language={block.language ?? 'code'}
                code={block.content}
              />
            ) : (
              <MarkdownTextBlock
                key={`txt-${idx}`}
                content={block.content}
                textColor={COLORS.textPrimary}
              />
            )
          )
        ) : isStreaming ? (
          <Text className="text-sm italic" style={{ color: COLORS.textSecondary }}>
            Generando…
          </Text>
        ) : null}

        {/* Assistant telemetry footer (tok/s + TTFT + Regenerate + Copy) */}
        {!isUser && !isStreaming ? (
          <View
            className="mt-2.5 flex-row items-center justify-between border-t pt-2"
            style={{ borderTopColor: COLORS.borderSubtle }}
          >
            <View className="flex-row items-center gap-3">
              {typeof tokPerSec === 'number' && tokPerSec > 0 ? (
                <View className="flex-row items-center">
                  <Zap size={11} color={COLORS.accentCyan} />
                  <Text
                    className="ml-1 text-[11px] font-mono"
                    style={{ color: COLORS.textSecondary }}
                  >
                    {tokPerSec.toFixed(1)} tok/s
                  </Text>
                </View>
              ) : null}
              {typeof ttftMs === 'number' && ttftMs > 0 ? (
                <Text
                  className="text-[11px] font-mono"
                  style={{ color: COLORS.textSecondary }}
                >
                  TTFT {Math.round(ttftMs)} ms
                </Text>
              ) : null}
            </View>

            <View className="flex-row items-center gap-2">
              {onRegenerate ? (
                <Pressable
                  onPress={onRegenerate}
                  className="flex-row items-center rounded px-1.5 py-0.5"
                  accessibilityLabel="Regenerar respuesta"
                >
                  <RotateCcw size={12} color={COLORS.accentCyan} />
                  <Text className="ml-1 text-[11px]" style={{ color: COLORS.accentCyan }}>
                    Regenerar
                  </Text>
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => void handleCopyFull()}
                className="flex-row items-center rounded px-1.5 py-0.5"
                accessibilityLabel="Copiar respuesta"
              >
                {copiedAll ? (
                  <Check size={12} color={COLORS.statusGreen} />
                ) : (
                  <Copy size={12} color={COLORS.textSecondary} />
                )}
                <Text
                  className="ml-1 text-[11px]"
                  style={{ color: copiedAll ? COLORS.statusGreen : COLORS.textSecondary }}
                >
                  {copiedAll ? 'Copiado' : 'Copiar'}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}, areMessageBubblePropsEqual);
