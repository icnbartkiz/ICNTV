import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { onSyncApplied } from '@/services/sync/syncEngine';
import * as repo from '@/storage/profileRepository';
import type { PinChange, ProfileInput } from '@/storage/profileRepository';
import type { Profile } from '@/types/models';

interface ProfileContextValue {
  ready: boolean;
  profiles: Profile[];
  lastProfileId: string | null;
  activeProfile: Profile | null;
  /** À appeler APRÈS la vérification éventuelle du PIN de profil. */
  selectProfile: (id: string) => void;
  signOut: () => void;
  createProfile: (input: ProfileInput, pin: PinChange) => Promise<Profile>;
  updateProfile: (id: string, input: Partial<ProfileInput>, pin: PinChange) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;
  setParentalPin: (id: string, pin: string | null) => Promise<void>;
  /** Déverrouillages de catégories valables jusqu'au changement de profil. */
  isCategoryUnlocked: (key: string) => boolean;
  markCategoryUnlocked: (key: string) => void;
}

const ProfileContext = createContext<ProfileContextValue | null>(null);

export function ProfileProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [lastProfileId, setLastProfileId] = useState<string | null>(null);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const unlockedCategories = useRef(new Set<string>());

  const reload = useCallback(async () => {
    setProfiles(await repo.listProfiles());
  }, []);

  // Profils reçus d'un autre appareil (synchronisation Code Foyer).
  useEffect(() => onSyncApplied(({ profiles }) => profiles && void reload()), [reload]);

  useEffect(() => {
    void (async () => {
      const [list, last] = await Promise.all([repo.listProfiles(), repo.getLastProfileId()]);
      setProfiles(list);
      setLastProfileId(last);
      setReady(true);
    })();
  }, []);

  const selectProfile = useCallback((id: string) => {
    unlockedCategories.current.clear();
    setActiveProfileId(id);
    setLastProfileId(id);
    void repo.setLastProfileId(id);
  }, []);

  const signOut = useCallback(() => {
    unlockedCategories.current.clear();
    setActiveProfileId(null);
  }, []);

  const value = useMemo<ProfileContextValue>(
    () => ({
      ready,
      profiles,
      lastProfileId,
      activeProfile: profiles.find((p) => p.id === activeProfileId) ?? null,
      selectProfile,
      signOut,
      createProfile: async (input, pin) => {
        const profile = await repo.createProfile(input, pin);
        await reload();
        return profile;
      },
      updateProfile: async (id, input, pin) => {
        await repo.updateProfile(id, input, pin);
        await reload();
      },
      deleteProfile: async (id) => {
        if (id === activeProfileId) signOut();
        await repo.deleteProfile(id);
        if (id === lastProfileId) setLastProfileId(null);
        await reload();
      },
      setParentalPin: async (id, pin) => {
        await repo.setParentalPin(id, pin);
        await reload();
      },
      isCategoryUnlocked: (key) => unlockedCategories.current.has(key),
      markCategoryUnlocked: (key) => {
        unlockedCategories.current.add(key);
      },
    }),
    [ready, profiles, lastProfileId, activeProfileId, selectProfile, signOut, reload],
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfiles(): ProfileContextValue {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error('useProfiles doit être utilisé dans <ProfileProvider>');
  return ctx;
}

/**
 * Profil actif, garanti non nul dans le groupe de routes `(main)` (protégé par son layout).
 */
export function useActiveProfile(): Profile {
  const { activeProfile } = useProfiles();
  if (!activeProfile) throw new Error('Aucun profil actif');
  return activeProfile;
}
