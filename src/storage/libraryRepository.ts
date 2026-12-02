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

export function clearHistory(profileId: string): Promise<void> {
  return writeJson(storageKeys.history(profileId), []);
}

/** Retire favoris et historique liés à une playlist supprimée. */
export async function purgePlaylistFromLibrary(profileId: string, playlistId: string) {
  const keep = (list: LibraryItem[]) => list.filter((i) => i.playlistId !== playlistId);
  await updateJson<LibraryItem[]>(storageKeys.favorites(profileId), [], keep);
  await updateJson<LibraryItem[]>(storageKeys.history(profileId), [], keep);
}
