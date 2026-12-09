/**
 * Fiches Films / Séries : fusion des métadonnées Xtream (get_vod_info,
 * get_series_info) et de l'enrichissement TMDB optionnel (synopsis FR, note,
 * durée, casting avec photos, bande-annonce).
 */
import { getXtreamClient } from '../catalog';
import { registerLocalCast } from '../mediaIndex';
import { rememberTmdbRating } from '../ratings';
import { toNumber, type XtreamEpisode } from '../xtreamApi';
import {
  getTmdbMovie,
  getTmdbSeason,
  getTmdbTv,
  hasTmdbKey,
  pickTrailer,
  searchTmdbMovie,
  searchTmdbTv,
  tmdbImage,
  type TmdbMovie,
  type TmdbTv,
} from './tmdb';
import type { CatalogItem, Playlist } from '@/types/models';
import {
  cleanMediaTitle,
  parseDurationMinutes,
  parseYear,
  splitPeople,
} from '@/utils/mediaTitle';

export interface PersonRef {
  name: string;
  /** Personnage joué, ou « Réalisation ». */
  role?: string;
  photo?: string;
  tmdbId?: number;
  isDirector?: boolean;
}

export interface MediaDetails {
  kind: 'vod' | 'series';
  title: string;
  originalTitle?: string;
  year?: number;
  durationMin?: number;
  /** Note sur 10. */
  rating?: number;
  genres: string[];
  overview?: string;
  poster?: string;
  backdrop?: string;
  cast: PersonRef[];
  directors: PersonRef[];
  trailerYoutubeId?: string;
  tmdbId?: number;
  /** Langue originale TMDB (`ar`, `fr`, `en`…). */
  originalLanguage?: string;
  /** Conteneur du film (mp4, mkv…) pour construire l'URL de lecture. */
  extension?: string;
  /** Enrichi par TMDB ? (sinon : métadonnées de la playlist uniquement) */
  enriched: boolean;
  /** Message si l'enrichissement a échoué (clé invalide, réseau…). */
  enrichmentError?: string;
}

export interface SeriesEpisode {
  id: string;
  season: number;
  number: number;
  title: string;
  durationMin?: number;
  overview?: string;
  thumbnail?: string;
  extension: string;
}

export interface SeriesSeason {
  number: number;
  name: string;
  episodes: SeriesEpisode[];
}

export interface SeriesDetails extends MediaDetails {
  seasons: SeriesSeason[];
}

const MAX_CAST = 20;

/** "https://youtube.com/watch?v=abc", "youtu.be/abc" ou "abc" -> "abc". */
export function extractYoutubeId(value: unknown): string | undefined {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const m = /(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/.exec(text);
  if (m) return m[1];
  return /^[\w-]{11}$/.test(text) ? text : undefined;
}

const toRating = (value: unknown): number | undefined => {
  const n = toNumber(value as string);
  return n !== null && n > 0 ? Math.min(10, n) : undefined;
};

const firstString = (value: unknown): string | undefined =>
  Array.isArray(value) ? (value.find((v) => typeof v === 'string' && v) as string | undefined) : undefined;

function peopleFromText(cast?: string | null, director?: string | null) {
  return {
    cast: splitPeople(cast).slice(0, MAX_CAST).map((name) => ({ name })),
    directors: splitPeople(director).map((name) => ({ name, role: 'Réalisation', isDirector: true })),
  };
}

/** Applique les données TMDB par-dessus la base issue de la playlist. */
function mergeTmdb(base: MediaDetails, tmdb: TmdbMovie | TmdbTv): MediaDetails {
  const isMovie = 'title' in tmdb;
  const cast: PersonRef[] = (tmdb.credits?.cast ?? []).slice(0, MAX_CAST).map((c) => ({
    name: c.name,
    role: c.character || undefined,
    photo: tmdbImage(c.profile_path, 'w185'),
    tmdbId: c.id,
  }));
  const crewDirectors = (tmdb.credits?.crew ?? []).filter((c) => c.job === 'Director');
  const creators = !isMovie ? (tmdb.created_by ?? []) : [];
  const directors: PersonRef[] = [...crewDirectors, ...creators]
    .filter((p, i, all) => all.findIndex((q) => q.id === p.id) === i)
    .map((p) => ({
      name: p.name,
      role: isMovie ? 'Réalisation' : 'Création',
      photo: tmdbImage(p.profile_path, 'w185'),
      tmdbId: p.id,
      isDirector: true,
    }));

  return {
    ...base,
    title: base.title,
    originalTitle: isMovie ? tmdb.original_title : tmdb.original_name,
    year: parseYear(isMovie ? tmdb.release_date : tmdb.first_air_date) ?? base.year,
    durationMin: (isMovie ? tmdb.runtime : tmdb.episode_run_time?.[0]) || base.durationMin,
    rating: tmdb.vote_average > 0 ? Math.round(tmdb.vote_average * 10) / 10 : base.rating,
    genres: tmdb.genres.length > 0 ? tmdb.genres.map((g) => g.name) : base.genres,
    overview: tmdb.overview || base.overview,
    poster: tmdbImage(tmdb.poster_path, 'w500') ?? base.poster,
    backdrop: tmdbImage(tmdb.backdrop_path, 'w1280') ?? base.backdrop,
    cast: cast.length > 0 ? cast : base.cast,
    directors: directors.length > 0 ? directors : base.directors,
    trailerYoutubeId: pickTrailer(tmdb.videos?.results) ?? base.trailerYoutubeId,
    tmdbId: tmdb.id,
    originalLanguage: tmdb.original_language || base.originalLanguage,
    enriched: true,
  };
}

async function enrich(base: MediaDetails, tmdbId?: number): Promise<MediaDetails> {
  if (!(await hasTmdbKey())) return base;
  try {
    const isMovie = base.kind === 'vod';
    let id = tmdbId;
    if (!id) {
      const { title, year } = cleanMediaTitle(base.title);
      const found = isMovie
        ? await searchTmdbMovie(title, base.year ?? year)
        : await searchTmdbTv(title, base.year ?? year);
      id = found?.id;
    }
    if (!id) return base;
    return mergeTmdb(base, isMovie ? await getTmdbMovie(id) : await getTmdbTv(id));
  } catch (error) {
    return { ...base, enrichmentError: error instanceof Error ? error.message : 'TMDB indisponible' };
  }
}

/** Fiche d'un film (ou d'un élément « série » d'une playlist M3U, lu comme une vidéo unique). */
export async function getMovieDetails(playlist: Playlist, item: CatalogItem): Promise<MediaDetails> {
  const kind = item.kind === 'series' ? 'series' : 'vod';
  const cleaned = cleanMediaTitle(item.name);
  let base: MediaDetails = {
    kind,
    title: cleaned.title,
    year: cleaned.year,
    genres: [],
    poster: item.logo,
    cast: [],
    directors: [],
    extension: item.extension,
    enriched: false,
  };
  let tmdbId: number | undefined;

  if (playlist.type === 'xtream' && kind === 'vod') {
    const info = await (await getXtreamClient(playlist)).getVodInfo(item.id).catch(() => null);
    const i = info?.info;
    if (i) {
      const people = peopleFromText(i.cast as string, i.director as string);
      base = {
        ...base,
        title: cleanMediaTitle(String(i.name || item.name)).title,
        originalTitle: (i.o_name as string) || undefined,
        year: parseYear(i.releasedate) ?? base.year,
        durationMin: parseDurationMinutes(i.duration, i.duration_secs),
        rating: toRating(i.rating),
        genres: splitPeople(i.genre as string),
        overview: String(i.plot || i.description || '').trim() || undefined,
        poster: (i.cover_big as string) || i.movie_image || base.poster,
        backdrop: firstString(i.backdrop_path),
        ...people,
        trailerYoutubeId: extractYoutubeId(i.youtube_trailer),
        extension: info.movie_data?.container_extension || base.extension,
      };
      tmdbId = toNumber(i.tmdb_id) ?? undefined;
      registerLocalCast(playlist.id, item.id, [...people.cast, ...people.directors].map((p) => p.name));
    }
  }

  const details = await enrich(base, tmdbId);
  if (details.enriched) {
    registerLocalCast(playlist.id, item.id, [...details.cast, ...details.directors].map((p) => p.name));
    rememberTmdbRating(`${playlist.id}:${item.kind}:${item.id}`, details.rating);
  }
  return details;
}

function toEpisode(ep: XtreamEpisode, seasonKey: string): SeriesEpisode {
  return {
    id: String(ep.id),
    season: toNumber(ep.season) ?? Number(seasonKey),
    number: toNumber(ep.episode_num) ?? 0,
    title: ep.title?.trim() || `Épisode ${ep.episode_num}`,
    durationMin: parseDurationMinutes(ep.info?.duration, ep.info?.duration_secs),
    overview: (ep.info?.plot as string)?.trim() || undefined,
    thumbnail: (ep.info?.movie_image as string) || undefined,
    extension: ep.container_extension || 'mp4',
  };
}

/** Fiche d'une série Xtream, avec saisons et épisodes. */
export async function getSeriesDetails(playlist: Playlist, item: CatalogItem): Promise<SeriesDetails> {
  const client = await getXtreamClient(playlist);
  const data = await client.getSeriesInfo(item.id);
  const i = data.info;
  const people = peopleFromText(i.cast, i.director);
  const cleaned = cleanMediaTitle(String(i.name || item.name));

  const seasons: SeriesSeason[] = Object.entries(data.episodes)
    .map(([key, episodes]) => {
      const number = Number(key);
      const meta = data.seasons.find((s) => s.season_number === number);
      return {
        number,
        name: meta?.name?.trim() || `Saison ${number}`,
        episodes: (episodes ?? []).map((e) => toEpisode(e, key)).sort((a, b) => a.number - b.number),
      };
    })
    .filter((s) => s.episodes.length > 0)
    .sort((a, b) => a.number - b.number);

  const base: MediaDetails = {
    kind: 'series',
    title: cleaned.title,
    year: parseYear(i.releaseDate) ?? cleaned.year,
    durationMin: parseDurationMinutes(i.episode_run_time),
    rating: toRating(i.rating),
    genres: splitPeople(i.genre),
    overview: i.plot?.trim() || undefined,
    poster: i.cover || item.logo,
    backdrop: firstString(i.backdrop_path),
    ...people,
    trailerYoutubeId: extractYoutubeId(i.youtube_trailer),
    enriched: false,
  };
  registerLocalCast(playlist.id, item.id, [...people.cast, ...people.directors].map((p) => p.name));

  const details = await enrich(base, toNumber(i.tmdb) ?? undefined);
  if (details.enriched) rememberTmdbRating(`${playlist.id}:series:${item.id}`, details.rating);
  return { ...details, seasons };
}

/**
 * Complète les épisodes d'une saison avec TMDB (résumés FR, vignettes)
 * quand la playlist ne les fournit pas.
 */
export async function enrichSeason(tmdbId: number, season: SeriesSeason): Promise<SeriesSeason> {
  if (!(await hasTmdbKey())) return season;
  const missing = season.episodes.some((e) => !e.overview || !e.thumbnail);
  if (!missing) return season;
  try {
    const tmdb = await getTmdbSeason(tmdbId, season.number);
    const byNumber = new Map(tmdb.episodes.map((e) => [e.episode_number, e]));
    return {
      ...season,
      episodes: season.episodes.map((e) => {
        const t = byNumber.get(e.number);
        if (!t) return e;
        return {
          ...e,
          overview: e.overview || t.overview || undefined,
          thumbnail: e.thumbnail || tmdbImage(t.still_path, 'w342'),
          durationMin: e.durationMin || t.runtime || undefined,
        };
      }),
    };
  } catch {
    return season;
  }
}
