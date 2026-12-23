import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  CheckCircle2,
  Pause,
  Play,
  ShieldCheck,
  X,
  AlertCircle,
} from 'lucide-react-native';
import { COLORS } from '../constants/theme';
import { downloadManager, type DownloadTaskState } from '../services/downloadManager';
import { formatBytes } from '../utils/ramEstimator';

interface DownloadProgressProps {
  task: DownloadTaskState;
}

export function DownloadProgress({ task }: DownloadProgressProps) {
  const router = useRouter();
  const pct = Math.min(100, Math.max(0, Math.round(task.progress * 100)));
  const speedMb = task.speedBytesPerSec / (1024 * 1024);

  const barColor =
    task.status === 'failed'
      ? COLORS.statusRed
      : task.status === 'completed'
        ? COLORS.statusGreen
        : task.status === 'verifying'
          ? COLORS.accentOrange
          : COLORS.accentCyan;

  return (
    <View
      className="mb-2.5 rounded-xl p-3"
      style={{
        backgroundColor: COLORS.bgSurface,
        borderWidth: 1,
        borderColor: COLORS.borderSubtle,
      }}
    >
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-2">
          <Text
            numberOfLines={1}
            className="text-sm font-semibold"
            style={{ color: COLORS.textPrimary }}
          >
            {task.request.name}
          </Text>
          <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
            {task.phaseLabel}
            {task.status === 'downloading' && speedMb > 0.05
              ? ` · ${speedMb.toFixed(1)} MB/s`
              : ''}
          </Text>
        </View>

        <View className="flex-row items-center gap-2">
          {task.status === 'downloading' ? (
            <Pressable
              onPress={() => void downloadManager.pause(task.id)}
              className="rounded-lg p-1.5"
              style={{ backgroundColor: COLORS.bgElevated }}
              accessibilityLabel="Pausar descarga"
            >
              <Pause size={15} color={COLORS.textPrimary} />
            </Pressable>
          ) : null}

          {task.status === 'paused' ? (
            <Pressable
              onPress={() => void downloadManager.resume(task.id)}
              className="rounded-lg p-1.5"
              style={{ backgroundColor: COLORS.bgElevated }}
              accessibilityLabel="Reanudar descarga"
            >
              <Play size={15} color={COLORS.accentCyan} />
            </Pressable>
          ) : null}

          {task.status === 'downloading' || task.status === 'paused' || task.status === 'queued' ? (
            <Pressable
              onPress={() => void downloadManager.cancel(task.id)}
              className="rounded-lg p-1.5"
              style={{ backgroundColor: COLORS.bgElevated }}
              accessibilityLabel="Cancelar descarga"
            >
              <X size={15} color={COLORS.statusRed} />
            </Pressable>
          ) : null}

          {task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled' ? (
            <Pressable
              onPress={() => downloadManager.dismiss(task.id)}
              className="rounded-lg p-1.5"
              style={{ backgroundColor: COLORS.bgElevated }}
              accessibilityLabel="Ocultar aviso"
            >
              <X size={15} color={COLORS.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Progress Bar */}
      <View
        className="mt-2.5 h-2 w-full overflow-hidden rounded-full"
        style={{ backgroundColor: COLORS.bgElevated }}
      >
        <View
          className="h-full rounded-full"
          style={{ width: `${pct}%`, backgroundColor: barColor }}
        />
      </View>

      <View className="mt-1.5 flex-row items-center justify-between">
        <View className="flex-row items-center">
          {task.status === 'verifying' ? (
            <ShieldCheck size={13} color={COLORS.accentOrange} />
          ) : task.status === 'completed' ? (
            <CheckCircle2 size={13} color={COLORS.statusGreen} />
          ) : task.status === 'failed' ? (
            <AlertCircle size={13} color={COLORS.statusRed} />
          ) : null}
          <Text className="ml-1 text-xs font-mono" style={{ color: COLORS.textSecondary }}>
            {task.totalBytes > 0
              ? `${formatBytes(task.bytesWritten)} / ${formatBytes(task.totalBytes)}`
              : formatBytes(task.bytesWritten)}
          </Text>
        </View>
        <Text className="text-xs font-mono font-semibold" style={{ color: barColor }}>
          {pct}%
        </Text>
      </View>

      {task.error ? (
        <Text className="mt-1.5 text-xs" style={{ color: COLORS.statusRed }}>
          {task.error}
        </Text>
      ) : null}

      {task.status === 'completed' ? (
        <Pressable
          onPress={() => router.push('/(tabs)/models')}
          className="mt-2.5 items-center rounded-xl py-2"
          style={{ backgroundColor: COLORS.accentCyan }}
        >
          <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
            Cargar en Modelos →
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
