import { storageKeys } from './keys';
import { readJson, updateJson, writeJson } from './jsonStore';
import type { CatalogItem, LibraryItem } from '@/types/models';

const HISTORY_LIMIT = 100;

const sameItem = (a: LibraryItem, playlistId: string, item: Pick<CatalogItem, 'id' | 'kind'>) =>
  a.playlistId === playlistId && a.kind === item.kind && a.itemId === item.id;

const toLibraryItem = (
  playlistId: string,
  item: CatalogItem,
  categoryName?: string,
): LibraryItem => ({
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
});

// --- Favoris ---------------------------------------------------------------

export function listFavorites(profileId: string): Promise<LibraryItem[]> {
  return readJson<LibraryItem[]>(storageKeys.favorites(profileId), []);
}

/** Ajoute ou retire un favori. Renvoie `true` si l'élément est désormais favori. */
export async function toggleFavorite(
  profileId: string,
  playlistId: string,
  item: CatalogItem,
  categoryName?: string,
): Promise<boolean> {
  let added = false;
  await updateJson<LibraryItem[]>(storageKeys.favorites(profileId), [], (list) => {
    if (list.some((f) => sameItem(f, playlistId, item))) {
      return list.filter((f) => !sameItem(f, playlistId, item));
    }
    added = true;
    return [toLibraryItem(playlistId, item, categoryName), ...list];
  });
  return added;
}

// --- Listes génériques (favoris, à regarder plus tard) ---------------------

export type UserListName = 'favorites' | 'watchLater';

const listKey = (profileId: string, list: UserListName) =>
  list === 'favorites' ? storageKeys.favorites(profileId) : storageKeys.watchLater(profileId);

export function readUserList(profileId: string, list: UserListName): Promise<LibraryItem[]> {
  return readJson<LibraryItem[]>(listKey(profileId, list), []);
}

/**
 * Ajoute (`add: true`) ou retire (`add: false`) un élément d'une liste, de façon
 * sérialisée (deux appuis rapides ne s'écrasent jamais). Renvoie la liste écrite.
 */
export function setInUserList(
  profileId: string,
  list: UserListName,
  playlistId: string,
  item: CatalogItem,
  add: boolean,
  categoryName?: string,
): Promise<LibraryItem[]> {
  return updateJson<LibraryItem[]>(listKey(profileId, list), [], (current) => {
    const rest = current.filter((f) => !sameItem(f, playlistId, item));
    return add ? [toLibraryItem(playlistId, item, categoryName), ...rest] : rest;
  });
}

/** Retire un élément par clé `${playlistId}:${kind}:${itemId}` (sans rien écrire s'il est absent). */
export function removeFromUserList(profileId: string, list: UserListName, key: string): Promise<LibraryItem[]> {
  return updateJson<LibraryItem[]>(listKey(profileId, list), [], (current) => {
    const next = current.filter((f) => `${f.playlistId}:${f.kind}:${f.itemId}` !== key);
    return next.length === current.length ? current : next;
  });
}

// --- Historique -------------------------------------------------------------

export function listHistory(profileId: string): Promise<LibraryItem[]> {
  return readJson<LibraryItem[]>(storageKeys.history(profileId), []);
}

export async function addToHistory(
  profileId: string,
  playlistId: string,
  item: CatalogItem,
  categoryName?: string,
): Promise<void> {
  await updateJson<LibraryItem[]>(storageKeys.history(profileId), [], (list) =>
    [toLibraryItem(playlistId, item, categoryName), ...list.filter((h) => !sameItem(h, playlistId, item))].slice(
      0,
      HISTORY_LIMIT,
    ),
  );
}

/** Retire un élément de l'historique (clé `${playlistId}:${kind}:${itemId}`). */
export async function removeFromUserHistory(profileId: string, key: string): Promise<void> {
  await updateJson<LibraryItem[]>(storageKeys.history(profileId), [], (list) => {
    const next = list.filter((h) => `${h.playlistId}:${h.kind}:${h.itemId}` !== key);
    return next.length === list.length ? list : next;
  });
}

export function clearHistory(profileId: string): Promise<void> {
  return writeJson(storageKeys.history(profileId), []);
}

/** Retire favoris, « à regarder plus tard » et historique liés à une playlist supprimée. */
export async function purgePlaylistFromLibrary(profileId: string, playlistId: string) {
  const keep = (list: LibraryItem[]) => list.filter((i) => i.playlistId !== playlistId);
  await updateJson<LibraryItem[]>(storageKeys.favorites(profileId), [], keep);
  await updateJson<LibraryItem[]>(storageKeys.watchLater(profileId), [], keep);
  await updateJson<LibraryItem[]>(storageKeys.history(profileId), [], keep);
}
