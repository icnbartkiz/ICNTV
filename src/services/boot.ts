/**
 * Séquence de démarrage : précharge réellement ce dont les premiers écrans ont
 * besoin (profils, réglages, playlists, favoris, catégories, guide XMLTV en
 * cache) en remontant l'avancement. Les caches remplis ici sont ceux que les
 * écrans réutilisent ensuite (mémoire / disque).
 *
 * Jamais bloquante : chaque étape réseau a un délai maximal, et la séquence
 * entière un plafond ; un chargement trop lent continue en arrière-plan.
 */
import { getCategories } from './catalog';
import { getEpgSource, loadXmltvGuide } from './epg/epgService';
import { loadDeviceSettings } from '@/storage/deviceSettings';
import { listFavorites } from '@/storage/libraryRepository';
import { listAllPlaylists } from '@/storage/playlistRepository';
import { getLastProfileId, listProfiles } from '@/storage/profileRepository';
import type { ContentKind, Playlist } from '@/types/models';

export interface BootProgress {
  /** 0 – 100 */
  progress: number;
  label: string;
}

export const BOOT_STEPS = {
  profiles: { at: 15, label: 'Initialisation des profils et préférences...' },
  playlists: { at: 35, label: 'Chargement des playlists et favoris...' },
  catalogs: { at: 65, label: 'Synchronisation des catalogues VOD et chaînes Live...' },
  epg: { at: 85, label: 'Mise à jour du guide TV (EPG)...' },
  ready: { at: 100, label: 'Prêt' },
} as const;

/** Durée minimale par étape : la barre avance sans à-coups ni clignotement. */
const MIN_STEP_MS = 320;
const CATALOG_TIMEOUT_MS = 8_000;
const EPG_TIMEOUT_MS = 6_000;
/** Plafond absolu : au-delà, l'application s'ouvre quoi qu'il arrive. */
export const BOOT_MAX_MS = 18_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Attend la promesse au plus `ms` (elle continue en arrière-plan au-delà). */
function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    promise
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

/** Exécute une étape en garantissant sa durée minimale ; `fallback` si elle échoue. */
async function step<T>(task: () => Promise<T>, fallback: T): Promise<T> {
  const [result] = await Promise.all([task().catch(() => fallback), sleep(MIN_STEP_MS)]);
  return result;
}

/** Tâches par playlist ; l'avancement progresse entre `from` et `to` à chaque playlist terminée. */
async function perPlaylist(
  playlists: Playlist[],
  from: number,
  to: number,
  label: string,
  report: (p: BootProgress) => void,
  task: (p: Playlist) => Promise<unknown>,
  timeoutMs: number,
) {
  if (playlists.length === 0) return;
  let done = 0;
  await Promise.all(
    playlists.map((p) =>
      settleWithin(task(p), timeoutMs).then(() => {
        done++;
        report({ progress: from + ((to - from) * done) / playlists.length, label });
      }),
    ),
  );
}

const KINDS: ContentKind[] = ['live', 'vod', 'series'];

export async function runBootSequence(report: (p: BootProgress) => void): Promise<void> {
  // 1. Profils et réglages de l'appareil.
  report({ progress: 2, label: BOOT_STEPS.profiles.label });
  const lastProfileId = await step(async () => {
    const [, , last] = await Promise.all([loadDeviceSettings(), listProfiles(), getLastProfileId()]);
    return last;
  }, null);
  report({ progress: BOOT_STEPS.profiles.at, label: BOOT_STEPS.playlists.label });

  // 2. Playlists de l'appareil + favoris du dernier profil utilisé.
  const playlists = await step(async () => {
    const [all] = await Promise.all([
      listAllPlaylists(),
      lastProfileId ? listFavorites(lastProfileId) : Promise.resolve([]),
    ]);
    return all;
  }, [] as Playlist[]);
  report({ progress: BOOT_STEPS.playlists.at, label: BOOT_STEPS.catalogs.label });

  // 3. Catégories Live / Films / Séries (liste M3U ou API Xtream), mises en cache.
  await step(() =>
    perPlaylist(
      playlists,
      BOOT_STEPS.playlists.at,
      BOOT_STEPS.catalogs.at,
      BOOT_STEPS.catalogs.label,
      report,
      (p) => Promise.all(KINDS.map((k) => getCategories(p, k).catch(() => []))),
      CATALOG_TIMEOUT_MS,
    ),
    undefined,
  );
  report({ progress: BOOT_STEPS.catalogs.at, label: BOOT_STEPS.epg.label });

  // 4. Guide XMLTV (cache disque de 12 h, sinon téléchargement poursuivi en arrière-plan).
  await step(() =>
    perPlaylist(
      playlists,
      BOOT_STEPS.catalogs.at,
      BOOT_STEPS.epg.at,
      BOOT_STEPS.epg.label,
      report,
      async (p) => {
        const source = await getEpgSource(p);
        if (source.type === 'xmltv') await loadXmltvGuide(p, source.url);
      },
      EPG_TIMEOUT_MS,
    ),
    undefined,
  );
  report({ progress: BOOT_STEPS.epg.at, label: BOOT_STEPS.epg.label });

  report({ progress: BOOT_STEPS.ready.at, label: BOOT_STEPS.ready.label });
}
