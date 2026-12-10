/**
 * Index mémoire du catalogue IPTV, calculés une seule fois par playlist chargée.
 *
 * - M3U : les entrées sont regroupées par type puis par catégorie dès le premier
 *   accès au résultat du parsing (`channelsByCategoryId`, `moviesByCategoryId`,
 *   `seriesByCategoryId`) : ouvrir une catégorie ne re-filtre plus des dizaines
 *   de milliers d'entrées.
 * - Listes d'éléments (chaînes d'une catégorie…) : `itemsById` donne la position
 *   d'un élément en O(1) (zapping, chaîne en cours).
 *
 * Les index sont rattachés à l'objet source (WeakMap) : une playlist rechargée
 * produit un nouvel objet, donc un nouvel index, et l'ancien est libéré.
 */
import type { M3UEntry, M3UParseResult } from '@/services/m3uParser';
import type { CatalogItem, ContentKind } from '@/types/models';

export interface M3UCatalogIndex {
  channelsByCategoryId: Map<string, M3UEntry[]>;
  moviesByCategoryId: Map<string, M3UEntry[]>;
  seriesByCategoryId: Map<string, M3UEntry[]>;
  /** Catégories non vides de chaque type, dans l'ordre de la playlist. */
  categoriesByKind: Record<ContentKind, string[]>;
  kinds: Set<ContentKind>;
}

const m3uIndexes = new WeakMap<M3UParseResult, M3UCatalogIndex>();

function buildM3UIndex(result: M3UParseResult): M3UCatalogIndex {
  const index: M3UCatalogIndex = {
    channelsByCategoryId: new Map(),
    moviesByCategoryId: new Map(),
    seriesByCategoryId: new Map(),
    categoriesByKind: { live: [], vod: [], series: [] },
    kinds: new Set(),
  };
  for (const entry of result.entries) {
    const byCategory = entriesOfKind(index, entry.kind);
    let list = byCategory.get(entry.group);
    if (!list) {
      list = [];
      byCategory.set(entry.group, list);
    }
    list.push(entry);
    index.kinds.add(entry.kind);
  }
  // Ordre d'apparition des groupes déclaré par la playlist.
  for (const kind of ['live', 'vod', 'series'] as const) {
    const byCategory = entriesOfKind(index, kind);
    index.categoriesByKind[kind] = result.groups.filter((g) => byCategory.has(g));
  }
  return index;
}

function entriesOfKind(index: M3UCatalogIndex, kind: ContentKind): Map<string, M3UEntry[]> {
  return kind === 'live' ? index.channelsByCategoryId : kind === 'vod' ? index.moviesByCategoryId : index.seriesByCategoryId;
}

/** Index de la playlist M3U (construit au premier appel, puis réutilisé). */
export function getM3UIndex(result: M3UParseResult): M3UCatalogIndex {
  let index = m3uIndexes.get(result);
  if (!index) {
    index = buildM3UIndex(result);
    m3uIndexes.set(result, index);
  }
  return index;
}

/** Entrées d'une catégorie, en O(1). */
export function getM3UCategoryEntries(result: M3UParseResult, kind: ContentKind, categoryId: string): M3UEntry[] {
  return entriesOfKind(getM3UIndex(result), kind).get(categoryId) ?? [];
}

const itemIndexes = new WeakMap<readonly CatalogItem[], Map<string, number>>();

/** `itemsById` d'une liste : identifiant → position. */
export function getItemsById(items: readonly CatalogItem[]): Map<string, number> {
  let index = itemIndexes.get(items);
  if (!index) {
    index = new Map(items.map((item, i) => [item.id, i]));
    itemIndexes.set(items, index);
  }
  return index;
}

/** Position d'un élément dans la liste (-1 si absent), en O(1). */
export function findItemIndex(items: readonly CatalogItem[], id: string | null | undefined): number {
  if (!id) return -1;
  return getItemsById(items).get(id) ?? -1;
}

/** Élément de la liste par identifiant, en O(1). */
export function findItem(items: readonly CatalogItem[] | null | undefined, id: string | null | undefined) {
  if (!items) return null;
  const i = findItemIndex(items, id);
  return i === -1 ? null : items[i];
}

/** Élément voisin (zapping) : `direction` 1 = suivant, -1 = précédent, en boucle. */
export function neighbourItem(items: readonly CatalogItem[], id: string | null | undefined, direction: 1 | -1) {
  if (items.length === 0) return null;
  const i = findItemIndex(items, id);
  if (i === -1) return items[direction === 1 ? 0 : items.length - 1];
  return items[(i + direction + items.length) % items.length];
}
