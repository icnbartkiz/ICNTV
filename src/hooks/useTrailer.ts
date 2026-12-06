import { useEffect, useState } from 'react';

import { getTmdbTrailer, hasTmdbKey, trailerLanguageTag } from '@/services/metadata/tmdb';
import { useDeviceSettings } from '@/storage/deviceSettings';

export interface TrailerSource {
  kind: 'vod' | 'series';
  tmdbId?: number;
  /** Bande-annonce déjà connue (playlist ou fiche) : utilisée en attendant / en repli. */
  trailerYoutubeId?: string;
}

export interface ResolvedTrailer {
  youtubeId?: string;
  /** « FR », « VO », « EN »… (absent si la langue est inconnue). */
  tag?: string;
  /** Libellé du bouton : « 🎬 Bande-annonce (FR) ». */
  label: string;
}

/**
 * Bande-annonce dans la langue choisie dans Paramètres (français par défaut),
 * avec repli automatique sur l'anglais puis sur la vidéo fournie par la playlist.
 */
export function useTrailer(source: TrailerSource | null | undefined): ResolvedTrailer {
  const { trailerLanguage } = useDeviceSettings();
  const [resolved, setResolved] = useState<{ key: string; youtubeId?: string; tag?: string } | null>(null);

  const kind = source?.kind;
  const tmdbId = source?.tmdbId;
  const fallback = source?.trailerYoutubeId;
  const requestKey = `${kind}:${tmdbId}:${trailerLanguage}`;

  useEffect(() => {
    if (!kind || !tmdbId) return;
    let active = true;
    void (async () => {
      if (!(await hasTmdbKey())) return;
      const pick = await getTmdbTrailer(kind === 'vod' ? 'movie' : 'tv', tmdbId, trailerLanguage).catch(() => null);
      if (!active) return;
      setResolved(
        pick
          ? { key: requestKey, youtubeId: pick.youtubeId, tag: trailerLanguageTag(pick) }
          : { key: requestKey },
      );
    })();
    return () => {
      active = false;
    };
  }, [kind, tmdbId, trailerLanguage, requestKey]);

  const current = resolved?.key === requestKey ? resolved : null;
  const youtubeId = current?.youtubeId ?? fallback;
  const tag = current?.youtubeId ? current.tag : undefined;
  return { youtubeId, tag, label: tag ? `🎬 Bande-annonce (${tag})` : '🎬 Bande-annonce' };
}
