import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Fonction d'identité stable qui appelle toujours la dernière version de
 * `fn`. À passer aux composants mémoïsés (cartes, lignes, rail de catégories) :
 * ils ne sont jamais redessinés à cause d'un callback recréé, sans risque de
 * fermeture périmée. Réservé aux gestionnaires d'événements (pas au rendu).
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
