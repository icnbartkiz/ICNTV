import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import { useActiveProfile, useProfileActions } from '@/context/ProfileContext';
import { useParentalPin } from './useParentalPin';
import type { usePinPrompt } from './usePinPrompt';
import {
  categoryLockKey,
  getCategoryLocks,
  getCategoryLockState,
  setCategoryLocked,
  type CategoryLockOverrides,
} from '@/storage/categoryLockRepository';
import { consumeTakenFlag, offerHandoff, takeHandoff, withdrawHandoff } from '@/services/parentalHandoff';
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
 * - `relock()` : à appeler en ouvrant une vue sans contrôle (« Toutes », « Favoris »).
 *
 * Déverrouillage TEMPORAIRE, jamais persisté ni partagé : un seul identifiant
 * en mémoire locale de l'écran (`unlockedCategoryId`), remis à
 * `null` dès qu'une autre catégorie est ouverte et dès que l'écran perd le
 * focus (autre onglet, Réglages…). Revenir sur la catégorie redemande le code.
 * Seule exception : la fiche ou le lecteur ouvert DEPUIS la catégorie reçoit le
 * relais (`parentalHandoff`) et, au retour, l'écran d'origine reste déverrouillé.
 */
export function useParentalControl(playlistId: string, askPin: AskPin, options: { onRelock?: () => void } = {}) {
  const profile = useActiveProfile();
  const { setParentalPin } = useProfileActions();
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

  /** Seule catégorie ouverte par code PIN (jamais de liste / Set : une à la fois). */
  const [unlockedCategoryId, setUnlockedCategoryId] = useState<string | null>(null);
  // Copie synchrone pour les callbacks asynchrones et les effets de focus.
  const unlockedRef = useRef<string | null>(null);
  const onRelockRef = useRef(options.onRelock);
  useEffect(() => {
    onRelockRef.current = options.onRelock;
  });
  const setUnlocked = useCallback((key: string | null) => {
    unlockedRef.current = key;
    setUnlockedCategoryId(key);
  }, []);

  /** Reverrouille immédiatement la catégorie temporairement ouverte. */
  const relock = useCallback(() => {
    if (unlockedRef.current === null) return;
    setUnlocked(null);
    onRelockRef.current?.();
  }, [setUnlocked]);

  // Écran quitté : reverrouillage immédiat. Le déverrouillage est seulement
  // offert à la fiche / au lecteur ouvert depuis cette catégorie ; s'il a été
  // pris, il est rétabli au retour sur l'écran (sinon, nouveau code obligatoire).
  const suspendedRef = useRef<string | null>(null);
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      // Écran démonté (retour à la liste) : aucun relais ne doit survivre.
      unmountedRef.current = true;
      if (suspendedRef.current) withdrawHandoff(suspendedRef.current);
      if (unlockedRef.current) withdrawHandoff(unlockedRef.current);
    };
  }, []);
  useFocusEffect(
    useCallback(() => {
      const suspended = suspendedRef.current;
      suspendedRef.current = null;
      if (suspended && consumeTakenFlag(suspended)) setUnlocked(suspended);
      return () => {
        const key = unlockedRef.current;
        if (!key) return;
        suspendedRef.current = key;
        if (!unmountedRef.current) offerHandoff(key);
        relock();
      };
    }, [relock, setUnlocked]),
  );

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

  /**
   * À appeler en sélectionnant une catégorie, AVANT de changer la catégorie
   * active : toute autre catégorie (même non verrouillée) reverrouille la
   * précédente, `unlockedCategoryId` repasse à `null`.
   */
  const handleSelectCategory = (category: Category) => {
    if (sessionKey(category) !== unlockedRef.current) relock();
  };

  const requestAccess = async (category: Category): Promise<boolean> => {
    const key = sessionKey(category);
    // Synchrone, avant toute attente : la catégorie précédente est reverrouillée.
    handleSelectCategory(category);
    // Toujours relire : l'état a pu changer depuis un autre écran.
    const fresh = await getCategoryLocks(profile.id, playlistId);
    setOverrides(fresh);
    if (!getCategoryLockState(category, fresh).locked) return true;
    if (unlockedRef.current === key) return true;
    // Ouvert depuis la même catégorie déjà déverrouillée (fiche, lecteur) : relais sans nouveau code.
    if (await takeHandoff(key)) {
      setUnlocked(key);
      return true;
    }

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
    if (granted) setUnlocked(key);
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

  /** Ouvrable sans PIN : non verrouillée, ou temporairement déverrouillée sur cet écran. */
  const isAccessible = (category: Category) =>
    !lockState(category).locked || unlockedCategoryId === sessionKey(category);

  return {
    ready: overrides !== null,
    hasParentalPin: profile.hasParentalPin,
    lockState,
    isAccessible,
    requestAccess,
    relock,
    handleSelectCategory,
    unlockedCategoryId,
    lock,
    unlock,
    toggleLock,
    changePin: pin.change,
  };
}
