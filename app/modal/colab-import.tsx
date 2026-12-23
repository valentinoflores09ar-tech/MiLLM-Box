import React, { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  Camera,
  Download,
  Globe,
  Link2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RamBadge } from '../../src/components/RamBadge';
import { COLORS } from '../../src/constants/theme';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { parseMillmDeepLink } from '../../src/sync/deepLinkHandler';
import type { ColabImportPayload } from '../../src/sync/types';
import { estimateModelRam, formatBytes } from '../../src/utils/ramEstimator';

export default function ColabImportModal() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ rawUrl?: string }>();
  const [permission, requestPermission] = useCameraPermissions();

  const [mode, setMode] = useState<'qr' | 'manual'>(params.rawUrl ? 'manual' : 'qr');
  const [manualInput, setManualInput] = useState(params.rawUrl ?? '');
  const [pendingImport, setPendingImport] = useState<ColabImportPayload | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const scannedLockRef = useRef(false);

  const hardware = useSettingsStore((s) => s.hardware);
  const generationParams = useSettingsStore((s) => s.generationParams);
  const updateGenerationParams = useSettingsStore((s) => s.updateGenerationParams);
  const enqueueDownload = useModelStore((s) => s.enqueueDownload);

  const inspectRawInput = (raw: string) => {
    const outcome = parseMillmDeepLink(raw);
    if (!outcome.ok) {
      setPendingImport(null);
      setParseError(outcome.error);
      return;
    }

    if (outcome.payload.kind === 'catalog') {
      router.replace({
        pathname: '/(tabs)/explore',
        params: {
          tab: 'studio',
          modelId: outcome.payload.modelId,
          quant: outcome.payload.quant ?? '',
        },
      });
      return;
    }

    setParseError(null);
    setPendingImport(outcome.payload);
  };

  useEffect(() => {
    if (params.rawUrl) {
      inspectRawInput(params.rawUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.rawUrl]);

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (scannedLockRef.current || !result.data) return;
    scannedLockRef.current = true;
    setManualInput(result.data);
    inspectRawInput(result.data);
  };

  const handleConfirmDownload = () => {
    if (!pendingImport) return;

    try {
      const id = `${pendingImport.source}-${pendingImport.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 40)}-${pendingImport.quant.toLowerCase()}`;

      enqueueDownload({
        modelId: id,
        name: pendingImport.name,
        version: pendingImport.version,
        origin: pendingImport.source === 'studio-official' ? 'studio-official' : 'colab-live',
        quant: pendingImport.quant,
        url: pendingImport.url,
        sizeBytes: pendingImport.sizeBytes,
        sha256: pendingImport.sha256,
        chatTemplate: pendingImport.template,
        mmprojUrl: pendingImport.mmprojUrl,
        mmprojSha256: pendingImport.mmprojSha256,
        mmprojSizeBytes: pendingImport.mmprojSizeBytes,
      });

      router.replace('/(tabs)/models');
    } catch (err) {
      Alert.alert(
        'Descarga rechazada',
        err instanceof Error ? err.message : 'Error de validación HTTPS.'
      );
    }
  };

  const estimate = pendingImport
    ? estimateModelRam(pendingImport.sizeBytes, hardware.availableRamGb, {
        n_ctx: generationParams.n_ctx,
        cache_type_k: generationParams.cache_type_k,
        cache_type_v: generationParams.cache_type_v,
        mmprojSizeBytes: pendingImport.mmprojSizeBytes,
      })
    : null;

  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: COLORS.bgPrimary }}
      contentContainerStyle={{
        padding: 16,
        paddingBottom: Math.max(28, insets.bottom + 16),
      }}
    >
      {/* Mode Switcher */}
      <View
        className="flex-row rounded-xl p-1"
        style={{ backgroundColor: COLORS.bgSurface, borderWidth: 1, borderColor: COLORS.borderSubtle }}
      >
        <Pressable
          onPress={() => {
            scannedLockRef.current = false;
            setMode('qr');
          }}
          className="flex-1 flex-row items-center justify-center rounded-lg py-2"
          style={{ backgroundColor: mode === 'qr' ? COLORS.bgElevated : 'transparent' }}
        >
          <Camera size={14} color={mode === 'qr' ? COLORS.accentOrange : COLORS.textSecondary} />
          <Text
            className="ml-1.5 text-xs font-bold"
            style={{ color: mode === 'qr' ? COLORS.accentOrange : COLORS.textSecondary }}
          >
            Escanear QR Colab
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setMode('manual')}
          className="flex-1 flex-row items-center justify-center rounded-lg py-2"
          style={{ backgroundColor: mode === 'manual' ? COLORS.bgElevated : 'transparent' }}
        >
          <Link2 size={14} color={mode === 'manual' ? COLORS.accentCyan : COLORS.textSecondary} />
          <Text
            className="ml-1.5 text-xs font-bold"
            style={{ color: mode === 'manual' ? COLORS.accentCyan : COLORS.textSecondary }}
          >
            Enlace / URL HTTPS
          </Text>
        </Pressable>
      </View>

      {/* QR Scanner View */}
      {mode === 'qr' && !pendingImport ? (
        <View className="mt-4 overflow-hidden rounded-2xl" style={{ backgroundColor: COLORS.bgSurface }}>
          {!permission ? (
            <View className="items-center p-8">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Comprobando permiso de cámara…
              </Text>
            </View>
          ) : !permission.granted ? (
            <View className="items-center p-6">
              <Camera size={32} color={COLORS.accentOrange} />
              <Text
                className="mt-3 text-center text-sm font-bold"
                style={{ color: COLORS.textPrimary }}
              >
                Permiso de cámara requerido para QR
              </Text>
              <Text
                className="mt-1 text-center text-xs leading-5"
                style={{ color: COLORS.textSecondary }}
              >
                MiLLM-Box usa la cámara exclusivamente para escanear códigos QR de Google Colab Live
                y MiLLM Studio.
              </Text>
              <Pressable
                onPress={() => void requestPermission()}
                className="mt-4 rounded-xl px-5 py-2.5"
                style={{ backgroundColor: COLORS.accentOrange }}
              >
                <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                  Conceder permiso de cámara
                </Text>
              </Pressable>
            </View>
          ) : (
            <View className="h-72 w-full overflow-hidden">
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={handleBarcodeScanned}
              />
              <View
                className="px-3 py-2"
                style={{ backgroundColor: 'rgba(11, 14, 20, 0.85)' }}
              >
                <Text className="text-center text-xs" style={{ color: COLORS.textPrimary }}>
                  Apunta al código QR generado por la celda Colab Live de MiLLM Studio.
                </Text>
              </View>
            </View>
          )}
        </View>
      ) : null}

      {/* Manual Deep Link / Direct HTTPS URL */}
      {mode === 'manual' ? (
        <View
          className="mt-4 rounded-2xl p-3.5"
          style={{
            backgroundColor: COLORS.bgSurface,
            borderWidth: 1,
            borderColor: COLORS.borderSubtle,
          }}
        >
          <Text className="text-xs font-semibold" style={{ color: COLORS.textPrimary }}>
            Pega un enlace millmbox://import?... o URL HTTPS directa (.gguf)
          </Text>
          <TextInput
            value={manualInput}
            onChangeText={setManualInput}
            placeholder="millmbox://import?name=...&quant=Q8_0&url=https://..."
            placeholderTextColor={COLORS.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            className="mt-2 min-h-[76px] rounded-xl p-3 text-xs font-mono"
            style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
          />
          <Pressable
            onPress={() => inspectRawInput(manualInput)}
            className="mt-3 items-center rounded-xl py-2.5"
            style={{ backgroundColor: COLORS.accentCyan }}
          >
            <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
              Validar enlace (HTTPS + SHA-256)
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* Security Error Alert */}
      {parseError ? (
        <View
          className="mt-4 flex-row items-start rounded-2xl p-3.5"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.14)',
            borderWidth: 1,
            borderColor: 'rgba(239, 68, 68, 0.4)',
          }}
        >
          <ShieldAlert size={18} color={COLORS.statusRed} />
          <View className="ml-2.5 flex-1">
            <Text className="text-xs font-bold" style={{ color: COLORS.statusRed }}>
              Enlace rechazado por seguridad
            </Text>
            <Text className="mt-1 text-xs leading-5" style={{ color: COLORS.textPrimary }}>
              {parseError}
            </Text>
            {mode === 'qr' ? (
              <Pressable
                onPress={() => {
                  scannedLockRef.current = false;
                  setParseError(null);
                }}
                className="mt-2 self-start rounded-lg px-3 py-1.5"
                style={{ backgroundColor: COLORS.bgElevated }}
              >
                <Text className="text-xs font-semibold" style={{ color: COLORS.textPrimary }}>
                  Escanear de nuevo
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* SPEC §7 Mandatory Security Confirmation Modal Card */}
      {pendingImport && estimate ? (
        <View
          className="mt-4 rounded-2xl p-4"
          style={{
            backgroundColor: COLORS.bgSurface,
            borderWidth: 1,
            borderColor: COLORS.accentOrange,
          }}
        >
          <View className="flex-row items-center">
            <ShieldCheck size={18} color={COLORS.statusGreen} />
            <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              Confirmar descarga verificada
            </Text>
          </View>

          <View className="mt-3 gap-2 rounded-xl p-3" style={{ backgroundColor: COLORS.bgPrimary }}>
            <View className="flex-row justify-between">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Modelo:
              </Text>
              <Text
                numberOfLines={1}
                className="ml-2 flex-1 text-right text-xs font-bold"
                style={{ color: COLORS.textPrimary }}
              >
                {pendingImport.name}
              </Text>
            </View>

            <View className="flex-row items-center justify-between">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Dominio HTTPS:
              </Text>
              <View className="flex-row items-center">
                <Globe size={12} color={COLORS.accentCyan} />
                <Text className="ml-1 text-xs font-mono" style={{ color: COLORS.accentCyan }}>
                  {pendingImport.domain}
                </Text>
              </View>
            </View>

            <View className="flex-row justify-between">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Tamaño / Quant:
              </Text>
              <Text className="text-xs font-mono" style={{ color: COLORS.textPrimary }}>
                {pendingImport.sizeBytes > 0
                  ? `${formatBytes(pendingImport.sizeBytes)} (${(pendingImport.sizeBytes / (1024 * 1024)).toFixed(1)} MB)`
                  : 'Tamaño detectado al bajar'}{' '}
                · {pendingImport.quant}
              </Text>
            </View>

            <View className="flex-row justify-between">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Plantilla Chat:
              </Text>
              <Text className="text-xs font-mono" style={{ color: COLORS.accentOrange }}>
                {pendingImport.template} ({pendingImport.source})
              </Text>
            </View>

            <View className="flex-row justify-between">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Integridad SHA-256:
              </Text>
              <Text
                className="text-xs font-mono"
                style={{
                  color: pendingImport.sha256 ? COLORS.statusGreen : COLORS.statusYellow,
                }}
              >
                {pendingImport.sha256
                  ? `${pendingImport.sha256.slice(0, 14)}… (verificado)`
                  : 'Sin hash en enlace'}
              </Text>
            </View>
          </View>

          <View className="mt-3">
            <RamBadge
              estimate={estimate}
              onAutoAdjust={(suggested) => void updateGenerationParams(suggested)}
            />
          </View>

          <View className="mt-4 flex-row gap-2.5">
            <Pressable
              onPress={() => {
                scannedLockRef.current = false;
                setPendingImport(null);
              }}
              className="flex-1 items-center rounded-xl py-3"
              style={{ backgroundColor: COLORS.bgElevated }}
            >
              <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
                Cancelar
              </Text>
            </Pressable>

            <Pressable
              onPress={handleConfirmDownload}
              className="flex-1 flex-row items-center justify-center rounded-xl py-3"
              style={{ backgroundColor: COLORS.accentOrange }}
            >
              <Download size={15} color={COLORS.bgPrimary} />
              <Text className="ml-1.5 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                Confirmar descarga
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </ScrollView>
  );
}
