import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'MiLLM-Box',
  slug: 'millm-box',
  version: '1.2.0',
  orientation: 'portrait',
  scheme: 'millmbox',
  userInterfaceStyle: 'dark',
  newArchEnabled: true,
  icon: './assets/icon.png',
  splash: {
    image: './assets/splash-icon.png',
    resizeMode: 'contain',
    backgroundColor: '#0B0E14',
  },
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'com.millm.box',
    infoPlist: {
      NSCameraUsageDescription:
        'MiLLM-Box usa la cámara para escanear códigos QR de Colab Live / MiLLM Studio y capturar fotos en modelos con visión.',
    },
  },
  android: {
    package: 'com.millm.box',
    versionCode: 4,
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#0B0E14',
    },
    permissions: [
      'android.permission.INTERNET',
      'android.permission.CAMERA',
      'android.permission.POST_NOTIFICATIONS',
    ],
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: false,
        data: [
          { scheme: 'millmbox', host: 'import' },
          { scheme: 'millmbox', host: 'catalog' },
        ],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  plugins: [
    'expo-router',
    'expo-sqlite',
    'expo-secure-store',
    [
      'expo-camera',
      {
        cameraPermission:
          'MiLLM-Box usa la cámara para escanear códigos QR de Colab Live / MiLLM Studio y tomar fotos en modelos multimodales.',
      },
    ],
    [
      'expo-build-properties',
      {
        android: {
          minSdkVersion: 26,
          compileSdkVersion: 35,
          targetSdkVersion: 35,
          ndkVersion: '27.1.12297006',
          buildArchs: ['arm64-v8a'],
          enableProguardInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: false,
          // Cleartext is allowed solely for explicit local LAN millm.exe serve endpoints;
          // model downloaders & deep links strictly enforce public HTTPS-only in TypeScript.
          usesCleartextTraffic: true,
        },
      },
    ],
    './plugins/withMillmBoxAndroid',
  ],
  experiments: {
    typedRoutes: false,
  },
  extra: {
    studioCatalogUrl: 'https://millm-studio-web.web.app/catalog.json',
    studioWebUrl: 'https://millm-studio-web.web.app',
  },
});
