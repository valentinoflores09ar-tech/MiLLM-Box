import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Play, Square, Zap } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../../src/constants/theme';
import { localLlamaEngine } from '../../src/engine/localLlama';
import { remoteApiEngine } from '../../src/engine/remoteApi';
import type { GenerationStats, RemoteProviderId } from '../../src/engine/types';
import { useChatStore } from '../../src/store/useChatStore';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';

interface CompareChoice {
  id: string;
  label: string;
  kind: 'local' | 'remote';
  localModelId?: string;
  remoteProviderId?: RemoteProviderId;
}

interface SideResult {
  text: string;
  stats: GenerationStats | null;
  status: 'idle' | 'running' | 'done' | 'error';
  error?: string;
}

const EMPTY_SIDE: SideResult = { text: '', stats: null, status: 'idle' };
const COMPARE_STREAM_THROTTLE_MS = 50;

export default function CompareABModal() {
  const insets = useSafeAreaInsets();
  const abortRef = useRef<AbortController | null>(null);

  const localModels = useModelStore((s) => s.models);
  const unloadLocalModel = useModelStore((s) => s.unloadLocalModel);
  const syncFromEngine = useModelStore((s) => s.syncFromEngine);
  const generationParams = useSettingsStore((s) => s.generationParams);
  const remoteProviders = useSettingsStore((s) => s.remoteProviders);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      void localLlamaEngine.stop();
      syncFromEngine();
    };
  }, [syncFromEngine]);

  const choices = useMemo<CompareChoice[]>(() => {
    const locals: CompareChoice[] = localModels.map((m) => ({
      id: `local:${m.id}`,
      label: `[Local] ${m.name}`,
      kind: 'local',
      localModelId: m.id,
    }));

    const remotes: CompareChoice[] = (
      ['openai', 'gemini', 'deepseek', 'millm-lan', 'custom'] as RemoteProviderId[]
    ).map((pid) => ({
      id: `remote:${pid}`,
      label: `[API] ${remoteProviders[pid].label}`,
      kind: 'remote',
      remoteProviderId: pid,
    }));

    return [...locals, ...remotes];
  }, [localModels, remoteProviders]);

  const [choiceA, setChoiceA] = useState<string>(choices[0]?.id ?? '');
  const [choiceB, setChoiceB] = useState<string>(choices[1]?.id ?? choices[0]?.id ?? '');
  const [prompt, setPrompt] = useState(
    'Explica en 4 viñetas las ventajas de ejecutar un LLM cuantizado en local frente a la nube.'
  );
  const [running, setRunning] = useState(false);
  const [resultA, setResultA] = useState<SideResult>(EMPTY_SIDE);
  const [resultB, setResultB] = useState<SideResult>(EMPTY_SIDE);

  const runSide = async (
    choice: CompareChoice,
    userPrompt: string,
    signal: AbortSignal,
    onUpdate: (next: SideResult) => void
  ): Promise<void> => {
    let text = '';
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let lastFlushAt = 0;
    let finalized = false;

    const clearFlushTimer = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    const flushRunningUpdate = () => {
      clearFlushTimer();
      if (finalized) return;
      lastFlushAt = Date.now();
      onUpdate({ text, stats: null, status: 'running' });
    };

    const scheduleRunningUpdate = () => {
      if (finalized) return;
      const elapsed = Date.now() - lastFlushAt;
      if (elapsed >= COMPARE_STREAM_THROTTLE_MS) {
        flushRunningUpdate();
        return;
      }
      if (!flushTimer) {
        flushTimer = setTimeout(flushRunningUpdate, COMPARE_STREAM_THROTTLE_MS - elapsed);
      }
    };

    const handleAbort = () => {
      clearFlushTimer();
      if (!finalized) {
        onUpdate({ text: text.trim(), stats: null, status: 'running' });
      }
    };

    signal.addEventListener('abort', handleAbort, { once: true });
    lastFlushAt = Date.now();
    onUpdate({ text: '', stats: null, status: 'running' });

    try {
      if (choice.kind === 'local' && choice.localModelId) {
        // SPEC §4 Rule 2: Always unload prior local model before loading next one
        await localLlamaEngine.unload();
        await localLlamaEngine.load(choice.localModelId, generationParams);
        const stats = await localLlamaEngine.streamChat(
          [
            { role: 'system', content: 'Responde en español con claridad y rigor técnico.' },
            { role: 'user', content: userPrompt },
          ],
          { max_tokens: Math.min(384, generationParams.max_tokens) },
          (tok) => {
            text += tok;
            scheduleRunningUpdate();
          },
          signal
        );
        // Unload cleanly after side completes so next local model has 100% free RAM
        await localLlamaEngine.unload();
        finalized = true;
        clearFlushTimer();
        onUpdate({ text: text.trim(), stats, status: 'done' });
      } else if (choice.kind === 'remote' && choice.remoteProviderId) {
        const config = remoteProviders[choice.remoteProviderId];
        remoteApiEngine.configure(config);
        await remoteApiEngine.load(
          `remote:${choice.remoteProviderId}:${config.modelName}`,
          generationParams
        );
        const stats = await remoteApiEngine.streamChat(
          [
            { role: 'system', content: 'Responde en español con claridad y rigor técnico.' },
            { role: 'user', content: userPrompt },
          ],
          { max_tokens: Math.min(384, generationParams.max_tokens) },
          (tok) => {
            text += tok;
            scheduleRunningUpdate();
          },
          signal
        );
        finalized = true;
        clearFlushTimer();
        onUpdate({ text: text.trim(), stats, status: 'done' });
      }
    } catch (err) {
      if (choice.kind === 'local') {
        await localLlamaEngine.unload().catch(() => undefined);
      }
      finalized = true;
      clearFlushTimer();
      onUpdate({
        text: text.trim(),
        stats: null,
        status: 'error',
        error: err instanceof Error ? err.message : 'Error ejecutando modelo.',
      });
    } finally {
      finalized = true;
      signal.removeEventListener('abort', handleAbort);
      clearFlushTimer();
      syncFromEngine();
    }
  };

  const handleRunComparison = async () => {
    const a = choices.find((c) => c.id === choiceA);
    const b = choices.find((c) => c.id === choiceB);
    if (!a || !b) {
      Alert.alert('Selecciona modelos', 'Elige un Modelo A y un Modelo B para comparar.');
      return;
    }
    if (!prompt.trim()) return;

    if (useChatStore.getState().isGenerating) {
      await useChatStore.getState().stopGeneration();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setResultA(EMPTY_SIDE);
    setResultB(EMPTY_SIDE);

    try {
      // Strictly sequential execution so 2 local models are NEVER loaded in RAM at once
      await unloadLocalModel();
      await runSide(a, prompt.trim(), controller.signal, setResultA);
      if (!controller.signal.aborted) {
        await runSide(b, prompt.trim(), controller.signal, setResultB);
      }
    } finally {
      syncFromEngine();
      void useSettingsStore.getState().refreshHardware();
      abortRef.current = null;
      setRunning(false);
    }
  };

  const handleStop = async () => {
    abortRef.current?.abort();
    await localLlamaEngine.stop();
    syncFromEngine();
  };

  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: COLORS.bgPrimary }}
      contentContainerStyle={{
        padding: 16,
        paddingBottom: Math.max(28, insets.bottom + 16),
      }}
    >
      <Text className="text-xs leading-5" style={{ color: COLORS.textSecondary }}>
        Ejecución secuencial segura: si comparas dos GGUF locales, MiLLM-Box descarga el Modelo A
        de RAM antes de montar el Modelo B para evitar OOM en teléfonos de 4 GB.
      </Text>

      {/* Selector A */}
      <Text className="mt-4 mb-1.5 text-xs font-bold" style={{ color: COLORS.accentCyan }}>
        Modelo A
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
      >
        {choices.map((c) => {
          const active = choiceA === c.id;
          return (
            <Pressable
              key={`a-${c.id}`}
              onPress={() => setChoiceA(c.id)}
              className="rounded-full px-3 py-1.5"
              style={{
                backgroundColor: active ? COLORS.accentCyan : COLORS.bgSurface,
                borderWidth: 1,
                borderColor: active ? COLORS.accentCyan : COLORS.borderSubtle,
              }}
            >
              <Text
                className="text-xs font-semibold"
                style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
              >
                {c.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Selector B */}
      <Text className="mt-3.5 mb-1.5 text-xs font-bold" style={{ color: COLORS.accentOrange }}>
        Modelo B
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
      >
        {choices.map((c) => {
          const active = choiceB === c.id;
          return (
            <Pressable
              key={`b-${c.id}`}
              onPress={() => setChoiceB(c.id)}
              className="rounded-full px-3 py-1.5"
              style={{
                backgroundColor: active ? COLORS.accentOrange : COLORS.bgSurface,
                borderWidth: 1,
                borderColor: active ? COLORS.accentOrange : COLORS.borderSubtle,
              }}
            >
              <Text
                className="text-xs font-semibold"
                style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
              >
                {c.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Shared Prompt */}
      <Text className="mt-4 mb-1.5 text-xs font-bold" style={{ color: COLORS.textPrimary }}>
        Prompt compartido
      </Text>
      <TextInput
        value={prompt}
        onChangeText={setPrompt}
        multiline
        className="min-h-[76px] rounded-xl p-3 text-xs"
        style={{
          backgroundColor: COLORS.bgSurface,
          color: COLORS.textPrimary,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      />

      {/* Run / Stop */}
      <View className="mt-3">
        {running ? (
          <Pressable
            onPress={() => void handleStop()}
            className="flex-row items-center justify-center rounded-xl py-3"
            style={{ backgroundColor: COLORS.statusRed }}
          >
            <Square size={14} color="#FFFFFF" fill="#FFFFFF" />
            <Text className="ml-2 text-xs font-bold" style={{ color: '#FFFFFF' }}>
              Detener comparación
            </Text>
          </Pressable>
        ) : (
          <Pressable
            onPress={() => void handleRunComparison()}
            className="flex-row items-center justify-center rounded-xl py-3"
            style={{ backgroundColor: COLORS.accentCyan }}
          >
            <Play size={15} color={COLORS.bgPrimary} />
            <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
              Ejecutar Comparación A/B
            </Text>
          </Pressable>
        )}
      </View>

      {/* Side-by-side / Stacked Outputs */}
      <View className="mt-4 gap-3">
        {(
          [
            {
              tag: 'A',
              accent: COLORS.accentCyan,
              label: choices.find((c) => c.id === choiceA)?.label ?? 'Modelo A',
              res: resultA,
            },
            {
              tag: 'B',
              accent: COLORS.accentOrange,
              label: choices.find((c) => c.id === choiceB)?.label ?? 'Modelo B',
              res: resultB,
            },
          ] as const
        ).map((side) => (
          <View
            key={side.tag}
            className="rounded-2xl p-3.5"
            style={{
              backgroundColor: COLORS.bgSurface,
              borderWidth: 1,
              borderColor: COLORS.borderSubtle,
            }}
          >
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-bold" style={{ color: side.accent }}>
                {side.tag} · {side.label}
              </Text>
              {side.res.status === 'running' ? (
                <ActivityIndicator size="small" color={side.accent} />
              ) : side.res.stats ? (
                <View className="flex-row items-center">
                  <Zap size={12} color={side.accent} />
                  <Text className="ml-1 text-[11px] font-mono" style={{ color: COLORS.textSecondary }}>
                    {side.res.stats.tokensPerSecond.toFixed(1)} tok/s · {side.res.stats.ttftMs}ms
                  </Text>
                </View>
              ) : null}
            </View>

            {side.res.error ? (
              <Text className="mt-2 text-xs" style={{ color: COLORS.statusRed }}>
                {side.res.error}
              </Text>
            ) : (
              <Text
                selectable
                className="mt-2 text-xs leading-5"
                style={{ color: side.res.text ? COLORS.textPrimary : COLORS.textSecondary }}
              >
                {side.res.text ||
                  (side.res.status === 'running' ? 'Generando respuesta…' : 'Sin resultado aún.')}
              </Text>
            )}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
