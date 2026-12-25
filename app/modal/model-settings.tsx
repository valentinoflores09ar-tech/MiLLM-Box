import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { RotateCcw, Save } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RamBadge } from '../../src/components/RamBadge';
import { COLORS } from '../../src/constants/theme';
import type { GenerationParams } from '../../src/engine/types';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import {
  CHAT_TEMPLATE_OPTIONS,
  normalizeChatTemplate,
  type ChatTemplateName,
} from '../../src/utils/chatTemplates';
import { estimateModelRam } from '../../src/utils/ramEstimator';

const CTX_OPTIONS = [1024, 2048, 4096, 8192] as const;
const KV_OPTIONS: Array<GenerationParams['cache_type_k']> = ['f16', 'q8_0', 'q4_0'];

export default function ModelSettingsModal() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ modelId?: string }>();

  const hardware = useSettingsStore((s) => s.hardware);
  const globalParams = useSettingsStore((s) => s.generationParams);
  const refreshHardware = useSettingsStore((s) => s.refreshHardware);
  const updateGenerationParams = useSettingsStore((s) => s.updateGenerationParams);
  const resetAdaptiveParams = useSettingsStore((s) => s.resetAdaptiveParams);

  const models = useModelStore((s) => s.models);
  const loadedModelId = useModelStore((s) => s.loadedModelId);
  const loadedKind = useModelStore((s) => s.loadedKind);
  const saveModelRecommendedParams = useModelStore((s) => s.saveModelRecommendedParams);
  const saveModelChatTemplate = useModelStore((s) => s.saveModelChatTemplate);
  const loadLocalModel = useModelStore((s) => s.loadLocalModel);

  useEffect(() => {
    void refreshHardware();
  }, [refreshHardware]);

  const targetModel = useMemo(
    () => models.find((m) => m.id === (params.modelId ?? loadedModelId)) ?? null,
    [models, params.modelId, loadedModelId]
  );

  const initialDraft = useMemo<GenerationParams>(() => {
    if (targetModel?.recommended_params_json) {
      try {
        const parsed = JSON.parse(targetModel.recommended_params_json) as Partial<GenerationParams>;
        return { ...globalParams, ...parsed };
      } catch {
        return { ...globalParams };
      }
    }
    return { ...globalParams };
  }, [targetModel, globalParams]);

  const [draft, setDraft] = useState<GenerationParams>(initialDraft);
  const [selectedTemplate, setSelectedTemplate] = useState<ChatTemplateName>(
    normalizeChatTemplate(targetModel?.chat_template)
  );
  const [numInputs, setNumInputs] = useState<
    Record<
      'n_threads' | 'max_tokens' | 'temperature' | 'top_p' | 'min_p' | 'repeat_penalty',
      string
    >
  >({
    n_threads: String(initialDraft.n_threads),
    max_tokens: String(initialDraft.max_tokens),
    temperature: String(initialDraft.temperature),
    top_p: String(initialDraft.top_p),
    min_p: String(initialDraft.min_p),
    repeat_penalty: String(initialDraft.repeat_penalty),
  });

  const estimate = estimateModelRam(
    targetModel?.size_bytes ?? 512 * 1024 * 1024,
    hardware.availableRamGb,
    {
      n_ctx: draft.n_ctx,
      cache_type_k: draft.cache_type_k,
      cache_type_v: draft.cache_type_v,
      mmprojSizeBytes: targetModel?.mmproj_size_bytes ?? 0,
    }
  );

  type NumericParamKey =
    | 'n_threads'
    | 'max_tokens'
    | 'temperature'
    | 'top_p'
    | 'min_p'
    | 'repeat_penalty';

  const setNumField = (key: NumericParamKey, raw: string) => {
    setNumInputs((prev) => ({ ...prev, [key]: raw }));
    const normalized = raw.replace(',', '.').trim();
    const val = Number.parseFloat(normalized);
    if (Number.isFinite(val)) {
      setDraft((prev) => ({ ...prev, [key]: val }));
    }
  };

  const clampNum = (raw: string, fallback: number, min: number, max: number, isInt = false) => {
    const parsed = Number.parseFloat(raw.replace(',', '.').trim());
    const base = Number.isFinite(parsed) ? parsed : fallback;
    const clamped = Math.min(max, Math.max(min, base));
    return isInt ? Math.round(clamped) : clamped;
  };

  const handleSave = async (reloadIfLoaded: boolean) => {
    const sanitized: GenerationParams = {
      ...draft,
      n_threads: clampNum(
        numInputs.n_threads,
        Math.max(2, Math.floor(hardware.cpuCores / 2)),
        1,
        16,
        true
      ),
      max_tokens: clampNum(numInputs.max_tokens, 1024, 32, 8192, true),
      temperature: clampNum(numInputs.temperature, 0.7, 0, 2),
      top_p: clampNum(numInputs.top_p, 0.9, 0.05, 1),
      min_p: clampNum(numInputs.min_p, 0.05, 0, 1),
      repeat_penalty: clampNum(numInputs.repeat_penalty, 1.1, 1, 2),
    };
    await updateGenerationParams(sanitized);
    if (targetModel) {
      await saveModelChatTemplate(targetModel.id, selectedTemplate);
      await saveModelRecommendedParams(targetModel.id, sanitized);
      if (reloadIfLoaded && loadedKind === 'local' && loadedModelId === targetModel.id) {
        const contextChanged =
          sanitized.n_ctx !== globalParams.n_ctx ||
          sanitized.n_threads !== globalParams.n_threads ||
          sanitized.cache_type_k !== globalParams.cache_type_k ||
          sanitized.cache_type_v !== globalParams.cache_type_v;
        if (contextChanged) {
          try {
            await loadLocalModel(targetModel.id, sanitized);
          } catch (err) {
            Alert.alert(
              'Guardado con aviso',
              err instanceof Error ? err.message : 'No se pudo recargar el contexto.'
            );
            return;
          }
        }
      }
    }
    router.back();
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
      <Text className="text-sm font-bold" style={{ color: COLORS.textPrimary }}>
        {targetModel ? `Ajustes para ${targetModel.name}` : 'Parámetros globales de llama.rn'}
      </Text>
      <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
        Hardware detectado: {hardware.totalRamGb.toFixed(1)} GB RAM · {hardware.cpuCores} núcleos
        CPU.
      </Text>

      <View className="mt-3">
        <RamBadge
          estimate={estimate}
          onAutoAdjust={(suggested) => setDraft((prev) => ({ ...prev, ...suggested }))}
        />
      </View>

      {/* Chat Template Selector (per model) */}
      {targetModel ? (
        <View className="mt-4">
          <Text className="mb-1.5 text-xs font-bold" style={{ color: COLORS.textPrimary }}>
            Plantilla de Chat (Formato de Prompt)
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {CHAT_TEMPLATE_OPTIONS.map((opt) => {
              const active = selectedTemplate === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => setSelectedTemplate(opt.id)}
                  className="rounded-xl px-3 py-2"
                  style={{
                    backgroundColor: active ? COLORS.accentCyan : COLORS.bgSurface,
                    borderWidth: 1,
                    borderColor: active ? COLORS.accentCyan : COLORS.borderSubtle,
                  }}
                >
                  <Text
                    className="text-xs font-bold"
                    style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text className="mt-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
            {CHAT_TEMPLATE_OPTIONS.find((o) => o.id === selectedTemplate)?.hint}
          </Text>
        </View>
      ) : null}

      {/* Context Window (n_ctx) */}
      <View className="mt-4">
        <Text className="mb-2 text-xs font-bold" style={{ color: COLORS.textPrimary }}>
          Ventana de contexto (n_ctx)
        </Text>
        <View className="flex-row gap-2">
          {CTX_OPTIONS.map((ctx) => {
            const active = draft.n_ctx === ctx;
            return (
              <Pressable
                key={ctx}
                onPress={() => setDraft((prev) => ({ ...prev, n_ctx: ctx }))}
                className="flex-1 items-center rounded-xl py-2.5"
                style={{
                  backgroundColor: active ? COLORS.accentCyan : COLORS.bgSurface,
                  borderWidth: 1,
                  borderColor: active ? COLORS.accentCyan : COLORS.borderSubtle,
                }}
              >
                <Text
                  className="text-xs font-mono font-bold"
                  style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
                >
                  {ctx}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* KV Cache K / V Quantization */}
      <View className="mt-4 flex-row gap-3">
        <View className="flex-1">
          <Text className="mb-2 text-xs font-bold" style={{ color: COLORS.textPrimary }}>
            KV Cache K
          </Text>
          <View className="flex-row gap-1.5">
            {KV_OPTIONS.map((kv) => {
              const active = draft.cache_type_k === kv;
              return (
                <Pressable
                  key={`k-${kv}`}
                  onPress={() => setDraft((prev) => ({ ...prev, cache_type_k: kv }))}
                  className="flex-1 items-center rounded-lg py-2"
                  style={{
                    backgroundColor: active ? COLORS.accentOrange : COLORS.bgSurface,
                  }}
                >
                  <Text
                    className="text-xs font-mono font-bold"
                    style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
                  >
                    {kv}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View className="flex-1">
          <Text className="mb-2 text-xs font-bold" style={{ color: COLORS.textPrimary }}>
            KV Cache V
          </Text>
          <View className="flex-row gap-1.5">
            {KV_OPTIONS.map((kv) => {
              const active = draft.cache_type_v === kv;
              return (
                <Pressable
                  key={`v-${kv}`}
                  onPress={() => setDraft((prev) => ({ ...prev, cache_type_v: kv }))}
                  className="flex-1 items-center rounded-lg py-2"
                  style={{
                    backgroundColor: active ? COLORS.accentOrange : COLORS.bgSurface,
                  }}
                >
                  <Text
                    className="text-xs font-mono font-bold"
                    style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
                  >
                    {kv}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>

      {/* Sampling & Thread Numeric Controls */}
      <View
        className="mt-4 gap-3 rounded-2xl p-3.5"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <View className="flex-row gap-3">
          <View className="flex-1">
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Threads CPU (n_threads)
            </Text>
            <TextInput
              value={numInputs.n_threads}
              onChangeText={(t) => setNumField('n_threads', t)}
              keyboardType="number-pad"
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>
          <View className="flex-1">
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Max Tokens
            </Text>
            <TextInput
              value={numInputs.max_tokens}
              onChangeText={(t) => setNumField('max_tokens', t)}
              keyboardType="number-pad"
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>
        </View>

        <View className="flex-row gap-3">
          <View className="flex-1">
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Temperatura
            </Text>
            <TextInput
              value={numInputs.temperature}
              onChangeText={(t) => setNumField('temperature', t)}
              keyboardType="decimal-pad"
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>
          <View className="flex-1">
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Top-P
            </Text>
            <TextInput
              value={numInputs.top_p}
              onChangeText={(t) => setNumField('top_p', t)}
              keyboardType="decimal-pad"
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>
        </View>

        <View className="flex-row gap-3">
          <View className="flex-1">
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Min-P
            </Text>
            <TextInput
              value={numInputs.min_p}
              onChangeText={(t) => setNumField('min_p', t)}
              keyboardType="decimal-pad"
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>
          <View className="flex-1">
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Repeat Penalty
            </Text>
            <TextInput
              value={numInputs.repeat_penalty}
              onChangeText={(t) => setNumField('repeat_penalty', t)}
              keyboardType="decimal-pad"
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>
        </View>
      </View>

      {/* Actions */}
      <View className="mt-5 gap-2.5">
        <Pressable
          onPress={() => void handleSave(true)}
          className="flex-row items-center justify-center rounded-xl py-3"
          style={{ backgroundColor: COLORS.accentCyan }}
        >
          <Save size={16} color={COLORS.bgPrimary} />
          <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
            Guardar y aplicar
          </Text>
        </Pressable>

        <Pressable
          onPress={async () => {
            await resetAdaptiveParams();
            const next = useSettingsStore.getState().generationParams;
            setDraft(next);
            setNumInputs({
              n_threads: String(next.n_threads),
              max_tokens: String(next.max_tokens),
              temperature: String(next.temperature),
              top_p: String(next.top_p),
              min_p: String(next.min_p),
              repeat_penalty: String(next.repeat_penalty),
            });
          }}
          className="flex-row items-center justify-center rounded-xl py-2.5"
          style={{
            backgroundColor: COLORS.bgSurface,
            borderWidth: 1,
            borderColor: COLORS.borderSubtle,
          }}
        >
          <RotateCcw size={14} color={COLORS.textSecondary} />
          <Text className="ml-1.5 text-xs font-semibold" style={{ color: COLORS.textSecondary }}>
            Restaurar valores adaptativos para este teléfono
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
