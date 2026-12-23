import React, { useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { RotateCcw, Save } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RamBadge } from '../../src/components/RamBadge';
import { COLORS } from '../../src/constants/theme';
import type { GenerationParams } from '../../src/engine/types';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { estimateModelRam } from '../../src/utils/ramEstimator';

const CTX_OPTIONS = [1024, 2048, 4096, 8192] as const;
const KV_OPTIONS: Array<GenerationParams['cache_type_k']> = ['f16', 'q8_0', 'q4_0'];

export default function ModelSettingsModal() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ modelId?: string }>();

  const hardware = useSettingsStore((s) => s.hardware);
  const globalParams = useSettingsStore((s) => s.generationParams);
  const updateGenerationParams = useSettingsStore((s) => s.updateGenerationParams);
  const resetAdaptiveParams = useSettingsStore((s) => s.resetAdaptiveParams);

  const models = useModelStore((s) => s.models);
  const loadedModelId = useModelStore((s) => s.loadedModelId);
  const loadedKind = useModelStore((s) => s.loadedKind);
  const saveModelRecommendedParams = useModelStore((s) => s.saveModelRecommendedParams);
  const loadLocalModel = useModelStore((s) => s.loadLocalModel);

  const targetModel = useMemo(
    () => models.find((m) => m.id === (params.modelId ?? loadedModelId)) ?? null,
    [models, params.modelId, loadedModelId]
  );

  const [draft, setDraft] = useState<GenerationParams>(() => {
    if (targetModel?.recommended_params_json) {
      try {
        const parsed = JSON.parse(targetModel.recommended_params_json) as Partial<GenerationParams>;
        return { ...globalParams, ...parsed };
      } catch {
        return { ...globalParams };
      }
    }
    return { ...globalParams };
  });

  const estimate = estimateModelRam(
    targetModel?.size_bytes ?? 512 * 1024 * 1024,
    hardware.availableRamGb,
    {
      n_ctx: draft.n_ctx,
      cache_type_k: draft.cache_type_k,
      cache_type_v: draft.cache_type_v,
    }
  );

  const setNumField = (key: keyof GenerationParams, raw: string, fallback: number) => {
    const val = Number.parseFloat(raw);
    setDraft((prev) => ({
      ...prev,
      [key]: Number.isFinite(val) ? val : fallback,
    }));
  };

  const handleSave = async (reloadIfLoaded: boolean) => {
    await updateGenerationParams(draft);
    if (targetModel) {
      await saveModelRecommendedParams(targetModel.id, draft);
      if (reloadIfLoaded && loadedKind === 'local' && loadedModelId === targetModel.id) {
        try {
          await loadLocalModel(targetModel.id, draft);
        } catch (err) {
          Alert.alert(
            'Guardado con aviso',
            err instanceof Error ? err.message : 'No se pudo recargar el contexto.'
          );
          return;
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
        Hardware detectado: {hardware.totalRamGb.toFixed(1)} GB RAM · {hardware.cpuCores} núcleos CPU.
      </Text>

      <View className="mt-3">
        <RamBadge
          estimate={estimate}
          onAutoAdjust={(suggested) => setDraft((prev) => ({ ...prev, ...suggested }))}
        />
      </View>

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
              value={String(draft.n_threads)}
              onChangeText={(t) =>
                setNumField('n_threads', t, Math.max(2, Math.floor(hardware.cpuCores / 2)))
              }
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
              value={String(draft.max_tokens)}
              onChangeText={(t) => setNumField('max_tokens', t, 1024)}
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
              value={String(draft.temperature)}
              onChangeText={(t) => setNumField('temperature', t, 0.7)}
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
              value={String(draft.top_p)}
              onChangeText={(t) => setNumField('top_p', t, 0.9)}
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
              value={String(draft.min_p)}
              onChangeText={(t) => setNumField('min_p', t, 0.05)}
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
              value={String(draft.repeat_penalty)}
              onChangeText={(t) => setNumField('repeat_penalty', t, 1.1)}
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
            setDraft(useSettingsStore.getState().generationParams);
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
