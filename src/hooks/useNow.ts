import { useSyncExternalStore } from 'react';

/**
 * Horloge partagée : un seul intervalle pour toute l'app, quel que soit le nombre
 * de barres de progression EPG affichées.
 */
const TICK_MS = 15_000;
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const getSnapshot = () => now;

/** Heure courante (ms), rafraîchie toutes les 15 s. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot);
}
