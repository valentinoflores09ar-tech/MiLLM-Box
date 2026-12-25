import { create } from 'zustand';
import {
  DEFAULT_REMOTE_PROVIDERS,
  getHfToken,
  getProviderApiKey,
  saveHfToken,
  saveProviderApiKey,
} from '../engine/remoteApi';
import type {
  GenerationParams,
  RemoteProviderConfig,
  RemoteProviderId,
} from '../engine/types';
import {
  deleteProfileRow,
  getSyncMeta,
  initDatabase,
  listProfiles,
  setSyncMeta,
  upsertProfile,
  type ProfileRow,
} from '../services/database';
import {
  getAdaptiveGenerationParams,
  getDeviceHardwareInfo,
  type DeviceHardwareInfo,
} from '../utils/hardware';

const META_GENERATION_PARAMS = 'settings_generation_params_v1';
const META_REMOTE_PROVIDERS = 'settings_remote_providers_v1';
const META_ACTIVE_PROFILE = 'settings_active_profile_v1';

interface SettingsState {
  initialized: boolean;
  hardware: DeviceHardwareInfo;
  generationParams: GenerationParams;
  remoteProviders: Record<RemoteProviderId, RemoteProviderConfig>;
  activeRemoteProvider: RemoteProviderId;
  providerKeyConfigured: Record<RemoteProviderId, boolean>;
  hasHfToken: boolean;
  profiles: ProfileRow[];
  activeProfileId: string | null;

  bootstrap: () => Promise<void>;
  refreshHardware: () => Promise<DeviceHardwareInfo>;
  updateGenerationParams: (patch: Partial<GenerationParams>) => Promise<void>;
  resetAdaptiveParams: () => Promise<void>;
  updateRemoteProvider: (
    id: RemoteProviderId,
    patch: Partial<RemoteProviderConfig>
  ) => Promise<void>;
  setActiveRemoteProvider: (id: RemoteProviderId) => void;
  saveApiKey: (id: RemoteProviderId, apiKey: string) => Promise<void>;
  saveHfAccessToken: (token: string) => Promise<void>;
  refreshProfiles: () => Promise<void>;
  setActiveProfile: (profileId: string | null) => Promise<ProfileRow | null>;
  saveProfile: (profile: ProfileRow) => Promise<void>;
  deleteProfile: (profileId: string) => Promise<void>;
}

const INITIAL_HARDWARE: DeviceHardwareInfo = {
  totalRamGb: 6,
  availableRamGb: 3.6,
  usedMemoryMb: 180,
  freeDiskGb: 16,
  cpuCores: 8,
  supportedAbis: ['arm64-v8a'],
  isArm64: true,
  apiLevel: 35,
  systemVersion: '15',
  deviceModel: 'Android ARM64',
  isLowRamDevice: false,
};

const INITIAL_PARAMS: GenerationParams = getAdaptiveGenerationParams(INITIAL_HARDWARE);

export const useSettingsStore = create<SettingsState>((set, get) => ({
  initialized: false,
  hardware: INITIAL_HARDWARE,
  generationParams: INITIAL_PARAMS,
  remoteProviders: { ...DEFAULT_REMOTE_PROVIDERS },
  activeRemoteProvider: 'openai',
  providerKeyConfigured: {
    openai: false,
    gemini: false,
    deepseek: false,
    'millm-lan': false,
    custom: false,
  },
  hasHfToken: false,
  profiles: [],
  activeProfileId: null,

  bootstrap: async () => {
    if (get().initialized) return;

    await initDatabase();
    const hardware = await getDeviceHardwareInfo();
    const adaptiveDefaults = getAdaptiveGenerationParams(hardware);

    const [savedParamsRaw, savedProvidersRaw, savedProfileId, profiles, hfToken] =
      await Promise.all([
        getSyncMeta(META_GENERATION_PARAMS),
        getSyncMeta(META_REMOTE_PROVIDERS),
        getSyncMeta(META_ACTIVE_PROFILE),
        listProfiles(),
        getHfToken(),
      ]);

    let generationParams = adaptiveDefaults;
    if (savedParamsRaw) {
      try {
        const parsed = JSON.parse(savedParamsRaw) as Partial<GenerationParams>;
        generationParams = { ...adaptiveDefaults, ...parsed };
      } catch {
        generationParams = adaptiveDefaults;
      }
    }

    let remoteProviders: Record<RemoteProviderId, RemoteProviderConfig> = {
      ...DEFAULT_REMOTE_PROVIDERS,
    };
    if (savedProvidersRaw) {
      try {
        const parsed = JSON.parse(savedProvidersRaw) as Partial<
          Record<RemoteProviderId, Partial<RemoteProviderConfig>>
        >;
        for (const key of Object.keys(DEFAULT_REMOTE_PROVIDERS) as RemoteProviderId[]) {
          if (parsed[key]) {
            remoteProviders[key] = { ...DEFAULT_REMOTE_PROVIDERS[key], ...parsed[key] };
          }
        }
        // Migrate v1.1.0 saved millm-lan config to require API key (`millm.exe --allow-lan` enforces bearer auth)
        remoteProviders['millm-lan'].requiresApiKey = true;
      } catch {
        remoteProviders = { ...DEFAULT_REMOTE_PROVIDERS };
      }
    }

    const providerIds: RemoteProviderId[] = [
      'openai',
      'gemini',
      'deepseek',
      'millm-lan',
      'custom',
    ];
    const keyFlags = await Promise.all(
      providerIds.map(async (id) => {
        const val = await getProviderApiKey(id);
        return [id, Boolean(val && val.trim().length > 0)] as const;
      })
    );

    const providerKeyConfigured = Object.fromEntries(keyFlags) as Record<
      RemoteProviderId,
      boolean
    >;

    const activeProfileId =
      savedProfileId && profiles.some((p) => p.id === savedProfileId)
        ? savedProfileId
        : profiles[0]?.id ?? null;

    set({
      initialized: true,
      hardware,
      generationParams,
      remoteProviders,
      providerKeyConfigured,
      hasHfToken: Boolean(hfToken),
      profiles,
      activeProfileId,
    });
  },

  refreshHardware: async () => {
    const hardware = await getDeviceHardwareInfo();
    set({ hardware });
    return hardware;
  },

  updateGenerationParams: async (patch) => {
    const next = { ...get().generationParams, ...patch };
    set({ generationParams: next });
    await setSyncMeta(META_GENERATION_PARAMS, JSON.stringify(next));
  },

  resetAdaptiveParams: async () => {
    const hw = await get().refreshHardware();
    const next = getAdaptiveGenerationParams(hw);
    set({ generationParams: next });
    await setSyncMeta(META_GENERATION_PARAMS, JSON.stringify(next));
  },

  updateRemoteProvider: async (id, patch) => {
    const current = get().remoteProviders;
    const next = {
      ...current,
      [id]: { ...current[id], ...patch },
    };
    set({ remoteProviders: next });
    await setSyncMeta(META_REMOTE_PROVIDERS, JSON.stringify(next));
  },

  setActiveRemoteProvider: (id) => {
    set({ activeRemoteProvider: id });
  },

  saveApiKey: async (id, apiKey) => {
    await saveProviderApiKey(id, apiKey);
    const configured = apiKey.trim().length > 0;
    set((state) => ({
      providerKeyConfigured: {
        ...state.providerKeyConfigured,
        [id]: configured,
      },
    }));
  },

  saveHfAccessToken: async (token) => {
    await saveHfToken(token);
    set({ hasHfToken: token.trim().length > 0 });
  },

  refreshProfiles: async () => {
    const profiles = await listProfiles();
    set({ profiles });
  },

  setActiveProfile: async (profileId) => {
    set({ activeProfileId: profileId });
    if (!profileId) {
      await setSyncMeta(META_ACTIVE_PROFILE, '');
      return null;
    }
    await setSyncMeta(META_ACTIVE_PROFILE, profileId);
    const profile = get().profiles.find((p) => p.id === profileId) ?? null;
    if (profile?.params_json) {
      try {
        const parsed = JSON.parse(profile.params_json) as Partial<GenerationParams>;
        await get().updateGenerationParams(parsed);
      } catch {
        // Ignore malformed profile params
      }
    }
    return profile;
  },

  saveProfile: async (profile) => {
    await upsertProfile(profile);
    const profiles = await listProfiles();
    set({ profiles });
  },

  deleteProfile: async (profileId) => {
    await deleteProfileRow(profileId);
    const profiles = await listProfiles();
    const active =
      get().activeProfileId === profileId ? profiles[0]?.id ?? null : get().activeProfileId;
    set({ profiles, activeProfileId: active });
    await setSyncMeta(META_ACTIVE_PROFILE, active ?? '');
  },
}));
