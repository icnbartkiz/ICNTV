/**
 * Cache instantané de l'accueil (stale-while-revalidate) : dernières lignes
 * affichées (hero, tendances, reprises, favoris, à regarder plus tard…), relues
 * au lancement en quelques millisecondes pendant que les playlists et TMDB se
 * rechargent en arrière-plan.
 *
 * Local uniquement (AsyncStorage direct, jamais synchronisé avec le foyer). Les
 * playlists ne sont stockées que par identifiant (identifiants de connexion
 * jamais dupliqués) et, à la relecture, tout élément d'une playlist supprimée ou
 * d'une catégorie verrouillée depuis est écarté.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { ContinueItem, DiscoveryItem, LiveShortcut } from '@/services/discovery';
import { getCategoryLocks, getCategoryLockState, type CategoryLockOverrides } from '@/storage/categoryLockRepository';
import { listPlaylists } from '@/storage/playlistRepository';
import type { Category, ContentKind, Playlist } from '@/types/models';

const VERSION = 1;
const storageKey = (profileId: string) => `icntv:homeSnapshot:v${VERSION}:${profileId}`;
/** Au-delà, le cache est ignoré (catalogue probablement très différent). */
const MAX_AGE_MS = 14 * 24 * 3600_000;

export interface HomeRows {
  continueItems: ContinueItem[];
  live: LiveShortcut[];
  myList: DiscoveryItem[];
  watchLater: DiscoveryItem[];
  trendingMovies: DiscoveryItem[];
  trendingSeries: DiscoveryItem[];
  topMovies: DiscoveryItem[];
  topSeries: DiscoveryItem[];
  latestMovies: DiscoveryItem[];
  latestSeries: DiscoveryItem[];
}

export interface HomeSnapshot {
  hero: DiscoveryItem[];
  heroSource: 'trending' | 'latest';
  rows: HomeRows;
}

type Stored<T extends { playlist: Playlist }> = Omit<T, 'playlist'> & { playlistId: string };
type StoredMedia = Omit<Stored<DiscoveryItem>, 'castKeys' | 'moods'>;

interface StoredSnapshot {
  savedAt: number;
  hero: StoredMedia[];
  heroSource: 'trending' | 'latest';
  rows: {
    continueItems: Stored<ContinueItem>[];
    live: Stored<LiveShortcut>[];
  } & Record<Exclude<keyof HomeRows, 'continueItems' | 'live'>, StoredMedia[]>;
}

const MEDIA_ROWS = [
  'myList',
  'watchLater',
  'trendingMovies',
  'trendingSeries',
  'topMovies',
  'topSeries',
  'latestMovies',
  'latestSeries',
] as const;

// --- Écriture -------------------------------------------------------------------------

function storeMedia(d: DiscoveryItem, withOverview: boolean): StoredMedia {
  const { playlist, castKeys, moods, overview, ...rest } = d;
  return { ...rest, playlistId: playlist.id, overview: withOverview ? overview : undefined };
}

function storeWithPlaylist<T extends { playlist: Playlist }>(x: T): Stored<T> {
  const { playlist, ...rest } = x;
  return { ...rest, playlistId: playlist.id };
}

/** Dernier contenu écrit par profil (évite les écritures identiques). */
const lastWritten = new Map<string, string>();

/** Mémorise l'accueil affiché (écriture ignorée si rien n'a changé). */
export async function saveHomeSnapshot(profileId: string, snapshot: HomeSnapshot): Promise<void> {
  const rows = Object.fromEntries(MEDIA_ROWS.map((r) => [r, snapshot.rows[r].map((d) => storeMedia(d, false))])) as Record<
    (typeof MEDIA_ROWS)[number],
    StoredMedia[]
  >;
  const stored: Omit<StoredSnapshot, 'savedAt'> = {
    hero: snapshot.hero.map((d) => storeMedia(d, true)),
    heroSource: snapshot.heroSource,
    rows: {
      ...rows,
      continueItems: snapshot.rows.continueItems.map(storeWithPlaylist),
      live: snapshot.rows.live.map(storeWithPlaylist),
    },
  };
  const json = JSON.stringify(stored);
  if (lastWritten.get(profileId) === json) return;
  lastWritten.set(profileId, json);
  try {
    await AsyncStorage.setItem(storageKey(profileId), JSON.stringify({ ...stored, savedAt: Date.now() }));
  } catch (error) {
    console.warn('[homeSnapshot] écriture impossible', error);
  }
}

// --- Lecture --------------------------------------------------------------------------

/**
 * Dernier accueil mémorisé, ou `null` (jamais enregistré, trop ancien, illisible).
 * Les éléments d'une playlist supprimée ou d'une catégorie verrouillée depuis sont retirés.
 */
export async function loadHomeSnapshot(profileId: string): Promise<HomeSnapshot | null> {
  try {
    const [raw, playlists] = await Promise.all([AsyncStorage.getItem(storageKey(profileId)), listPlaylists(profileId)]);
    if (!raw) return null;
    const stored = JSON.parse(raw) as StoredSnapshot;
    if (!stored?.rows || Date.now() - stored.savedAt > MAX_AGE_MS) return null;

    const byId = new Map(playlists.map((p) => [p.id, p]));
    const locks = new Map<string, CategoryLockOverrides>(
      await Promise.all(playlists.map(async (p) => [p.id, await getCategoryLocks(profileId, p.id)] as const)),
    );
    /** Playlist encore présente et catégorie toujours accessible. */
    const allowed = (playlistId: string, kind: ContentKind, categoryId: string | undefined, categoryName: string | undefined) => {
      const overrides = locks.get(playlistId);
      if (!overrides) return false;
      const category = { kind, id: categoryId ?? '', name: categoryName ?? '' } as Category;
      return !getCategoryLockState(category, overrides).locked;
    };

    const media = (list: StoredMedia[] | undefined): DiscoveryItem[] =>
      (list ?? []).flatMap(({ playlistId, ...d }) => {
        const playlist = byId.get(playlistId);
        if (!playlist || !allowed(playlistId, d.kind, d.item.categoryId, d.categoryName)) return [];
        return [{ ...d, playlist, castKeys: [], moods: [] }];
      });
    const continueItems = (stored.rows.continueItems ?? []).flatMap(({ playlistId, ...c }): ContinueItem[] => {
      const playlist = byId.get(playlistId);
      const kind: ContentKind = c.kind === 'vod' ? 'vod' : 'series';
      return playlist && allowed(playlistId, kind, c.meta.categoryId, c.meta.categoryName) ? [{ ...c, playlist }] : [];
    });
    const live = (stored.rows.live ?? []).flatMap(({ playlistId, ...s }): LiveShortcut[] => {
      const playlist = byId.get(playlistId);
      return playlist && allowed(playlistId, 'live', s.item.categoryId, s.item.categoryName) ? [{ ...s, playlist }] : [];
    });

    const rows = Object.fromEntries(MEDIA_ROWS.map((r) => [r, media(stored.rows[r])])) as Record<
      (typeof MEDIA_ROWS)[number],
      DiscoveryItem[]
    >;
    const snapshot: HomeSnapshot = {
      hero: media(stored.hero),
      heroSource: stored.heroSource,
      rows: { ...rows, continueItems, live },
    };
    const empty = snapshot.hero.length === 0 && Object.values(snapshot.rows).every((r) => r.length === 0);
    return empty ? null : snapshot;
  } catch (error) {
    console.warn('[homeSnapshot] lecture impossible', error);
    return null;
  }
}
