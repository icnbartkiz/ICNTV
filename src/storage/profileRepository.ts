import AsyncStorage from '@react-native-async-storage/async-storage';

import { storageKeys } from './keys';
import { readJson, removeKeys, updateJson } from './jsonStore';
import { listPlaylists, removeProfileFromPlaylists } from './playlistRepository';
import { parentalPinStore, profilePinStore } from './secureStore';
import type { Profile, ProfileAvatar } from '@/types/models';
import { createId } from '@/utils/id';

export interface ProfileInput {
  name: string;
  avatar: ProfileAvatar;
}

/**
 * Changement de PIN : `undefined` = inchangé, `null` = supprimer, chaîne = nouveau PIN.
 */
export type PinChange = string | null | undefined;

export function listProfiles(): Promise<Profile[]> {
  return readJson<Profile[]>(storageKeys.profiles, []);
}

export async function createProfile(input: ProfileInput, pin: PinChange): Promise<Profile> {
  const profile: Profile = {
    id: createId(),
    name: input.name.trim(),
    avatar: input.avatar,
    hasPin: false,
    hasParentalPin: false,
    createdAt: Date.now(),
  };
  if (pin) {
    await profilePinStore.set(profile.id, pin);
    profile.hasPin = true;
  }
  await updateJson<Profile[]>(storageKeys.profiles, [], (list) => [...list, profile]);
  return profile;
}

export async function updateProfile(
  id: string,
  input: Partial<ProfileInput>,
  pin: PinChange,
): Promise<void> {
  if (pin !== undefined) await profilePinStore.set(id, pin);
  await updateJson<Profile[]>(storageKeys.profiles, [], (list) =>
    list.map((p) =>
      p.id === id
        ? {
            ...p,
            ...(input.name !== undefined && { name: input.name.trim() }),
            ...(input.avatar && { avatar: input.avatar }),
            ...(pin !== undefined && { hasPin: pin !== null }),
          }
        : p,
    ),
  );
}

export async function setParentalPin(id: string, pin: string | null): Promise<void> {
  await parentalPinStore.set(id, pin);
  await updateJson<Profile[]>(storageKeys.profiles, [], (list) =>
    list.map((p) => (p.id === id ? { ...p, hasParentalPin: pin !== null } : p)),
  );
}

/**
 * Supprime le profil et toutes ses données (favoris, historique, progression,
 * verrous, playlists privées). Ses playlists partagées restent aux autres profils.
 */
export async function deleteProfile(id: string): Promise<void> {
  const playlists = await listPlaylists(id);
  await removeProfileFromPlaylists(id);
  await removeKeys([
    storageKeys.favorites(id),
    storageKeys.watchLater(id),
    storageKeys.history(id),
    storageKeys.progress(id),
    ...playlists.map((p) => storageKeys.categoryLocks(id, p.id)),
  ]);
  await profilePinStore.set(id, null);
  await parentalPinStore.set(id, null);
  await updateJson<Profile[]>(storageKeys.profiles, [], (list) => list.filter((p) => p.id !== id));
  if ((await AsyncStorage.getItem(storageKeys.lastProfileId)) === id) {
    await AsyncStorage.removeItem(storageKeys.lastProfileId);
  }
}

export function getLastProfileId(): Promise<string | null> {
  return AsyncStorage.getItem(storageKeys.lastProfileId);
}

export function setLastProfileId(id: string): Promise<void> {
  return AsyncStorage.setItem(storageKeys.lastProfileId, id);
}
