import { useCallback, useEffect, useState } from 'react';

import { useActiveProfile, useProfiles } from '@/context/ProfileContext';
import { useParentalPin } from './useParentalPin';
import type { usePinPrompt } from './usePinPrompt';
import {
  categoryLockKey,
  getCategoryLocks,
  getCategoryLockState,
  setCategoryLocked,
  type CategoryLockOverrides,
} from '@/storage/categoryLockRepository';
import { parentalPinStore } from '@/storage/secureStore';
import type { Category } from '@/types/models';

type AskPin = ReturnType<typeof usePinPrompt>['askPin'];

/**
 * Verrouillage par catégorie pour une playlist du profil actif.
 * - `lockState(c)` : verrouillée ? détectée automatiquement ?
 * - `lock(c)` : protège la catégorie (crée le code PIN parental s'il n'existe pas)
 * - `unlock(c)` : retire la protection (code PIN actuel exigé)
 * - `changePin()` : modifie le code PIN parental (code actuel exigé)
 * - `requestAccess(c)` : à appeler avant d'ouvrir une catégorie ; demande le PIN si besoin.
 */
export function useParentalControl(playlistId: string, askPin: AskPin) {
  const profile = useActiveProfile();
  const { setParentalPin, isCategoryUnlocked, markCategoryUnlocked } = useProfiles();
  const pin = useParentalPin(askPin);
  const [overrides, setOverrides] = useState<CategoryLockOverrides | null>(null);

  useEffect(() => {
    let active = true;
    void getCategoryLocks(profile.id, playlistId).then((o) => active && setOverrides(o));
    return () => {
      active = false;
    };
  }, [profile.id, playlistId]);

  const sessionKey = (category: Category) => `${playlistId}:${categoryLockKey(category)}`;

  const lockState = useCallback(
    (category: Category) => getCategoryLockState(category, overrides ?? {}),
    [overrides],
  );

  const verifyParentalPin = async (subtitle: string): Promise<boolean> => {
    const pin = await askPin({
      title: 'Code PIN parental',
      subtitle,
      mode: { type: 'verify', verify: (p) => parentalPinStore.verify(profile.id, p) },
    });
    return pin !== null;
  };

  const requestAccess = async (category: Category): Promise<boolean> => {
    // Toujours relire : l'état a pu changer depuis un autre écran.
    const fresh = await getCategoryLocks(profile.id, playlistId);
    setOverrides(fresh);
    if (!getCategoryLockState(category, fresh).locked) return true;
    if (isCategoryUnlocked(sessionKey(category))) return true;

    let granted: boolean;
    if (!profile.hasParentalPin) {
      // Aucun code défini : on impose sa création avant d'ouvrir du contenu verrouillé.
      const pin = await askPin({
        title: 'Créez un code PIN parental',
        subtitle: `« ${category.name} » est verrouillée. Ce code protégera les catégories sensibles.`,
        mode: { type: 'create' },
      });
      if (pin) await setParentalPin(profile.id, pin);
      granted = pin !== null;
    } else {
      granted = await verifyParentalPin(`« ${category.name} » est verrouillée`);
    }
    if (granted) markCategoryUnlocked(sessionKey(category));
    return granted;
  };

  /** Protège la catégorie par le code PIN parental (créé au besoin). */
  const lock = async (category: Category): Promise<boolean> => {
    const hasPin = await pin.ensure(`Ce code protégera « ${category.name} » et les autres catégories verrouillées.`);
    if (!hasPin) return false;
    setOverrides(await setCategoryLocked(profile.id, playlistId, category, true));
    return true;
  };

  /** Retire la protection : le code PIN actuel est exigé. */
  const unlock = async (category: Category): Promise<boolean> => {
    if (profile.hasParentalPin && !(await verifyParentalPin(`Retirer le verrou de « ${category.name} »`))) {
      return false;
    }
    setOverrides(await setCategoryLocked(profile.id, playlistId, category, false));
    return true;
  };

  const toggleLock = async (category: Category): Promise<boolean> =>
    lockState(category).locked ? unlock(category) : lock(category);

  /** Ouvrable sans PIN (non verrouillée, ou déjà déverrouillée dans la session). */
  const isAccessible = (category: Category) =>
    !lockState(category).locked || isCategoryUnlocked(sessionKey(category));

  return {
    ready: overrides !== null,
    hasParentalPin: profile.hasParentalPin,
    lockState,
    isAccessible,
    requestAccess,
    lock,
    unlock,
    toggleLock,
    changePin: pin.change,
  };
}
