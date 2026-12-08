/**
 * Session de diffusion en cours (mobile) : un seul écran distant à la fois,
 * quel que soit le protocole (TV ICNTV du foyer, Google Cast, DLNA / UPnP).
 * Le mini-contrôleur ICNTV lit ce store et pilote l'écran via `castActions`.
 */
import { useSyncExternalStore } from 'react';

export type CastDeviceKind = 'icntv' | 'chromecast' | 'dlna';

export interface CastPlaybackState {
  /** Position (secondes). */
  position: number;
  /** Durée (secondes), 0 si inconnue (direct). */
  duration: number;
  playing: boolean;
  /** Volume 0–1 si l'écran le communique. */
  volume: number | null;
  /** Lecture terminée ou session fermée côté TV. */
  ended: boolean;
}

/** Commandes communes aux trois protocoles. */
export interface CastController {
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(seconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  stop(): Promise<void>;
  /** Suivi du statut distant ; renvoie la fonction de désabonnement. */
  watch(onState: (state: Partial<CastPlaybackState>) => void): () => void;
}

export interface ActiveCast {
  id: number;
  kind: CastDeviceKind;
  deviceName: string;
  title: string;
  isLive: boolean;
  state: CastPlaybackState;
  /** Dernière erreur de commande (affichée dans le mini-contrôleur). */
  error: string | null;
}

let active: ActiveCast | null = null;
let controller: CastController | null = null;
let unwatch: (() => void) | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function set(next: ActiveCast | null) {
  active = next;
  listeners.forEach((l) => l());
}

function patchState(id: number, patch: Partial<CastPlaybackState>) {
  if (!active || active.id !== id) return;
  set({ ...active, state: { ...active.state, ...patch } });
}

export function startCastSession(options: {
  kind: CastDeviceKind;
  deviceName: string;
  title: string;
  isLive: boolean;
  startPosition: number;
  duration?: number;
  controller: CastController;
}) {
  endLocalSession();
  const id = nextId++;
  controller = options.controller;
  set({
    id,
    kind: options.kind,
    deviceName: options.deviceName,
    title: options.title,
    isLive: options.isLive,
    state: {
      position: options.startPosition,
      duration: options.duration ?? 0,
      playing: true,
      volume: null,
      ended: false,
    },
    error: null,
  });
  try {
    unwatch = options.controller.watch((patch) => patchState(id, patch));
  } catch {
    unwatch = null;
  }
}

/** Oublie la session côté téléphone (sans commande à la TV). */
function endLocalSession() {
  unwatch?.();
  unwatch = null;
  controller = null;
  if (active) set(null);
}

async function run(command: (c: CastController) => Promise<void>, optimistic?: Partial<CastPlaybackState>) {
  const current = active;
  if (!current || !controller) return;
  if (optimistic) patchState(current.id, optimistic);
  try {
    await command(controller);
    if (active?.id === current.id && active.error) set({ ...active, error: null });
  } catch (error) {
    if (active?.id !== current.id) return;
    set({ ...active, error: error instanceof Error ? error.message : 'Commande refusée par l’écran.' });
  }
}

export const castActions = {
  play: () => run((c) => c.play(), { playing: true }),
  pause: () => run((c) => c.pause(), { playing: false }),
  seekTo: (seconds: number) => {
    const duration = active?.state.duration ?? 0;
    const target = Math.max(0, duration > 0 ? Math.min(duration - 1, seconds) : seconds);
    return run((c) => c.seekTo(target), { position: target });
  },
  seekBy: (delta: number) => castActions.seekTo((active?.state.position ?? 0) + delta),
  setVolume: (volume: number) => {
    const v = Math.min(1, Math.max(0, volume));
    return run((c) => c.setVolume(v), { volume: v });
  },
  /** Arrête la lecture sur la TV et ferme la session. */
  stop: async () => {
    const c = controller;
    endLocalSession();
    await c?.stop().catch(() => undefined);
  },
};

export function getActiveCast(): ActiveCast | null {
  return active;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useActiveCast(): ActiveCast | null {
  return useSyncExternalStore(subscribe, getActiveCast, getActiveCast);
}
