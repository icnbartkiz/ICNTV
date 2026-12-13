/**
 * Priorité absolue au flux vidéo : au lancement d'une chaîne ou d'un film, les
 * requêtes secondaires (synchronisation Supabase, enrichissement TMDB, guide
 * EPG, rafraîchissement du catalogue) attendent `PLAYBACK_PRIORITY_MS` pour
 * laisser bande passante et CPU au démarrage du décodeur.
 *
 * Équivalent de `InteractionManager.runAfterInteractions`, retiré de React
 * Native 0.88 : après la fenêtre de priorité, la tâche part au premier moment
 * où le thread JS est libre (`requestIdleCallback`).
 */
export const PLAYBACK_PRIORITY_MS = 3000;
const IDLE_TIMEOUT_MS = 300;

let holdUntil = 0;

/** Ouvre (ou prolonge) la fenêtre de priorité vidéo. */
export function holdSecondaryWork(ms: number = PLAYBACK_PRIORITY_MS): void {
  holdUntil = Math.max(holdUntil, Date.now() + ms);
}

/** Fenêtre de priorité vidéo en cours ? */
export function isPlaybackPriorityActive(): boolean {
  return Date.now() < holdUntil;
}

const waitIdle = () =>
  new Promise<void>((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(resolve, 0);
  });

/**
 * À attendre avant toute requête réseau secondaire. Résout immédiatement hors
 * lecture ; sinon à la fin de la fenêtre (prolongée si une autre vidéo démarre
 * entre-temps), puis au premier moment libre du thread JS.
 */
export async function whenSecondaryAllowed(): Promise<void> {
  if (!isPlaybackPriorityActive()) return;
  while (isPlaybackPriorityActive()) {
    await new Promise<void>((resolve) => setTimeout(resolve, holdUntil - Date.now()));
  }
  await waitIdle();
}
