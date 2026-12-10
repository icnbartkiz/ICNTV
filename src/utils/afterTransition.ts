/**
 * Diffère une tâche secondaire (historique, synchro Supabase, enrichissement
 * TMDB…) après l'animation d'ouverture d'un écran, pour une transition fluide.
 *
 * Remplace `InteractionManager.runAfterInteractions` : InteractionManager a été
 * retiré de React Native 0.88 (y accéder lève une erreur en développement).
 * La tâche part après la durée de la transition, puis au premier moment où le
 * thread JS est libre (`requestIdleCallback`, au plus `IDLE_TIMEOUT_MS` d'attente).
 *
 * Renvoie une fonction d'annulation (à appeler au démontage / changement d'élément).
 */
const TRANSITION_MS = 320;
const IDLE_TIMEOUT_MS = 500;

export function runAfterTransition(task: () => void): () => void {
  let cancelled = false;
  let idleHandle: number | null = null;
  const run = () => {
    if (!cancelled) task();
  };
  const timer = setTimeout(() => {
    if (cancelled) return;
    if (typeof requestIdleCallback === 'function') idleHandle = requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    else run();
  }, TRANSITION_MS);
  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (idleHandle !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleHandle);
  };
}
