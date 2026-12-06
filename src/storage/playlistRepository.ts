/**
 * Playlists de l'appareil, partagées entre profils ou réservées à certains.
 *
 * Toutes les playlists sont stockées une seule fois (`allPlaylists`) avec leur
 * créateur et la liste des profils autorisés ; chaque lecture est filtrée selon
 * le profil actif. Favoris, historique, progression et verrous parentaux
 * restent propres à chaque profil.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { storageKeys } from './keys';
import { readJson, removeKeys, updateJson, writeJson } from './jsonStore';
import { purgePlaylistFromLibrary } from './libraryRepository';
import { playlistSecretStore } from './secureStore';
import type { Playlist, PlaylistSecret, PlaylistSharing, Profile } from '@/types/models';

const listProfileIds = async () =>
  (await readJson<Profile[]>(storageKeys.profiles, [])).map((p) => p.id);

// --- Migration depuis le stockage par profil ------------------------------------

let migration: Promise<void> | null = null;

/**
 * Regroupe les anciennes listes par profil. Elles restent privées (réservées au
 * profil qui les avait ajoutées) : le partage ne s'active jamais sans action.
 */
function ensureMigrated(): Promise<void> {
  migration ??= (async () => {
    if ((await AsyncStorage.getItem(storageKeys.allPlaylists)) !== null) return;
    const all: Playlist[] = [];
    for (const profileId of await listProfileIds()) {
      const own = await readJson<Playlist[]>(storageKeys.legacyPlaylists(profileId), []);
      for (const playlist of own) {
        if (!all.some((p) => p.id === playlist.id)) {
          all.push({ ...playlist, ownerProfileId: profileId, sharedWith: [profileId] });
        }
      }
    }
    await writeJson(storageKeys.allPlaylists, all);
  })();
  migration.catch(() => {
    migration = null;
  });
  return migration;
}

async function readAll(): Promise<Playlist[]> {
  await ensureMigrated();
  return readJson<Playlist[]>(storageKeys.allPlaylists, []);
}

async function updateAll(updater: (list: Playlist[]) => Playlist[]): Promise<Playlist[]> {
  await ensureMigrated();
  return updateJson<Playlist[]>(storageKeys.allPlaylists, [], updater);
}

// --- Visibilité -------------------------------------------------------------------

export function isVisibleTo(playlist: Playlist, profileId: string): boolean {
  if (playlist.ownerProfileId === profileId || playlist.sharedWith === 'all') return true;
  if (Array.isArray(playlist.sharedWith)) return playlist.sharedWith.includes(profileId);
  return !playlist.ownerProfileId; // donnée sans propriétaire : visible
}

export function canManageSharing(playlist: Playlist, profileId: string): boolean {
  return !playlist.ownerProfileId || playlist.ownerProfileId === profileId;
}

/** Libellé court : « Tous les profils », « Privée », « 3 profils »… */
export function describeSharing(playlist: Playlist): string {
  const s = playlist.sharedWith;
  if (s === 'all') return 'Partagée avec tous les profils';
  if (!s || s.length <= 1) return 'Privée';
  return `Partagée avec ${s.length} profils`;
}

// --- Lecture ------------------------------------------------------------------------

/** Playlists visibles par le profil (accueil, recherche, Direct, Films, Séries…). */
export async function listPlaylists(profileId: string): Promise<Playlist[]> {
  return (await readAll()).filter((p) => isVisibleTo(p, profileId));
}

/** Toutes les playlists de l'appareil (gestion des profils). */
export function listAllPlaylists(): Promise<Playlist[]> {
  return readAll();
}

/** `null` si la playlist n'existe pas ou n'est pas accessible à ce profil. */
export async function getPlaylist(profileId: string, playlistId: string): Promise<Playlist | null> {
  const playlist = (await readAll()).find((p) => p.id === playlistId);
  return playlist && isVisibleTo(playlist, profileId) ? playlist : null;
}

// --- Écriture -----------------------------------------------------------------------

const normalizeSharing = (sharing: PlaylistSharing, ownerId: string): PlaylistSharing =>
  sharing === 'all' ? 'all' : [ownerId, ...sharing.filter((id) => id !== ownerId)];

export async function addPlaylist(
  profileId: string,
  playlist: Playlist,
  secret: PlaylistSecret,
  sharing: PlaylistSharing = 'all',
): Promise<void> {
  // Le secret d'abord : une playlist sans identifiants serait inutilisable.
  await playlistSecretStore.set(playlist.id, secret);
  await updateAll((list) => [
    ...list,
    { ...playlist, ownerProfileId: profileId, sharedWith: normalizeSharing(sharing, profileId) },
  ]);
}

export async function updatePlaylist(playlistId: string, patch: Partial<Playlist>): Promise<void> {
  await updateAll((list) =>
    list.map((p) => (p.id === playlistId ? ({ ...p, ...patch, id: p.id } as Playlist) : p)),
  );
}

export async function setPlaylistSharing(playlistId: string, sharing: PlaylistSharing): Promise<void> {
  await updateAll((list) =>
    list.map((p) =>
      p.id === playlistId
        ? { ...p, sharedWith: p.ownerProfileId ? normalizeSharing(sharing, p.ownerProfileId) : sharing }
        : p,
    ),
  );
}

/** Donne / retire l'accès d'un profil (gestion des profils). Le créateur garde toujours l'accès. */
export async function setProfileAccess(playlistId: string, profileId: string, allowed: boolean): Promise<void> {
  const profileIds = await listProfileIds();
  await updateAll((list) =>
    list.map((p) => {
      if (p.id !== playlistId || p.ownerProfileId === profileId) return p;
      const current = p.sharedWith === 'all' ? profileIds : (p.sharedWith ?? (p.ownerProfileId ? [p.ownerProfileId] : []));
      const next = allowed
        ? [...new Set([...current, profileId])]
        : current.filter((id) => id !== profileId);
      return { ...p, sharedWith: p.ownerProfileId ? normalizeSharing(next, p.ownerProfileId) : next };
    }),
  );
}

/** Supprime la playlist pour tous les profils (secret, verrous, favoris, historique). */
export async function deletePlaylist(playlistId: string): Promise<void> {
  await updateAll((list) => list.filter((p) => p.id !== playlistId));
  const profileIds = await listProfileIds();
  await removeKeys(profileIds.map((id) => storageKeys.categoryLocks(id, playlistId)));
  await Promise.all(profileIds.map((id) => purgePlaylistFromLibrary(id, playlistId)));
  await playlistSecretStore.remove(playlistId);
}

/**
 * Suppression d'un profil : ses playlists privées disparaissent, celles qu'il
 * partageait sont confiées à un autre profil autorisé.
 */
export async function removeProfileFromPlaylists(profileId: string): Promise<void> {
  const profileIds = (await listProfileIds()).filter((id) => id !== profileId);
  const orphans: Playlist[] = [];
  await updateAll((list) =>
    list.flatMap((p) => {
      const allowed = p.sharedWith === 'all' ? profileIds : (p.sharedWith ?? []).filter((id) => id !== profileId);
      if (p.ownerProfileId !== profileId) {
        return [Array.isArray(p.sharedWith) ? { ...p, sharedWith: allowed } : p];
      }
      const heir = allowed[0];
      if (!heir) {
        orphans.push(p);
        return [];
      }
      return [{ ...p, ownerProfileId: heir, sharedWith: p.sharedWith === 'all' ? 'all' : allowed }];
    }),
  );
  await Promise.all(orphans.map((p) => playlistSecretStore.remove(p.id)));
  await removeKeys([
    storageKeys.legacyPlaylists(profileId),
    ...orphans.flatMap((p) => profileIds.map((id) => storageKeys.categoryLocks(id, p.id))),
  ]);
}
