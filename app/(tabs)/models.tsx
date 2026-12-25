import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import {
  Cpu,
  Eye,
  FolderPlus,
  HardDrive,
  Play,
  QrCode,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Trash2,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DownloadProgress } from '../../src/components/DownloadProgress';
import { RamBadge } from '../../src/components/RamBadge';
import { COLORS } from '../../src/constants/theme';
import type { ModelRow } from '../../src/services/database';
import { useChatStore } from '../../src/store/useChatStore';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { estimateModelRam, formatBytes } from '../../src/utils/ramEstimator';

export default function ModelsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [importing, setImporting] = useState(false);

  const hardware = useSettingsStore((s) => s.hardware);
  const generationParams = useSettingsStore((s) => s.generationParams);
  const refreshHardware = useSettingsStore((s) => s.refreshHardware);
  const updateGenerationParams = useSettingsStore((s) => s.updateGenerationParams);

  const models = useModelStore((s) => s.models);
  const loadedModelId = useModelStore((s) => s.loadedModelId);
  const loadedKind = useModelStore((s) => s.loadedKind);
  const isLoadingModel = useModelStore((s) => s.isLoadingModel);
  const loadError = useModelStore((s) => s.loadError);
  const downloads = useModelStore((s) => s.downloads);
  const updatesAvailable = useModelStore((s) => s.updatesAvailable);
  const loadLocalModel = useModelStore((s) => s.loadLocalModel);
  const unloadLocalModel = useModelStore((s) => s.unloadLocalModel);
  const importLocalGguf = useModelStore((s) => s.importLocalGguf);
  const attachMmproj = useModelStore((s) => s.attachMmproj);
  const deleteModel = useModelStore((s) => s.deleteModel);
  const enqueueDownload = useModelStore((s) => s.enqueueDownload);

  useEffect(() => {
    void refreshHardware();
  }, [refreshHardware]);

  const handleImportGguf = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      const asset = picked.assets[0];
      setImporting(true);
      const added = await importLocalGguf(asset.uri, asset.name, asset.size ?? undefined);
      Alert.alert(
        'Modelo importado',
        `${added.name} (${formatBytes(added.size_bytes)}) añadido sin duplicar caché.`
      );
    } catch (err) {
      Alert.alert(
        'Error al importar GGUF',
        err instanceof Error ? err.message : 'Verifica que el archivo sea un .gguf válido.'
      );
    } finally {
      setImporting(false);
    }
  };

  const handleAttachMmproj = async (model: ModelRow) => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      const asset = picked.assets[0];
      await attachMmproj(model.id, asset.uri, asset.name, asset.size ?? undefined);
      Alert.alert(
        'Visión (mmproj) vinculada',
        `Proyector ${asset.name} asociado a ${model.name}. Recarga el modelo para activar cámara y galería en el chat.`
      );
    } catch (err) {
      Alert.alert(
        'Error vinculando mmproj',
        err instanceof Error ? err.message : 'No se pudo adjuntar el archivo mmproj.'
      );
    }
  };

  const handleToggleLoad = async (model: ModelRow) => {
    if (useChatStore.getState().isGenerating) {
      await useChatStore.getState().stopGeneration();
    }

    if (loadedKind === 'local' && loadedModelId === model.id) {
      await unloadLocalModel();
      return;
    }

    const freshHw = await refreshHardware();
    const estimate = estimateModelRam(model.size_bytes, freshHw.availableRamGb, {
      n_ctx: generationParams.n_ctx,
      cache_type_k: generationParams.cache_type_k,
      cache_type_v: generationParams.cache_type_v,
      mmprojSizeBytes: model.mmproj_size_bytes ?? 0,
    });

    const proceedLoad = async () => {
      try {
        await loadLocalModel(model.id);
        router.push('/(tabs)/chat');
      } catch (err) {
        Alert.alert(
          'No se pudo cargar en RAM',
          err instanceof Error ? err.message : 'Error inicializando llama.rn.'
        );
      }
    };

    if (estimate.status === 'danger') {
      const actions: Array<{
        text: string;
        style?: 'cancel' | 'destructive' | 'default';
        onPress?: () => void;
      }> = [{ text: 'Cancelar', style: 'cancel' }];

      if (estimate.suggestedParams) {
        const sug = estimate.suggestedParams;
        actions.push({
          text: `Auto-ajustar (ctx ${sug.n_ctx}) y cargar`,
          onPress: () => {
            void (async () => {
              await updateGenerationParams(sug);
              await proceedLoad();
            })();
          },
        });
      }

      actions.push({
        text: 'Cargar igual',
        style: 'destructive',
        onPress: () => void proceedLoad(),
      });

      Alert.alert(
        'Advertencia de memoria (Riesgo OOM)',
        `Este modelo estima ${estimate.estimatedRamGb.toFixed(2)} GB sobre ${estimate.availableRamGb.toFixed(2)} GB asignables. Android podría cerrar la app. ¿Cargar bajo tu responsabilidad?`,
        actions
      );
      return;
    }

    await proceedLoad();
  };

  const handleDelete = (model: ModelRow) => {
    const totalBytes = model.size_bytes + (model.mmproj_size_bytes ?? 0);
    Alert.alert(
      'Eliminar modelo',
      `Se borrará "${model.name}" y sus archivos locales (${formatBytes(totalBytes)}).`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Eliminar',
          style: 'destructive',
          onPress: () => void deleteModel(model.id),
        },
      ]
    );
  };

  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: COLORS.bgPrimary }}
      contentContainerStyle={{
        paddingTop: insets.top + 12,
        paddingHorizontal: 14,
        paddingBottom: 28,
      }}
    >
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-2">
          <Text className="text-xl font-bold" style={{ color: COLORS.textPrimary }}>
            Biblioteca de Modelos
          </Text>
          <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
            Gestiona archivos .gguf en local, controla tu RAM y carga un modelo a la vez.
          </Text>
        </View>
        <Pressable
          onPress={() => void refreshHardware()}
          className="rounded-xl p-2"
          style={{ backgroundColor: COLORS.bgSurface }}
          accessibilityLabel="Actualizar lectura de RAM y disco"
        >
          <RefreshCw size={15} color={COLORS.accentCyan} />
        </Pressable>
      </View>

      {/* Hardware Telemetry Card */}
      <View
        className="mt-4 rounded-2xl p-3.5"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center">
            <Cpu size={16} color={COLORS.accentCyan} />
            <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              {hardware.deviceModel}
            </Text>
          </View>
          <Text className="text-xs font-mono" style={{ color: COLORS.accentCyan }}>
            {hardware.isArm64 ? 'arm64-v8a' : hardware.supportedAbis[0] ?? 'ABI'} · API{' '}
            {hardware.apiLevel || '—'}
          </Text>
        </View>

        <View className="mt-2.5 flex-row flex-wrap gap-3">
          <View
            className="min-w-[44%] flex-1 rounded-xl p-2.5"
            style={{ backgroundColor: COLORS.bgPrimary }}
          >
            <Text className="text-[11px]" style={{ color: COLORS.textSecondary }}>
              RAM Total / Asignable
            </Text>
            <Text
              className="mt-0.5 text-sm font-mono font-bold"
              style={{ color: COLORS.textPrimary }}
            >
              {hardware.totalRamGb.toFixed(1)} GB / {hardware.availableRamGb.toFixed(1)} GB
            </Text>
          </View>
          <View
            className="min-w-[44%] flex-1 rounded-xl p-2.5"
            style={{ backgroundColor: COLORS.bgPrimary }}
          >
            <Text className="text-[11px]" style={{ color: COLORS.textSecondary }}>
              Motor Adaptativo
            </Text>
            <Text
              className="mt-0.5 text-sm font-mono font-bold"
              style={{ color: COLORS.textPrimary }}
            >
              ctx {generationParams.n_ctx} · {generationParams.n_threads}T ·{' '}
              {generationParams.cache_type_k}
            </Text>
          </View>
        </View>

        <View className="mt-2 flex-row items-center justify-between">
          <View className="flex-row items-center">
            <HardDrive size={12} color={COLORS.textSecondary} />
            <Text className="ml-1.5 text-xs" style={{ color: COLORS.textSecondary }}>
              Espacio libre: {hardware.freeDiskGb.toFixed(1)} GB
            </Text>
          </View>
          <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
            Android {hardware.systemVersion}
          </Text>
        </View>
      </View>

      {/* Action Buttons */}
      <View className="mt-3.5 flex-row gap-2.5">
        <Pressable
          onPress={() => void handleImportGguf()}
          disabled={importing}
          className="flex-1 flex-row items-center justify-center rounded-xl py-3"
          style={{ backgroundColor: COLORS.accentCyan }}
        >
          {importing ? (
            <ActivityIndicator size="small" color={COLORS.bgPrimary} />
          ) : (
            <FolderPlus size={16} color={COLORS.bgPrimary} />
          )}
          <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
            {importing ? 'Importando…' : 'Importar .GGUF'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => router.push('/modal/colab-import')}
          className="flex-1 flex-row items-center justify-center rounded-xl py-3"
          style={{
            backgroundColor: COLORS.bgSurface,
            borderWidth: 1,
            borderColor: 'rgba(255, 107, 43, 0.45)',
          }}
        >
          <QrCode size={16} color={COLORS.accentOrange} />
          <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.accentOrange }}>
            Colab QR / URL
          </Text>
        </Pressable>
      </View>

      {loadError ? (
        <View
          className="mt-3 rounded-xl p-3"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.14)',
            borderWidth: 1,
            borderColor: 'rgba(239, 68, 68, 0.35)',
          }}
        >
          <Text className="text-xs" style={{ color: COLORS.statusRed }}>
            {loadError}
          </Text>
        </View>
      ) : null}

      {/* Active Downloads */}
      {downloads.length > 0 ? (
        <View className="mt-4">
          <Text
            className="mb-2 text-xs font-bold uppercase tracking-wider"
            style={{ color: COLORS.textSecondary }}
          >
            Descargas ({downloads.length})
          </Text>
          {downloads.map((task) => (
            <DownloadProgress key={task.id} task={task} />
          ))}
        </View>
      ) : null}

      {/* Local Models List */}
      <View className="mt-4">
        <Text
          className="mb-2.5 text-xs font-bold uppercase tracking-wider"
          style={{ color: COLORS.textSecondary }}
        >
          Modelos Instalados ({models.length})
        </Text>

        {models.length === 0 ? (
          <View
            className="items-center rounded-2xl p-6"
            style={{
              backgroundColor: COLORS.bgSurface,
              borderWidth: 1,
              borderColor: COLORS.borderSubtle,
            }}
          >
            <Text className="text-sm font-semibold" style={{ color: COLORS.textPrimary }}>
              Aún no tienes modelos GGUF locales
            </Text>
            <Text
              className="mt-1 text-center text-xs leading-5"
              style={{ color: COLORS.textSecondary }}
            >
              Importa un archivo .gguf desde tu teléfono, escanea un QR de Google Colab o descarga
              desde Explorar (MiLLM Studio / Hugging Face).
            </Text>
          </View>
        ) : (
          models.map((model) => {
            const isLoaded = loadedKind === 'local' && loadedModelId === model.id;
            const updateCandidate = updatesAvailable[model.id];
            const isStudioOrigin =
              model.origin === 'studio' ||
              model.origin === 'studio-official' ||
              model.origin === 'colab-live' ||
              model.origin === 'colab-custom';

            const estimate = estimateModelRam(model.size_bytes, hardware.availableRamGb, {
              n_ctx: generationParams.n_ctx,
              cache_type_k: generationParams.cache_type_k,
              cache_type_v: generationParams.cache_type_v,
              mmprojSizeBytes: model.mmproj_size_bytes ?? 0,
            });

            return (
              <View
                key={model.id}
                className="mb-3 rounded-2xl p-3.5"
                style={{
                  backgroundColor: COLORS.bgSurface,
                  borderWidth: 1,
                  borderColor: isLoaded ? COLORS.accentCyan : COLORS.borderSubtle,
                }}
              >
                <View className="flex-row items-start justify-between">
                  <View className="flex-1 pr-2">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <Text className="text-sm font-bold" style={{ color: COLORS.textPrimary }}>
                        {model.name}
                      </Text>
                      {isLoaded ? (
                        <View
                          className="rounded-full px-2 py-0.5"
                          style={{ backgroundColor: 'rgba(0, 229, 255, 0.16)' }}
                        >
                          <Text
                            className="text-[10px] font-bold"
                            style={{ color: COLORS.accentCyan }}
                          >
                            EN RAM
                          </Text>
                        </View>
                      ) : null}
                      {updateCandidate ? (
                        <Pressable
                          onPress={() => {
                            try {
                              enqueueDownload({
                                modelId: updateCandidate.id,
                                name: updateCandidate.name,
                                version: updateCandidate.version,
                                origin: updateCandidate.origin,
                                quant: updateCandidate.quant,
                                url: updateCandidate.url,
                                sizeBytes: updateCandidate.size_bytes,
                                sha256: updateCandidate.sha256,
                                chatTemplate: String(updateCandidate.chat_template),
                                recommendedParamsJson: JSON.stringify(
                                  updateCandidate.recommended_params ?? {}
                                ),
                                mmprojUrl: updateCandidate.mmproj_url,
                                mmprojSha256: updateCandidate.mmproj_sha256,
                                mmprojSizeBytes: updateCandidate.mmproj_size_bytes,
                              });
                            } catch (err) {
                              Alert.alert(
                                'Error actualizando',
                                err instanceof Error
                                  ? err.message
                                  : 'No se pudo iniciar la actualización.'
                              );
                            }
                          }}
                          className="flex-row items-center rounded-full px-2 py-0.5"
                          style={{ backgroundColor: 'rgba(255, 107, 43, 0.2)' }}
                        >
                          <RefreshCw size={10} color={COLORS.accentOrange} />
                          <Text
                            className="ml-1 text-[10px] font-bold"
                            style={{ color: COLORS.accentOrange }}
                          >
                            Actualizar v{updateCandidate.version}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    <View className="mt-1 flex-row flex-wrap items-center gap-2">
                      <Text
                        className="text-[11px] font-semibold"
                        style={{ color: isStudioOrigin ? COLORS.accentOrange : COLORS.accentCyan }}
                      >
                        {model.origin}
                      </Text>
                      <Text className="text-[11px] font-mono" style={{ color: COLORS.textSecondary }}>
                        {model.quant ?? 'GGUF'} · {formatBytes(model.size_bytes)} · plantilla:{' '}
                        {model.chat_template || 'auto'}
                      </Text>
                    </View>

                    {model.mmproj_path ? (
                      <View className="mt-1 flex-row items-center">
                        <Eye size={12} color={COLORS.statusGreen} />
                        <Text className="ml-1 text-[11px]" style={{ color: COLORS.statusGreen }}>
                          Visión mmproj lista
                          {model.mmproj_size_bytes
                            ? ` (${formatBytes(model.mmproj_size_bytes)})`
                            : ''}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <Pressable
                    onPress={() => handleDelete(model)}
                    className="rounded-lg p-1.5"
                    style={{ backgroundColor: COLORS.bgElevated }}
                    accessibilityLabel="Eliminar modelo"
                  >
                    <Trash2 size={15} color={COLORS.statusRed} />
                  </Pressable>
                </View>

                <View className="mt-2.5">
                  <RamBadge
                    estimate={estimate}
                    onAutoAdjust={(suggested) => void updateGenerationParams(suggested)}
                  />
                </View>

                <View className="mt-3 flex-row items-center gap-2">
                  <Pressable
                    onPress={() => void handleToggleLoad(model)}
                    disabled={isLoadingModel}
                    className="flex-1 flex-row items-center justify-center rounded-xl py-2.5"
                    style={{
                      backgroundColor: isLoaded ? COLORS.bgElevated : COLORS.accentCyan,
                      borderWidth: isLoaded ? 1 : 0,
                      borderColor: COLORS.statusRed,
                    }}
                  >
                    {isLoadingModel ? (
                      <ActivityIndicator
                        size="small"
                        color={isLoaded ? COLORS.textPrimary : COLORS.bgPrimary}
                      />
                    ) : isLoaded ? (
                      <Square size={14} color={COLORS.statusRed} />
                    ) : (
                      <Play size={14} color={COLORS.bgPrimary} />
                    )}
                    <Text
                      className="ml-1.5 text-xs font-bold"
                      style={{ color: isLoaded ? COLORS.statusRed : COLORS.bgPrimary }}
                    >
                      {isLoaded ? 'Descargar de RAM' : 'Cargar en RAM'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() =>
                      router.push({
                        pathname: '/modal/model-settings',
                        params: { modelId: model.id },
                      })
                    }
                    className="rounded-xl p-2.5"
                    style={{ backgroundColor: COLORS.bgElevated }}
                    accessibilityLabel="Ajustes de inferencia"
                  >
                    <SlidersHorizontal size={16} color={COLORS.textPrimary} />
                  </Pressable>

                  <Pressable
                    onPress={() => void handleAttachMmproj(model)}
                    className="rounded-xl p-2.5"
                    style={{ backgroundColor: COLORS.bgElevated }}
                    accessibilityLabel="Vincular o reemplazar proyector mmproj"
                  >
                    <Eye
                      size={16}
                      color={model.mmproj_path ? COLORS.statusGreen : COLORS.textSecondary}
                    />
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </View>
    </ScrollView>
  );
}
