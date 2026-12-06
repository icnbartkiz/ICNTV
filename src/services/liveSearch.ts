/**
 * Recherche enrichie des chaînes TV en direct : nom de la chaîne (sans préfixes
 * pays ni tags de qualité), nom de la catégorie et programme EPG en cours
 * (titre + description). Les catégories verrouillées sont filtrées par l'appelant.
 */
import { findCurrent, getKnownSchedules } from './epg/epgService';
import type { CatalogItem, EpgProgramme, Playlist } from '@/types/models';

export interface LiveCandidate {
  /** `${playlistId}:live:${itemId}` */
  key: string;
  playlist: Playlist;
  item: CatalogItem;
  categoryName: string;
}

export type LiveMatchSource = 'name' | 'category' | 'epg';

export interface LiveMatch extends LiveCandidate {
  score: number;
  via: LiveMatchSource[];
  /** Programme en cours (renseigné quand il est connu). */
  programme?: EpgProgramme;
}

/** Grilles par clé de chaîne. */
export type LiveSchedules = Map<string, EpgProgramme[]>;

/** Texte comparable : minuscules, sans accents, ponctuation remplacée par des espaces. */
export function searchText(value: string | undefined): string {
  if (!value) return '';
  return ` ${value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
}

const COUNTRY_PREFIX = /^\s*(?:\|[^|]{1,8}\|\s*|\[[^\]]{1,8}\]\s*|\([^)]{1,8}\)\s*|[A-Za-z]{2,4}\s*[|:]\s*|[A-Z]{2,4}\s+-\s+)+/;
const QUALITY_TAGS = /\b(?:fhd|uhd|hd|sd|4k|8k|hevc|h265|h264|1080p?|720p?|2160p?|50fps|60fps|hdr|raw|backup)\b|[ᴬ-ᵪᶠ-ᶿ]+/gi;

/** « |FR| TF1 FHD », « [AR] MBC 1 HD », « FR: M6 4K » → « TF1 », « MBC 1 », « M6 ». */
export function cleanChannelName(name: string): string {
  return name.replace(COUNTRY_PREFIX, '').replace(QUALITY_TAGS, ' ').replace(/\s{2,}/g, ' ').trim() || name.trim();
}

/** Mots de la recherche (au moins 1 caractère, sans mots vides). */
const STOP_WORDS = new Set(['le', 'la', 'les', 'de', 'du', 'des', 'l', 'd', 'un', 'une', 'et', 'en']);
export function queryTokens(query: string): string[] {
  const tokens = searchText(query).trim().split(' ').filter(Boolean);
  const meaningful = tokens.filter((t) => !STOP_WORDS.has(t));
  return meaningful.length > 0 ? meaningful : tokens;
}

/** Tous les mots présents (début de mot) dans le texte préparé par `searchText`. */
export function containsAll(haystack: string, tokens: string[]): boolean {
  return tokens.length > 0 && tokens.every((t) => haystack.includes(` ${t}`));
}

export interface PreparedChannel {
  candidate: LiveCandidate;
  name: string;
  category: string;
}

export function prepareChannels(channels: LiveCandidate[]): PreparedChannel[] {
  return channels.map((candidate) => ({
    candidate,
    name: searchText(cleanChannelName(candidate.item.name)),
    category: searchText(candidate.categoryName),
  }));
}

/** Grilles connues (XMLTV / cache Xtream) de toutes les chaînes, par playlist. */
export async function loadLiveSchedules(channels: LiveCandidate[]): Promise<LiveSchedules> {
  const byPlaylist = new Map<string, LiveCandidate[]>();
  for (const c of channels) {
    const list = byPlaylist.get(c.playlist.id);
    if (list) list.push(c);
    else byPlaylist.set(c.playlist.id, [c]);
  }
  const out: LiveSchedules = new Map();
  await Promise.all(
    [...byPlaylist.values()].map(async (list) => {
      const schedules = await getKnownSchedules(
        list[0].playlist,
        list.map((c) => c.item),
      ).catch(() => new Map<string, EpgProgramme[]>());
      for (const c of list) {
        const s = schedules.get(c.item.id);
        if (s) out.set(c.key, s);
      }
    }),
  );
  return out;
}

export function currentProgramme(schedules: LiveSchedules | null, key: string, now = Date.now()) {
  const list = schedules?.get(key);
  return list ? findCurrent(list, now) : undefined;
}

/**
 * Chaînes correspondant à la recherche. Classement : nom (début > contient),
 * puis catégorie, puis programme en cours.
 */
export function searchLive(
  channels: PreparedChannel[],
  query: string,
  schedules: LiveSchedules | null,
  limit = 80,
  now = Date.now(),
): LiveMatch[] {
  const tokens = queryTokens(query);
  if (tokens.join('').length < 2) return [];
  const phrase = ` ${tokens.join(' ')}`;
  const out: LiveMatch[] = [];
  for (const c of channels) {
    const via: LiveMatchSource[] = [];
    let score = 0;
    if (containsAll(c.name, tokens)) {
      via.push('name');
      score += c.name.startsWith(phrase) ? 6 : 4;
    }
    if (containsAll(c.category, tokens)) {
      via.push('category');
      score += 2;
    }
    const programme = currentProgramme(schedules, c.candidate.key, now);
    if (programme) {
      const title = searchText(programme.title);
      if (containsAll(title, tokens)) {
        via.push('epg');
        score += 3;
      } else if (containsAll(`${title}${searchText(programme.description)}`, tokens)) {
        via.push('epg');
        score += 1;
      }
    }
    if (score > 0) out.push({ ...c.candidate, score, via, programme });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
