import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';

import { Button } from '@/components/Button';
import { CastButton } from '@/components/cast/CastDeviceModal';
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
import { getMovieDetails, type MediaDetails, type PersonRef } from '@/services/metadata/mediaDetails';
import { listFavorites, toggleFavorite } from '@/storage/libraryRepository';
import { getProgress, progressKey, resumePosition, type PlaybackProgress } from '@/storage/progressRepository';
import { colors } from '@/theme';
import type { CatalogItem, ContentKind } from '@/types/models';
import { goBack, openPlayer, type PlayerParams } from '@/utils/navigation';

type Params = {
  playlistId: string;
  itemId: string;
  kind: ContentKind;
  categoryId: string;
  categoryName?: string;
  name: string;
  logo?: string;
  extension?: string;
};

export default function MovieDetailScreen() {
  const p = useLocalSearchParams<Params>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const gate = useMediaGate(p.playlistId, p.kind ?? 'vod', p.categoryId ?? '', p.categoryName, askPin);

  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [favorite, setFavorite] = useState(false);
  const [progress, setProgress] = useState<PlaybackProgress | null>(null);
  const [trailer, setTrailer] = useState<string | null>(null);
  const trailerInfo = useTrailer(details);

  const item: CatalogItem = {
    id: p.itemId,
    name: p.name,
    kind: p.kind ?? 'vod',
    categoryId: p.categoryId ?? '',
    logo: p.logo || undefined,
    extension: details?.extension || p.extension || undefined,
  };

  useEffect(() => {
    if (!gate.playlist) return;
    let active = true;
    getMovieDetails(gate.playlist, {
      id: p.itemId,
      name: p.name,
      kind: p.kind ?? 'vod',
      categoryId: p.categoryId ?? '',
      logo: p.logo || undefined,
      extension: p.extension || undefined,
    })
      .then((d) => active && setDetails(d))
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Fiche indisponible'));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate.playlist]);

  // Favori + position de reprise, relus au retour du lecteur.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void Promise.all([
        listFavorites(profile.id),
        getProgress(profile.id, progressKey(p.playlistId, 'vod', p.itemId)),
      ]).then(([favs, prog]) => {
        if (!active) return;
        setFavorite(favs.some((f) => f.playlistId === p.playlistId && f.itemId === p.itemId && f.kind === (p.kind ?? 'vod')));
        setProgress(prog);
      });
      return () => {
        active = false;
      };
    }, [profile.id, p.playlistId, p.itemId, p.kind]),
  );

  const playerParams = (restart: boolean): PlayerParams => ({
      playlistId: p.playlistId,
      kind: 'vod',
      itemId: p.itemId,
      categoryId: p.categoryId ?? '',
      categoryName: gate.category?.name ?? p.categoryName ?? '',
      title: details?.title ?? p.name,
      extension: item.extension,
      tmdbId: details?.tmdbId ? String(details.tmdbId) : undefined,
      logo: details?.poster ?? p.logo,
      restart: restart ? '1' : undefined,
      durationMin: details?.durationMin ? String(details.durationMin) : undefined,
    });
  const play = (restart: boolean) => openPlayer(playerParams(restart));

  /** Cast : flux du film et position de reprise. */
  const castTarget = async (): Promise<CastTarget> => {
    if (!gate.playlist) throw new Error('Playlist indisponible.');
    return {
      url: await resolveStreamUrl(gate.playlist, 'vod', p.itemId, item.extension),
      title: details?.title ?? p.name,
      params: playerParams(false),
      positionSeconds: resumePosition(progress),
      posterUrl: details?.poster ?? (p.logo || undefined),
      durationSeconds: details?.durationMin ? details.durationMin * 60 : undefined,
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

  const resumeAt = resumePosition(progress);
  const failure = error ?? gate.error;

  if (failure) return <ErrorView message={failure} onRetry={() => goBack()} />;
  if (!details) {
    return (
      <View style={styles.root}>
        <Stack.Screen options={{ title: p.name }} />
        <LoadingView label="Chargement de la fiche…" />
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
              <Button
                label={resumeAt > 0 ? `▶ Reprendre (${Math.floor(resumeAt / 60)} min)` : '▶ Regarder le film'}
                onPress={() => play(false)}
                hasTVPreferredFocus
              />
              {resumeAt > 0 ? (
                <Button label="↺ Depuis le début" variant="secondary" onPress={() => play(true)} />
              ) : null}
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
              <CastButton getTarget={castTarget} />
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
  },
  sectionTV: {
    paddingHorizontal: 64,
  },
});
