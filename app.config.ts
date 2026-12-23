import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'MiLLM-Box',
  slug: 'millm-box',
  version: '1.1.0',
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
        'MiLLM-Box usa la cámara solo para escanear códigos QR de Colab Live y MiLLM Studio.',
    },
  },
  android: {
    package: 'com.millm.box',
    versionCode: 3,
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#0B0E14',
    },
    permissions: [
      'android.permission.INTERNET',
      'android.permission.CAMERA',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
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
          'MiLLM-Box usa la cámara únicamente para escanear códigos QR de Colab Live y MiLLM Studio.',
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
          // model downloaders & deep links strictly enforce HTTPS-only in TypeScript.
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
