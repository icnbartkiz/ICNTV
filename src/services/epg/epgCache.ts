/**
 * Cache disque des guides XMLTV déjà filtrés (fenêtre temporelle + chaînes utiles),
 * dans le dossier cache de l'app. Évite de retélécharger 50-300 Mo à chaque ouverture.
 */
import { File, Paths } from 'expo-file-system';

import type { XmltvGuide } from './xmltvParser';
import type { EpgProgramme } from '@/types/models';

export const EPG_CACHE_TTL_MS = 12 * 3_600_000;
const FORMAT_VERSION = 1;

interface CachedGuide {
  v: number;
  /** Empreinte de l'URL source (l'URL elle-même peut contenir des identifiants). */
  sourceHash: string;
  fetchedAt: number;
  /** Programmes compactés : [début, fin, titre, description?] */
  programmes: Record<string, [number, number, string, string?][]>;
  names: Record<string, string>;
}

/** Empreinte non cryptographique (FNV-1a 32 bits), suffisante pour invalider le cache. */
export function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const cacheFile = (playlistId: string) => new File(Paths.cache, `epg-${playlistId}.json`);

export async function readCachedGuide(
  playlistId: string,
  sourceUrl: string,
): Promise<{ guide: XmltvGuide; fetchedAt: number } | null> {
  try {
    const file = cacheFile(playlistId);
    if (!file.exists) return null;
    const data = JSON.parse(await file.text()) as CachedGuide;
    if (data.v !== FORMAT_VERSION || data.sourceHash !== hashString(sourceUrl)) return null;
    if (Date.now() - data.fetchedAt > EPG_CACHE_TTL_MS) return null;

    const programmes = new Map<string, EpgProgramme[]>();
    for (const [channel, list] of Object.entries(data.programmes)) {
      programmes.set(
        channel,
        list.map(([start, end, title, description]) => ({ start, end, title, description })),
      );
    }
    return {
      guide: { programmes, channelIdsByName: new Map(Object.entries(data.names)) },
      fetchedAt: data.fetchedAt,
    };
  } catch (error) {
    console.warn('[epg] cache illisible, il sera reconstruit', error);
    return null;
  }
}

export async function writeCachedGuide(
  playlistId: string,
  sourceUrl: string,
  guide: XmltvGuide,
  fetchedAt: number,
): Promise<void> {
  const programmes: CachedGuide['programmes'] = {};
  for (const [channel, list] of guide.programmes) {
    programmes[channel] = list.map((p) =>
      p.description ? [p.start, p.end, p.title, p.description] : [p.start, p.end, p.title],
    );
  }
  const data: CachedGuide = {
    v: FORMAT_VERSION,
    sourceHash: hashString(sourceUrl),
    fetchedAt,
    programmes,
    names: Object.fromEntries(guide.channelIdsByName),
  };
  try {
    const file = cacheFile(playlistId);
    if (!file.exists) file.create({ intermediates: true });
    await file.write(JSON.stringify(data));
  } catch (error) {
    console.warn('[epg] écriture du cache impossible', error);
  }
}

export function deleteCachedGuide(playlistId: string) {
  try {
    const file = cacheFile(playlistId);
    if (file.exists) file.delete();
  } catch {
    // sans importance
  }
}
