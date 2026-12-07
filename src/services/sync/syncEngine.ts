/**
 * Synchronisation multi-appareils « Local-First » (Code Foyer).
 *
 * - Toutes les écritures restent d'abord locales (AsyncStorage / SecureStore) ;
 *   le cloud est rattrapé en arrière-plan, sans jamais bloquer l'interface.
 * - Profils (+ PIN), playlists (+ identifiants), favoris et historique récent :
 *   un document par foyer (`households.data`), fusionné en 3 voies (dernier état
 *   commun mémorisé par empreintes) : ajouts, modifications et suppressions des
 *   deux côtés sont conservés. Écriture protégée par verrou optimiste.
 * - Progression de lecture : table `watch_history`, clé média indépendante de
 *   l'appareil, l'entrée la plus récente (`updated_at`) gagne. Les envois en
 *   échec (hors-ligne) sont mis en file et renvoyés au retour du réseau.
 */
import { useSyncExternalStore } from 'react';

import { syncKeyFor } from './mediaKey';
import {
  createHousehold,
  fetchHousehold,
  fetchWatchHistory,
  generateHouseholdCode,
  getSupabaseConfig,
  normalizeHouseholdCode,
  updateHousehold,
  upsertWatchHistory,
  type HouseholdRow,
  type WatchHistoryRow,
} from './supabaseSyncService';
import { NetworkError } from '../http';
import { storageKeys } from '@/storage/keys';
import { onStorageWrite, readJson, removeKeys, writeJson } from '@/storage/jsonStore';
import { listAllPlaylists } from '@/storage/playlistRepository';
import { listProfiles } from '@/storage/profileRepository';
import {
  getProgressMap,
  mergeProgress,
  onProgressSaved,
  type PlaybackProgress,
  type ProgressMap,
  type ProgressMeta,
} from '@/storage/progressRepository';
import { parentalPinStore, playlistSecretStore, profilePinStore } from '@/storage/secureStore';
import type { LibraryItem, Playlist, PlaylistSecret, Profile } from '@/types/models';

// --- Modèle du document foyer -----------------------------------------------------------

interface ProfileEntity {
  profile: Profile;
  pin: string | null;
  parentalPin: string | null;
}

interface PlaylistEntity {
  playlist: Playlist;
  secret: PlaylistSecret | null;
}

/** Document `households.data` : entités à plat, clés préfixées. */
interface HouseholdData {
  version: 1;
  /** `p:<profileId>` | `pl:<playlistId>` | `f:<profileId>|<itemKey>` | `h:<profileId>|<itemKey>` */
  entities: Record<string, Entity>;
}

type Entity = ProfileEntity | PlaylistEntity | LibraryItem;

const HISTORY_LIMIT = 100;

const libraryKey = (i: LibraryItem) => `${i.playlistId}:${i.kind}:${i.itemId}`;

// --- État persistant ----------------------------------------------------------------------

interface SyncState {
  code: string;
  householdId: string;
  revision: number;
  /** Empreintes des entités après la dernière fusion réussie (pas de contenu sensible). */
  base: Record<string, string>;
  lastSyncAt: number | null;
  /** Dernier `updated_at` reçu de `watch_history` (synchronisation incrémentale). */
  lastPullIso: string | null;
}

const readState = () => readJson<SyncState | null>(storageKeys.syncState, null);
const writeState = (s: SyncState | null) =>
  s ? writeJson(storageKeys.syncState, s) : removeKeys([storageKeys.syncState]);

// --- Statut observable (Paramètres) -------------------------------------------------------

export type SyncPhase = 'disabled' | 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  /** URL + clé Supabase disponibles. */
  configured: boolean;
  code: string | null;
  phase: SyncPhase;
  lastSyncAt: number | null;
  message?: string;
  pending: number;
}

let status: SyncStatus = { configured: false, code: null, phase: 'disabled', lastSyncAt: null, pending: 0 };
const statusListeners = new Set<() => void>();

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  statusListeners.forEach((l) => l());
}

function subscribeStatus(listener: () => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeStatus, () => status);
}

export const getSyncStatus = () => status;

/** Données locales remplacées par la synchronisation (profils, playlists, bibliothèque, progression). */
type AppliedListener = (what: { profiles: boolean; library: boolean; progress: boolean }) => void;
const appliedListeners = new Set<AppliedListener>();

export function onSyncApplied(listener: AppliedListener): () => void {
  appliedListeners.add(listener);
  return () => {
    appliedListeners.delete(listener);
  };
}

// --- Empreintes & fusion 3 voies ------------------------------------------------------------

/** JSON à clés triées : même contenu ⇒ même chaîne, quel que soit l'ordre des propriétés. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** FNV-1a 32 bits (deux passes) : empreinte compacte, sans stocker le contenu (PIN, identifiants). */
function hash(value: unknown): string {
  const text = stableStringify(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

const hashAll = (entities: Record<string, Entity>) =>
  Object.fromEntries(Object.entries(entities).map(([k, v]) => [k, hash(v)]));

/**
 * Fusion entité par entité par rapport au dernier état commun :
 * - inchangé d'un côté ⇒ on prend l'autre (ajout, modification ou suppression) ;
 * - modifié des deux côtés ⇒ favoris / historique : le plus récent (`at`) ;
 *   profils / playlists : la version de cet appareil.
 */
function mergeEntities(
  base: Record<string, string>,
  local: Record<string, Entity>,
  remote: Record<string, Entity>,
): Record<string, Entity> {
  const merged: Record<string, Entity> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  for (const k of keys) {
    const l = local[k];
    const r = remote[k];
    const lh = l === undefined ? null : hash(l);
    const rh = r === undefined ? null : hash(r);
    const bh = base[k] ?? null;
    let pick: Entity | undefined;
    if (lh === rh) pick = l;
    else if (lh === bh) pick = r;
    else if (rh === bh) pick = l;
    else if (l && r && 'at' in l && 'at' in r) pick = r.at > l.at ? r : l;
    else pick = l ?? r;
    if (pick !== undefined) merged[k] = pick;
  }
  return merged;
}

// --- Lecture / application des données locales ----------------------------------------------

async function collectLocal(): Promise<Record<string, Entity>> {
  const [profiles, playlists] = await Promise.all([listProfiles(), listAllPlaylists()]);
  const entities: Record<string, Entity> = {};
  await Promise.all([
    ...profiles.map(async (profile) => {
      const [pin, parentalPin] = await Promise.all([
        profilePinStore.get(profile.id).catch(() => null),
        parentalPinStore.get(profile.id).catch(() => null),
      ]);
      entities[`p:${profile.id}`] = { profile, pin, parentalPin };
    }),
    ...playlists.map(async (playlist) => {
      const secret = await playlistSecretStore.get(playlist.id).catch(() => null);
      entities[`pl:${playlist.id}`] = { playlist, secret };
    }),
    ...profiles.map(async (profile) => {
      const [favorites, history] = await Promise.all([
        readJson<LibraryItem[]>(storageKeys.favorites(profile.id), []),
        readJson<LibraryItem[]>(storageKeys.history(profile.id), []),
      ]);
      favorites.forEach((i) => (entities[`f:${profile.id}|${libraryKey(i)}`] = i));
      history.forEach((i) => (entities[`h:${profile.id}|${libraryKey(i)}`] = i));
    }),
  ]);
  return entities;
}

/** Vrai pendant l'application d'une fusion : ces écritures ne relancent pas de synchronisation. */
let applying = false;

/** Écrit localement ce qui a changé ; renvoie les familles de données modifiées. */
async function applyLocal(
  local: Record<string, Entity>,
  merged: Record<string, Entity>,
): Promise<{ profiles: boolean; library: boolean }> {
  const changed = (prefix: string) => {
    const keys = new Set([...Object.keys(local), ...Object.keys(merged)].filter((k) => k.startsWith(prefix)));
    return [...keys].filter((k) => (local[k] === undefined ? null : hash(local[k])) !== (merged[k] === undefined ? null : hash(merged[k])));
  };
  const profileChanges = changed('p:');
  const playlistChanges = changed('pl:');
  const libraryChanges = [...changed('f:'), ...changed('h:')];
  if (!profileChanges.length && !playlistChanges.length && !libraryChanges.length) return { profiles: false, library: false };

  applying = true;
  try {
    // Profils : ordre local conservé, nouveaux profils à la suite (date de création).
    if (profileChanges.length) {
      const current = await listProfiles();
      const incoming = Object.entries(merged)
        .filter(([k]) => k.startsWith('p:'))
        .map(([, e]) => (e as ProfileEntity).profile);
      const order = new Map(current.map((p, i) => [p.id, i]));
      incoming.sort((a, b) => (order.get(a.id) ?? 1e6 + a.createdAt) - (order.get(b.id) ?? 1e6 + b.createdAt));
      await writeJson(storageKeys.profiles, incoming);
      for (const k of profileChanges) {
        const id = k.slice(2);
        const entity = merged[k] as ProfileEntity | undefined;
        if (!entity) {
          // Profil supprimé sur un autre appareil.
          await Promise.all([profilePinStore.set(id, null), parentalPinStore.set(id, null)]).catch(() => undefined);
          await removeKeys([storageKeys.favorites(id), storageKeys.history(id), storageKeys.progress(id)]);
          continue;
        }
        const before = local[k] as ProfileEntity | undefined;
        if (before?.pin !== entity.pin) await profilePinStore.set(id, entity.pin).catch(() => undefined);
        if (before?.parentalPin !== entity.parentalPin) await parentalPinStore.set(id, entity.parentalPin).catch(() => undefined);
      }
    }

    // Playlists et leurs identifiants (SecureStore).
    if (playlistChanges.length) {
      const list = Object.entries(merged)
        .filter(([k]) => k.startsWith('pl:'))
        .map(([, e]) => (e as PlaylistEntity).playlist)
        .sort((a, b) => a.createdAt - b.createdAt);
      for (const k of playlistChanges) {
        const id = k.slice(3);
        const entity = merged[k] as PlaylistEntity | undefined;
        if (!entity) await playlistSecretStore.remove(id).catch(() => undefined);
        else if (entity.secret) await playlistSecretStore.set(id, entity.secret);
      }
      await writeJson(storageKeys.allPlaylists, list);
    }

    // Favoris / historique : par profil, du plus récent au plus ancien.
    if (libraryChanges.length) {
      const touched = new Set(libraryChanges.map((k) => `${k.slice(0, 2)}${k.slice(2).split('|')[0]}`));
      for (const t of touched) {
        const [kind, profileId] = [t.slice(0, 2), t.slice(2)];
        const items = Object.entries(merged)
          .filter(([k]) => k.startsWith(`${kind}${profileId}|`))
          .map(([, e]) => e as LibraryItem)
          .sort((a, b) => b.at - a.at);
        const key = kind === 'f:' ? storageKeys.favorites(profileId) : storageKeys.history(profileId);
        await writeJson(key, kind === 'h:' ? items.slice(0, HISTORY_LIMIT) : items);
      }
    }
  } finally {
    applying = false;
  }
  return { profiles: profileChanges.length > 0 || playlistChanges.length > 0, library: libraryChanges.length > 0 };
}

// --- Progression (watch_history) -----------------------------------------------------------

let pending = new Set<string>();
let pendingLoaded = false;

async function loadPending() {
  if (pendingLoaded) return;
  pending = new Set([...(await readJson<string[]>(storageKeys.syncPendingProgress, [])), ...pending]);
  pendingLoaded = true;
  setStatus({ pending: pending.size });
}

const savePending = () => writeJson(storageKeys.syncPendingProgress, [...pending]);

function toRow(householdId: string, profileId: string, key: string, p: PlaybackProgress): WatchHistoryRow {
  return {
    household_id: householdId,
    profile_id: profileId,
    media_key: syncKeyFor(key, p.meta),
    local_key: key,
    position_seconds: Math.round(p.position * 10) / 10,
    duration_seconds: Math.round(p.duration * 10) / 10,
    finished: p.finished,
    meta: p.meta ?? null,
    updated_at: new Date(p.updatedAt).toISOString(),
  };
}

/** Envoie les progressions en attente (une seule ligne par média : la plus récente). */
async function flushPending(state: SyncState): Promise<void> {
  await loadPending();
  if (pending.size === 0) return;
  const batch = [...pending];
  const byProfile = new Map<string, string[]>();
  for (const entry of batch) {
    const [profileId, key] = [entry.slice(0, entry.indexOf('|')), entry.slice(entry.indexOf('|') + 1)];
    byProfile.set(profileId, [...(byProfile.get(profileId) ?? []), key]);
  }
  const rows = new Map<string, WatchHistoryRow>();
  for (const [profileId, keys] of byProfile) {
    const map = await getProgressMap(profileId);
    for (const key of keys) {
      const p = map[key];
      if (!p) continue;
      const row = toRow(state.householdId, profileId, key, p);
      const id = `${profileId}|${row.media_key}`;
      if (!rows.has(id) || rows.get(id)!.updated_at < row.updated_at) rows.set(id, row);
    }
  }
  await upsertWatchHistory(state.code, [...rows.values()]);
  batch.forEach((e) => pending.delete(e));
  await savePending();
  setStatus({ pending: pending.size });
}

/** Toute la progression locale part dans la file (création / connexion d'un foyer). */
async function enqueueAllProgress() {
  await loadPending();
  for (const profile of await listProfiles()) {
    const map = await getProgressMap(profile.id);
    Object.keys(map).forEach((key) => pending.add(`${profile.id}|${key}`));
  }
  await savePending();
  setStatus({ pending: pending.size });
}

/** Reçoit les progressions des autres appareils ; la plus récente gagne. */
async function pullProgress(state: SyncState): Promise<{ state: SyncState; changed: boolean }> {
  const rows = await fetchWatchHistory(state.code, state.householdId, state.lastPullIso ?? undefined);
  if (rows.length === 0) return { state, changed: false };
  const byProfile = new Map<string, WatchHistoryRow[]>();
  rows.forEach((r) => byProfile.set(r.profile_id, [...(byProfile.get(r.profile_id) ?? []), r]));
  let changed = false;
  for (const [profileId, list] of byProfile) {
    const local = await getProgressMap(profileId);
    // Même média sous une autre clé locale (autre playlist) : mis à jour lui aussi.
    const localBySyncKey = new Map<string, string[]>();
    for (const [key, p] of Object.entries(local)) {
      const sk = syncKeyFor(key, p.meta);
      localBySyncKey.set(sk, [...(localBySyncKey.get(sk) ?? []), key]);
    }
    const incoming: ProgressMap = {};
    for (const r of list) {
      const entry: PlaybackProgress = {
        position: Number(r.position_seconds) || 0,
        duration: Number(r.duration_seconds) || 0,
        finished: !!r.finished,
        updatedAt: Date.parse(r.updated_at) || Date.now(),
        meta: (r.meta as ProgressMeta | null) ?? undefined,
      };
      if (entry.duration <= 0) continue;
      for (const key of new Set([r.local_key, ...(localBySyncKey.get(r.media_key) ?? [])])) {
        if (!incoming[key] || incoming[key].updatedAt < entry.updatedAt) incoming[key] = entry;
      }
    }
    applying = true;
    try {
      if ((await mergeProgress(profileId, incoming)) > 0) changed = true;
    } finally {
      applying = false;
    }
  }
  const lastPullIso = rows.reduce((max, r) => (r.updated_at > max ? r.updated_at : max), state.lastPullIso ?? '');
  return { state: { ...state, lastPullIso }, changed };
}

// --- Synchronisation ------------------------------------------------------------------------

const MAX_ATTEMPTS = 3;

function describeError(error: unknown): { phase: SyncPhase; message: string } {
  if (error instanceof NetworkError && (error.code === 'network' || error.code === 'timeout')) {
    return { phase: 'offline', message: 'Hors-ligne : les données restent sur cet appareil et seront envoyées au retour du réseau.' };
  }
  return { phase: 'error', message: error instanceof Error ? error.message : String(error) };
}

/** Fusionne le document foyer (verrou optimiste, jusqu'à 3 tentatives). */
async function syncHousehold(state: SyncState): Promise<{ state: SyncState; profiles: boolean; library: boolean }> {
  let profiles = false;
  let library = false;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const row = await fetchHousehold<HouseholdData>(state.code);
    if (!row) throw new NetworkError('http', `Foyer ${state.code} introuvable (supprimé ?).`, 404);
    const remote = row.data?.entities ?? {};
    const local = await collectLocal();
    const merged = mergeEntities(state.base, local, remote);
    const applied = await applyLocal(local, merged);
    profiles ||= applied.profiles;
    library ||= applied.library;
    const base = hashAll(merged);
    if (stableStringify(hashAll(remote)) === stableStringify(base)) {
      return { state: { ...state, revision: row.revision, base }, profiles, library };
    }
    const saved = await updateHousehold<HouseholdData>(state.code, row.id, row.revision, { version: 1, entities: merged });
    if (saved) return { state: { ...state, revision: saved.revision, base }, profiles, library };
    // Un autre appareil a écrit entre-temps : on relit et on refusionne (base inchangée).
  }
  throw new NetworkError('http', 'Synchronisation concurrente : réessayez dans un instant.');
}

let running: Promise<void> | null = null;
let rerun = false;

/** Synchronisation complète (document foyer + progression). Ne rejette jamais. */
export function syncNow(): Promise<void> {
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    do {
      rerun = false;
      await runOnce();
    } while (rerun);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function runOnce() {
  const config = await getSupabaseConfig();
  let state = await readState();
  setStatus({ configured: !!config, code: state?.code ?? null, lastSyncAt: state?.lastSyncAt ?? null });
  if (!config || !state) {
    setStatus({ phase: 'disabled', message: undefined });
    return;
  }
  setStatus({ phase: 'syncing', message: undefined });
  try {
    const household = await syncHousehold(state);
    state = household.state;
    await flushPending(state);
    const pulled = await pullProgress(state);
    state = { ...pulled.state, lastSyncAt: Date.now() };
    await writeState(state);
    setStatus({ phase: 'idle', lastSyncAt: state.lastSyncAt, message: undefined });
    if (household.profiles || household.library || pulled.changed) {
      appliedListeners.forEach((l) => l({ profiles: household.profiles, library: household.library, progress: pulled.changed }));
    }
  } catch (error) {
    // Le cloud est en retard : rien n'est perdu, tout reste local.
    if (state) await writeState(state).catch(() => undefined);
    setStatus(describeError(error));
  }
}

// --- Foyer : création, connexion, déconnexion -----------------------------------------------

export async function createSyncedHousehold(): Promise<string> {
  if (!(await getSupabaseConfig())) throw new Error('Supabase non configuré : renseignez l’URL et la clé publique.');
  const local = await collectLocal();
  let row: HouseholdRow<HouseholdData> | null = null;
  let code = '';
  for (let attempt = 0; attempt < 3 && !row; attempt++) {
    code = generateHouseholdCode();
    try {
      row = await createHousehold<HouseholdData>(code, { version: 1, entities: local });
    } catch (error) {
      // 409 : code déjà pris (très improbable) → nouveau code.
      if (!(error instanceof NetworkError && error.status === 409)) throw error;
    }
  }
  if (!row) throw new Error('Impossible de générer un Code Foyer unique.');
  await writeState({ code, householdId: row.id, revision: row.revision, base: hashAll(local), lastSyncAt: null, lastPullIso: null });
  await enqueueAllProgress();
  await syncNow();
  return code;
}

/** Connecte cet appareil à un foyer existant : profils, playlists et historique arrivent aussitôt. */
export async function connectToHousehold(input: string): Promise<void> {
  const code = normalizeHouseholdCode(input);
  if (!code) throw new Error('Code Foyer invalide (format ICN-XXXXXX).');
  if (!(await getSupabaseConfig())) throw new Error('Supabase non configuré : renseignez l’URL et la clé publique.');
  const row = await fetchHousehold<HouseholdData>(code);
  if (!row) throw new Error(`Aucun foyer pour le code ${code}.`);
  // Base vide : tout ce qui existe des deux côtés est réuni (rien n'est supprimé).
  await writeState({ code, householdId: row.id, revision: row.revision, base: {}, lastSyncAt: null, lastPullIso: null });
  await enqueueAllProgress();
  await syncNow();
  if (getSyncStatus().phase === 'error') throw new Error(getSyncStatus().message ?? 'Synchronisation impossible.');
}

/** Déconnecte cet appareil : les données locales restent, le cloud n'est plus mis à jour. */
export async function disconnectHousehold(): Promise<void> {
  await writeState(null);
  pending.clear();
  await savePending();
  setStatus({ code: null, phase: 'disabled', lastSyncAt: null, message: undefined, pending: 0 });
}

// --- Déclencheurs ------------------------------------------------------------------------------

const DEBOUNCE_MS = 4000;
const PROGRESS_DEBOUNCE_MS = 500;
let started = false;
let householdTimer: ReturnType<typeof setTimeout> | null = null;
let progressTimer: ReturnType<typeof setTimeout> | null = null;

const SYNCED_KEYS = (key: string) =>
  key === storageKeys.profiles || key === storageKeys.allPlaylists || /:favorites$|:history$/.test(key);

/** Envoi rapide des progressions (lecture en cours, pause, fermeture du lecteur). */
export function flushProgressSoon() {
  if (progressTimer) clearTimeout(progressTimer);
  progressTimer = setTimeout(() => {
    progressTimer = null;
    void (async () => {
      const state = await readState();
      if (!state || !(await getSupabaseConfig())) return;
      try {
        await flushPending(state);
        if (status.phase === 'offline') setStatus({ phase: 'idle', message: undefined });
      } catch (error) {
        setStatus(describeError(error));
      }
    })();
  }, PROGRESS_DEBOUNCE_MS);
}

/** Démarre l'écoute des écritures locales (une seule fois par lancement). */
export function startSyncEngine() {
  if (started) return;
  started = true;
  void loadPending();
  void (async () => {
    const [config, state] = await Promise.all([getSupabaseConfig(), readState()]);
    setStatus({
      configured: !!config,
      code: state?.code ?? null,
      lastSyncAt: state?.lastSyncAt ?? null,
      phase: config && state ? 'idle' : 'disabled',
    });
  })();

  onProgressSaved((profileId, key) => {
    void (async () => {
      await loadPending();
      pending.add(`${profileId}|${key}`);
      await savePending();
      setStatus({ pending: pending.size });
      flushProgressSoon();
    })();
  });

  onStorageWrite((key) => {
    if (applying || !SYNCED_KEYS(key)) return;
    if (householdTimer) clearTimeout(householdTimer);
    householdTimer = setTimeout(() => {
      householdTimer = null;
      void syncNow();
    }, DEBOUNCE_MS);
  });
}
