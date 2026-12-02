import { storageKeys } from './keys';
import { readJson, removeKeys, updateJson } from './jsonStore';
import { playlistSecretStore } from './secureStore';
import type { Playlist, PlaylistSecret } from '@/types/models';

export function listPlaylists(profileId: string): Promise<Playlist[]> {
  return readJson<Playlist[]>(storageKeys.playlists(profileId), []);
}

export async function getPlaylist(profileId: string, playlistId: string): Promise<Playlist | null> {
  const playlists = await listPlaylists(profileId);
  return playlists.find((p) => p.id === playlistId) ?? null;
}

export async function addPlaylist(
  profileId: string,
  playlist: Playlist,
  secret: PlaylistSecret,
): Promise<void> {
  // Le secret d'abord : une playlist sans identifiants serait inutilisable.
  await playlistSecretStore.set(playlist.id, secret);
  await updateJson<Playlist[]>(storageKeys.playlists(profileId), [], (list) => [...list, playlist]);
}

export async function updatePlaylist(
  profileId: string,
  playlistId: string,
  patch: Partial<Playlist>,
): Promise<void> {
  await updateJson<Playlist[]>(storageKeys.playlists(profileId), [], (list) =>
    list.map((p) => (p.id === playlistId ? ({ ...p, ...patch } as Playlist) : p)),
  );
}

export async function deletePlaylist(profileId: string, playlistId: string): Promise<void> {
  await updateJson<Playlist[]>(storageKeys.playlists(profileId), [], (list) =>
    list.filter((p) => p.id !== playlistId),
  );
  await removeKeys([storageKeys.categoryLocks(profileId, playlistId)]);
  await playlistSecretStore.remove(playlistId);
}
