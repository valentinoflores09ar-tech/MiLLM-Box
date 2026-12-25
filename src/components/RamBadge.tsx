import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { AlertTriangle, CheckCircle2, ShieldAlert, Sliders } from 'lucide-react-native';
import { COLORS } from '../constants/theme';
import type { RamEstimate } from '../utils/ramEstimator';

interface RamBadgeProps {
  estimate: RamEstimate;
  compact?: boolean;
  onAutoAdjust?: (suggested: NonNullable<RamEstimate['suggestedParams']>) => void;
}

const STATUS_META = {
  optimal: {
    label: 'RAM Óptimo',
    color: COLORS.statusGreen,
    bg: 'rgba(34, 197, 94, 0.14)',
    border: 'rgba(34, 197, 94, 0.35)',
    defaultHint: 'Ejecución fluida recomendada',
  },
  tight: {
    label: 'RAM Ajustado',
    color: COLORS.statusYellow,
    bg: 'rgba(245, 158, 11, 0.14)',
    border: 'rgba(245, 158, 11, 0.38)',
    defaultHint: 'Memoria justa · KV Cache ya optimizado',
  },
  danger: {
    label: 'Riesgo OOM',
    color: COLORS.statusRed,
    bg: 'rgba(239, 68, 68, 0.14)',
    border: 'rgba(239, 68, 68, 0.40)',
    defaultHint: 'Puede cerrarse por falta de memoria',
  },
} as const;

export function RamBadge({ estimate, compact = false, onAutoAdjust }: RamBadgeProps) {
  const meta = STATUS_META[estimate.status];
  const pct = Math.round(estimate.ratio * 100);

  const Icon =
    estimate.status === 'optimal'
      ? CheckCircle2
      : estimate.status === 'tight'
        ? AlertTriangle
        : ShieldAlert;

  const hintText =
    estimate.status === 'tight' && estimate.suggestedParams
      ? `Recomendado: Auto-ajustar a n_ctx ${estimate.suggestedParams.n_ctx} + ${estimate.suggestedParams.cache_type_k}`
      : meta.defaultHint;

  if (compact) {
    return (
      <View
        className="flex-row items-center rounded-full px-2.5 py-1"
        style={{ backgroundColor: meta.bg, borderWidth: 1, borderColor: meta.border }}
      >
        <Icon size={12} color={meta.color} />
        <Text
          className="ml-1.5 text-xs font-semibold"
          style={{ color: meta.color }}
        >
          {meta.label} · {estimate.estimatedRamGb.toFixed(2)} GB ({pct}%)
        </Text>
      </View>
    );
  }

  return (
    <View
      className="rounded-xl p-3"
      style={{ backgroundColor: meta.bg, borderWidth: 1, borderColor: meta.border }}
    >
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center flex-1">
          <Icon size={16} color={meta.color} />
          <Text className="ml-2 text-xs font-bold" style={{ color: meta.color }}>
            {meta.label} · {pct}% de RAM asignable
          </Text>
        </View>
        <Text className="text-xs font-mono" style={{ color: COLORS.textPrimary }}>
          {estimate.estimatedRamGb.toFixed(2)} / {estimate.availableRamGb.toFixed(2)} GB
        </Text>
      </View>

      <Text className="mt-1 text-xs" style={{ color: COLORS.textSecondary }}>
        {hintText}
      </Text>

      {estimate.suggestedParams && onAutoAdjust && estimate.status !== 'optimal' ? (
        <Pressable
          onPress={() => onAutoAdjust(estimate.suggestedParams!)}
          className="mt-2.5 flex-row items-center self-start rounded-lg px-3 py-1.5"
          style={{ backgroundColor: COLORS.bgElevated, borderWidth: 1, borderColor: meta.border }}
        >
          <Sliders size={13} color={meta.color} />
          <Text className="ml-1.5 text-xs font-semibold" style={{ color: meta.color }}>
            Auto-ajustar (n_ctx {estimate.suggestedParams.n_ctx} · {estimate.suggestedParams.cache_type_k})
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
