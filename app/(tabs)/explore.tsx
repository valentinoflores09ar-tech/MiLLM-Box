import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Eye,
  QrCode,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DownloadProgress } from '../../src/components/DownloadProgress';
import { RamBadge } from '../../src/components/RamBadge';
import { COLORS } from '../../src/constants/theme';
import {
  HF_FILTER_CHIPS,
  STARTER_HF_REPOS,
  filterGgufFilesByChip,
  inspectHuggingFaceRepo,
  searchHuggingFaceGguf,
  type HfFilterChipId,
  type HfGgufFile,
  type HfModelSummary,
  type HfRepoInspectResult,
} from '../../src/services/huggingface';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import type { CatalogModel } from '../../src/sync/types';
import { estimateModelRam, formatBytes } from '../../src/utils/ramEstimator';

export default function ExploreScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);
  const params = useLocalSearchParams<{ tab?: string; modelId?: string; quant?: string }>();

  const [activeHub, setActiveHub] = useState<'studio' | 'huggingface'>(
    params.tab === 'studio' || Boolean(params.modelId) ? 'studio' : 'huggingface'
  );
  const [highlightedModelId, setHighlightedModelId] = useState<string | null>(
    params.modelId ?? null
  );
  const [highlightedQuant, setHighlightedQuant] = useState<string>(
    (params.quant ?? '').trim().toUpperCase()
  );

  // Hugging Face state
  const [hfQuery, setHfQuery] = useState('');
  const [hfChip, setHfChip] = useState<HfFilterChipId>('all');
  const [hfResults, setHfResults] = useState<HfModelSummary[]>([]);
  const [hfLoading, setHfLoading] = useState(false);
  const [hfError, setHfError] = useState<string | null>(null);
  const [expandedRepoId, setExpandedRepoId] = useState<string | null>(null);
  const [repoDetails, setRepoDetails] = useState<Record<string, HfRepoInspectResult>>({});
  const [inspectingRepoId, setInspectingRepoId] = useState<string | null>(null);
  const [includeMmproj, setIncludeMmproj] = useState(true);

  const hardware = useSettingsStore((s) => s.hardware);
  const generationParams = useSettingsStore((s) => s.generationParams);
  const updateGenerationParams = useSettingsStore((s) => s.updateGenerationParams);

  const localModels = useModelStore((s) => s.models);
  const downloads = useModelStore((s) => s.downloads);
  const studioCatalog = useModelStore((s) => s.studioCatalog);
  const catalogSource = useModelStore((s) => s.catalogSource);
  const catalogError = useModelStore((s) => s.catalogError);
  const isSyncingCatalog = useModelStore((s) => s.isSyncingCatalog);
  const updatesAvailable = useModelStore((s) => s.updatesAvailable);
  const syncCatalog = useModelStore((s) => s.syncCatalog);
  const enqueueDownload = useModelStore((s) => s.enqueueDownload);

  useEffect(() => {
    if (params.modelId) {
      setActiveHub('studio');
      setHighlightedModelId(params.modelId);
      setHighlightedQuant((params.quant ?? '').trim().toUpperCase());
      void syncCatalog(false);
    }
  }, [params.modelId, params.quant, syncCatalog]);

  const runHfSearch = async (queryText: string, chipId: HfFilterChipId) => {
    setHfLoading(true);
    setHfError(null);
    try {
      const results = await searchHuggingFaceGguf(queryText, chipId);
      setHfResults(results);
    } catch (err) {
      setHfError(err instanceof Error ? err.message : 'Error buscando en Hugging Face.');
    } finally {
      setHfLoading(false);
    }
  };

  useEffect(() => {
    if (activeHub === 'huggingface' && hfResults.length === 0 && !hfLoading) {
      void runHfSearch('', 'all');
    }
  }, [activeHub, hfResults.length, hfLoading]);

  const handleExpandRepo = async (repoId: string) => {
    if (expandedRepoId === repoId) {
      setExpandedRepoId(null);
      return;
    }
    setExpandedRepoId(repoId);
    if (repoDetails[repoId]) return;

    setInspectingRepoId(repoId);
    try {
      const details = await inspectHuggingFaceRepo(repoId);
      setRepoDetails((prev) => ({ ...prev, [repoId]: details }));
    } catch (err) {
      Alert.alert(
        'Error inspeccionando repositorio',
        err instanceof Error ? err.message : 'No se pudo obtener tree/main.'
      );
    } finally {
      setInspectingRepoId(null);
    }
  };

  const handleDownloadCatalogModel = (model: CatalogModel) => {
    if (model.status !== 'available' || !model.url) {
      Alert.alert('Próximamente', `${model.name} aún no está publicado para descarga.`);
      return;
    }

    const estimate = estimateModelRam(model.size_bytes, hardware.availableRamGb, {
      n_ctx: model.recommended_params?.n_ctx ?? generationParams.n_ctx,
      cache_type_k: model.recommended_params?.cache_type_k ?? generationParams.cache_type_k,
      cache_type_v: model.recommended_params?.cache_type_v ?? generationParams.cache_type_v,
      mmprojSizeBytes: model.mmproj_size_bytes,
    });

    const start = () => {
      try {
        enqueueDownload({
          modelId: model.id,
          name: model.name,
          version: model.version,
          origin: model.origin,
          quant: model.quant,
          url: model.url,
          sizeBytes: model.size_bytes,
          sha256: model.sha256,
          chatTemplate: String(model.chat_template || 'millm'),
          recommendedParamsJson: JSON.stringify(model.recommended_params ?? {}),
          mmprojUrl: model.mmproj_url,
          mmprojSha256: model.mmproj_sha256,
          mmprojSizeBytes: model.mmproj_size_bytes,
        });
      } catch (err) {
        Alert.alert(
          'Descarga bloqueada',
          err instanceof Error ? err.message : 'URL inválida.'
        );
      }
    };

    if (estimate.status === 'danger') {
      Alert.alert(
        'Riesgo de falta de memoria (OOM)',
        `RAM estimada: ${estimate.estimatedRamGb.toFixed(2)} GB sobre ${estimate.availableRamGb.toFixed(2)} GB disponibles. ¿Descargar bajo tu responsabilidad?`,
        [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Descargar igual', style: 'destructive', onPress: start },
        ]
      );
      return;
    }

    start();
  };

  const handleQuickPickRepo = (item: { repoId: string; label: string }) => {
    setHfResults((prev) => {
      if (prev.some((r) => r.id === item.repoId)) {
        return prev;
      }
      const [author, ...rest] = item.repoId.split('/');
      const stub: HfModelSummary = {
        id: item.repoId,
        author: author || 'hf',
        modelName: rest.join('/') || item.label,
        downloads: 0,
        likes: 0,
        tags: ['gguf'],
      };
      return [stub, ...prev];
    });
    if (expandedRepoId !== item.repoId) {
      void handleExpandRepo(item.repoId);
    }
  };

  const handleDownloadHfFile = (repo: HfRepoInspectResult, file: HfGgufFile) => {
    const mmproj = includeMmproj ? repo.recommendedMmproj : null;
    const estimate = estimateModelRam(file.sizeBytes, hardware.availableRamGb, {
      n_ctx: generationParams.n_ctx,
      cache_type_k: generationParams.cache_type_k,
      cache_type_v: generationParams.cache_type_v,
      mmprojSizeBytes: mmproj?.sizeBytes,
    });

    const start = () => {
      try {
        const cleanId = `hf-${repo.repoId}-${file.filename.replace(/\.gguf$/i, '')}`
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 96);
        enqueueDownload({
          modelId: cleanId,
          name: `${repo.repoId.split('/').pop() ?? repo.repoId} (${file.quant})`,
          version: '1.0.0',
          origin: 'huggingface',
          quant: file.quant,
          url: file.downloadUrl,
          sizeBytes: file.sizeBytes,
          sha256: file.sha256,
          chatTemplate: repo.chatTemplate,
          mmprojUrl: mmproj?.downloadUrl,
          mmprojSha256: mmproj?.sha256,
          mmprojSizeBytes: mmproj?.sizeBytes,
        });
        scrollRef.current?.scrollTo({ y: 0, animated: true });
      } catch (err) {
        Alert.alert(
          'Error de descarga',
          err instanceof Error ? err.message : 'No se pudo iniciar la descarga.'
        );
      }
    };

    if (estimate.status === 'danger') {
      Alert.alert(
        'Advertencia OOM',
        `${file.filename} estima ${estimate.estimatedRamGb.toFixed(2)} GB sobre ${estimate.availableRamGb.toFixed(2)} GB asignables. ¿Descargar igualmente?`,
        [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Descargar bajo mi riesgo', style: 'destructive', onPress: start },
        ]
      );
      return;
    }

    start();
  };

  const sourceLabel =
    catalogSource === 'etag-304'
      ? 'ETag 304 · Sin cambios'
      : catalogSource === 'network'
        ? 'Sincronizado en línea'
        : catalogSource === 'offline-cache'
          ? 'Modo Offline (SQLite)'
          : 'Catálogo base offline';

  return (
    <ScrollView
      ref={scrollRef}
      className="flex-1"
      style={{ backgroundColor: COLORS.bgPrimary }}
      contentContainerStyle={{
        paddingTop: insets.top + 12,
        paddingHorizontal: 14,
        paddingBottom: 28,
      }}
    >
      {/* Header */}
      <View className="flex-row items-center justify-between">
        <View>
          <Text className="text-xl font-bold" style={{ color: COLORS.textPrimary }}>
            Explorar Hub
          </Text>
          <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
            MiLLM Studio oficial + Hugging Face GGUF con Semáforo de RAM.
          </Text>
        </View>
        <Pressable
          onPress={() => router.push('/modal/colab-import')}
          className="flex-row items-center rounded-xl px-3 py-2"
          style={{
            backgroundColor: COLORS.bgSurface,
            borderWidth: 1,
            borderColor: 'rgba(255, 107, 43, 0.45)',
          }}
        >
          <QrCode size={15} color={COLORS.accentOrange} />
          <Text className="ml-1.5 text-xs font-bold" style={{ color: COLORS.accentOrange }}>
            QR
          </Text>
        </Pressable>
      </View>

      {/* Dual Hub Switcher */}
      <View
        className="mt-4 flex-row rounded-xl p-1"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <Pressable
          onPress={() => setActiveHub('studio')}
          className="flex-1 items-center rounded-lg py-2"
          style={{
            backgroundColor: activeHub === 'studio' ? COLORS.bgElevated : 'transparent',
          }}
        >
          <Text
            className="text-xs font-bold"
            style={{
              color: activeHub === 'studio' ? COLORS.accentOrange : COLORS.textSecondary,
            }}
          >
            MiLLM Studio
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setActiveHub('huggingface')}
          className="flex-1 items-center rounded-lg py-2"
          style={{
            backgroundColor: activeHub === 'huggingface' ? COLORS.bgElevated : 'transparent',
          }}
        >
          <Text
            className="text-xs font-bold"
            style={{
              color: activeHub === 'huggingface' ? COLORS.accentCyan : COLORS.textSecondary,
            }}
          >
            Hugging Face Hub
          </Text>
        </Pressable>
      </View>

      {/* Active Downloads Strip */}
      {downloads.length > 0 ? (
        <View className="mt-3">
          {downloads.slice(0, 3).map((task) => (
            <DownloadProgress key={task.id} task={task} />
          ))}
        </View>
      ) : null}

      {/* TAB 1: MiLLM Studio Unified Catalog */}
      {activeHub === 'studio' ? (
        <View className="mt-4">
          <View className="mb-3 flex-row items-center justify-between">
            <View className="flex-row items-center">
              <Sparkles size={14} color={COLORS.accentOrange} />
              <Text className="ml-1.5 text-xs" style={{ color: COLORS.textSecondary }}>
                {sourceLabel}
              </Text>
            </View>
            <Pressable
              onPress={() => void syncCatalog(true)}
              disabled={isSyncingCatalog}
              className="flex-row items-center rounded-lg px-2.5 py-1.5"
              style={{ backgroundColor: COLORS.bgSurface }}
            >
              {isSyncingCatalog ? (
                <ActivityIndicator size="small" color={COLORS.accentCyan} />
              ) : (
                <RefreshCw size={13} color={COLORS.accentCyan} />
              )}
              <Text className="ml-1.5 text-xs font-semibold" style={{ color: COLORS.accentCyan }}>
                Sincronizar
              </Text>
            </Pressable>
          </View>

          {catalogError ? (
            <Text className="mb-2.5 text-xs" style={{ color: COLORS.statusYellow }}>
              Aviso offline: {catalogError}
            </Text>
          ) : null}

          {studioCatalog.models.length === 0 ||
          studioCatalog.models.every((m) => m.status !== 'available' || !m.url) ? (
            <View
              className="mb-3 rounded-2xl p-4"
              style={{
                backgroundColor: 'rgba(0, 229, 255, 0.08)',
                borderWidth: 1,
                borderColor: 'rgba(0, 229, 255, 0.35)',
              }}
            >
              <View className="flex-row items-center">
                <Search size={16} color={COLORS.accentCyan} />
                <Text
                  className="ml-2 flex-1 text-sm font-bold"
                  style={{ color: COLORS.textPrimary }}
                >
                  Modelos GGUF listos para probar hoy
                </Text>
              </View>
              <Text className="mt-1.5 text-xs leading-5" style={{ color: COLORS.textSecondary }}>
                Los modelos oficiales MiLLM-ES se están preparando. Mientras tanto podés descargar
                modelos GGUF ligeros y funcionales al instante desde Hugging Face Hub.
              </Text>
              <Pressable
                onPress={() => setActiveHub('huggingface')}
                className="mt-3 flex-row items-center justify-center rounded-xl py-2.5"
                style={{ backgroundColor: COLORS.accentCyan }}
              >
                <Download size={15} color={COLORS.bgPrimary} />
                <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                  Ir a Hugging Face Hub
                </Text>
              </Pressable>
            </View>
          ) : null}

          {studioCatalog.models.map((model) => {
            const matchesId = highlightedModelId === model.id;
            const matchesPrefixAndQuant =
              Boolean(highlightedModelId) &&
              Boolean(highlightedQuant) &&
              model.id.toLowerCase().includes(highlightedModelId!.toLowerCase()) &&
              model.quant.toUpperCase() === highlightedQuant;
            const isHighlighted =
              (matchesId && (!highlightedQuant || model.quant.toUpperCase() === highlightedQuant)) ||
              matchesPrefixAndQuant;

            const isInstalled = localModels.some((m) => m.id === model.id);
            const hasUpdate = Boolean(updatesAvailable[model.id]);
            const isComingSoon = model.status === 'coming_soon' || !model.url;
            const estimate = estimateModelRam(model.size_bytes, hardware.availableRamGb, {
              n_ctx: model.recommended_params?.n_ctx ?? generationParams.n_ctx,
              cache_type_k: model.recommended_params?.cache_type_k ?? generationParams.cache_type_k,
              cache_type_v: model.recommended_params?.cache_type_v ?? generationParams.cache_type_v,
              mmprojSizeBytes: model.mmproj_size_bytes,
            });

            return (
              <View
                key={model.id}
                className="mb-3 rounded-2xl p-3.5"
                style={{
                  backgroundColor: COLORS.bgSurface,
                  borderWidth: isHighlighted ? 2 : 1,
                  borderColor: isHighlighted ? COLORS.accentOrange : COLORS.borderSubtle,
                }}
              >
                <View className="flex-row items-start justify-between">
                  <View className="flex-1 pr-2">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <Text className="text-sm font-bold" style={{ color: COLORS.textPrimary }}>
                        {model.name}
                      </Text>
                      <View
                        className="rounded-full px-2 py-0.5"
                        style={{ backgroundColor: 'rgba(255, 107, 43, 0.16)' }}
                      >
                        <Text
                          className="text-[10px] font-bold"
                          style={{ color: COLORS.accentOrange }}
                        >
                          {model.origin}
                        </Text>
                      </View>
                      {hasUpdate ? (
                        <View
                          className="rounded-full px-2 py-0.5"
                          style={{ backgroundColor: 'rgba(0, 229, 255, 0.16)' }}
                        >
                          <Text
                            className="text-[10px] font-bold"
                            style={{ color: COLORS.accentCyan }}
                          >
                            ACTUALIZAR
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text className="mt-1 text-xs leading-5" style={{ color: COLORS.textSecondary }}>
                      {model.description}
                    </Text>
                  </View>
                </View>

                <View className="mt-2 flex-row flex-wrap items-center gap-3">
                  <Text className="text-xs font-mono" style={{ color: COLORS.textSecondary }}>
                    v{model.version} · {model.quant} · {formatBytes(model.size_bytes)}
                  </Text>
                </View>

                <View className="mt-2.5">
                  <RamBadge
                    estimate={estimate}
                    onAutoAdjust={(suggested) => void updateGenerationParams(suggested)}
                  />
                </View>

                <View className="mt-3">
                  {isComingSoon ? (
                    <View
                      className="flex-row items-center justify-center rounded-xl py-2.5"
                      style={{ backgroundColor: COLORS.bgElevated }}
                    >
                      <Clock size={14} color={COLORS.textSecondary} />
                      <Text
                        className="ml-1.5 text-xs font-semibold"
                        style={{ color: COLORS.textSecondary }}
                      >
                        Próximamente en MiLLM Studio
                      </Text>
                    </View>
                  ) : (
                    <Pressable
                      onPress={() => handleDownloadCatalogModel(model)}
                      className="flex-row items-center justify-center rounded-xl py-2.5"
                      style={{
                        backgroundColor: hasUpdate
                          ? COLORS.accentOrange
                          : isInstalled
                            ? COLORS.bgElevated
                            : COLORS.accentCyan,
                      }}
                    >
                      <Download
                        size={15}
                        color={isInstalled && !hasUpdate ? COLORS.textPrimary : COLORS.bgPrimary}
                      />
                      <Text
                        className="ml-1.5 text-xs font-bold"
                        style={{
                          color:
                            isInstalled && !hasUpdate ? COLORS.textPrimary : COLORS.bgPrimary,
                        }}
                      >
                        {hasUpdate
                          ? `Actualizar a v${model.version}`
                          : isInstalled
                            ? 'Re-descargar GGUF'
                            : 'Descargar GGUF'}
                      </Text>
                    </Pressable>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      ) : (
        /* TAB 2: Hugging Face Hub Search */
        <View className="mt-4">
          <View className="flex-row items-center gap-2">
            <View
              className="flex-1 flex-row items-center rounded-xl px-3"
              style={{
                backgroundColor: COLORS.bgSurface,
                borderWidth: 1,
                borderColor: COLORS.borderSubtle,
              }}
            >
              <Search size={16} color={COLORS.textSecondary} />
              <TextInput
                value={hfQuery}
                onChangeText={setHfQuery}
                onSubmitEditing={() => void runHfSearch(hfQuery, hfChip)}
                placeholder="Buscar modelos GGUF (ej. Qwen2.5, Llama3, LFM2.5-VL)…"
                placeholderTextColor={COLORS.textSecondary}
                returnKeyType="search"
                className="ml-2 flex-1 py-2.5 text-xs"
                style={{ color: COLORS.textPrimary }}
              />
            </View>
            <Pressable
              onPress={() => void runHfSearch(hfQuery, hfChip)}
              className="rounded-xl px-3.5 py-2.5"
              style={{ backgroundColor: COLORS.accentCyan }}
            >
              <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                Buscar
              </Text>
            </Pressable>
          </View>

          {/* 6 Quick Filter Chips from SPEC §6 */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            className="mt-3"
            contentContainerStyle={{ gap: 8 }}
          >
            {HF_FILTER_CHIPS.map((chip) => {
              const active = hfChip === chip.id;
              return (
                <Pressable
                  key={chip.id}
                  onPress={() => {
                    setHfChip(chip.id);
                    void runHfSearch(hfQuery, chip.id);
                  }}
                  className="rounded-full px-3 py-1.5"
                  style={{
                    backgroundColor: active ? COLORS.accentCyan : COLORS.bgElevated,
                  }}
                >
                  <Text
                    className="text-xs font-semibold"
                    style={{ color: active ? COLORS.bgPrimary : COLORS.textPrimary }}
                  >
                    {chip.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View className="mt-3">
            <Text
              className="mb-1.5 text-[11px] font-bold uppercase tracking-wider"
              style={{ color: COLORS.textSecondary }}
            >
              Recomendados para Android (4 GB RAM)
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
            >
              {STARTER_HF_REPOS.map((item) => (
                <Pressable
                  key={item.repoId}
                  onPress={() => handleQuickPickRepo(item)}
                  className="rounded-xl px-3 py-2"
                  style={{
                    backgroundColor: COLORS.bgSurface,
                    borderWidth: 1,
                    borderColor:
                      expandedRepoId === item.repoId
                        ? COLORS.accentCyan
                        : 'rgba(0, 229, 255, 0.35)',
                  }}
                >
                  <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
                    {item.label}
                  </Text>
                  <Text className="text-[10px] font-mono" style={{ color: COLORS.accentCyan }}>
                    {item.sizeHint} · ver GGUF
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>

          {hfError ? (
            <Text className="mt-3 text-xs" style={{ color: COLORS.statusRed }}>
              {hfError}
            </Text>
          ) : null}

          {hfLoading ? (
            <View className="items-center py-10">
              <ActivityIndicator size="large" color={COLORS.accentCyan} />
              <Text className="mt-2 text-xs" style={{ color: COLORS.textSecondary }}>
                Consultando Hugging Face Hub…
              </Text>
            </View>
          ) : (
            <View className="mt-3">
              {hfResults.map((repo) => {
                const isExpanded = expandedRepoId === repo.id;
                const details = repoDetails[repo.id];
                const isInspecting = inspectingRepoId === repo.id;
                const visibleFiles = details
                  ? filterGgufFilesByChip(details.ggufFiles, hfChip)
                  : [];

                return (
                  <View
                    key={repo.id}
                    className="mb-2.5 overflow-hidden rounded-2xl"
                    style={{
                      backgroundColor: COLORS.bgSurface,
                      borderWidth: 1,
                      borderColor: isExpanded ? COLORS.accentCyan : COLORS.borderSubtle,
                    }}
                  >
                    <Pressable
                      onPress={() => void handleExpandRepo(repo.id)}
                      className="flex-row items-center justify-between p-3.5"
                    >
                      <View className="flex-1 pr-2">
                        <Text
                          numberOfLines={1}
                          className="text-sm font-bold"
                          style={{ color: COLORS.textPrimary }}
                        >
                          {repo.modelName}
                        </Text>
                        <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
                          {repo.author} · {repo.downloads.toLocaleString()} descargas · ★{' '}
                          {repo.likes}
                        </Text>
                      </View>
                      {isExpanded ? (
                        <ChevronDown size={18} color={COLORS.accentCyan} />
                      ) : (
                        <ChevronRight size={18} color={COLORS.textSecondary} />
                      )}
                    </Pressable>

                    {isExpanded ? (
                      <View
                        className="border-t p-3"
                        style={{
                          borderTopColor: COLORS.borderSubtle,
                          backgroundColor: COLORS.bgPrimary,
                        }}
                      >
                        {isInspecting ? (
                          <View className="items-center py-4">
                            <ActivityIndicator size="small" color={COLORS.accentCyan} />
                            <Text className="mt-1 text-xs" style={{ color: COLORS.textSecondary }}>
                              Inspeccionando archivos .gguf y mmproj…
                            </Text>
                          </View>
                        ) : details ? (
                          <>
                            {details.recommendedMmproj ? (
                              <Pressable
                                onPress={() => setIncludeMmproj((v) => !v)}
                                className="mb-2.5 flex-row items-center justify-between rounded-xl px-3 py-2"
                                style={{
                                  backgroundColor: COLORS.bgSurface,
                                  borderWidth: 1,
                                  borderColor: includeMmproj
                                    ? COLORS.statusGreen
                                    : COLORS.borderSubtle,
                                }}
                              >
                                <View className="flex-1 flex-row items-center pr-2">
                                  <Eye size={14} color={COLORS.statusGreen} />
                                  <Text
                                    numberOfLines={1}
                                    className="ml-2 text-xs font-semibold"
                                    style={{ color: COLORS.textPrimary }}
                                  >
                                    Auto-vincular Visión: {details.recommendedMmproj.filename}
                                  </Text>
                                </View>
                                <Text
                                  className="text-xs font-bold"
                                  style={{
                                    color: includeMmproj
                                      ? COLORS.statusGreen
                                      : COLORS.textSecondary,
                                  }}
                                >
                                  {includeMmproj ? 'SÍ' : 'NO'}
                                </Text>
                              </Pressable>
                            ) : null}

                            {details.ggufFiles.length === 0 ? (
                              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                                No se encontraron archivos .gguf compatibles en main.
                              </Text>
                            ) : visibleFiles.length === 0 ? (
                              <View className="rounded-xl p-3" style={{ backgroundColor: COLORS.bgSurface }}>
                                <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                                  Este repositorio no tiene cuantizaciones en el rango{' '}
                                  {hfChip === 'under-1gb' ? '< 1 GB' : '1–2 GB'}.
                                </Text>
                                <Pressable
                                  onPress={() => setHfChip('all')}
                                  className="mt-2 self-start rounded-lg px-3 py-1.5"
                                  style={{ backgroundColor: COLORS.bgElevated }}
                                >
                                  <Text
                                    className="text-xs font-bold"
                                    style={{ color: COLORS.accentCyan }}
                                  >
                                    Mostrar todas las cuantizaciones ({details.ggufFiles.length})
                                  </Text>
                                </Pressable>
                              </View>
                            ) : (
                              visibleFiles.slice(0, 14).map((file) => {
                                const estimate = estimateModelRam(
                                  file.sizeBytes,
                                  hardware.availableRamGb,
                                  {
                                    n_ctx: generationParams.n_ctx,
                                    cache_type_k: generationParams.cache_type_k,
                                    cache_type_v: generationParams.cache_type_v,
                                    mmprojSizeBytes: includeMmproj
                                      ? details.recommendedMmproj?.sizeBytes
                                      : 0,
                                  }
                                );

                                return (
                                  <View
                                    key={file.path}
                                    className="mb-2 rounded-xl p-2.5"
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
                                          className="text-xs font-bold"
                                          style={{ color: COLORS.textPrimary }}
                                        >
                                          {file.filename}
                                        </Text>
                                        <Text
                                          className="mt-0.5 text-[11px] font-mono"
                                          style={{ color: COLORS.textSecondary }}
                                        >
                                          {file.quant} · {formatBytes(file.sizeBytes)}
                                        </Text>
                                      </View>

                                      <Pressable
                                        onPress={() => handleDownloadHfFile(details, file)}
                                        className="flex-row items-center rounded-lg px-3 py-1.5"
                                        style={{ backgroundColor: COLORS.accentCyan }}
                                      >
                                        <Download size={13} color={COLORS.bgPrimary} />
                                        <Text
                                          className="ml-1 text-xs font-bold"
                                          style={{ color: COLORS.bgPrimary }}
                                        >
                                          Bajar
                                        </Text>
                                      </Pressable>
                                    </View>

                                    <View className="mt-2">
                                      <RamBadge
                                        estimate={estimate}
                                        compact
                                        onAutoAdjust={(s) => void updateGenerationParams(s)}
                                      />
                                    </View>
                                  </View>
                                );
                              })
                            )}
                          </>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
}
