import { useSyncExternalStore } from 'react';

/**
 * Rail latéral TV ouvert (un de ses éléments a le focus). Partagé avec les
 * écrans : l'accueil met son carrousel en pause tant que le rail est ouvert.
 */
let railExpanded = false;
const listeners = new Set<() => void>();

export function setRailExpanded(value: boolean) {
  if (value === railExpanded) return;
  railExpanded = value;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRailExpanded(): boolean {
  return useSyncExternalStore(subscribe, () => railExpanded);
}
