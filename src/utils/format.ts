import type { XtreamAccountInfo } from '@/types/models';

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

export interface AccountSummary {
  label: string;
  tone: 'success' | 'warning' | 'danger';
  expiry: string;
}

/** Résumé lisible de l'état d'un compte Xtream. */
export function describeAccount(account: XtreamAccountInfo, now = Date.now()): AccountSummary {
  const expired = account.expiresAt !== null && account.expiresAt < now;
  const active = account.status.toLowerCase() === 'active' && !expired;
  const expiry = account.expiresAt === null ? 'Illimité' : formatDate(account.expiresAt);

  if (active) {
    const daysLeft =
      account.expiresAt === null ? Infinity : (account.expiresAt - now) / 86_400_000;
    return {
      label: account.isTrial ? 'Actif (essai)' : 'Actif',
      tone: daysLeft < 7 ? 'warning' : 'success',
      expiry,
    };
  }
  return { label: expired ? 'Expiré' : account.status, tone: 'danger', expiry };
}

/** Texte affichable : chaîne non vide, sans espaces superflus ni caractères invisibles. */
export function cleanDisplayName(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  return text.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}
