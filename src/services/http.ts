export type NetworkErrorCode = 'timeout' | 'network' | 'http' | 'parse' | 'auth' | 'invalid_url' | 'aborted';

export class NetworkError extends Error {
  constructor(
    public readonly code: NetworkErrorCode,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'NetworkError';
  }
}

export const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Combine un timeout avec un éventuel signal d'annulation externe.
 * Renvoie le signal à passer à fetch et une fonction de nettoyage.
 */
export function createTimeoutSignal(timeoutMs: number, external?: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (external?.aborted) controller.abort();
  external?.addEventListener('abort', onExternalAbort);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

/** Convertit une erreur de fetch en NetworkError explicite. */
export function toNetworkError(error: unknown, timedOut: boolean, aborted: boolean): NetworkError {
  if (error instanceof NetworkError) return error;
  if (timedOut) return new NetworkError('timeout', 'Le serveur ne répond pas (délai dépassé).');
  if (aborted) return new NetworkError('aborted', 'Requête annulée.');
  return new NetworkError(
    'network',
    "Impossible de joindre le serveur. Vérifiez l'URL et votre connexion.",
  );
}

/** Ajoute http:// si absent et retire le slash final. */
export function normalizeBaseUrl(input: string): string {
  let url = input.trim();
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  return url.replace(/\/+$/, '');
}

export function isLikelyValidUrl(input: string): boolean {
  return /^https?:\/\/[^\s/]+\.?[^\s]*$/i.test(normalizeBaseUrl(input));
}
