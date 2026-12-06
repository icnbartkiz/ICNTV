/**
 * Applique les filtres IA au catalogue AUTORISÉ du profil actif : films, séries
 * et chaînes des playlists visibles, catégories verrouillées exclues (voir
 * `loadSearchSources`). Le casting est résolu via TMDB (si clé) + casting local.
 */
import { AI_GENRE_PATTERNS, LIVE_GENRES, type AiFilters, type AiGenre } from './aiFilters';
import { findPersonInCatalog, type DiscoveryCatalog, type DiscoveryItem } from '../discovery';
import { containsAll, currentProgramme, queryTokens, searchText, cleanChannelName, type LiveMatch, type LiveSchedules } from '../liveSearch';
import { getTmdbCombinedCredits, hasTmdbKey, searchTmdbPeople } from '../metadata/tmdb';
import { resolveRating } from '../ratings';
import type { ChannelHit } from '../search';

export interface AiResults {
  movies: DiscoveryItem[];
  series: DiscoveryItem[];
  channels: LiveMatch[];
  /** Acteur demandé mais introuvable dans le catalogue. */
  actorNotFound?: boolean;
}

const MEDIA_LIMIT = 40;
const LIVE_LIMIT = 40;

const matchesGenre = (text: string, genre: AiGenre) => AI_GENRE_PATTERNS[genre].test(text);

/** Le direct est-il concerné par ces filtres ? */
export function wantsLive(f: AiFilters): boolean {
  if (f.contentType === 'live') return true;
  if (f.contentType !== 'all') return false;
  return f.epgKeywords.length > 0 || f.includeGenres.some((g) => LIVE_GENRES.has(g) && g !== 'documentary' && g !== 'kids');
}

/** Clés des titres du catalogue où figure la personne (TMDB + casting local). */
export async function resolveActorKeys(catalog: DiscoveryCatalog, name: string): Promise<Set<string>> {
  let credits: Parameters<typeof findPersonInCatalog>[1] = [];
  let resolvedName = name;
  if (await hasTmdbKey()) {
    const [person] = await searchTmdbPeople(name, 1).catch(() => []);
    if (person) {
      resolvedName = person.name;
      const { cast, crew } = await getTmdbCombinedCredits(person.id).catch(() => ({ cast: [], crew: [] }));
      credits = [...cast, ...crew];
    }
  }
  const { available } = findPersonInCatalog(catalog, credits, resolvedName);
  return new Set(available.map((i) => i.key));
}

function filterMedia(catalog: DiscoveryCatalog, f: AiFilters, actorKeys: Set<string> | null): DiscoveryItem[] {
  if (f.contentType === 'live') return [];
  const titleTokens = f.titleKeywords.flatMap(queryTokens);
  type Scored = { item: DiscoveryItem; score: number; rating: number };
  const scored: Scored[] = [];
  for (const item of catalog.items) {
    if (f.contentType === 'movie' && item.kind !== 'vod') continue;
    if (f.contentType === 'series' && item.kind !== 'series') continue;
    if (actorKeys && !actorKeys.has(item.key)) continue;
    if (f.yearMin && (!item.year || item.year < f.yearMin)) continue;
    if (f.yearMax && (!item.year || item.year > f.yearMax)) continue;
    const rating = resolveRating(item.key, item.rating) ?? 0;
    if (f.minRating && rating < f.minRating) continue;
    if (f.maxDurationMinutes && item.durationMin && item.durationMin > f.maxDurationMinutes) continue;
    if (titleTokens.length && !containsAll(searchText(item.title), titleTokens)) continue;
    const genreText = searchText([...item.genres, item.categoryName].join(' '));
    if (f.excludeGenres.some((g) => matchesGenre(genreText, g))) continue;
    let score = 0;
    if (f.includeGenres.length) {
      const hits = f.includeGenres.filter((g) => matchesGenre(genreText, g)).length;
      if (hits === 0) continue;
      score += hits * 10;
    }
    scored.push({ item, score, rating });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.rating - a.rating || (b.item.year ?? 0) - (a.item.year ?? 0))
    .map((s) => s.item);
}

function filterLive(channels: ChannelHit[], schedules: LiveSchedules | null, f: AiFilters): LiveMatch[] {
  if (!wantsLive(f)) return [];
  const epgTokens = f.epgKeywords.map(queryTokens).filter((t) => t.length > 0);
  const titleTokens = f.titleKeywords.flatMap(queryTokens);
  const genres = f.includeGenres;
  const hasCriteria = genres.length > 0 || epgTokens.length > 0 || titleTokens.length > 0;
  const now = Date.now();
  const out: LiveMatch[] = [];
  for (const c of channels) {
    const name = searchText(cleanChannelName(c.item.name));
    const category = searchText(c.categoryName);
    const programme = currentProgramme(schedules, c.key, now);
    const programmeText = programme ? searchText(`${programme.title} ${programme.description ?? ''}`) : '';
    const channelText = `${name}${category}`;
    if (f.excludeGenres.some((g) => matchesGenre(channelText, g) || (programmeText && matchesGenre(programmeText, g)))) continue;
    if (titleTokens.length && !containsAll(name, titleTokens)) continue;

    let score = 0;
    const via: LiveMatch['via'] = [];
    for (const g of genres) {
      if (matchesGenre(channelText, g)) {
        score += 3;
        if (!via.includes('category')) via.push('category');
      } else if (programmeText && matchesGenre(programmeText, g)) {
        score += 2;
        if (!via.includes('epg')) via.push('epg');
      }
    }
    for (const tokens of epgTokens) {
      if (programmeText && containsAll(programmeText, tokens)) {
        score += 5;
        if (!via.includes('epg')) via.push('epg');
      } else if (containsAll(channelText, tokens)) {
        score += 1;
      }
    }
    if (titleTokens.length) {
      score += 4;
      via.push('name');
    }
    if (hasCriteria && score === 0) continue;
    out.push({ ...c, score, via, programme });
    if (!hasCriteria && out.length >= LIVE_LIMIT) break;
  }
  return out.sort((a, b) => b.score - a.score || Number(!!b.programme) - Number(!!a.programme)).slice(0, LIVE_LIMIT);
}

export async function applyAiFilters(
  catalog: DiscoveryCatalog,
  channels: ChannelHit[],
  schedules: LiveSchedules | null,
  f: AiFilters,
): Promise<AiResults> {
  const actorKeys = f.actorName && f.contentType !== 'live' ? await resolveActorKeys(catalog, f.actorName) : null;
  const media = filterMedia(catalog, f, actorKeys);
  return {
    movies: media.filter((m) => m.kind === 'vod').slice(0, MEDIA_LIMIT),
    series: media.filter((m) => m.kind === 'series').slice(0, MEDIA_LIMIT),
    channels: filterLive(channels, schedules, f),
    actorNotFound: !!actorKeys && actorKeys.size === 0,
  };
}
