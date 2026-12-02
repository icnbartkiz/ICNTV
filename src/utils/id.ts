/**
 * Identifiant court, unique et compatible avec les clés SecureStore
 * (alphanumérique uniquement).
 */
export function createId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
