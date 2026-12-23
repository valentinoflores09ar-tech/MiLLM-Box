const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withGradleProperties,
  withDangerousMod,
} = require('@expo/config-plugins');

const REQUIRED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.CAMERA',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  'android.permission.POST_NOTIFICATIONS',
];

const PROGUARD_RULES_MARKER = '# MiLLM-Box native keep rules';
const PROGUARD_RULES_BLOCK = `
${PROGUARD_RULES_MARKER}
-keep class com.rnllama.** { *; }
-keep class com.millm.box.** { *; }
-dontwarn com.rnllama.**
`;

/**
 * Custom Expo config plugin for MiLLM-Box Android 10-16 (API 26-36) compatibility:
 * - android:largeHeap="true" on <application>
 * - FOREGROUND_SERVICE + FOREGROUND_SERVICE_DATA_SYNC + foregroundServiceType="dataSync"
 * - POST_NOTIFICATIONS (Android 13+), CAMERA (QR only), INTERNET
 * - millmbox://import and millmbox://catalog intent filters
 * - arm64-v8a ABI filter + 16 KB ELF page alignment (-Wl,-z,max-page-size=16384)
 * - Uncompressed jniLibs packaging (useLegacyPackaging = false) for Android 15/16
 * - ProGuard keep rules for llama.rn
 */
function withMillmBoxManifest(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    if (!manifest.$) {
      manifest.$ = {};
    }
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }

    // 1. Ensure required Android 10-16 permissions exist without duplicates
    if (!Array.isArray(manifest['uses-permission'])) {
      manifest['uses-permission'] = [];
    }
    const existingPerms = new Set(
      manifest['uses-permission']
        .map((item) => item && item.$ && item.$['android:name'])
        .filter(Boolean)
    );
    for (const perm of REQUIRED_PERMISSIONS) {
      if (!existingPerms.has(perm)) {
        manifest['uses-permission'].push({
          $: { 'android:name': perm },
        });
      }
    }

    // 2. Configure <application> attributes
    const app = manifest.application && manifest.application[0];
    if (app) {
      if (!app.$) {
        app.$ = {};
      }
      app.$['android:largeHeap'] = 'true';
      app.$['android:allowBackup'] = 'false';

      // 3. Declare dataSync foreground service type (mandatory on Android 14-16)
      if (!Array.isArray(app.service)) {
        app.service = [];
      }
      const serviceName = 'com.millm.box.ModelDownloadService';
      const hasDownloadService = app.service.some(
        (svc) => svc && svc.$ && svc.$['android:name'] === serviceName
      );
      if (!hasDownloadService) {
        app.service.push({
          $: {
            'android:name': serviceName,
            'android:exported': 'false',
            'android:foregroundServiceType': 'dataSync',
          },
        });
      }

      // 4. Ensure millmbox://import & millmbox://catalog intent filters on MainActivity
      if (Array.isArray(app.activity)) {
        const mainActivity =
          app.activity.find(
            (act) => act && act.$ && act.$['android:name'] === '.MainActivity'
          ) || app.activity[0];

        if (mainActivity) {
          if (!Array.isArray(mainActivity['intent-filter'])) {
            mainActivity['intent-filter'] = [];
          }
          const requiredHosts = ['import', 'catalog'];
          for (const host of requiredHosts) {
            const exists = mainActivity['intent-filter'].some((filter) => {
              const dataList = filter && filter.data;
              if (!Array.isArray(dataList)) return false;
              return dataList.some(
                (d) =>
                  d &&
                  d.$ &&
                  d.$['android:scheme'] === 'millmbox' &&
                  d.$['android:host'] === host
              );
            });
            if (!exists) {
              mainActivity['intent-filter'].push({
                action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
                category: [
                  { $: { 'android:name': 'android.intent.category.DEFAULT' } },
                  { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
                ],
                data: [
                  {
                    $: {
                      'android:scheme': 'millmbox',
                      'android:host': host,
                    },
                  },
                ],
              });
            }
          }
        }
      }
    }

    return modConfig;
  });
}

function withMillmBoxAppGradle(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy') {
      return modConfig;
    }

    let contents = modConfig.modResults.contents;

    // 1. Ensure arm64-v8a abiFilter + 16 KB ELF page alignment flags in defaultConfig
    const cmake16kbMarker = 'max-page-size=16384';
    if (!contents.includes(cmake16kbMarker)) {
      const defaultConfigRegex = /defaultConfig\s*\{/;
      if (defaultConfigRegex.test(contents)) {
        contents = contents.replace(
          defaultConfigRegex,
          `defaultConfig {
        ndk {
            abiFilters "arm64-v8a"
        }
        externalNativeBuild {
            cmake {
                arguments "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
                          "-DCMAKE_SHARED_LINKER_FLAGS=-Wl,-z,max-page-size=16384",
                          "-DCMAKE_MODULE_LINKER_FLAGS=-Wl,-z,max-page-size=16384",
                          "-DCMAKE_EXE_LINKER_FLAGS=-Wl,-z,max-page-size=16384"
            }
        }`
        );
      }
    }

    // 2. Ensure jniLibs.useLegacyPackaging = false for 16 KB uncompressed .so alignment on Android 15/16
    const legacyPackagingMarker = 'useLegacyPackaging = false';
    if (!contents.includes(legacyPackagingMarker)) {
      const androidBlockRegex = /android\s*\{/;
      if (androidBlockRegex.test(contents)) {
        contents = contents.replace(
          androidBlockRegex,
          `android {
    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }`
        );
      }
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });
}

function withMillmBoxGradleProperties(config) {
  return withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    const upsertProp = (key, value) => {
      const idx = props.findIndex((p) => p.type === 'property' && p.key === key);
      if (idx >= 0) {
        props[idx].value = value;
      } else {
        props.push({ type: 'property', key, value });
      }
    };

    upsertProp('reactNativeArchitectures', 'arm64-v8a');
    upsertProp('android.useAndroidX', 'true');
    upsertProp('org.gradle.jvmargs', '-Xmx4096m -XX:MaxMetaspaceSize=1024m');
    return modConfig;
  });
}

function withMillmBoxProguard(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      if (fs.existsSync(proguardPath)) {
        const current = fs.readFileSync(proguardPath, 'utf8');
        if (!current.includes(PROGUARD_RULES_MARKER)) {
          fs.writeFileSync(proguardPath, current + PROGUARD_RULES_BLOCK, 'utf8');
        }
      }
      return modConfig;
    },
  ]);
}

function withMillmBoxAndroid(config) {
  config = withMillmBoxManifest(config);
  config = withMillmBoxAppGradle(config);
  config = withMillmBoxGradleProperties(config);
  config = withMillmBoxProguard(config);
  return config;
}

module.exports = withMillmBoxAndroid;
