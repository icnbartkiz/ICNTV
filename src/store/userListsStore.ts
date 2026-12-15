/**
 * Listes personnelles du profil actif, en mémoire et à sélecteurs atomiques :
 * - `favorites` (❤️ Favoris) : films, séries et chaînes coups de cœur ;
 * - `watchLater` (🔖 À regarder plus tard) : file d'attente films et séries.
 *
 * Les actions sont instantanées (état mis à jour avant l'écriture disque), puis
 * persistées dans AsyncStorage (`libraryRepository`, écritures sérialisées).
 * Chaque écriture déclenche la synchronisation du foyer (`syncEngine` : entités
 * `f:` / `w:` de la colonne `households.profiles`). Toute écriture venue
 * d'ailleurs (autre appareil, ancien code) recharge les listes.
 *
 * Clé d'un élément : `${playlistId}:${kind}:${itemId}` (= `DiscoveryItem.key`).
 */
import { useCallback, useEffect } from 'react';

import { createStore, useStore } from './createStore';
import { onStorageWrite } from '@/storage/jsonStore';
import { storageKeys } from '@/storage/keys';
import { readUserList, removeFromUserList, setInUserList, type UserListName } from '@/storage/libraryRepository';
import { getDeviceSettings, loadDeviceSettings } from '@/storage/deviceSettings';
import { onProgressSaved, parseProgressKey, type PlaybackProgress } from '@/storage/progressRepository';
import { onSyncApplied } from '@/services/sync/syncEngine';
import type { CatalogItem, LibraryItem } from '@/types/models';

export type { UserListName };

export const listItemKey = (playlistId: string, kind: string, itemId: string) => `${playlistId}:${kind}:${itemId}`;
export const libraryItemKey = (i: LibraryItem) => listItemKey(i.playlistId, i.kind, i.itemId);

/** Ce qu'il faut pour ajouter un élément à une liste. */
export interface ListEntryInput {
  playlistId: string;
  item: CatalogItem;
  categoryName?: string;
}

interface UserListsState {
  activeProfileId: string | null;
  loaded: boolean;
  favorites: LibraryItem[];
  watchLater: LibraryItem[];
  favoriteKeys: ReadonlySet<string>;
  watchLaterKeys: ReadonlySet<string>;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

export const userListsStore = createStore<UserListsState>({
  activeProfileId: null,
  loaded: false,
  favorites: [],
  watchLater: [],
  favoriteKeys: EMPTY_KEYS,
  watchLaterKeys: EMPTY_KEYS,
});

const keysOf = (list: LibraryItem[]) => new Set(list.map(libraryItemKey));

function setList(list: UserListName, items: LibraryItem[]) {
  userListsStore.setState(
    list === 'favorites' ? { favorites: items, favoriteKeys: keysOf(items) } : { watchLater: items, watchLaterKeys: keysOf(items) },
  );
}

// --- Chargement ---------------------------------------------------------------------------

/** Écritures lancées par ce store et pas encore terminées : leurs notifications ne rechargent rien. */
let ownWrites = 0;
let loadToken = 0;

async function reload(profileId: string) {
  const token = ++loadToken;
  const [favorites, watchLater] = await Promise.all([readUserList(profileId, 'favorites'), readUserList(profileId, 'watchLater')]);
  if (token !== loadToken || userListsStore.getState().activeProfileId !== profileId) return;
  userListsStore.setState({
    loaded: true,
    favorites,
    watchLater,
    favoriteKeys: keysOf(favorites),
    watchLaterKeys: keysOf(watchLater),
  });
}

/** Profil actif : ses deux listes sont chargées en mémoire. */
export function setUserListsProfile(profileId: string | null) {
  if (userListsStore.getState().activeProfileId === profileId) return;
  userListsStore.setState({
    activeProfileId: profileId,
    loaded: false,
    favorites: [],
    watchLater: [],
    favoriteKeys: EMPTY_KEYS,
    watchLaterKeys: EMPTY_KEYS,
  });
  if (profileId) void reload(profileId);
}

let listenersStarted = false;

/** Écoute des écritures externes (synchro, autres écrans) et de la progression (auto-nettoyage). Une seule fois. */
function startListeners() {
  if (listenersStarted) return;
  listenersStarted = true;
  onStorageWrite((key) => {
    const id = userListsStore.getState().activeProfileId;
    if (!id || ownWrites > 0) return;
    if (key === storageKeys.favorites(id) || key === storageKeys.watchLater(id)) void reload(id);
  });
  onSyncApplied(({ library }) => {
    const id = userListsStore.getState().activeProfileId;
    if (library && id) void reload(id);
  });
  onProgressSaved(autoCleanWatchLater);
}

/** À monter une fois sous le profil actif (layout principal). */
export function useUserListsBootstrap(profileId: string | null) {
  useEffect(() => {
    startListeners();
    setUserListsProfile(profileId);
  }, [profileId]);
}

// --- Sélecteurs atomiques ------------------------------------------------------------------

const selectFavorites = (s: UserListsState) => s.favorites;
const selectWatchLater = (s: UserListsState) => s.watchLater;
const selectLoaded = (s: UserListsState) => s.loaded;
const selectFavoriteKeys = (s: UserListsState) => s.favoriteKeys;
const selectWatchLaterKeys = (s: UserListsState) => s.watchLaterKeys;

/** ❤️ Cet élément est-il en favori ? (rendu uniquement quand CET état change) */
export function useIsFavorite(key: string): boolean {
  const selector = useCallback((s: UserListsState) => s.favoriteKeys.has(key), [key]);
  return useStore(userListsStore, selector);
}

/** 🔖 Cet élément est-il dans « À regarder plus tard » ? */
export function useIsWatchLater(key: string): boolean {
  const selector = useCallback((s: UserListsState) => s.watchLaterKeys.has(key), [key]);
  return useStore(userListsStore, selector);
}

export const useFavorites = () => useStore(userListsStore, selectFavorites);
export const useWatchLater = () => useStore(userListsStore, selectWatchLater);
export const useUserListsLoaded = () => useStore(userListsStore, selectLoaded);
/** Ensembles de clés (badges d'une grille entière : un seul abonnement par écran). */
export const useFavoriteKeys = () => useStore(userListsStore, selectFavoriteKeys);
export const useWatchLaterKeys = () => useStore(userListsStore, selectWatchLaterKeys);

export const isFavorite = (key: string) => userListsStore.getState().favoriteKeys.has(key);
export const isWatchLater = (key: string) => userListsStore.getState().watchLaterKeys.has(key);

// --- Actions instantanées ------------------------------------------------------------------

async function persist(task: () => Promise<unknown>) {
  ownWrites++;
  try {
    await task();
  } finally {
    ownWrites--;
  }
}

function requireProfile(): string {
  const id = userListsStore.getState().activeProfileId;
  if (!id) throw new Error('Aucun profil actif.');
  return id;
}

/** Ajoute / retire de la liste ; renvoie le nouvel état (`true` = dans la liste). */
function toggle(list: UserListName, entry: ListEntryInput): boolean {
  const profileId = requireProfile();
  const { item, playlistId, categoryName } = entry;
  const key = listItemKey(playlistId, item.kind, item.id);
  const state = userListsStore.getState();
  const current = list === 'favorites' ? state.favorites : state.watchLater;
  const add = !current.some((i) => libraryItemKey(i) === key);
  const optimistic: LibraryItem = {
    playlistId,
    kind: item.kind,
    itemId: item.id,
    name: item.name,
    logo: item.logo,
    categoryId: item.categoryId,
    categoryName,
    epgId: item.epgId,
    extension: item.extension,
    at: Date.now(),
  };
  // État instantané, puis écriture disque (et synchro foyer).
  setList(list, add ? [optimistic, ...current.filter((i) => libraryItemKey(i) !== key)] : current.filter((i) => libraryItemKey(i) !== key));
  void persist(() => setInUserList(profileId, list, playlistId, item, add, categoryName)).catch(() => reload(profileId));
  return add;
}

/** ❤️ Ajoute ou retire des Favoris. Renvoie `true` si l'élément est désormais favori. */
export const toggleFavorite = (entry: ListEntryInput) => toggle('favorites', entry);

/** 🔖 Ajoute ou retire de « À regarder plus tard ». Renvoie `true` si l'élément y est désormais. */
export const toggleWatchLater = (entry: ListEntryInput) => toggle('watchLater', entry);

function remove(list: UserListName, key: string, profileId = requireProfile()) {
  const state = userListsStore.getState();
  if (state.activeProfileId === profileId) {
    const current = list === 'favorites' ? state.favorites : state.watchLater;
    if (current.some((i) => libraryItemKey(i) === key)) setList(list, current.filter((i) => libraryItemKey(i) !== key));
  }
  void persist(() => removeFromUserList(profileId, list, key)).catch(() => reload(profileId));
}

/** 🔖 Retire un élément (clé `${playlistId}:${kind}:${itemId}`) de « À regarder plus tard ». */
export const removeFromWatchLater = (key: string) => remove('watchLater', key);

/** ❤️ Retire un élément des Favoris. */
export const removeFromFavorites = (key: string) => remove('favorites', key);

// --- Auto-nettoyage -----------------------------------------------------------------------

/** Seuil « terminé » pour quitter « À regarder plus tard ». */
const WATCHED_RATIO = 0.9;

/** Série → identifiant de son dernier épisode (renseigné par la fiche Série). */
const lastEpisodeBySeries = new Map<string, string>();

/** La fiche Série indique son dernier épisode (auto-nettoyage quand il est vu). */
export function rememberLastEpisode(playlistId: string, seriesId: string, lastEpisodeId: string | undefined) {
  const key = listItemKey(playlistId, 'series', seriesId);
  if (lastEpisodeId) lastEpisodeBySeries.set(key, lastEpisodeId);
  else lastEpisodeBySeries.delete(key);
}

type AutoCleanListener = (title: string) => void;
const autoCleanListeners = new Set<AutoCleanListener>();

/** Notifié quand un élément quitte automatiquement « À regarder plus tard » (toast). */
export function onWatchLaterAutoClean(listener: AutoCleanListener): () => void {
  autoCleanListeners.add(listener);
  return () => {
    autoCleanListeners.delete(listener);
  };
}

/**
 * Film vu à plus de 90 %, ou dernier épisode d'une série vu à plus de 90 % :
 * l'élément quitte « À regarder plus tard » (réglage `autoCleanWatchLater`).
 * Les Favoris ne sont jamais touchés.
 */
function autoCleanWatchLater(profileId: string, key: string, progress: PlaybackProgress) {
  if (progress.duration <= 0 || progress.position / progress.duration < WATCHED_RATIO) return;
  const parsed = parseProgressKey(key);
  if (!parsed) return;
  let target: string | null = null;
  if (parsed.kind === 'vod') {
    target = listItemKey(parsed.playlistId, 'vod', parsed.id);
  } else {
    const seriesId = progress.meta?.seriesId;
    if (!seriesId) return;
    const seriesKey = listItemKey(parsed.playlistId, 'series', seriesId);
    if (lastEpisodeBySeries.get(seriesKey) !== parsed.id) return;
    target = seriesKey;
  }
  const state = userListsStore.getState();
  // Rien à faire si l'élément n'est pas dans la liste du profil affiché.
  if (state.activeProfileId === profileId && !state.watchLaterKeys.has(target)) return;
  const entry = state.watchLater.find((i) => libraryItemKey(i) === target);
  const cleanKey = target;
  void loadDeviceSettings().then(() => {
    if (!getDeviceSettings().autoCleanWatchLater) return;
    remove('watchLater', cleanKey, profileId);
    if (entry) autoCleanListeners.forEach((l) => l(entry.name));
  });
}
