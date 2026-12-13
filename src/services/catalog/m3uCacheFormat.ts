/**
 * Forme compacte d'une playlist M3U parsée pour le cache disque : une entrée =
 * un tableau (sans les noms de champs répétés), soit un fichier ~2× plus petit
 * et plus rapide à relire. Conversion par lots (UI fluide).
 */
import type { M3UEntry, M3UParseResult } from '@/services/m3uParser';
import type { ContentKind } from '@/types/models';
import { mapChunked } from '@/utils/chunked';

type CompactEntry = [id: string, name: string, url: string, group: string, kind: 0 | 1 | 2, duration: number, tvgId?: string, tvgName?: string, logo?: string];

export interface CompactM3U {
  groups: string[];
  epgUrl?: string;
  entries: CompactEntry[];
}

const KINDS: ContentKind[] = ['live', 'vod', 'series'];

export async function serializeM3U(result: M3UParseResult): Promise<CompactM3U> {
  return {
    groups: result.groups,
    epgUrl: result.epgUrl,
    entries: await mapChunked(result.entries, (e): CompactEntry => [
      e.id,
      e.name,
      e.url,
      e.group,
      KINDS.indexOf(e.kind) as 0 | 1 | 2,
      e.duration,
      e.tvgId,
      e.tvgName,
      e.logo,
    ]),
  };
}

export async function deserializeM3U(data: CompactM3U): Promise<M3UParseResult> {
  return {
    groups: data.groups,
    epgUrl: data.epgUrl,
    entries: await mapChunked(data.entries, ([id, name, url, group, kind, duration, tvgId, tvgName, logo]): M3UEntry => ({
      id,
      name,
      url,
      group,
      kind: KINDS[kind] ?? 'live',
      duration,
      ...(tvgId != null && { tvgId }),
      ...(tvgName != null && { tvgName }),
      ...(logo != null && { logo }),
    })),
  };
}
