import { useMemo, useSyncExternalStore } from 'react';

/**
 * Mini-store à sélecteurs atomiques (même modèle que Zustand, sans dépendance
 * native ni JS supplémentaire) : un composant ne se redessine que si la valeur
 * qu'il sélectionne change (`Object.is` ou comparateur fourni).
 */
export interface Store<S> {
  getState: () => S;
  setState: (patch: Partial<S> | ((state: S) => Partial<S>)) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<S extends object>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    setState: (patch) => {
      const next = typeof patch === 'function' ? patch(state) : patch;
      if (Object.keys(next).every((k) => Object.is(next[k as keyof S], state[k as keyof S]))) return;
      state = { ...state, ...next };
      listeners.forEach((l) => l());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Lecture mémoïsée d'une sélection : même valeur tant que l'état (ou le résultat comparé) ne change pas. */
function createSnapshot<S, T>(store: Store<S>, selector: (state: S) => T, isEqual: (a: T, b: T) => boolean) {
  let cached: { state: S; value: T } | null = null;
  return () => {
    const state = store.getState();
    if (cached && cached.state === state) return cached.value;
    const value = selector(state);
    cached = { state, value: cached && isEqual(cached.value, value) ? cached.value : value };
    return cached.value;
  };
}

/**
 * Sélection atomique : `useStore(store, (s) => s.activeProfileId)`. Déclarer
 * les sélecteurs hors du composant (identité stable) ; `isEqual` évite un
 * rendu quand la valeur est recalculée mais identique (objet rechargé).
 */
export function useStore<S, T>(store: Store<S>, selector: (state: S) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const getSnapshot = useMemo(() => createSnapshot(store, selector, isEqual), [store, selector, isEqual]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
