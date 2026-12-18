/**
 * État des abonnements IPTV (Xtream Codes) : statut, expiration, sessions.
 *
 * Interroge l'endpoint officiel `player_api.php` (sans action) et lit
 * `user_info`. Résultat gardé en mémoire et dans AsyncStorage (local, jamais
 * synchronisé ; aucun identifiant n'y est écrit). Garde-fou anti-spam : un
 * même compte n'est jamais interrogé plus d'une fois par minute, même sur
 * « Actualiser ».
 *
 * Sécurité : l'URL de la requête contient le mot de passe ; elle n'est jamais
 * journalisée, et les messages d'erreur ne reprennent ni l'URL ni les identifiants.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { createTimeoutSignal, normalizeBaseUrl } from '@/services/http';
import { storageKeys } from '@/storage/keys';
import { playlistSecretStore } from '@/storage/secureStore';
import type { Playlist, XtreamAccountInfo } from '@/types/models';

const TIMEOUT_MS = 6000;
/** Délai minimal entre deux interrogations d'un même compte. */
export const SUBSCRIPTION_REFRESH_GUARD_MS = 60_000;
/** Seuil « Expire bientôt ». */
export const EXPIRING_SOON_DAYS = 7;
const DAY_MS = 86_400_000;

/** Champs utiles de `user_info` (les panels renvoient nombres ou chaînes). */
interface XtreamUserInfoPayload {
  auth?: number | string | null;
  status?: string | null;
  exp_date?: number | string | null;
  is_trial?: number | string | null;
  active_cons?: number | string | null;
  max_connections?: number | string | null;
}

export interface XtreamSubscription {
  supported: true;
  /** Statut brut du serveur : `Active`, `Expired`, `Disabled`, `Banned`… */
  status: string;
  /** Expiration en ms, `null` = illimité. */
  expiresAt: number | null;
  /** « 14/05/2027 », ou « Illimité ». */
  expDate: string;
  /** Jours restants (arrondis au supérieur, négatifs si expiré), `null` = illimité. */
  daysLeft: number | null;
  activeConnections: number;
  /** 0 = limite inconnue. */
  maxConnections: number;
  isTrial: boolean;
  checkedAt: number;
}

export type SubscriptionInfo = XtreamSubscription | { supported: false; reason: 'M3U' };

export interface SubscriptionResult {
  info: SubscriptionInfo | null;
  /** Dernière interrogation en échec (les infos affichées sont alors celles en cache). */
  error?: string;
  /** `true` si la requête a été évitée par le garde-fou de 60 s. */
  throttled?: boolean;
}

// --- Conversion -------------------------------------------------------------------------

const formatShortDate = (ms: number) =>
  new Date(ms).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** `exp_date` : timestamp Unix (s) ; `null`, `"null"`, vide ou 0 = illimité. */
function parseExpiry(value: XtreamUserInfoPayload['exp_date']): number | null {
  if (value === null || value === undefined || value === '' || value === 'null') return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

function toSubscription(
  fields: { status: string; expiresAt: number | null; activeConnections: number; maxConnections: number; isTrial: boolean; checkedAt: number },
  now = Date.now(),
): XtreamSubscription {
  return {
    supported: true,
    ...fields,
    expDate: fields.expiresAt === null ? 'Illimité' : formatShortDate(fields.expiresAt),
    daysLeft: fields.expiresAt === null ? null : Math.ceil((fields.expiresAt - now) / DAY_MS),
  };
}

export function parseUserInfo(userInfo: XtreamUserInfoPayload, now = Date.now()): XtreamSubscription {
  return toSubscription(
    {
      status: userInfo.status?.trim() || 'Unknown',
      expiresAt: parseExpiry(userInfo.exp_date),
      activeConnections: Number(userInfo.active_cons) || 0,
      maxConnections: Number(userInfo.max_connections) || 0,
      isTrial: String(userInfo.is_trial) === '1',
      checkedAt: now,
    },
    now,
  );
}

/** Infos enregistrées à l'ajout de la playlist (avant toute actualisation). */
function fromStoredAccount(account: XtreamAccountInfo): XtreamSubscription {
  return toSubscription({
    status: account.status,
    expiresAt: account.expiresAt,
    activeConnections: account.activeConnections ?? 0,
    maxConnections: account.maxConnections ?? 0,
    isTrial: account.isTrial,
    checkedAt: account.checkedAt,
  });
}

/** Jours restants recalculés à l'instant (une info en cache vieillit). */
const refreshDays = (s: XtreamSubscription): XtreamSubscription =>
  s.expiresAt === null ? s : { ...s, daysLeft: Math.ceil((s.expiresAt - Date.now()) / DAY_MS) };

// --- Requête ----------------------------------------------------------------------------

/** Erreur au message destiné à l'utilisateur (jamais d'URL ni d'identifiant). */
class SubscriptionError extends Error {}

async function fetchSubscription(playlist: Extract<Playlist, { type: 'xtream' }>): Promise<XtreamSubscription> {
  const secret = await playlistSecretStore.get(playlist.id);
  if (secret?.type !== 'xtream') throw new SubscriptionError('Identifiants indisponibles sur cet appareil.');
  const serverUrl = normalizeBaseUrl(playlist.serverUrl.replace(/\/(player_api|get|xmltv)\.php.*$/i, ''));
  const url = `${serverUrl}/player_api.php?username=${encodeURIComponent(secret.username.trim())}&password=${encodeURIComponent(secret.password)}`;

  const timeout = createTimeoutSignal(TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: timeout.signal, headers: { Accept: 'application/json' } });
    if (response.status === 401 || response.status === 403) throw new SubscriptionError('Identifiants refusés par le serveur.');
    if (!response.ok) throw new SubscriptionError(`Erreur serveur (HTTP ${response.status}).`);
    const data = (await response.json().catch(() => null)) as { user_info?: XtreamUserInfoPayload } | null;
    const userInfo = data?.user_info;
    if (!userInfo) throw new SubscriptionError('Réponse inattendue : pas d’informations de compte.');
    // auth = 0 : identifiants refusés, mais le statut (Expired, Disabled…) reste parlant.
    if (Number(userInfo.auth) !== 1 && !userInfo.status) throw new SubscriptionError('Identifiants refusés par le serveur.');
    return parseUserInfo(userInfo);
  } catch (error) {
    if (timeout.didTimeout()) throw new SubscriptionError('Le serveur ne répond pas (plus de 6 s).');
    if (error instanceof SubscriptionError) throw error;
    // Erreur réseau brute : message générique, jamais l'URL (qui contient le mot de passe).
    throw new SubscriptionError('Serveur injoignable. Vérifiez votre connexion.');
  } finally {
    timeout.cleanup();
  }
}

// --- Cache ------------------------------------------------------------------------------

const memory = new Map<string, XtreamSubscription>();
/** Dernière tentative (réussie ou non) par playlist : base du garde-fou anti-spam. */
const lastAttempt = new Map<string, number>();
const lastError = new Map<string, string>();
const inFlight = new Map<string, Promise<SubscriptionResult>>();

async function readCached(playlist: Extract<Playlist, { type: 'xtream' }>): Promise<XtreamSubscription | null> {
  const hit = memory.get(playlist.id);
  if (hit) return hit;
  try {
    const raw = await AsyncStorage.getItem(storageKeys.subscription(playlist.id));
    if (raw) {
      const stored = JSON.parse(raw) as XtreamSubscription;
      memory.set(playlist.id, stored);
      return stored;
    }
  } catch {
    // Cache illisible : ignoré.
  }
  return playlist.account ? fromStoredAccount(playlist.account) : null;
}

/** Infos en cache uniquement (affichage instantané, sans réseau). */
export async function getCachedSubscription(playlist: Playlist): Promise<SubscriptionInfo | null> {
  if (playlist.type !== 'xtream') return { supported: false, reason: 'M3U' };
  const cached = await readCached(playlist);
  return cached ? refreshDays(cached) : null;
}

/**
 * Infos d'abonnement : interroge le serveur, sauf si le compte l'a été il y a
 * moins de 60 s (renvoie alors le cache, `throttled: true`). M3U : non pris en charge.
 */
export function getSubscription(playlist: Playlist): Promise<SubscriptionResult> {
  if (playlist.type !== 'xtream') return Promise.resolve({ info: { supported: false, reason: 'M3U' } });
  const pending = inFlight.get(playlist.id);
  if (pending) return pending;

  const promise = (async (): Promise<SubscriptionResult> => {
    const cached = await readCached(playlist);
    const last = lastAttempt.get(playlist.id) ?? 0;
    if (Date.now() - last < SUBSCRIPTION_REFRESH_GUARD_MS) {
      return { info: cached ? refreshDays(cached) : null, error: lastError.get(playlist.id), throttled: true };
    }
    lastAttempt.set(playlist.id, Date.now());
    try {
      const fresh = await fetchSubscription(playlist);
      memory.set(playlist.id, fresh);
      lastError.delete(playlist.id);
      void AsyncStorage.setItem(storageKeys.subscription(playlist.id), JSON.stringify(fresh)).catch(() => undefined);
      return { info: fresh };
    } catch (error) {
      const message = error instanceof SubscriptionError ? error.message : 'Actualisation impossible.';
      lastError.set(playlist.id, message);
      return { info: cached ? refreshDays(cached) : null, error: message };
    }
  })().finally(() => inFlight.delete(playlist.id));

  inFlight.set(playlist.id, promise);
  return promise;
}

/** Secondes avant la prochaine actualisation autorisée (0 = tout de suite). */
export function refreshCooldownSeconds(playlistId: string): number {
  const last = lastAttempt.get(playlistId) ?? 0;
  return Math.max(0, Math.ceil((last + SUBSCRIPTION_REFRESH_GUARD_MS - Date.now()) / 1000));
}

// --- Présentation -----------------------------------------------------------------------

export type SubscriptionTone = 'success' | 'warning' | 'danger' | 'muted';

export interface SubscriptionSummary {
  badge: string;
  tone: SubscriptionTone;
  /** « Expire le 14/05/2027 · 147 jours restants », « Abonnement illimité »… */
  expiry: string;
  /** « 1 / 2 sessions actives », ou `null` (M3U). */
  sessions: string | null;
  /** Remplissage de la jauge (0-1), `null` sans limite connue. */
  sessionRatio: number | null;
  /** Toutes les connexions autorisées sont utilisées. */
  sessionsFull: boolean;
}

const STATUS_LABELS: Record<string, string> = {
  disabled: 'Désactivé',
  banned: 'Banni',
  expired: 'Expiré',
};

export function describeSubscription(info: SubscriptionInfo): SubscriptionSummary {
  if (!info.supported) {
    return {
      badge: 'M3U',
      tone: 'muted',
      expiry: 'Lien M3U simple : état de l’abonnement non communiqué.',
      sessions: null,
      sessionRatio: null,
      sessionsFull: false,
    };
  }
  const status = info.status.toLowerCase();
  const expired = status === 'expired' || (info.daysLeft !== null && info.daysLeft <= 0);
  const active = status === 'active' && !expired;
  const trial = info.isTrial ? ' (essai)' : '';

  let badge: string;
  let tone: SubscriptionTone;
  if (expired) {
    badge = '● Expiré';
    tone = 'danger';
  } else if (!active) {
    badge = `● ${STATUS_LABELS[status] ?? info.status}`;
    tone = 'danger';
  } else if (info.daysLeft !== null && info.daysLeft <= EXPIRING_SOON_DAYS) {
    badge = `● Expire bientôt${trial}`;
    tone = 'warning';
  } else {
    badge = `● Actif${trial}`;
    tone = 'success';
  }

  const days = info.daysLeft ?? 0;
  const expiry =
    info.expiresAt === null
      ? 'Abonnement illimité (aucune date d’expiration)'
      : expired
        ? `Expiré le ${info.expDate}`
        : `Expire le ${info.expDate} · ${days} jour${days > 1 ? 's' : ''} restant${days > 1 ? 's' : ''}`;

  const { activeConnections: used, maxConnections: max } = info;
  const sessions =
    max > 0
      ? `${used} / ${max} session${max > 1 ? 's' : ''} active${used > 1 ? 's' : ''}`
      : `${used} session${used > 1 ? 's' : ''} active${used > 1 ? 's' : ''} (limite non communiquée)`;
  return {
    badge,
    tone,
    expiry,
    sessions,
    sessionRatio: max > 0 ? Math.min(1, used / max) : null,
    sessionsFull: max > 0 && used >= max,
  };
}
