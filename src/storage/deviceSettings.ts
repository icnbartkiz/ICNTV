import { useSyncExternalStore } from 'react';

import { storageKeys } from './keys';
import { readJson, writeJson } from './jsonStore';

/** Format des flux TV en direct : `auto` = format choisi dans chaque playlist. */
export type LiveFormatPreference = 'auto' | 'ts' | 'm3u8';
export type PlayerPreference = 'internal' | 'external';
/** Langue prioritaire des bandes-annonces TMDB (repli automatique sur l'anglais). */
export type TrailerLanguage = 'fr' | 'en' | 'original';
/** Qualité vidéo : Auto (adaptatif au débit) ou plafond fixe (4K, 1080p, 720p, SD). */
export type VideoQualityPreference = 'auto' | '2160' | '1080' | '720' | 'sd';

/** Réglages propres à l'appareil (TV / mobile), communs à tous les profils. */
export interface DeviceSettings {
  liveFormat: LiveFormatPreference;
  player: PlayerPreference;
  /** Paquet Android du client VPN favori (ex. com.wireguard.android). */
  vpnPackage: string | null;
  trailerLanguage: TrailerLanguage;
  videoQuality: VideoQualityPreference;
  /** Économie de données / connexion faible : qualité plafonnée à SD. */
  dataSaver: boolean;
  /** 🔖 Film (ou dernier épisode d'une série) vu à plus de 90 % : retiré de « À regarder plus tard ». */
  autoCleanWatchLater: boolean;
  /** Version des réglages vidéo recommandés déjà appliquée (migration unique). */
  videoDefaultsVersion?: number;
}

export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  liveFormat: 'auto',
  player: 'internal',
  vpnPackage: null,
  trailerLanguage: 'fr',
  videoQuality: 'auto',
  dataSaver: false,
  autoCleanWatchLater: true,
};

/**
 * Réglages vidéo recommandés : qualité Auto (adaptatif), économie de données
 * désactivée, format live Auto (flux natif du serveur IPTV, sans format forcé).
 */
export const RECOMMENDED_VIDEO_SETTINGS = {
  videoQuality: 'auto',
  dataSaver: false,
  liveFormat: 'auto',
} as const satisfies Partial<DeviceSettings>;

/**
 * Incrémenter pour réappliquer une fois les réglages recommandés à tous les appareils.
 * v2 : qualité Auto rétablie après le plafond 1080p implicite, langue française.
 */
const VIDEO_DEFAULTS_VERSION = 2;

let current: DeviceSettings = DEFAULT_DEVICE_SETTINGS;
let loaded: Promise<DeviceSettings> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

/** Charge les réglages une seule fois (appelé au démarrage et par le hook). */
export function loadDeviceSettings(): Promise<DeviceSettings> {
  loaded ??= readJson<Partial<DeviceSettings>>(storageKeys.deviceSettings, {}).then(async (saved) => {
    current = { ...DEFAULT_DEVICE_SETTINGS, ...saved };
    // Migration unique : anciens réglages (SD forcé, économie de données, TS/HLS forcé) → Auto.
    if ((saved.videoDefaultsVersion ?? 0) < VIDEO_DEFAULTS_VERSION) {
      current = {
        ...current,
        ...RECOMMENDED_VIDEO_SETTINGS,
        trailerLanguage: DEFAULT_DEVICE_SETTINGS.trailerLanguage,
        videoDefaultsVersion: VIDEO_DEFAULTS_VERSION,
      };
      await writeJson(storageKeys.deviceSettings, current).catch(() => undefined);
    }
    emit();
    return current;
  });
  return loaded;
}

export const getDeviceSettings = () => current;

export async function updateDeviceSettings(patch: Partial<DeviceSettings>): Promise<DeviceSettings> {
  await loadDeviceSettings();
  current = { ...current, ...patch };
  emit();
  await writeJson(storageKeys.deviceSettings, current);
  return current;
}

/** « ⚡ Rétablir les réglages vidéo recommandés (Auto) ». */
export const resetVideoSettings = () => updateDeviceSettings({ ...RECOMMENDED_VIDEO_SETTINGS });

function subscribe(listener: () => void) {
  listeners.add(listener);
  void loadDeviceSettings();
  return () => {
    listeners.delete(listener);
  };
}

/** Réglages de l'appareil, partagés et réactifs (paramètres ⇄ lecteur). */
export function useDeviceSettings(): DeviceSettings {
  return useSyncExternalStore(subscribe, getDeviceSettings);
}
