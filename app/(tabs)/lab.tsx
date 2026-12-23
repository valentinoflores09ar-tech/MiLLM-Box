import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import {
  CheckCircle2,
  Gauge,
  GitCompare,
  KeyRound,
  Plus,
  Server,
  Sparkles,
  Trash2,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../../src/constants/theme';
import { localLlamaEngine } from '../../src/engine/localLlama';
import type { RemoteProviderId } from '../../src/engine/types';
import { listBenchmarks, type BenchmarkRow } from '../../src/services/database';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';

const PROVIDER_TABS: Array<{ id: RemoteProviderId; short: string }> = [
  { id: 'openai', short: 'OpenAI' },
  { id: 'gemini', short: 'Gemini' },
  { id: 'deepseek', short: 'DeepSeek' },
  { id: 'millm-lan', short: 'millm.exe LAN' },
  { id: 'custom', short: 'Custom' },
];

export default function LabScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const profiles = useSettingsStore((s) => s.profiles);
  const activeProfileId = useSettingsStore((s) => s.activeProfileId);
  const remoteProviders = useSettingsStore((s) => s.remoteProviders);
  const activeRemoteProvider = useSettingsStore((s) => s.activeRemoteProvider);
  const providerKeyConfigured = useSettingsStore((s) => s.providerKeyConfigured);
  const hasHfToken = useSettingsStore((s) => s.hasHfToken);

  const setActiveProfile = useSettingsStore((s) => s.setActiveProfile);
  const saveProfile = useSettingsStore((s) => s.saveProfile);
  const deleteProfile = useSettingsStore((s) => s.deleteProfile);
  const updateRemoteProvider = useSettingsStore((s) => s.updateRemoteProvider);
  const setActiveRemoteProvider = useSettingsStore((s) => s.setActiveRemoteProvider);
  const saveApiKey = useSettingsStore((s) => s.saveApiKey);
  const saveHfAccessToken = useSettingsStore((s) => s.saveHfAccessToken);

  const loadedKind = useModelStore((s) => s.loadedKind);
  const loadedLabel = useModelStore((s) => s.loadedLabel);
  const activateRemoteModel = useModelStore((s) => s.activateRemoteModel);

  // Benchmark state
  const [benchmarks, setBenchmarks] = useState<BenchmarkRow[]>([]);
  const [runningBench, setRunningBench] = useState(false);
  const [benchPreview, setBenchPreview] = useState('');

  // Custom profile form
  const [showNewProfile, setShowNewProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfilePrompt, setNewProfilePrompt] = useState('');
  const [newProfileTemp, setNewProfileTemp] = useState('0.7');

  // Secret inputs (never pre-filled from SecureStore for security)
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [hfTokenDraft, setHfTokenDraft] = useState('');

  const currentProvider = remoteProviders[activeRemoteProvider];

  const loadBenchHistory = async () => {
    const rows = await listBenchmarks(15);
    setBenchmarks(rows);
  };

  useEffect(() => {
    void loadBenchHistory();
  }, []);

  const handleRunBenchmark = async () => {
    if (loadedKind !== 'local') {
      Alert.alert(
        'Modelo local requerido',
        'Carga primero un modelo .gguf desde la pestaña Modelos para medir el benchmark estándar de 128 tokens.'
      );
      return;
    }

    setRunningBench(true);
    setBenchPreview('');
    try {
      const stats = await localLlamaEngine.runStandardBenchmark((tok) => {
        setBenchPreview((prev) => (prev + tok).slice(-240));
      });
      await loadBenchHistory();
      Alert.alert(
        'Benchmark 128 tokens completado',
        `${stats.tokensPerSecond.toFixed(1)} tok/s · TTFT ${stats.ttftMs} ms · RAM ${stats.ramUsedMb} MB`
      );
    } catch (err) {
      Alert.alert(
        'Error en benchmark',
        err instanceof Error ? err.message : 'No se pudo completar el benchmark.'
      );
    } finally {
      setRunningBench(false);
    }
  };

  const handleCreateProfile = async () => {
    const name = newProfileName.trim();
    const prompt = newProfilePrompt.trim();
    if (!name || !prompt) {
      Alert.alert('Campos requeridos', 'Ingresa nombre y System Prompt para el perfil.');
      return;
    }
    const temp = Number.parseFloat(newProfileTemp);
    const clampedTemp = Number.isFinite(temp) ? Math.min(2, Math.max(0, temp)) : 0.7;

    await saveProfile({
      id: `profile-${Date.now()}`,
      name,
      system_prompt: prompt,
      default_model_id: null,
      params_json: JSON.stringify({ temperature: clampedTemp }),
      created_at: Date.now(),
    });
    setNewProfileName('');
    setNewProfilePrompt('');
    setNewProfileTemp('0.7');
    setShowNewProfile(false);
  };

  const handleSaveProviderKey = async () => {
    await saveApiKey(activeRemoteProvider, apiKeyDraft);
    setApiKeyDraft('');
    Alert.alert(
      'Guardado en Keystore',
      `Credencial de ${currentProvider.label} almacenada con expo-secure-store.`
    );
  };

  const handleApplyLanPreset = async () => {
    setActiveRemoteProvider('millm-lan');
    await updateRemoteProvider('millm-lan', {
      baseUrl: 'http://192.168.1.100:7860/v1',
      modelName: 'millm-local',
      requiresApiKey: false,
    });
    Alert.alert(
      'Preset millm.exe LAN listo',
      'Ejecuta en tu PC: millm.exe serve --allow-lan y reemplaza 192.168.1.100 por la IP local de tu PC.'
    );
  };

  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: COLORS.bgPrimary }}
      contentContainerStyle={{
        paddingTop: insets.top + 12,
        paddingHorizontal: 14,
        paddingBottom: 32,
      }}
    >
      <Text className="text-xl font-bold" style={{ color: COLORS.textPrimary }}>
        Laboratorio MiLLM
      </Text>
      <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
        Perfiles/Modos, Comparador A/B, Benchmark 128 tokens y BYOK / millm.exe LAN.
      </Text>

      {/* Comparador A/B Launcher */}
      <Pressable
        onPress={() => router.push('/modal/compare-ab')}
        className="mt-4 flex-row items-center justify-between rounded-2xl p-4"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: 'rgba(0, 229, 255, 0.35)',
        }}
      >
        <View className="flex-row items-center flex-1 pr-3">
          <View
            className="h-10 w-10 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'rgba(0, 229, 255, 0.14)' }}
          >
            <GitCompare size={20} color={COLORS.accentCyan} />
          </View>
          <View className="ml-3 flex-1">
            <Text className="text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              Comparador A/B de Modelos
            </Text>
            <Text className="mt-0.5 text-xs" style={{ color: COLORS.textSecondary }}>
              Evalúa 2 modelos (local vs local secuencial o local vs API) lado a lado.
            </Text>
          </View>
        </View>
        <Text className="text-xs font-bold" style={{ color: COLORS.accentCyan }}>
          Abrir →
        </Text>
      </Pressable>

      {/* Benchmark 128 Tokens */}
      <View
        className="mt-4 rounded-2xl p-4"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center">
            <Gauge size={17} color={COLORS.accentOrange} />
            <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              Benchmark Estándar (128 tokens)
            </Text>
          </View>
        </View>

        <Text className="mt-1 text-xs" style={{ color: COLORS.textSecondary }}>
          Modelo activo:{' '}
          <Text style={{ color: COLORS.textPrimary, fontWeight: '600' }}>
            {loadedKind === 'local' && loadedLabel ? loadedLabel : 'Ningún GGUF cargado'}
          </Text>
        </Text>

        <Pressable
          onPress={() => void handleRunBenchmark()}
          disabled={runningBench}
          className="mt-3 flex-row items-center justify-center rounded-xl py-2.5"
          style={{ backgroundColor: COLORS.accentOrange }}
        >
          {runningBench ? (
            <ActivityIndicator size="small" color={COLORS.bgPrimary} />
          ) : (
            <Gauge size={15} color={COLORS.bgPrimary} />
          )}
          <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
            {runningBench ? 'Midiendo tok/s y TTFT…' : 'Ejecutar Benchmark 128 tok'}
          </Text>
        </Pressable>

        {runningBench && benchPreview ? (
          <Text
            numberOfLines={3}
            className="mt-2 rounded-lg p-2 text-[11px] font-mono"
            style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textSecondary }}
          >
            {benchPreview}
          </Text>
        ) : null}

        {benchmarks.length > 0 ? (
          <View className="mt-3 gap-1.5">
            {benchmarks.slice(0, 5).map((row) => (
              <View
                key={row.id}
                className="flex-row items-center justify-between rounded-xl px-3 py-2"
                style={{ backgroundColor: COLORS.bgPrimary }}
              >
                <Text
                  numberOfLines={1}
                  className="flex-1 pr-2 text-xs font-medium"
                  style={{ color: COLORS.textPrimary }}
                >
                  {row.model_id}
                </Text>
                <Text className="text-[11px] font-mono" style={{ color: COLORS.accentCyan }}>
                  {row.tok_per_sec.toFixed(1)} tok/s · {row.ttft_ms}ms · {row.ram_used_mb}MB
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* Perfiles / Modos */}
      <View
        className="mt-4 rounded-2xl p-4"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center">
            <Sparkles size={16} color={COLORS.accentCyan} />
            <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              Perfiles / Modos
            </Text>
          </View>
          <Pressable
            onPress={() => setShowNewProfile((v) => !v)}
            className="flex-row items-center rounded-lg px-2.5 py-1"
            style={{ backgroundColor: COLORS.bgElevated }}
          >
            <Plus size={13} color={COLORS.accentCyan} />
            <Text className="ml-1 text-xs font-semibold" style={{ color: COLORS.accentCyan }}>
              Nuevo
            </Text>
          </Pressable>
        </View>

        {showNewProfile ? (
          <View
            className="mt-3 gap-2 rounded-xl p-3"
            style={{ backgroundColor: COLORS.bgPrimary }}
          >
            <TextInput
              value={newProfileName}
              onChangeText={setNewProfileName}
              placeholder="Nombre del perfil (ej. Arquitecto Rust)"
              placeholderTextColor={COLORS.textSecondary}
              className="rounded-lg px-3 py-2 text-xs"
              style={{ backgroundColor: COLORS.bgElevated, color: COLORS.textPrimary }}
            />
            <TextInput
              value={newProfilePrompt}
              onChangeText={setNewProfilePrompt}
              placeholder="System Prompt personalizado…"
              placeholderTextColor={COLORS.textSecondary}
              multiline
              className="min-h-[68px] rounded-lg px-3 py-2 text-xs"
              style={{ backgroundColor: COLORS.bgElevated, color: COLORS.textPrimary }}
            />
            <View className="flex-row items-center gap-2">
              <Text className="text-xs" style={{ color: COLORS.textSecondary }}>
                Temperatura:
              </Text>
              <TextInput
                value={newProfileTemp}
                onChangeText={setNewProfileTemp}
                keyboardType="decimal-pad"
                className="w-20 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                style={{ backgroundColor: COLORS.bgElevated, color: COLORS.textPrimary }}
              />
              <Pressable
                onPress={() => void handleCreateProfile()}
                className="ml-auto rounded-lg px-3 py-1.5"
                style={{ backgroundColor: COLORS.accentCyan }}
              >
                <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                  Guardar
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <View className="mt-3 gap-2">
          {profiles.map((profile) => {
            const active = profile.id === activeProfileId;
            return (
              <Pressable
                key={profile.id}
                onPress={() => void setActiveProfile(profile.id)}
                className="rounded-xl p-3"
                style={{
                  backgroundColor: COLORS.bgPrimary,
                  borderWidth: 1,
                  borderColor: active ? COLORS.accentCyan : COLORS.borderSubtle,
                }}
              >
                <View className="flex-row items-center justify-between">
                  <View className="flex-row items-center">
                    {active ? <CheckCircle2 size={14} color={COLORS.accentCyan} /> : null}
                    <Text
                      className={`${active ? 'ml-1.5' : ''} text-xs font-bold`}
                      style={{ color: COLORS.textPrimary }}
                    >
                      {profile.name}
                    </Text>
                  </View>
                  {!profile.id.startsWith('profile-general') ? (
                    <Pressable onPress={() => void deleteProfile(profile.id)}>
                      <Trash2 size={14} color={COLORS.textSecondary} />
                    </Pressable>
                  ) : null}
                </View>
                <Text
                  numberOfLines={2}
                  className="mt-1 text-[11px]"
                  style={{ color: COLORS.textSecondary }}
                >
                  {profile.system_prompt}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Remote BYOK APIs + millm.exe LAN */}
      <View
        className="mt-4 rounded-2xl p-4"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center">
            <KeyRound size={16} color={COLORS.accentCyan} />
            <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              APIs Remotas (BYOK) &amp; LAN
            </Text>
          </View>
          <Pressable
            onPress={() => void handleApplyLanPreset()}
            className="flex-row items-center rounded-lg px-2.5 py-1"
            style={{ backgroundColor: 'rgba(255, 107, 43, 0.16)' }}
          >
            <Server size={12} color={COLORS.accentOrange} />
            <Text className="ml-1 text-[11px] font-bold" style={{ color: COLORS.accentOrange }}>
              Preset millm.exe
            </Text>
          </Pressable>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mt-3"
          contentContainerStyle={{ gap: 8 }}
        >
          {PROVIDER_TABS.map((tab) => {
            const selected = activeRemoteProvider === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => setActiveRemoteProvider(tab.id)}
                className="rounded-full px-3 py-1.5"
                style={{
                  backgroundColor: selected ? COLORS.accentCyan : COLORS.bgElevated,
                }}
              >
                <Text
                  className="text-xs font-semibold"
                  style={{ color: selected ? COLORS.bgPrimary : COLORS.textPrimary }}
                >
                  {tab.short}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View className="mt-3 gap-2.5">
          <View>
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Base URL ({currentProvider.label})
            </Text>
            <TextInput
              value={currentProvider.baseUrl}
              onChangeText={(text) =>
                void updateRemoteProvider(activeRemoteProvider, { baseUrl: text })
              }
              autoCapitalize="none"
              autoCorrect={false}
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>

          <View>
            <Text className="mb-1 text-[11px]" style={{ color: COLORS.textSecondary }}>
              Modelo remoto
            </Text>
            <TextInput
              value={currentProvider.modelName}
              onChangeText={(text) =>
                void updateRemoteProvider(activeRemoteProvider, { modelName: text })
              }
              autoCapitalize="none"
              autoCorrect={false}
              className="rounded-xl px-3 py-2 text-xs font-mono"
              style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
            />
          </View>

          <View>
            <View className="mb-1 flex-row items-center justify-between">
              <Text className="text-[11px]" style={{ color: COLORS.textSecondary }}>
                API Key (expo-secure-store)
              </Text>
              <Text
                className="text-[11px] font-semibold"
                style={{
                  color: providerKeyConfigured[activeRemoteProvider]
                    ? COLORS.statusGreen
                    : COLORS.textSecondary,
                }}
              >
                {currentProvider.requiresApiKey
                  ? providerKeyConfigured[activeRemoteProvider]
                    ? 'Guardada en Keystore'
                    : 'No configurada'
                  : 'Opcional en LAN'}
              </Text>
            </View>

            <View className="flex-row gap-2">
              <TextInput
                value={apiKeyDraft}
                onChangeText={setApiKeyDraft}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="Pega tu clave secreta…"
                placeholderTextColor={COLORS.textSecondary}
                className="flex-1 rounded-xl px-3 py-2 text-xs font-mono"
                style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
              />
              <Pressable
                onPress={() => void handleSaveProviderKey()}
                className="justify-center rounded-xl px-3.5"
                style={{ backgroundColor: COLORS.bgElevated }}
              >
                <Text className="text-xs font-bold" style={{ color: COLORS.accentCyan }}>
                  Guardar
                </Text>
              </Pressable>
            </View>
          </View>

          <Pressable
            onPress={async () => {
              await activateRemoteModel(activeRemoteProvider);
              router.push('/(tabs)/chat');
            }}
            className="mt-1 items-center rounded-xl py-2.5"
            style={{ backgroundColor: COLORS.accentCyan }}
          >
            <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
              Activar {currentProvider.label} en Chat
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Optional Hugging Face Token */}
      <View
        className="mt-4 rounded-2xl p-4"
        style={{
          backgroundColor: COLORS.bgSurface,
          borderWidth: 1,
          borderColor: COLORS.borderSubtle,
        }}
      >
        <View className="flex-row items-center justify-between">
          <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
            Token Hugging Face (opcional, repos gated)
          </Text>
          <Text
            className="text-[11px]"
            style={{ color: hasHfToken ? COLORS.statusGreen : COLORS.textSecondary }}
          >
            {hasHfToken ? 'Configurado' : 'Sin token'}
          </Text>
        </View>
        <View className="mt-2 flex-row gap-2">
          <TextInput
            value={hfTokenDraft}
            onChangeText={setHfTokenDraft}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="hf_..."
            placeholderTextColor={COLORS.textSecondary}
            className="flex-1 rounded-xl px-3 py-2 text-xs font-mono"
            style={{ backgroundColor: COLORS.bgPrimary, color: COLORS.textPrimary }}
          />
          <Pressable
            onPress={async () => {
              await saveHfAccessToken(hfTokenDraft);
              setHfTokenDraft('');
              Alert.alert('Hugging Face Token', 'Guardado de forma segura en expo-secure-store.');
            }}
            className="justify-center rounded-xl px-3.5"
            style={{ backgroundColor: COLORS.bgElevated }}
          >
            <Text className="text-xs font-bold" style={{ color: COLORS.accentCyan }}>
              Guardar
            </Text>
          </Pressable>
        </View>
      </View>
    </ScrollView>
  );
}
