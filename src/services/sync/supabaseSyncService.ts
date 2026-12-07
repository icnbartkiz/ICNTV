/**
 * Client REST Supabase minimal (PostgREST `/rest/v1`), sans SDK : `fetch` natif.
 *
 * - URL / clé : `EXPO_PUBLIC_SUPABASE_URL` + `EXPO_PUBLIC_SUPABASE_ANON_KEY`
 *   (inlinées au build), avec repli sur les valeurs saisies dans les Paramètres
 *   (SecureStore). Aucune valeur n'est écrite dans le code.
 * - Clés 2026 `sb_publishable_…` : uniquement l'en-tête `apikey` (PostgREST
 *   refuse ces clés en `Authorization: Bearer`). Anciennes clés JWT (`eyJ…`) :
 *   `apikey` + `Authorization: Bearer`.
 * - Accès limité par RLS au foyer dont le code est envoyé dans `x-household-code`
 *   (voir `supabase/schema.sql`).
 */
import { createTimeoutSignal, NetworkError, toNetworkError } from '../http';
import { supabaseConfigStore } from '@/storage/secureStore';

const ENV_URL = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim();
const ENV_KEY = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
const TIMEOUT_MS = 15_000;

export type SupabaseConfigSource = 'env' | 'custom' | 'none';

export interface SupabaseConfig {
  url: string;
  apiKey: string;
  source: SupabaseConfigSource;
}

/** Configuration active : `.env` du build, sinon valeurs des Paramètres. Relue à chaque appel. */
export async function getSupabaseConfig(): Promise<SupabaseConfig | null> {
  if (ENV_URL && ENV_KEY) return { url: ENV_URL.replace(/\/+$/, ''), apiKey: ENV_KEY, source: 'env' };
  const custom = await supabaseConfigStore.get().catch(() => ({ url: null, key: null }));
  if (custom.url && custom.key) return { url: custom.url.replace(/\/+$/, ''), apiKey: custom.key, source: 'custom' };
  return null;
}

export const hasEnvSupabaseConfig = () => !!(ENV_URL && ENV_KEY);

export function setSupabaseConfig(url: string | null, key: string | null) {
  return supabaseConfigStore.set(url, key);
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

async function rest<T>(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  options: { code: string; body?: unknown; prefer?: string; signal?: AbortSignal },
): Promise<T> {
  const config = await getSupabaseConfig();
  if (!config) throw new NetworkError('auth', 'Supabase non configuré (URL et clé publique).');
  const timeout = createTimeoutSignal(TIMEOUT_MS, options.signal);
  try {
    const response = await fetch(`${config.url}/rest/v1/${path}`, {
      method,
      signal: timeout.signal,
      headers: buildHeaders(config.apiKey, options.code, options.prefer),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await response.text();
    const data: unknown = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const message = (data as { message?: string } | null)?.message ?? `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        throw new NetworkError('auth', `Supabase refuse l'accès : ${message}`, response.status);
      }
      throw new NetworkError('http', `Supabase : ${message}`, response.status);
    }
    return data as T;
  } catch (error) {
    throw toNetworkError(error, timeout.didTimeout(), !!options.signal?.aborted);
  } finally {
    timeout.cleanup();
  }
}

// --- Code Foyer ------------------------------------------------------------------------

/** Sans 0/O, 1/I/L : lisible et facile à saisir à la télécommande. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const HOUSEHOLD_CODE_PATTERN = /^ICN-[A-Z0-9]{6}$/;

function randomIndexes(count: number): number[] {
  const cryptoApi = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  if (cryptoApi?.getRandomValues) return [...cryptoApi.getRandomValues(new Uint32Array(count))];
  return Array.from({ length: count }, () => Math.floor(Math.random() * 2 ** 32));
}

/** « ICN-7KQ4MZ » : 6 caractères aléatoires (~887 millions de combinaisons). */
export function generateHouseholdCode(): string {
  return `ICN-${randomIndexes(6)
    .map((n) => CODE_ALPHABET[n % CODE_ALPHABET.length])
    .join('')}`;
}

/** Saisie tolérante : « icn 7kq4mz », « 7KQ4MZ », « ICN-7KQ-4MZ » → « ICN-7KQ4MZ ». */
export function normalizeHouseholdCode(input: string): string | null {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = raw.startsWith('ICN') && raw.length === 9 ? raw.slice(3) : raw;
  const code = `ICN-${body}`;
  return HOUSEHOLD_CODE_PATTERN.test(code) ? code : null;
}

// --- Foyers ----------------------------------------------------------------------------

export interface HouseholdRow<D = unknown> {
  id: string;
  code: string;
  data: D;
  revision: number;
  updated_at: string;
}

export async function createHousehold<D>(code: string, data: D): Promise<HouseholdRow<D>> {
  const rows = await rest<HouseholdRow<D>[]>('POST', 'households', { code, body: { code, data, revision: 1 } });
  if (!rows?.[0]) throw new NetworkError('parse', 'Création du foyer : réponse vide.');
  return rows[0];
}

export async function fetchHousehold<D>(code: string): Promise<HouseholdRow<D> | null> {
  const rows = await rest<HouseholdRow<D>[]>('GET', `households?code=eq.${encodeURIComponent(code)}&select=*`, { code });
  return rows?.[0] ?? null;
}

/**
 * Écriture conditionnelle (verrou optimiste) : `null` si un autre appareil a
 * écrit entre-temps (révision différente) — il faut relire et refusionner.
 */
export async function updateHousehold<D>(code: string, id: string, revision: number, data: D): Promise<HouseholdRow<D> | null> {
  const rows = await rest<HouseholdRow<D>[]>('PATCH', `households?id=eq.${id}&revision=eq.${revision}`, {
    code,
    body: { data, revision: revision + 1, updated_at: new Date().toISOString() },
  });
  return rows?.[0] ?? null;
}

// --- Historique de lecture ------------------------------------------------------------

export interface WatchHistoryRow {
  household_id: string;
  profile_id: string;
  media_key: string;
  local_key: string;
  position_seconds: number;
  duration_seconds: number;
  finished: boolean;
  meta: unknown;
  updated_at: string;
}

const UPSERT_CHUNK = 200;

/** Upsert (`on_conflict=household_id,profile_id,media_key`) ; la base garde la ligne la plus récente. */
export async function upsertWatchHistory(code: string, rows: WatchHistoryRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    await rest('POST', 'watch_history?on_conflict=household_id,profile_id,media_key', {
      code,
      body: rows.slice(i, i + UPSERT_CHUNK),
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }
}

/** Lignes modifiées depuis `sinceIso` (tout l'historique si absent), par pages. */
export async function fetchWatchHistory(code: string, householdId: string, sinceIso?: string): Promise<WatchHistoryRow[]> {
  const out: WatchHistoryRow[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const since = sinceIso ? `&updated_at=gt.${encodeURIComponent(sinceIso)}` : '';
    const page = await rest<WatchHistoryRow[]>(
      'GET',
      `watch_history?household_id=eq.${householdId}${since}&select=*&order=updated_at.asc&limit=${pageSize}&offset=${offset}`,
      { code },
    );
    out.push(...(page ?? []));
    if (!page || page.length < pageSize) return out;
  }
}

/** Test de connexion : la table `households` répond (aucune donnée lue sans code valide). */
export async function pingSupabase(): Promise<void> {
  await rest('GET', 'households?select=id&limit=1', { code: 'ICN-PING00' });
}
