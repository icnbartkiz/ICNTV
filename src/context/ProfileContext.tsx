import { useEffect, type ReactNode } from 'react';

import { onSyncApplied } from '@/services/sync/syncEngine';
import * as repo from '@/storage/profileRepository';
import type { PinChange, ProfileInput } from '@/storage/profileRepository';
import { createStore, useStore } from '@/store/createStore';
import type { Profile } from '@/types/models';

/**
 * Profils : store à sélecteurs atomiques. Chaque composant ne s'abonne qu'à la
 * donnée qu'il lit (`useActiveProfile`, `useProfileList`, `useProfileActions`…) :
 * un rechargement des profils (synchronisation, PIN modifié) ne redessine plus
 * les écrans qui n'en dépendent pas, et les actions ne provoquent jamais de rendu.
 */
interface ProfileState {
  ready: boolean;
  profiles: Profile[];
  lastProfileId: string | null;
  activeProfileId: string | null;
}

const profileStore = createStore<ProfileState>({
  ready: false,
  profiles: [],
  lastProfileId: null,
  activeProfileId: null,
});

async function reload() {
  profileStore.setState({ profiles: await repo.listProfiles() });
}

/** Actions : identité stable (fonctions de module), aucun abonnement. */
const actions = {
  /** À appeler APRÈS la vérification éventuelle du PIN de profil. */
  selectProfile: (id: string) => {
    profileStore.setState({ activeProfileId: id, lastProfileId: id });
    void repo.setLastProfileId(id);
  },
  signOut: () => profileStore.setState({ activeProfileId: null }),
  createProfile: async (input: ProfileInput, pin: PinChange): Promise<Profile> => {
    const profile = await repo.createProfile(input, pin);
    await reload();
    return profile;
  },
  updateProfile: async (id: string, input: Partial<ProfileInput>, pin: PinChange): Promise<void> => {
    await repo.updateProfile(id, input, pin);
    await reload();
  },
  deleteProfile: async (id: string): Promise<void> => {
    const { activeProfileId, lastProfileId } = profileStore.getState();
    if (id === activeProfileId) actions.signOut();
    await repo.deleteProfile(id);
    if (id === lastProfileId) profileStore.setState({ lastProfileId: null });
    await reload();
  },
  setParentalPin: async (id: string, pin: string | null): Promise<void> => {
    await repo.setParentalPin(id, pin);
    await reload();
  },
};

export type ProfileActions = typeof actions;

interface ProfileContextValue extends ProfileActions {
  ready: boolean;
  profiles: Profile[];
  lastProfileId: string | null;
  activeProfile: Profile | null;
}

/** Charge les profils au démarrage et suit la synchronisation Code Foyer. */
export function ProfileProvider({ children }: { children: ReactNode }) {
  // Profils reçus d'un autre appareil (synchronisation Code Foyer).
  useEffect(() => onSyncApplied(({ profiles }) => profiles && void reload()), []);

  useEffect(() => {
    void (async () => {
      const [list, last] = await Promise.all([repo.listProfiles(), repo.getLastProfileId()]);
      profileStore.setState({ profiles: list, lastProfileId: last, ready: true });
    })();
  }, []);

  return children;
}

// --- Sélecteurs (identité stable : déclarés hors des composants) ---------------------

const selectActive = (s: ProfileState) => s.profiles.find((p) => p.id === s.activeProfileId) ?? null;
const selectHasActive = (s: ProfileState) => s.activeProfileId !== null && s.profiles.some((p) => p.id === s.activeProfileId);
const selectActiveId = (s: ProfileState) => (selectHasActive(s) ? s.activeProfileId : null);
const selectProfiles = (s: ProfileState) => s.profiles;
const selectReady = (s: ProfileState) => s.ready;
const selectAll = (s: ProfileState) => s;

/** Même profil, mêmes données (objet rechargé à l'identique : pas de rendu). */
const sameProfile = (a: Profile | null, b: Profile | null) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));

/** Profil actif (ou null), redessiné uniquement si SES données changent. */
export function useActiveProfileOrNull(): Profile | null {
  return useStore(profileStore, selectActive, sameProfile);
}

/** Un profil est-il actif ? (booléen : aucun rendu quand le profil est modifié). */
export function useHasActiveProfile(): boolean {
  return useStore(profileStore, selectHasActive);
}

/** Identifiant du profil actif (ou null). */
export function useActiveProfileId(): string | null {
  return useStore(profileStore, selectActiveId);
}

export function useProfileList(): Profile[] {
  return useStore(profileStore, selectProfiles);
}

export function useProfilesReady(): boolean {
  return useStore(profileStore, selectReady);
}

/** Actions sur les profils, sans abonnement à l'état. */
export function useProfileActions(): ProfileActions {
  return actions;
}

/**
 * Accès complet (écran « Qui regarde ? », éditeur de profil) : abonné à tout
 * l'état. Préférer les hooks atomiques ci-dessus dans les écrans fréquents.
 */
export function useProfiles(): ProfileContextValue {
  const state = useStore(profileStore, selectAll);
  const activeProfile = useActiveProfileOrNull();
  return {
    ready: state.ready,
    profiles: state.profiles,
    lastProfileId: state.lastProfileId,
    activeProfile,
    ...actions,
  };
}

/**
 * Profil actif, garanti non nul dans le groupe de routes `(main)` (protégé par son layout).
 */
export function useActiveProfile(): Profile {
  const activeProfile = useActiveProfileOrNull();
  if (!activeProfile) throw new Error('Aucun profil actif');
  return activeProfile;
}
