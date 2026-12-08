/**
 * Déduplication des films et séries dans les résultats de recherche.
 *
 * Une même œuvre apparaît souvent plusieurs fois : variantes de qualité de la
 * playlist (« [FR] Dune (2021) [4K] », « |FR| Dune FHD »…) ou plusieurs
 * playlists actives. Les entrées sont regroupées par œuvre :
 * - même identifiant TMDB (et même type) ;
 * - sinon même titre nettoyé (`${type}:${titre}` sans tags [FR] / [4K] / |HD| /
 *   (2023) ni ponctuation), sauf si les années ou identifiants TMDB connus
 *   prouvent qu'il s'agit de deux œuvres différentes (remakes).
 *
 * Pour chaque œuvre, l'entrée affichée est la meilleure (affiche TMDB valide,
 * puis qualité 4K > FHD > HD > SD) ; les autres sont conservées dans
 * `alternatives` (sources de repli pour le sélecteur Source / Qualité).
 */
import type { DiscoveryItem } from './discovery';
import { cleanMediaTitle, normalizeForMatch } from '@/utils/mediaTitle';

export type MediaQuality = 'uhd' | 'fhd' | 'hd' | 'sd';

export interface DedupedMedia extends DiscoveryItem {
  /** Autres sources de la même œuvre (autre qualité ou autre playlist), meilleure d'abord. */
  alternatives: DiscoveryItem[];
}

const QUALITY_RANK: Record<MediaQuality, number> = { uhd: 4, fhd: 3, hd: 2, sd: 1 };

/** Qualité annoncée par le nom IPTV (ou, à défaut, la catégorie). */
export function mediaQuality(item: DiscoveryItem): MediaQuality {
  const text = `${item.item.name} ${item.categoryName}`;
  if (/\b(4k|uhd|2160p?)\b/i.test(text)) return 'uhd';
  if (/\b(fhd|1080p?|full\s*hd)\b/i.test(text)) return 'fhd';
  if (/\b(hd|720p?)\b/i.test(text)) return 'hd';
  return 'sd';
}

export const MEDIA_QUALITY_LABELS: Record<MediaQuality, string> = { uhd: '4K', fhd: 'FHD', hd: 'HD', sd: 'SD' };

/** Clé de titre normalisée : type + titre sans tags, année ni ponctuation. */
export function mediaTitleKey(item: DiscoveryItem): string {
  const fromTitle = normalizeForMatch(cleanMediaTitle(item.title).title);
  return `${item.kind}:${fromTitle || normalizeForMatch(cleanMediaTitle(item.item.name).title)}`;
}

const posterScore = (poster: string | undefined) =>
  !poster || !/^https?:\/\//i.test(poster) ? 0 : /image\.tmdb\.org/i.test(poster) ? 2 : 1;

/** Meilleure entrée d'abord : affiche TMDB valide, qualité, fiche TMDB, note connue. */
function compareEntries(a: DiscoveryItem, b: DiscoveryItem): number {
  return (
    posterScore(b.poster) - posterScore(a.poster) ||
    QUALITY_RANK[mediaQuality(b)] - QUALITY_RANK[mediaQuality(a)] ||
    Number(!!b.tmdbId) - Number(!!a.tmdbId) ||
    Number(!!b.rating) - Number(!!a.rating)
  );
}

interface Group {
  members: DiscoveryItem[];
  kind: DiscoveryItem['kind'];
  tmdbId?: number;
  year?: number;
}

const yearOf = (item: DiscoveryItem) => item.year ?? cleanMediaTitle(item.item.name).year;

/** Années compatibles (±1 an : date de sortie FR / US différente selon les sources). */
const sameYear = (a: number | undefined, b: number | undefined) => !a || !b || Math.abs(a - b) <= 1;

/**
 * Regroupe les variantes d'une même œuvre. L'ordre de pertinence est conservé :
 * chaque œuvre prend la place de sa variante la mieux classée.
 */
export function dedupeMedia(items: DiscoveryItem[]): DedupedMedia[] {
  const groups: Group[] = [];
  const byTmdb = new Map<string, Group>();
  const byTitle = new Map<string, Group[]>();

  for (const item of items) {
    const year = yearOf(item);
    const titleKey = mediaTitleKey(item);
    const tmdbKey = item.tmdbId ? `${item.kind}:${item.tmdbId}` : null;

    let group = tmdbKey ? byTmdb.get(tmdbKey) : undefined;
    group ??= byTitle
      .get(titleKey)
      ?.find(
        (g) => (!g.tmdbId || !item.tmdbId || g.tmdbId === item.tmdbId) && sameYear(g.year, year),
      );

    if (!group) {
      group = { members: [], kind: item.kind };
      groups.push(group);
    }
    group.members.push(item);
    group.year ??= year;
    if (!group.tmdbId && item.tmdbId) group.tmdbId = item.tmdbId;
    if (tmdbKey) byTmdb.set(tmdbKey, group);
    const sameTitle = byTitle.get(titleKey) ?? [];
    if (!sameTitle.includes(group)) byTitle.set(titleKey, [...sameTitle, group]);
  }

  return groups.map((g) => {
    const [best, ...alternatives] = [...g.members].sort(compareEntries);
    return { ...best, alternatives };
  });
}

/** « 3 sources » quand plusieurs variantes ont été regroupées, sinon rien. */
export function sourcesLabel(item: DedupedMedia): string | undefined {
  return item.alternatives.length > 0 ? `${item.alternatives.length + 1} sources` : undefined;
}
