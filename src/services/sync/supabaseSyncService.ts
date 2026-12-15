/**
 * Client REST Supabase minimal (PostgREST `/rest/v1`), sans SDK : `fetch` natif.
 *
 * - URL / clé : `EXPO_PUBLIC_SUPABASE_URL` + `EXPO_PUBLIC_SUPABASE_ANON_KEY`
 *   (inlinées au build), avec repli sur les valeurs saisies dans les Paramètres
 *   (SecureStore). Aucune valeur n'est écrite dans le code.
 * - Clés 2026 `sb_publishable_…` : uniquement l'en-tête `apikey` (PostgREST
 *   refuse ces clés en `Authorization: Bearer`). Anciennes clés JWT (`eyJ…`) :
 *   `apikey` + `Authorization: Bearer`.
 * - Colonnes exactes du schéma (rien d'autre n'est lu ni écrit) :
 *   - `households` : id, sync_code, email, pin_hash, profiles, playlists,
 *     updated_at (`email` / `pin_hash` ne sont pas utilisés par l'app) ;
 *   - `watch_history` : id, household_id, profile_id, media_key, media_type,
 *     title, poster_url, position_seconds, duration_seconds, season_number,
 *     episode_number, is_favorite, updated_at.
 *   Accès limité par RLS au foyer dont le code est envoyé dans
 *   `x-household-code` (voir `supabase/schema.sql`).
 * - Toute erreur remonte avec sa raison réelle (configuration, réseau / VPN,
 *   statut HTTP + code et message PostgREST).
 */
import { createTimeoutSignal } from '../http';
import { supabaseConfigStore } from '@/storage/secureStore';

const ENV_URL = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim();
const ENV_KEY = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
const TIMEOUT_MS = 15_000;

// --- Erreurs explicites -------------------------------------------------------------------

export type SupabaseErrorKind = 'config' | 'network' | 'timeout' | 'http' | 'parse';

export class SupabaseError extends Error {
  constructor(
    public readonly kind: SupabaseErrorKind,
    message: string,
    public readonly status?: number,
    /** Code PostgreSQL / PostgREST (42501, PGRST204, 23505…). */
    public readonly pgCode?: string,
  ) {
    super(message);
    this.name = 'SupabaseError';
  }
}

export const MISSING_CONFIG_MESSAGE =
  'Variables Supabase manquantes dans ce build (EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY) : renseignez l’URL et la clé publique dans « Configuration Supabase ».';

/** Conseil selon le code d'erreur PostgREST / PostgreSQL renvoyé. */
function hintFor(pgCode: string | undefined, status: number): string {
  switch (pgCode) {
    case '42501':
      return 'Droits manquants pour la clé publique (GRANT / RLS) : exécutez supabase/schema.sql dans Supabase › SQL Editor.';
    case 'PGRST204':
    case '42703':
      return 'Colonne absente de la table : exécutez supabase/schema.sql pour mettre la table à jour.';
    case 'PGRST205':
    case '42P01':
      return 'Table introuvable : exécutez supabase/schema.sql dans Supabase › SQL Editor.';
    case '23505':
      return 'Ce Code Foyer existe déjà.';
    case '23514':
      return 'Valeur refusée par une contrainte de la table (format du Code Foyer ?).';
    case 'PGRST301':
    case 'PGRST302':
      return 'Clé Supabase refusée : vérifiez la clé publique (sb_publishable_… ou anon).';
    default:
      if (status === 401 || status === 403) return 'Accès refusé : vérifiez la clé publique et les règles RLS (supabase/schema.sql).';
      if (status === 404) return 'Ressource introuvable : vérifiez l’URL du projet Supabase.';
      return '';
  }
}

// --- Configuration ------------------------------------------------------------------------

export type SupabaseConfigSource = 'env' | 'custom';

export interface SupabaseConfig {
  url: string;
  apiKey: string;
  source: SupabaseConfigSource;
}

const cleanUrl = (url: string) => url.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');

/** Configuration active : `.env` / EAS du build, sinon valeurs des Paramètres. Relue à chaque appel. */
export async function getSupabaseConfig(): Promise<SupabaseConfig | null> {
  if (ENV_URL && ENV_KEY) return { url: cleanUrl(ENV_URL), apiKey: ENV_KEY, source: 'env' };
  const custom = await supabaseConfigStore.get().catch(() => ({ url: null, key: null }));
  if (custom.url && custom.key) return { url: cleanUrl(custom.url), apiKey: custom.key.trim(), source: 'custom' };
  return null;
}

/** Diagnostic des variables du build (jamais la clé elle-même). */
export function envDiagnostic(): { url: boolean; key: boolean; keyFormat: 'publishable' | 'jwt' | 'other' | 'missing' } {
  return {
    url: !!ENV_URL,
    key: !!ENV_KEY,
    keyFormat: !ENV_KEY ? 'missing' : ENV_KEY.startsWith('sb_publishable_') ? 'publishable' : ENV_KEY.startsWith('eyJ') ? 'jwt' : 'other',
  };
}

export const hasEnvSupabaseConfig = () => !!(ENV_URL && ENV_KEY);

export function setSupabaseConfig(url: string | null, key: string | null) {
  return supabaseConfigStore.set(url ? cleanUrl(url) : null, key);
}

/** En-têtes PostgREST selon le format de la clé. */
export function buildHeaders(apiKey: string, householdCode?: string, prefer = 'return=representation'): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Prefer: prefer,
  };
  // Ancien format JWT uniquement : une clé `sb_publishable_…` en Bearer est rejetée.
  if (apiKey.startsWith('eyJ')) headers.Authorization = `Bearer ${apiKey}`;
  if (householdCode) headers['x-household-code'] = householdCode;
  return headers;
}

interface PostgrestError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

async function rest<T>(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  options: { code: string; body?: unknown; prefer?: string; signal?: AbortSignal },
): Promise<T> {
  const config = await getSupabaseConfig();
  if (!config) throw new SupabaseError('config', MISSING_CONFIG_MESSAGE);
  if (!/^https?:\/\/[^/]+/i.test(config.url)) {
    throw new SupabaseError('config', `URL Supabase invalide : « ${config.url} » (attendu : https://xxxx.supabase.co).`);
  }
  const host = config.url.replace(/^https?:\/\//i, '').split('/')[0];
  const timeout = createTimeoutSignal(TIMEOUT_MS, options.signal);
  let response: Response;
  try {
    response = await fetch(`${config.url}/rest/v1/${path}`, {
      method,
      signal: timeout.signal,
      headers: buildHeaders(config.apiKey, options.code, options.prefer),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    if (timeout.didTimeout()) {
      throw new SupabaseError('timeout', `Supabase ne répond pas (délai de ${TIMEOUT_MS / 1000} s dépassé) : réseau lent ou VPN qui bloque ${host}.`);
    }
    const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
    throw new SupabaseError(
      'network',
      `Erreur réseau / VPN : ${host} est inaccessible${detail}. Vérifiez la connexion Internet, le VPN ou l’URL du projet.`,
    );
  } finally {
    timeout.cleanup();
  }

  const text = await response.text().catch(() => '');
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (response.ok) throw new SupabaseError('parse', `Réponse Supabase illisible (HTTP ${response.status}).`, response.status);
    }
  }
  if (!response.ok) {
    const err = (data && typeof data === 'object' ? data : {}) as PostgrestError;
    const parts = [`HTTP ${response.status}`, err.code, err.message ?? (text.slice(0, 160) || response.statusText)].filter(Boolean);
    const extra = [err.details, err.hint, hintFor(err.code, response.status)].filter(Boolean).join(' ');
    throw new SupabaseError('http', `Supabase : ${parts.join(' · ')}${extra ? ` — ${extra}` : ''}`, response.status, err.code);
  }
  return data as T;
}

// --- Code Foyer ------------------------------------------------------------------------

/** Sans 0/O, 1/I/L : lisible et facile à saisir à la télécommande. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
/** Format accepté à la saisie : `ICN-` + 3 à 8 caractères (le générateur en produit 6). */
export const HOUSEHOLD_CODE_PATTERN = /^ICN-[A-Z0-9]{3,8}$/;

function randomIndexes(count: number): number[] {
  const cryptoApi = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  if (cryptoApi?.getRandomValues) return [...cryptoApi.getRandomValues(new Uint32Array(count))];
  return Array.from({ length: count }, () => Math.floor(Math.random() * 2 ** 32));
}

/** « ICN-A7K9P2 » : 6 caractères aléatoires sans ambiguïté (~887 millions de combinaisons). */
export function generateHouseholdCode(): string {
  return `ICN-${randomIndexes(CODE_LENGTH)
    .map((n) => CODE_ALPHABET[n % CODE_ALPHABET.length])
    .join('')}`;
}

/**
 * Saisie tolérante : `.trim().toUpperCase()`, espaces / tirets accidentels,
 * préfixe facultatif. « icn a7k 9p2 », « A7K9P2 », « ICN-A7K-9P2 » → « ICN-A7K9P2 ».
 */
export function normalizeHouseholdCode(input: string): string | null {
  const compact = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith('ICN') ? compact.slice(3) : compact;
  const code = `ICN-${body}`;
  return HOUSEHOLD_CODE_PATTERN.test(code) ? code : null;
}

// --- Foyers ----------------------------------------------------------------------------

export type EntityMap = Record<string, unknown>;

/** Colonnes de `households` lues par l'app (`email` et `pin_hash` ne sont jamais touchées). */
export interface HouseholdRow {
  id: string;
  sync_code: string;
  profiles: EntityMap | null;
  playlists: EntityMap | null;
  updated_at: string;
}

const HOUSEHOLD_COLUMNS = 'id,sync_code,profiles,playlists,updated_at';

/** Identifiant utilisé par `watch_history.household_id`. */
export const householdIdOf = (row: HouseholdRow) => row.id;

/** `POST /rest/v1/households` — corps : `{ sync_code, profiles, playlists, updated_at }`. */
export async function createHousehold(syncCode: string, profiles: EntityMap, playlists: EntityMap): Promise<HouseholdRow> {
  const rows = await rest<HouseholdRow[]>('POST', `households?select=${HOUSEHOLD_COLUMNS}`, {
    code: syncCode,
    body: { sync_code: syncCode, profiles, playlists, updated_at: new Date().toISOString() },
    prefer: 'return=representation',
  });
  if (!rows?.[0]) {
    throw new SupabaseError('parse', 'Foyer créé mais non relu : la règle RLS « select » de households est absente (exécutez supabase/schema.sql).');
  }
  return rows[0];
}

export async function fetchHousehold(syncCode: string): Promise<HouseholdRow | null> {
  const rows = await rest<HouseholdRow[]>('GET', `households?sync_code=eq.${encodeURIComponent(syncCode)}&select=${HOUSEHOLD_COLUMNS}`, {
    code: syncCode,
  });
  return rows?.[0] ?? null;
}

/**
 * Écriture conditionnelle (verrou optimiste sur `updated_at`) : `null` si un
 * autre appareil a écrit entre-temps — il faut relire et refusionner.
 */
export async function updateHousehold(
  syncCode: string,
  previousUpdatedAt: string,
  profiles: EntityMap,
  playlists: EntityMap,
): Promise<HouseholdRow | null> {
  const rows = await rest<HouseholdRow[]>(
    'PATCH',
    `households?sync_code=eq.${encodeURIComponent(syncCode)}&updated_at=eq.${encodeURIComponent(previousUpdatedAt)}&select=${HOUSEHOLD_COLUMNS}`,
    { code: syncCode, body: { profiles, playlists, updated_at: new Date().toISOString() }, prefer: 'return=representation' },
  );
  return rows?.[0] ?? null;
}

// --- Cast vers la TV du foyer ----------------------------------------------------------

/**
 * Écrit `households.cast_payload` (commande de lecture pour la TV ICNTV du foyer).
 * `updated_at` n'est PAS modifié : la synchronisation des profils et playlists
 * (verrou optimiste sur `updated_at`) n'est pas perturbée.
 */
export async function sendCastPayload(syncCode: string, payload: unknown): Promise<void> {
  const rows = await rest<{ sync_code: string }[]>(
    'PATCH',
    `households?sync_code=eq.${encodeURIComponent(syncCode)}&select=sync_code`,
    { code: syncCode, body: { cast_payload: payload }, prefer: 'return=representation' },
  );
  if (!rows?.length) throw new SupabaseError('http', 'Foyer introuvable : reconnectez cet appareil au Code Foyer.');
}

export async function fetchCastPayload(syncCode: string, signal?: AbortSignal): Promise<unknown> {
  const rows = await rest<{ cast_payload: unknown }[]>(
    'GET',
    `households?sync_code=eq.${encodeURIComponent(syncCode)}&select=cast_payload`,
    { code: syncCode, signal },
  );
  return rows?.[0]?.cast_payload ?? null;
}

/**
 * Remet `cast_payload` à `null` une fois la commande traitée par la TV, seulement
 * s'il contient encore cette commande (une commande plus récente n'est jamais effacée).
 */
export async function clearCastPayload(syncCode: string, payloadId: string): Promise<void> {
  await rest<unknown>(
    'PATCH',
    `households?sync_code=eq.${encodeURIComponent(syncCode)}&cast_payload->>id=eq.${encodeURIComponent(payloadId)}`,
    { code: syncCode, body: { cast_payload: null }, prefer: 'return=minimal' },
  );
}

// --- Recommandations partagées au foyer -----------------------------------------------------

/** Nombre maximal de fiches recommandées conservées dans `households.shared_recommendations`. */
const MAX_SHARED_RECOMMENDATIONS = 30;

/**
 * Ajoute une fiche en tête de `households.shared_recommendations` (tableau JSON,
 * la plus récente d'abord, 30 au plus, dédoublonnée par `id`). Comme
 * `cast_payload`, `updated_at` n'est PAS modifié : la synchronisation des
 * profils et playlists n'est pas perturbée.
 */
export async function addSharedRecommendation<T extends { id: string }>(syncCode: string, recommendation: T): Promise<void> {
  const filter = `households?sync_code=eq.${encodeURIComponent(syncCode)}`;
  const rows = await rest<{ shared_recommendations: unknown }[]>('GET', `${filter}&select=shared_recommendations`, { code: syncCode });
  if (!rows?.length) throw new SupabaseError('http', 'Foyer introuvable : reconnectez cet appareil au Code Foyer.');
  const current = Array.isArray(rows[0].shared_recommendations) ? (rows[0].shared_recommendations as { id?: unknown }[]) : [];
  const next = [recommendation, ...current.filter((r) => r && r.id !== recommendation.id)].slice(0, MAX_SHARED_RECOMMENDATIONS);
  await rest<unknown>('PATCH', filter, {
    code: syncCode,
    body: { shared_recommendations: next },
    prefer: 'return=minimal',
  });
}

/** Fiches recommandées par les appareils du foyer (la plus récente d'abord). */
export async function fetchSharedRecommendations(syncCode: string, signal?: AbortSignal): Promise<unknown[]> {
  const rows = await rest<{ shared_recommendations: unknown }[]>(
    'GET',
    `households?sync_code=eq.${encodeURIComponent(syncCode)}&select=shared_recommendations`,
    { code: syncCode, signal },
  );
  const list = rows?.[0]?.shared_recommendations;
  return Array.isArray(list) ? list : [];
}

// --- Historique de lecture ------------------------------------------------------------

export type WatchMediaType = 'movie' | 'series';

/**
 * Ligne `watch_history` envoyée / reçue. `id` est attribué par la base (jamais
 * envoyé) : l'upsert s'appuie sur `household_id, profile_id, media_key`.
 */
export interface WatchHistoryRow {
  household_id: string;
  profile_id: string;
  media_key: string;
  media_type: WatchMediaType;
  title: string | null;
  poster_url: string | null;
  position_seconds: number;
  duration_seconds: number;
  season_number: number | null;
  episode_number: number | null;
  is_favorite: boolean;
  updated_at: string;
}

const WATCH_HISTORY_COLUMNS =
  'household_id,profile_id,media_key,media_type,title,poster_url,position_seconds,duration_seconds,season_number,episode_number,is_favorite,updated_at';

const UPSERT_CHUNK = 200;

/** Entier PostgreSQL : `10355.7` → `10356` (sinon HTTP 400 · 22P02 « invalid input syntax for type integer »). */
export const toInt = (value: unknown): number => Math.round(Number(value) || 0);
const toNullableInt = (value: unknown): number | null =>
  value === null || value === undefined || value === '' ? null : toInt(value);

/** Arrondit toutes les colonnes entières d'une ligne (y compris celles d'anciennes files d'attente). */
export function sanitizeWatchHistoryRow(row: WatchHistoryRow): WatchHistoryRow {
  return {
    ...row,
    position_seconds: toInt(row.position_seconds),
    duration_seconds: toInt(row.duration_seconds),
    season_number: toNullableInt(row.season_number),
    episode_number: toNullableInt(row.episode_number),
  };
}

/** Upsert (`on_conflict=household_id,profile_id,media_key`) ; la base garde la ligne la plus récente. */
export async function upsertWatchHistory(syncCode: string, rows: WatchHistoryRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    await rest('POST', `watch_history?on_conflict=household_id,profile_id,media_key&columns=${WATCH_HISTORY_COLUMNS}`, {
      code: syncCode,
      body: rows.slice(i, i + UPSERT_CHUNK).map(sanitizeWatchHistoryRow),
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }
}

/** Lignes modifiées depuis `sinceIso` (tout l'historique si absent), par pages. */
export async function fetchWatchHistory(syncCode: string, householdId: string, sinceIso?: string): Promise<WatchHistoryRow[]> {
  const out: WatchHistoryRow[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const since = sinceIso ? `&updated_at=gt.${encodeURIComponent(sinceIso)}` : '';
    const page = await rest<WatchHistoryRow[]>(
      'GET',
      `watch_history?household_id=eq.${encodeURIComponent(householdId)}${since}&select=${WATCH_HISTORY_COLUMNS}&order=updated_at.asc&limit=${pageSize}&offset=${offset}`,
      { code: syncCode },
    );
    out.push(...(page ?? []));
    if (!page || page.length < pageSize) return out;
  }
}

/**
 * Test de connexion (Paramètres) : URL joignable, clé acceptée, droits sur
 * `households`. Renvoie un message lisible ; lève une `SupabaseError` sinon.
 */
export async function testSupabaseConnection(): Promise<string> {
  const config = await getSupabaseConfig();
  if (!config) throw new SupabaseError('config', MISSING_CONFIG_MESSAGE);
  await rest('GET', 'households?select=sync_code&limit=1', { code: 'ICN-TEST00' });
  const origin = config.source === 'env' ? 'variables du build' : 'configuration saisie sur l’appareil';
  return `Connexion Supabase OK (${config.url.replace(/^https?:\/\//i, '')}, ${origin}).`;
}
