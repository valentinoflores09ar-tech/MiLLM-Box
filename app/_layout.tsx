import '../global.css';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { COLORS } from '../src/constants/theme';
import { useChatStore } from '../src/store/useChatStore';
import { useModelStore } from '../src/store/useModelStore';
import { useSettingsStore } from '../src/store/useSettingsStore';
import { parseMillmDeepLink } from '../src/sync/deepLinkHandler';

export default function RootLayout() {
  const router = useRouter();
  const [bootError, setBootError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await useSettingsStore.getState().bootstrap();
        await Promise.all([
          useModelStore.getState().init(),
          useChatStore.getState().loadConversations(),
        ]);
        if (mounted) setReady(true);
      } catch (err) {
        if (mounted) {
          setBootError(err instanceof Error ? err.message : 'Error inicializando MiLLM-Box.');
          setReady(true);
        }
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;

    const handleIncomingUrl = (rawUrl: string | null) => {
      if (!rawUrl || !rawUrl.toLowerCase().startsWith('millmbox://')) return;

      const parsed = parseMillmDeepLink(rawUrl);
      if (!parsed.ok) {
        Alert.alert('Enlace bloqueado por seguridad', parsed.error);
        return;
      }

      if (parsed.payload.kind === 'import') {
        router.push({
          pathname: '/modal/colab-import',
          params: { rawUrl },
        });
      } else if (parsed.payload.kind === 'catalog') {
        router.push({
          pathname: '/(tabs)/explore',
          params: {
            tab: 'studio',
            modelId: parsed.payload.modelId,
            quant: parsed.payload.quant ?? '',
          },
        });
      }
    };

    void Linking.getInitialURL().then(handleIncomingUrl);
    const sub = Linking.addEventListener('url', ({ url }) => handleIncomingUrl(url));
    return () => sub.remove();
  }, [ready, router]);

  if (!ready) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" backgroundColor={COLORS.bgPrimary} />
        <View
          className="flex-1 items-center justify-center px-6"
          style={{ backgroundColor: COLORS.bgPrimary }}
        >
          <ActivityIndicator size="large" color={COLORS.accentCyan} />
          <Text className="mt-4 text-base font-bold" style={{ color: COLORS.textPrimary }}>
            MiLLM-Box
          </Text>
          <Text className="mt-1 text-xs" style={{ color: COLORS.textSecondary }}>
            Inicializando SQLite y telemetría de hardware…
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" backgroundColor={COLORS.bgPrimary} translucent />
      {bootError ? (
        <View
          className="px-4 py-2"
          style={{ backgroundColor: 'rgba(239, 68, 68, 0.2)' }}
        >
          <Text className="text-xs" style={{ color: COLORS.statusRed }}>
            Aviso de inicio: {bootError}
          </Text>
        </View>
      ) : null}
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: COLORS.bgPrimary },
          headerTintColor: COLORS.textPrimary,
          contentStyle: { backgroundColor: COLORS.bgPrimary },
          animation: 'slide_from_bottom',
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen
          name="modal/model-settings"
          options={{
            presentation: 'modal',
            title: 'Parámetros del Motor',
          }}
        />
        <Stack.Screen
          name="modal/colab-import"
          options={{
            presentation: 'modal',
            title: 'Colab Live QR & Importación',
          }}
        />
        <Stack.Screen
          name="modal/compare-ab"
          options={{
            presentation: 'modal',
            title: 'Comparador A/B',
          }}
        />
      </Stack>
    </SafeAreaProvider>
  );
}
