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
import { forEachChunked } from '@/utils/chunked';
import { cleanMediaTitle, normalizeForMatch } from '@/utils/mediaTitle';

export interface M3UCatalogIndex {
  channelsByCategoryId: Map<string, M3UEntry[]>;
  moviesByCategoryId: Map<string, M3UEntry[]>;
  seriesByCategoryId: Map<string, M3UEntry[]>;
  /** Catégories non vides de chaque type, dans l'ordre de la playlist. */
  categoriesByKind: Record<ContentKind, string[]>;
  kinds: Set<ContentKind>;
}

const m3uIndexes = new WeakMap<M3UParseResult, M3UCatalogIndex>();

const emptyIndex = (): M3UCatalogIndex => ({
  channelsByCategoryId: new Map(),
  moviesByCategoryId: new Map(),
  seriesByCategoryId: new Map(),
  categoriesByKind: { live: [], vod: [], series: [] },
  kinds: new Set(),
});

function addEntry(index: M3UCatalogIndex, entry: M3UEntry) {
  const byCategory = entriesOfKind(index, entry.kind);
  let list = byCategory.get(entry.group);
  if (!list) {
    list = [];
    byCategory.set(entry.group, list);
  }
  list.push(entry);
  index.kinds.add(entry.kind);
}

/** Ordre d'apparition des groupes déclaré par la playlist. */
function finishIndex(index: M3UCatalogIndex, result: M3UParseResult): M3UCatalogIndex {
  for (const kind of ['live', 'vod', 'series'] as const) {
    const byCategory = entriesOfKind(index, kind);
    index.categoriesByKind[kind] = result.groups.filter((g) => byCategory.has(g));
  }
  return index;
}

function buildM3UIndex(result: M3UParseResult): M3UCatalogIndex {
  const index = emptyIndex();
  for (const entry of result.entries) addEntry(index, entry);
  return finishIndex(index, result);
}

/**
 * Construit l'index par lots asynchrones (UI fluide sur 100 000+ entrées) et
 * le mémorise : les appels synchrones suivants à `getM3UIndex` sont en O(1).
 */
export async function prepareM3UIndex(result: M3UParseResult): Promise<M3UCatalogIndex> {
  const existing = m3uIndexes.get(result);
  if (existing) return existing;
  const index = emptyIndex();
  await forEachChunked(result.entries, (entry) => addEntry(index, entry));
  const done = m3uIndexes.get(result) ?? finishIndex(index, result);
  m3uIndexes.set(result, done);
  return done;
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

// --- Titres normalisés (recherche IA : `suggestedTitles`) -----------------------------------

/** Élément titré du catalogue (film / série de `DiscoveryCatalog`). */
interface Titled {
  title: string;
}

const normalizedTitleIndexes = new WeakMap<readonly Titled[], string[]>();

/** Forme comparable d'un titre IPTV : tags, année et ponctuation retirés (« Godzilla vs. Kong [4K] » → « godzillavskong »). */
export const normalizeCatalogTitle = (title: string) => normalizeForMatch(cleanMediaTitle(title).title);

/**
 * `normalizedTitle` de chaque élément, calculé UNE seule fois par liste
 * (même position que dans `items`). Une liste rechargée (nouvel objet)
 * produit un nouvel index ; l'ancien est libéré avec elle.
 */
export function getNormalizedTitles(items: readonly Titled[]): string[] {
  let index = normalizedTitleIndexes.get(items);
  if (!index) {
    index = items.map((item) => normalizeCatalogTitle(item.title));
    normalizedTitleIndexes.set(items, index);
  }
  return index;
}

// --- Synopsis normalisé (`normalizedPlot`) et scoring -------------------------------------

/** Texte comparable d'un synopsis : minuscules, sans accents ni ponctuation, bordé d'espaces (« ␣un␣homme␣se␣reveille␣ »). */
export function normalizePlotText(text: string | undefined | null): string {
  if (!text) return '';
  const body = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return body ? ` ${body} ` : '';
}

/** Dernier synopsis vu par élément : recalculé seulement si le texte change (enrichissement TMDB). */
const normalizedPlots = new WeakMap<object, { source: string; value: string }>();

/**
 * `normalizedPlot` d'un film / d'une série, à partir de `plot`, `overview` ou
 * `description` (playlist, sinon fiche TMDB en cache). Calculé UNE seule fois
 * par texte : un second appel avec le même synopsis est en O(1).
 */
export function getNormalizedPlot(item: object, plot: string | undefined | null): string {
  const source = plot ?? '';
  const cached = normalizedPlots.get(item);
  if (cached && cached.source === source) return cached.value;
  const value = normalizePlotText(source);
  normalizedPlots.set(item, { source, value });
  return value;
}

/** Mots vides français (et anglais courants) ignorés dans le scoring du synopsis. */
export const PLOT_STOPWORDS: ReadonlySet<string> = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'l', 'au', 'aux', 'et', 'ou', 'en', 'dans', 'sur', 'par',
  'qui', 'que', 'quoi', 'dont', 'avec', 'sans', 'pour', 'son', 'sa', 'ses', 'leur', 'leurs', 'ce', 'cet', 'cette', 'ces',
  'se', 'il', 'elle', 'ils', 'elles', 'est', 'sont', 'a', 'film', 'films', 'serie', 'series', 'scene', 'scenes',
  'the', 'an', 'of', 'and', 'in', 'on', 'with', 'who', 'movie', 'show',
]);

/** Mots significatifs d'une phrase ou de mots-clés (normalisés, sans mots vides, 3 lettres au moins). */
export function significantTerms(terms: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of terms) {
    for (const w of normalizePlotText(t).trim().split(' ')) {
      if (w.length >= 3 && !PLOT_STOPWORDS.has(w)) out.add(w);
    }
  }
  return [...out];
}

/** Mot entier (pluriel simple accepté) ; préfixe pour les mots longs (« evade » → « evades », « evasion » non). */
const plotHas = (plot: string, word: string) =>
  plot.includes(` ${word} `) || plot.includes(` ${word}s `) || plot.includes(` ${word}x `) || (word.length >= 6 && plot.includes(` ${word}`));

/** Requête préparée une fois pour tout un catalogue (boucle de scoring sans re-normalisation). */
export interface PreparedQuery {
  /** Mots significatifs (synopsis). */
  words: string[];
  /** Termes compacts (comparaison au titre). */
  compact: string[];
}

export function prepareQuery(terms: readonly string[]): PreparedQuery {
  return { words: significantTerms(terms), compact: terms.map((t) => normalizeForMatch(t)).filter((t) => t.length >= 3) };
}

export interface ScorableItem {
  /** `normalizeCatalogTitle` (forme compacte, sans espaces). */
  normalizedTitle: string;
  /** `getNormalizedPlot` (bordé d'espaces). */
  normalizedPlot: string;
}

/**
 * Score rapide d'un titre pour une requête (mots ou mots-clés d'intrigue) :
 * - 100 : titre identique (ou contenant la requête entière) ;
 * - 40 à 70 : mots significatifs retrouvés dans le synopsis (proportion trouvée) ;
 * - bonus (+10 à +20) : plusieurs mots présents, et côte à côte dans le synopsis ;
 * - 0 : aucune correspondance.
 */
export function scoreItemByQuery(item: ScorableItem, terms: readonly string[] | PreparedQuery): number {
  const { words, compact } = Array.isArray(terms) ? prepareQuery(terms as readonly string[]) : (terms as PreparedQuery);
  if (item.normalizedTitle && compact.some((t) => t === item.normalizedTitle || (t.length >= 5 && item.normalizedTitle.includes(t)))) {
    return 100;
  }
  if (!item.normalizedPlot || words.length === 0) return 0;
  const found = words.filter((w) => plotHas(item.normalizedPlot, w));
  if (found.length === 0) return 0;
  let score = 40 + Math.round((30 * found.length) / words.length);
  if (found.length >= 2) {
    score += 10;
    // Mots de la requête côte à côte dans le synopsis (« meme journee », « poster evasion »…).
    const together = words.some((w, i) => i + 1 < words.length && item.normalizedPlot.includes(` ${w} ${words[i + 1]}`));
    if (together) score += 10;
  }
  return score;
}
