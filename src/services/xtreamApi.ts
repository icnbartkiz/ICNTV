/**
 * Client Xtream Codes (player_api.php).
 * Doc de référence non officielle : actions get_live_categories, get_live_streams,
 * get_vod_categories, get_vod_streams, get_vod_info, get_series_categories,
 * get_series, get_series_info.
 */
import {
  createTimeoutSignal,
  DEFAULT_TIMEOUT_MS,
  NetworkError,
  normalizeBaseUrl,
  toNetworkError,
} from './http';
import type { EpgProgramme, LiveStreamFormat, XtreamAccountInfo } from '@/types/models';
import { cleanDisplayName } from '@/utils/format';

export { cleanDisplayName };

export interface XtreamCredentials {
  serverUrl: string;
  username: string;
  password: string;
}

// --- Types bruts renvoyés par l'API ----------------------------------------
// Les serveurs Xtream sont peu homogènes : nombres parfois en chaîne, champs null…

type NumLike = number | string | null | undefined;

export interface XtreamUserInfo {
  auth: NumLike;
  status?: string;
  exp_date?: NumLike;
  is_trial?: NumLike;
  active_cons?: NumLike;
  max_connections?: NumLike;
  username?: string;
  allowed_output_formats?: string[];
}

export interface XtreamServerInfo {
  url?: string;
  port?: string;
  https_port?: string;
  server_protocol?: string;
  timezone?: string;
  timestamp_now?: number;
}

export interface XtreamAuthResponse {
  user_info?: XtreamUserInfo;
  server_info?: XtreamServerInfo;
}

export interface XtreamCategory {
  category_id: string;
  category_name: string;
  parent_id?: number;
}

export interface XtreamLiveStream {
  num?: NumLike;
  /** Parfois absent, null, vide ou numérique selon les panels. */
  name?: string | number | null;
  /** Utilisé à la place de `name` par certains panels. */
  title?: string | null;
  stream_type?: string;
  stream_id: number;
  stream_icon?: string | null;
  epg_channel_id?: string | null;
  added?: string;
  category_id: string | null;
  tv_archive?: number;
  tv_archive_duration?: NumLike;
  direct_source?: string;
}

export interface XtreamVodStream {
  num?: NumLike;
  name?: string | number | null;
  title?: string | null;
  stream_type?: string;
  stream_id: number;
  stream_icon?: string | null;
  rating?: NumLike;
  rating_5based?: NumLike;
  added?: string;
  category_id: string | null;
  container_extension?: string;
  direct_source?: string;
  /** Présents sur certains panels récents. */
  tmdb?: NumLike;
  tmdb_id?: NumLike;
  year?: NumLike;
}

export interface XtreamSeries {
  num?: NumLike;
  name?: string | number | null;
  title?: string | null;
  series_id: number;
  cover?: string | null;
  plot?: string | null;
  cast?: string | null;
  director?: string | null;
  genre?: string | null;
  releaseDate?: string | null;
  last_modified?: string;
  rating?: NumLike;
  rating_5based?: NumLike;
  backdrop_path?: string[] | null;
  youtube_trailer?: string | null;
  episode_run_time?: string | null;
  category_id: string | null;
  tmdb?: NumLike;
  year?: NumLike;
}

export interface XtreamVodInfo {
  info: {
    name?: string;
    movie_image?: string;
    backdrop_path?: string[];
    plot?: string;
    description?: string;
    cast?: string;
    director?: string;
    genre?: string;
    releasedate?: string;
    duration?: string;
    duration_secs?: number;
    rating?: NumLike;
    tmdb_id?: NumLike;
    youtube_trailer?: string;
    [key: string]: unknown;
  };
  movie_data: {
    stream_id: number;
    name: string;
    added?: string;
    category_id?: string;
    container_extension?: string;
    direct_source?: string;
  };
}

export interface XtreamEpisode {
  id: string;
  episode_num: NumLike;
  title: string;
  container_extension?: string;
  season?: NumLike;
  added?: string;
  direct_source?: string;
  info?: {
    movie_image?: string;
    plot?: string;
    duration?: string;
    duration_secs?: number;
    rating?: NumLike;
    releasedate?: string;
    [key: string]: unknown;
  };
}

export interface XtreamSeason {
  season_number: number;
  name?: string;
  episode_count?: NumLike;
  cover?: string;
  overview?: string;
  air_date?: string;
}

export interface XtreamSeriesInfo {
  seasons: XtreamSeason[];
  info: Partial<XtreamSeries>;
  /** Épisodes indexés par numéro de saison ("1", "2"…). */
  episodes: Record<string, XtreamEpisode[]>;
}

/** Entrée EPG brute : `title` et `description` sont encodés en base64. */
export interface XtreamEpgListing {
  id?: string;
  epg_id?: string;
  title: string;
  description?: string;
  lang?: string;
  start?: string;
  end?: string;
  channel_id?: string;
  start_timestamp?: NumLike;
  stop_timestamp?: NumLike;
  now_playing?: NumLike;
  has_archive?: NumLike;
}

// --- Utilitaires ------------------------------------------------------------

/** Décode du base64 en texte UTF-8 (atob ne gère que le Latin-1). */
export function decodeBase64Utf8(value: string | undefined | null): string {
  if (!value) return '';
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return value; // certains serveurs envoient du texte brut
  }
}

/** Convertit les listings Xtream en programmes triés (horaires UTC en ms). */
export function toEpgProgrammes(listings: XtreamEpgListing[]): EpgProgramme[] {
  const programmes: EpgProgramme[] = [];
  for (const l of listings) {
    const start = toNumber(l.start_timestamp);
    const end = toNumber(l.stop_timestamp);
    if (start === null || end === null || end <= start) continue;
    programmes.push({
      start: start * 1000,
      end: end * 1000,
      title: decodeBase64Utf8(l.title) || 'Sans titre',
      description: decodeBase64Utf8(l.description) || undefined,
    });
  }
  return programmes.sort((a, b) => a.start - b.start);
}

export const toNumber = (value: NumLike): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const asArray = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/**
 * Nom d'un flux Xtream : `name`, sinon `title`, sinon le numéro de chaîne.
 * Garantit un libellé non vide (certains panels renvoient `name: null` ou "").
 */
export function xtreamStreamName(
  stream: { name?: unknown; title?: unknown; num?: NumLike },
  id: number | string,
  fallbackLabel = 'Chaîne',
): string {
  const name = cleanDisplayName(stream.name) || cleanDisplayName(stream.title);
  if (name) return name;
  const num = toNumber(stream.num ?? null);
  return `${fallbackLabel} ${num ?? id}`;
}

/**
 * Accepte "exemple.com:8080", "http://exemple.com:8080/" ou même une URL
 * collée avec "/player_api.php" ou "/get.php?...".
 */
export function normalizeXtreamServerUrl(input: string): string {
  const base = normalizeBaseUrl(input.replace(/\/(player_api|get|xmltv)\.php.*$/i, ''));
  return base;
}

export function parseAccountInfo(userInfo: XtreamUserInfo): XtreamAccountInfo {
  const exp = toNumber(userInfo.exp_date);
  return {
    status: userInfo.status ?? 'Unknown',
    expiresAt: exp && exp > 0 ? exp * 1000 : null,
    maxConnections: toNumber(userInfo.max_connections),
    activeConnections: toNumber(userInfo.active_cons),
    isTrial: toNumber(userInfo.is_trial) === 1,
    checkedAt: Date.now(),
  };
}

// --- Client -----------------------------------------------------------------

export interface XtreamRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function createXtreamClient(credentials: XtreamCredentials) {
  const server = normalizeXtreamServerUrl(credentials.serverUrl);
  const user = encodeURIComponent(credentials.username.trim());
  const pass = encodeURIComponent(credentials.password);

  async function request<T>(
    action?: string,
    params: Record<string, string | number | undefined> = {},
    options: XtreamRequestOptions = {},
  ): Promise<T> {
    let url = `${server}/player_api.php?username=${user}&password=${pass}`;
    if (action) url += `&action=${action}`;
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url += `&${key}=${encodeURIComponent(String(value))}`;
    }

    const timeout = createTimeoutSignal(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal);
    try {
      const response = await fetch(url, {
        signal: timeout.signal,
        headers: { Accept: 'application/json' },
      });
      if (response.status === 401 || response.status === 403) {
        throw new NetworkError('auth', 'Identifiant ou mot de passe incorrect.', response.status);
      }
      if (!response.ok) {
        throw new NetworkError('http', `Erreur serveur (HTTP ${response.status}).`, response.status);
      }
      const text = await response.text();
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new NetworkError('parse', "Réponse invalide : ce serveur n'est pas une API Xtream Codes.");
      }
    } catch (error) {
      throw toNetworkError(error, timeout.didTimeout(), options.signal?.aborted ?? false);
    } finally {
      timeout.cleanup();
    }
  }

  const streamBase = (type: 'live' | 'movie' | 'series') => `${server}/${type}/${user}/${pass}`;

  return {
    serverUrl: server,

    /** Valide les identifiants et renvoie l'état du compte. */
    async authenticate(options?: XtreamRequestOptions) {
      const data = await request<XtreamAuthResponse>(undefined, {}, options);
      const userInfo = data?.user_info;
      if (!userInfo || toNumber(userInfo.auth) !== 1) {
        throw new NetworkError('auth', 'Identifiant ou mot de passe incorrect.');
      }
      return { account: parseAccountInfo(userInfo), serverInfo: data.server_info };
    },

    // Live TV
    getLiveCategories: (o?: XtreamRequestOptions) =>
      request<unknown>('get_live_categories', {}, o).then(asArray<XtreamCategory>),
    getLiveStreams: (categoryId?: string, o?: XtreamRequestOptions) =>
      request<unknown>('get_live_streams', { category_id: categoryId }, o).then(
        asArray<XtreamLiveStream>,
      ),

    // Films (VOD)
    getVodCategories: (o?: XtreamRequestOptions) =>
      request<unknown>('get_vod_categories', {}, o).then(asArray<XtreamCategory>),
    getVodStreams: (categoryId?: string, o?: XtreamRequestOptions) =>
      request<unknown>('get_vod_streams', { category_id: categoryId }, o).then(
        asArray<XtreamVodStream>,
      ),
    getVodInfo: (vodId: number | string, o?: XtreamRequestOptions) =>
      request<XtreamVodInfo>('get_vod_info', { vod_id: vodId }, o),

    // Séries
    getSeriesCategories: (o?: XtreamRequestOptions) =>
      request<unknown>('get_series_categories', {}, o).then(asArray<XtreamCategory>),
    getSeries: (categoryId?: string, o?: XtreamRequestOptions) =>
      request<unknown>('get_series', { category_id: categoryId }, o).then(asArray<XtreamSeries>),
    async getSeriesInfo(seriesId: number | string, o?: XtreamRequestOptions) {
      const data = await request<Partial<XtreamSeriesInfo> & { episodes?: unknown }>(
        'get_series_info',
        { series_id: seriesId },
        o,
      );
      // Certains serveurs renvoient `episodes: []` au lieu d'un objet.
      const episodes =
        data.episodes && !Array.isArray(data.episodes)
          ? (data.episodes as Record<string, XtreamEpisode[]>)
          : {};
      return {
        seasons: asArray<XtreamSeason>(data.seasons),
        info: data.info ?? {},
        episodes,
      } satisfies XtreamSeriesInfo;
    },

    // EPG
    /** Programme en cours + suivants (léger, idéal pour les listes de chaînes). */
    async getShortEpg(streamId: number | string, limit = 4, o?: XtreamRequestOptions) {
      const data = await request<{ epg_listings?: unknown }>(
        'get_short_epg',
        { stream_id: streamId, limit },
        o,
      );
      return toEpgProgrammes(asArray<XtreamEpgListing>(data?.epg_listings));
    },
    /** Grille complète de la chaîne (passé récent + à venir). */
    async getSimpleDataTable(streamId: number | string, o?: XtreamRequestOptions) {
      const data = await request<{ epg_listings?: unknown }>(
        'get_simple_data_table',
        { stream_id: streamId },
        o,
      );
      return toEpgProgrammes(asArray<XtreamEpgListing>(data?.epg_listings));
    },
    /** Guide XMLTV complet de l'abonnement (volumineux : à mettre en cache). */
    xmltvUrl: () => `${server}/xmltv.php?username=${user}&password=${pass}`,

    // URLs de lecture
    liveStreamUrl: (streamId: number | string, extension: LiveStreamFormat = 'ts') =>
      `${streamBase('live')}/${streamId}.${extension}`,
    movieUrl: (streamId: number | string, extension = 'mp4') =>
      `${streamBase('movie')}/${streamId}.${extension}`,
    episodeUrl: (episodeId: number | string, extension = 'mp4') =>
      `${streamBase('series')}/${episodeId}.${extension}`,
  };
}

export type XtreamClient = ReturnType<typeof createXtreamClient>;
