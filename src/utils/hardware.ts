import { Platform } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import type { GenerationParams } from '../engine/types';

export interface DeviceHardwareInfo {
  totalRamGb: number;
  availableRamGb: number;
  usedMemoryMb: number;
  freeDiskGb: number;
  cpuCores: number;
  supportedAbis: string[];
  isArm64: boolean;
  apiLevel: number;
  systemVersion: string;
  deviceModel: string;
  isLowRamDevice: boolean;
}

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_MB = 1024 * 1024;

function detectCpuCores(totalRamGb: number): number {
  const nav = (globalThis as unknown as { navigator?: { hardwareConcurrency?: number } })
    .navigator;
  if (nav && typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency >= 2) {
    return Math.min(16, Math.floor(nav.hardwareConcurrency));
  }
  if (totalRamGb >= 12) return 8;
  if (totalRamGb >= 6) return 8;
  return 4;
}

/**
 * Estimates real allocatable RAM for native GGUF mmap + KV cache on Android 10-16.
 * Android reserves ~1.5-2.5 GB for kernel, SystemUI, and background services even when
 * largeHeap is enabled, so conservative headroom prevents OOM kills on 4 GB devices
 * while unlocking 4096+ context on 8-16+ GB flagships.
 */
export function computeAllocatableRamGb(totalRamGb: number, usedMemoryMb: number): number {
  const usedGb = usedMemoryMb / 1024;
  let usableFraction = 0.65;
  let osReserveGb = 1.4;

  if (totalRamGb <= 4.5) {
    usableFraction = 0.56;
    osReserveGb = 1.3;
  } else if (totalRamGb <= 6.5) {
    usableFraction = 0.62;
    osReserveGb = 1.6;
  } else if (totalRamGb <= 8.5) {
    usableFraction = 0.66;
    osReserveGb = 1.9;
  } else {
    usableFraction = 0.72;
    osReserveGb = 2.2;
  }

  const byFraction = totalRamGb * usableFraction;
  const byReserve = Math.max(0.8, totalRamGb - osReserveGb - usedGb * 0.5);
  return Number(Math.max(0.8, Math.min(byFraction, byReserve)).toFixed(2));
}

export async function getDeviceHardwareInfo(): Promise<DeviceHardwareInfo> {
  try {
    const [
      totalMemBytes,
      usedMemBytes,
      freeDiskBytes,
      abis,
      apiLevel,
    ] = await Promise.all([
      DeviceInfo.getTotalMemory().catch(() => 4 * BYTES_PER_GB),
      DeviceInfo.getUsedMemory().catch(() => 180 * BYTES_PER_MB),
      DeviceInfo.getFreeDiskStorage().catch(() => 8 * BYTES_PER_GB),
      DeviceInfo.supportedAbis().catch(() => ['arm64-v8a']),
      Platform.OS === 'android' ? DeviceInfo.getApiLevel().catch(() => 34) : Promise.resolve(0),
    ]);

    const isLowRam =
      Platform.OS === 'android'
        ? (() => {
            try {
              return Boolean(DeviceInfo.isLowRamDevice());
            } catch {
              return false;
            }
          })()
        : false;

    const totalRamGb = Number(Math.max(2, totalMemBytes / BYTES_PER_GB).toFixed(2));
    const usedMemoryMb = Math.round(usedMemBytes / BYTES_PER_MB);
    const availableRamGb = computeAllocatableRamGb(totalRamGb, usedMemoryMb);
    const freeDiskGb = Number((freeDiskBytes / BYTES_PER_GB).toFixed(2));
    const cpuCores = detectCpuCores(totalRamGb);
    const isArm64 = abis.some((abi) => abi.toLowerCase().includes('arm64'));

    return {
      totalRamGb,
      availableRamGb,
      usedMemoryMb,
      freeDiskGb,
      cpuCores,
      supportedAbis: abis,
      isArm64,
      apiLevel,
      systemVersion: DeviceInfo.getSystemVersion(),
      deviceModel: DeviceInfo.getModel(),
      isLowRamDevice: isLowRam,
    };
  } catch {
    return {
      totalRamGb: 4,
      availableRamGb: 2.2,
      usedMemoryMb: 180,
      freeDiskGb: 8,
      cpuCores: 4,
      supportedAbis: ['arm64-v8a'],
      isArm64: true,
      apiLevel: 34,
      systemVersion: '14',
      deviceModel: 'Android Device',
      isLowRamDevice: false,
    };
  }
}

export async function getCurrentRamUsedMb(): Promise<number> {
  try {
    const bytes = await DeviceInfo.getUsedMemory();
    return Math.round(bytes / BYTES_PER_MB);
  } catch {
    return 0;
  }
}

/**
 * Adapts default llama.rn generation parameters to the device's RAM & CPU tier
 * (4 GB budget phones through 16+ GB Android 10-16 devices).
 */
export function getAdaptiveGenerationParams(hw: DeviceHardwareInfo): GenerationParams {
  const isHighRam = hw.totalRamGb >= 8 && !hw.isLowRamDevice;
  const isBudgetRam = hw.totalRamGb < 5.5 || hw.isLowRamDevice;

  const n_ctx = isHighRam ? 4096 : 2048;
  const n_threads = Math.max(2, Math.floor(hw.cpuCores / 2));
  const kvCacheType: GenerationParams['cache_type_k'] = isBudgetRam
    ? 'q4_0'
    : 'q8_0';

  return {
    n_ctx,
    n_threads,
    temperature: 0.7,
    top_p: 0.9,
    min_p: 0.05,
    repeat_penalty: 1.1,
    max_tokens: 1024,
    cache_type_k: kvCacheType,
    cache_type_v: kvCacheType,
  };
}
