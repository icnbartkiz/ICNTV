import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';

import { Button } from '@/components/Button';
import { CastButton } from '@/components/cast/CastDeviceModal';
import { Focusable } from '@/components/Focusable';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { CastRow } from '@/components/media/CastRow';
import { MediaHero } from '@/components/media/MediaHero';
import { ShareMediaButton } from '@/components/media/ShareMediaModal';
import { TrailerModal } from '@/components/media/TrailerModal';
import { ErrorView, LoadingView } from '@/components/StateViews';
import { useActiveProfile } from '@/context/ProfileContext';
import { useTrailer } from '@/hooks/useTrailer';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useMediaGate } from '@/hooks/useMediaGate';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import type { CastTarget } from '@/services/cast/castService';
import { resolveStreamUrl } from '@/services/catalog';
import {
  enrichSeason,
  getSeriesDetails,
  type PersonRef,
  type SeriesDetails,
  type SeriesEpisode,
  type SeriesSeason,
} from '@/services/metadata/mediaDetails';
import { listFavorites, toggleFavorite } from '@/storage/libraryRepository';
import {
  getProgressMap,
  progressKey,
  progressRatio,
  resumePosition,
  type PlaybackProgress,
  type ProgressMap,
} from '@/storage/progressRepository';
import { colors } from '@/theme';
import type { CatalogItem } from '@/types/models';
import { formatDuration } from '@/utils/mediaTitle';
import { goBack, openPlayer, type PlayerParams } from '@/utils/navigation';
import { runAfterTransition } from '@/utils/afterTransition';

type Params = {
  playlistId: string;
  itemId: string;
  categoryId: string;
  categoryName?: string;
  name: string;
  logo?: string;
};

export default function SeriesDetailScreen() {
  const p = useLocalSearchParams<Params>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const gate = useMediaGate(p.playlistId, 'series', p.categoryId ?? '', p.categoryName, askPin);

  const [details, setDetails] = useState<SeriesDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seasonNumber, setSeasonNumber] = useState<number | null>(null);
  const [enrichedSeasons, setEnrichedSeasons] = useState<Record<number, SeriesSeason>>({});
  const [progress, setProgress] = useState<ProgressMap>({});
  const [favorite, setFavorite] = useState(false);
  const [trailer, setTrailer] = useState<string | null>(null);
  const trailerInfo = useTrailer(details);

  const item: CatalogItem = useMemo(
    () => ({ id: p.itemId, name: p.name, kind: 'series', categoryId: p.categoryId ?? '', logo: p.logo || undefined }),
    [p.itemId, p.name, p.categoryId, p.logo],
  );

  useEffect(() => {
    if (!gate.playlist) return;
    let active = true;
    getSeriesDetails(gate.playlist, item)
      .then((d) => active && setDetails(d))
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Fiche indisponible'));
    return () => {
      active = false;
    };
  }, [gate.playlist, item]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void Promise.all([listFavorites(profile.id), getProgressMap(profile.id)]).then(([favs, prog]) => {
        if (!active) return;
        setFavorite(favs.some((f) => f.playlistId === p.playlistId && f.itemId === p.itemId && f.kind === 'series'));
        setProgress(prog);
      });
      return () => {
        active = false;
      };
    }, [profile.id, p.playlistId, p.itemId]),
  );

  const episodeProgress = useCallback(
    (e: SeriesEpisode): PlaybackProgress | undefined => progress[progressKey(p.playlistId, 'episode', e.id)],
    [progress, p.playlistId],
  );

  /** Épisode à reprendre : le dernier commencé, ou le suivant s'il est terminé. */
  const nextUp = useMemo(() => {
    const all = details?.seasons.flatMap((s) => s.episodes) ?? [];
    if (all.length === 0) return null;
    let lastIndex = -1;
    let lastAt = 0;
    all.forEach((e, i) => {
      const pr = episodeProgress(e);
      if (pr && pr.updatedAt > lastAt) {
        lastAt = pr.updatedAt;
        lastIndex = i;
      }
    });
    if (lastIndex === -1) return { episode: all[0], resume: false };
    const last = all[lastIndex];
    if (resumePosition(episodeProgress(last)) > 0) return { episode: last, resume: true };
    return { episode: all[Math.min(lastIndex + 1, all.length - 1)], resume: false };
  }, [details, episodeProgress]);

  const selectedSeason =
    details?.seasons.find((s) => s.number === (seasonNumber ?? nextUp?.episode.season)) ?? details?.seasons[0];
  const season = selectedSeason ? (enrichedSeasons[selectedSeason.number] ?? selectedSeason) : undefined;

  // Complète la saison affichée avec TMDB (résumés FR, vignettes) si besoin.
  const tmdbId = details?.tmdbId;
  useEffect(() => {
    if (!tmdbId || !selectedSeason || enrichedSeasons[selectedSeason.number]) return;
    let active = true;
    // Enrichissement secondaire : après l'animation d'ouverture de la fiche.
    const cancel = runAfterTransition(() => {
      void enrichSeason(tmdbId, selectedSeason).then(
        (s) => active && setEnrichedSeasons((prev) => ({ ...prev, [s.number]: s })),
      );
    });
    return () => {
      active = false;
      cancel();
    };
  }, [tmdbId, selectedSeason, enrichedSeasons]);

  const episodeParams = (e: SeriesEpisode): PlayerParams => ({
      playlistId: p.playlistId,
      kind: 'episode',
      itemId: e.id,
      categoryId: p.categoryId ?? '',
      categoryName: gate.category?.name ?? p.categoryName ?? '',
      title: `${details?.title ?? p.name} · S${e.season} E${e.number} · ${e.title}`,
      extension: e.extension,
      seriesId: p.itemId,
      seriesTitle: details?.title ?? p.name,
      season: String(e.season),
      episode: String(e.number),
      tmdbId: details?.tmdbId ? String(details.tmdbId) : undefined,
      logo: details?.poster ?? p.logo,
      durationMin: e.durationMin ? String(e.durationMin) : undefined,
    });
  const playEpisode = (e: SeriesEpisode) => openPlayer(episodeParams(e));

  /** Cast : épisode à reprendre (ou suivant) et sa position. */
  const castTarget = async (): Promise<CastTarget> => {
    if (!gate.playlist || !nextUp) throw new Error('Aucun épisode disponible.');
    const e = nextUp.episode;
    const params = episodeParams(e);
    return {
      url: await resolveStreamUrl(gate.playlist, 'episode', e.id, e.extension),
      title: params.title,
      params,
      positionSeconds: nextUp.resume ? resumePosition(episodeProgress(e)) : 0,
      posterUrl: details?.poster ?? (p.logo || undefined),
      durationSeconds: e.durationMin ? e.durationMin * 60 : undefined,
    };
  };

  const openPerson = (person: PersonRef) =>
    router.push({
      pathname: '/playlist/[playlistId]/actor',
      params: {
        playlistId: p.playlistId,
        name: person.name,
        tmdbId: person.tmdbId ? String(person.tmdbId) : '',
        photo: person.photo ?? '',
      },
    });

  const failure = error ?? gate.error;
  if (failure) return <ErrorView message={failure} onRetry={() => goBack()} />;
  if (!details) {
    return (
      <View style={styles.root}>
        <Stack.Screen options={{ title: p.name }} />
        <LoadingView label="Chargement de la série…" />
        {pinPrompt}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ title: details.title, headerTransparent: true, headerTitle: '' }} />
      <ScrollView contentContainerStyle={styles.scroll}>
        <MediaHero
          details={details}
          actions={
            <>
              {nextUp ? (
                <Button
                  label={`▶ ${nextUp.resume ? 'Reprendre' : 'Regarder'} S${nextUp.episode.season} E${nextUp.episode.number}`}
                  onPress={() => playEpisode(nextUp.episode)}
                  hasTVPreferredFocus
                />
              ) : null}
              {nextUp ? <CastButton getTarget={castTarget} /> : null}
              {trailerInfo.youtubeId ? (
                <Button
                  label={trailerInfo.label}
                  variant="secondary"
                  onPress={() => setTrailer(trailerInfo.youtubeId ?? null)}
                />
              ) : null}
              <ShareMediaButton
                media={details}
                origin={{ playlistId: p.playlistId, itemId: p.itemId, categoryId: p.categoryId }}
              />
              <Button
                label={favorite ? '★ Retirer des favoris' : '☆ Favoris'}
                variant="secondary"
                onPress={() =>
                  void toggleFavorite(profile.id, p.playlistId, item, gate.category?.name).then(setFavorite)
                }
              />
            </>
          }
        />

        <View style={[styles.section, isTV && styles.sectionTV]}>
          <CastRow people={[...details.directors, ...details.cast]} onPress={openPerson} />

          <Text style={styles.heading}>Saisons & épisodes</Text>
          {details.seasons.length === 0 ? (
            <Text style={styles.muted}>Aucun épisode disponible pour cette série.</Text>
          ) : (
            <>
              <SegmentedTabs<string>
                value={String(season?.number ?? '')}
                onChange={(v) => setSeasonNumber(Number(v))}
                options={details.seasons.map((s) => ({
                  value: String(s.number),
                  label: `${s.name} (${s.episodes.length})`,
                }))}
              />
              <View style={styles.episodes}>
                {season?.episodes.map((e) => (
                  <EpisodeRow
                    key={e.id}
                    episode={e}
                    progress={episodeProgress(e)}
                    fallbackImage={details.backdrop ?? details.poster}
                    onPress={playEpisode}
                    wide={isTV}
                  />
                ))}
              </View>
            </>
          )}
        </View>
      </ScrollView>
      <TrailerModal
        youtubeId={trailer}
        title={trailerInfo.tag ? `${details.title} · ${trailerInfo.tag}` : details.title}
        onClose={() => setTrailer(null)}
      />
      {pinPrompt}
    </View>
  );
}

const EpisodeRow = memo(function EpisodeRow({
  episode,
  progress,
  fallbackImage,
  onPress,
  wide,
}: {
  episode: SeriesEpisode;
  progress?: PlaybackProgress;
  fallbackImage?: string;
  onPress: (e: SeriesEpisode) => void;
  wide: boolean;
}) {
  const ratio = progressRatio(progress);
  const watched = !!progress?.finished;
  const resumeAt = resumePosition(progress);
  const image = episode.thumbnail ?? fallbackImage;

  return (
    <Focusable
      onPress={() => onPress(episode)}
      focusScale={1.02}
      accessibilityLabel={`Épisode ${episode.number}, ${episode.title}${watched ? ', vu' : ''}`}
      style={styles.episode}
    >
      <View style={[styles.thumb, wide && styles.thumbWide]}>
        {image ? <Image source={image} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} /> : null}
        {watched ? (
          <View style={styles.watched}>
            <Text style={styles.watchedText}>✓ Vu</Text>
          </View>
        ) : null}
        {ratio > 0 && !watched ? (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${ratio * 100}%` }]} />
          </View>
        ) : null}
      </View>
      <View style={styles.episodeInfo}>
        <Text style={styles.episodeTitle} numberOfLines={1}>
          {episode.number}. {episode.title}
        </Text>
        <Text style={styles.muted}>
          {[formatDuration(episode.durationMin), resumeAt > 0 ? `Reprise à ${Math.floor(resumeAt / 60)} min` : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        {episode.overview ? (
          <Text style={styles.overview} numberOfLines={wide ? 3 : 2}>
            {episode.overview}
          </Text>
        ) : null}
      </View>
    </Focusable>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scroll: {
    paddingBottom: 48,
    paddingTop: 56,
  },
  section: {
    paddingHorizontal: 16,
    marginTop: 12,
    gap: 14,
  },
  sectionTV: {
    paddingHorizontal: 64,
  },
  heading: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 8,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  episodes: {
    gap: 10,
  },
  episode: {
    flexDirection: 'row',
    gap: 14,
    padding: 8,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  thumb: {
    width: 150,
    aspectRatio: 16 / 9,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
  },
  thumbWide: {
    width: 240,
  },
  watched: {
    position: 'absolute',
    top: 6,
    left: 6,
    backgroundColor: 'rgba(16,185,129,0.95)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  watchedText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '800',
  },
  track: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  fill: {
    height: '100%',
    backgroundColor: colors.danger,
  },
  episodeInfo: {
    flex: 1,
    gap: 4,
  },
  episodeTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  overview: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
});
