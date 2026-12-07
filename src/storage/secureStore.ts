import * as SecureStore from 'expo-secure-store';

import { secureKeys } from './keys';
import type { PlaylistSecret } from '@/types/models';

export const PIN_LENGTH = 4;
const PIN_REGEX = /^\d{4}$/;

export function isValidPin(pin: string): boolean {
  return PIN_REGEX.test(pin);
}

async function setPin(key: string, pin: string | null): Promise<void> {
  if (pin == null) {
    await SecureStore.deleteItemAsync(key);
    return;
  }
  if (!isValidPin(pin)) throw new Error('Le code PIN doit contenir 4 chiffres.');
  await SecureStore.setItemAsync(key, pin);
}

async function verifyPin(key: string, pin: string): Promise<boolean> {
  const stored = await SecureStore.getItemAsync(key);
  return stored != null && stored === pin;
}

export const profilePinStore = {
  set: (profileId: string, pin: string | null) => setPin(secureKeys.profilePin(profileId), pin),
  /** Synchronisation multi-appareils uniquement. */
  get: (profileId: string) => SecureStore.getItemAsync(secureKeys.profilePin(profileId)),
  verify: (profileId: string, pin: string) => verifyPin(secureKeys.profilePin(profileId), pin),
};

export const parentalPinStore = {
  set: (profileId: string, pin: string | null) => setPin(secureKeys.parentalPin(profileId), pin),
  /** Synchronisation multi-appareils uniquement. */
  get: (profileId: string) => SecureStore.getItemAsync(secureKeys.parentalPin(profileId)),
  verify: (profileId: string, pin: string) => verifyPin(secureKeys.parentalPin(profileId), pin),
};

export const playlistSecretStore = {
  async set(playlistId: string, secret: PlaylistSecret): Promise<void> {
    await SecureStore.setItemAsync(secureKeys.playlistSecret(playlistId), JSON.stringify(secret));
  },
  async get(playlistId: string): Promise<PlaylistSecret | null> {
    const raw = await SecureStore.getItemAsync(secureKeys.playlistSecret(playlistId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as PlaylistSecret;
    } catch {
      return null;
    }
  },
  remove: (playlistId: string) =>
    SecureStore.deleteItemAsync(secureKeys.playlistSecret(playlistId)),
};

export const tmdbKeyStore = {
  get: () => SecureStore.getItemAsync(secureKeys.tmdbApiKey),
  async set(key: string | null): Promise<void> {
    if (key) await SecureStore.setItemAsync(secureKeys.tmdbApiKey, key.trim());
    else await SecureStore.deleteItemAsync(secureKeys.tmdbApiKey);
  },
};

export const aiKeyStore = {
  get: () => SecureStore.getItemAsync(secureKeys.aiApiKey),
  async set(key: string | null): Promise<void> {
    if (key) await SecureStore.setItemAsync(secureKeys.aiApiKey, key.trim());
    else await SecureStore.deleteItemAsync(secureKeys.aiApiKey);
  },
};

export const supabaseConfigStore = {
  async get(): Promise<{ url: string | null; key: string | null }> {
    const [url, key] = await Promise.all([
      SecureStore.getItemAsync(secureKeys.supabaseUrl),
      SecureStore.getItemAsync(secureKeys.supabaseKey),
    ]);
    return { url, key };
  },
  async set(url: string | null, key: string | null): Promise<void> {
    if (url?.trim()) await SecureStore.setItemAsync(secureKeys.supabaseUrl, url.trim());
    else await SecureStore.deleteItemAsync(secureKeys.supabaseUrl);
    if (key?.trim()) await SecureStore.setItemAsync(secureKeys.supabaseKey, key.trim());
    else await SecureStore.deleteItemAsync(secureKeys.supabaseKey);
  },
};
