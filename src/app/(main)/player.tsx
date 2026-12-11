import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useEventListener } from 'expo';

import { Button } from '@/components/Button';
import { CastDeviceModal } from '@/components/cast/CastDeviceModal';
import { ErrorView, LoadingView } from '@/components/StateViews';
import { VideoPlayer, type LiveChannelNav } from '@/components/VideoPlayer';
import { useActiveProfile } from '@/context/ProfileContext';
import { useNowNext } from '@/hooks/useEpg';
import { useMediaGate } from '@/hooks/useMediaGate';
import { useNow } from '@/hooks/useNow';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { useStreamPlayer } from '@/hooks/useStreamPlayer';
import { getCategoryItems, resolveStreamUrl } from '@/services/catalog';
import type { CastTarget } from '@/services/cast/castService';
import { findCurrent } from '@/services/epg/epgService';
import { applyLiveFormat, canUseExternalPlayer, openInExternalPlayer } from '@/services/playback';
import { useDeviceSettings } from '@/storage/deviceSettings';
import { addToHistory } from '@/storage/libraryRepository';
import { findItem } from '@/store/catalogStore';
import {
  getProgress,
  progressKey,
  resumePosition,
  saveProgress,
  type ProgressMeta,
} from '@/storage/progressRepository';
import { colors } from '@/theme';
import type { CatalogItem } from '@/types/models';
import type { PlayerParams } from '@/utils/navigation';
import { goBack } from '@/utils/navigation';
import { runAfterTransition } from '@/utils/afterTransition';

type Params = { [K in keyof PlayerParams]: string };

/** Sauvegarde locale + envoi au cloud pendant la lecture. */
const SAVE_EVERY_S = 15;

const toInt = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

/**
 * Lecteur plein écran : chaînes (avec zapping dans la catégorie), films et
 * épisodes (avec reprise à la position sauvegardée dans le profil).
 * Le contrôle parental est revérifié ici : la route peut être ouverte par lien.
 */
export default function PlayerScreen() {
  const params = useLocalSearchParams<Params>();
  const kind = params.kind as PlayerParams['kind'];
  const profile = useActiveProfile();
  const { askPin, pinPrompt } = usePinPrompt();
  const now = useNow();
  const gate = useMediaGate(
    params.playlistId,
    kind === 'episode' ? 'series' : kind,
    params.categoryId ?? '',
    params.categoryName,
    askPin,
  );
  const { playlist, category } = gate;

  // Liste pour le zapping (live) ou élément unique (film / épisode).
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [currentId, setCurrentId] = useState(params.itemId);
  const [startAt, setStartAt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const isLive = kind === 'live';
  const key = isLive ? null : progressKey(params.playlistId, kind as 'vod' | 'episode', params.itemId);
  // Métadonnées pour « Reprendre la lecture » sur l'accueil.
  const progressMeta: ProgressMeta = {
    title: params.title ?? '',
    logo: params.logo,
    categoryId: params.categoryId ?? '',
    categoryName: params.categoryName,
    extension: params.extension,
    seriesId: params.seriesId,
    seriesTitle: params.seriesTitle,
    season: toInt(params.season),
    episode: toInt(params.episode),
    tmdbId: toInt(params.tmdbId),
  };
  const metaRef = useRef(progressMeta);

  useEffect(() => {
    if (!playlist || !category) return;
    let active = true;
    (async () => {
      if (isLive) {
        const list = await getCategoryItems(playlist, category);
        if (active) setItems(list);
        return;
      }
      const [url, saved] = await Promise.all([
        resolveStreamUrl(playlist, kind, params.itemId, params.extension),
        getProgress(profile.id, key!),
      ]);
      if (!active) return;
      // Position imposée (cast depuis un autre appareil), sinon reprise sauvegardée.
      const forced = toInt(params.position);
      setStartAt(forced !== undefined ? forced : params.restart ? 0 : resumePosition(saved));
      setItems([
        {
          id: params.itemId,
          name: params.title ?? '',
          kind: kind === 'episode' ? 'series' : 'vod',
          categoryId: params.categoryId ?? '',
          logo: params.logo,
          extension: params.extension,
          streamUrl: url,
        },
      ]);
    })().catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Erreur'));
    return () => {
      active = false;
    };
    // Paramètres de route fixes pour la durée de l'écran.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlist, category]);

  const settings = useDeviceSettings();
  // « Lire dans ICNTV » depuis l'écran du lecteur externe : prioritaire sur le réglage.
  const [forceInternal, setForceInternal] = useState(false);
  const external = settings.player === 'external' && canUseExternalPlayer && !forceInternal;
  const [externalError, setExternalError] = useState<string | null>(null);

  // Index `itemsById` de la catégorie : chaîne en cours en O(1), même avec des milliers de chaînes.
  const current = findItem(items, currentId);
  const streamUrl =
    current?.streamUrl && isLive ? applyLiveFormat(current.streamUrl, settings.liveFormat) : current?.streamUrl;
  const { player, reload, notice, audioUnsupported } = useStreamPlayer(external ? undefined : streamUrl, current?.name, startAt, {
    adaptive: true,
  });
  const [castOpen, setCastOpen] = useState(false);

  // Un autre lecteur ouvert par-dessus (lecture castée depuis un téléphone) : celui-ci se met en pause.
  useFocusEffect(useCallback(() => () => player.pause(), [player]));

  /** Ce qui est envoyé au cast : l'élément en cours (chaîne zappée comprise) et la position actuelle. */
  const castTarget = (): CastTarget => {
    if (!current || !streamUrl) throw new Error('Aucun flux en cours de lecture.');
    const routeParams = Object.fromEntries(
      Object.entries(params).filter(([k, v]) => typeof v === 'string' && v !== '' && k !== 'position' && k !== 'restart'),
    ) as unknown as PlayerParams;
    return {
      url: streamUrl,
      title: current.name,
      params: { ...routeParams, kind, itemId: current.id, title: current.name },
      positionSeconds: isLive ? 0 : player.currentTime,
      posterUrl: params.logo,
      durationSeconds: isLive ? undefined : player.duration > 0 ? player.duration : (toInt(params.durationMin) ?? 0) * 60 || undefined,
    };
  };

  const launchExternal = async () => {
    if (!streamUrl || !current) return;
    player.pause();
    setExternalError(null);
    try {
      await openInExternalPlayer(streamUrl, current.name);
    } catch (e) {
      setExternalError(e instanceof Error ? e.message : 'Ouverture impossible.');
    }
  };

  // Lecteur externe par défaut : ouverture automatique, une fois par élément.
  const launchedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!external || !streamUrl || launchedFor.current === streamUrl) return;
    launchedFor.current = streamUrl;
    void launchExternal();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lancement unique par URL
  }, [external, streamUrl]);
  const epg = useNowNext(isLive ? playlist : null, current);

  // Historique (local + synchro Supabase) : la chaîne ou le film lu ; pour un épisode, la série
  // parente. Différé après l'ouverture du lecteur, et annulé si l'on zappe aussitôt.
  useEffect(() => {
    if (!current) return;
    return runAfterTransition(() => {
      if (kind === 'episode' && params.seriesId) {
        void addToHistory(
          profile.id,
          params.playlistId,
          {
            id: params.seriesId,
            name: params.seriesTitle ?? current.name,
            kind: 'series',
            categoryId: params.categoryId ?? '',
            logo: params.logo,
          },
          category?.name,
        );
      } else {
        void addToHistory(profile.id, params.playlistId, current, category?.name);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  // Sauvegarde de la position (toutes les 15 s, à la pause, en fin de lecture et en
  // quittant). Chaque sauvegarde part aussi vers le cloud (Code Foyer) en arrière-plan.
  const lastSaved = useRef(0);
  const lastPosition = useRef({ position: 0, duration: 0 });
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    if (!key) return;
    lastPosition.current = { position: currentTime, duration: player.duration };
    if (Math.abs(currentTime - lastSaved.current) >= SAVE_EVERY_S && player.duration > 0) {
      lastSaved.current = currentTime;
      void saveProgress(profile.id, key, currentTime, player.duration, metaRef.current);
    }
  });
  // Pause : position envoyée immédiatement (reprise exacte sur un autre appareil).
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (isPlaying || !key || player.duration <= 0) return;
    const position = player.currentTime;
    if (position <= 0) return;
    lastSaved.current = position;
    void saveProgress(profile.id, key, position, player.duration, metaRef.current);
  });
  useEventListener(player, 'playToEnd', () => {
    if (key && player.duration > 0) {
      void saveProgress(profile.id, key, player.duration, player.duration, metaRef.current);
    }
  });
  useEffect(() => {
    const profileId = profile.id;
    const ref = lastPosition;
    const meta = metaRef.current;
    return () => {
      const { position, duration } = ref.current;
      if (key && duration > 0 && position > 0) void saveProgress(profileId, key, position, duration, meta);
    };
  }, [key, profile.id]);

  // Direct : zapping (flèches, boutons, glissement) et mini-liste des chaînes de la catégorie.
  const channelNav = useMemo<LiveChannelNav | undefined>(
    () =>
      isLive && items && currentId
        ? { channels: items, currentId, categoryName: category?.name, onSelect: (item) => setCurrentId(item.id) }
        : undefined,
    [isLive, items, currentId, category?.name],
  );
  const episodeLabel =
    kind === 'episode' && params.season && params.episode
      ? `S${params.season.padStart(2, '0')}E${params.episode.padStart(2, '0')}`
      : undefined;
  const subtitle = [params.seriesTitle, episodeLabel].filter(Boolean).join(' · ') || undefined;

  const failure = error ?? gate.error;

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false, animation: 'fade' }} />
      {failure ? (
        <ErrorView message={failure} onRetry={() => goBack()} />
      ) : !current ? (
        <LoadingView label="Préparation de la lecture…" />
      ) : external ? (
        <View style={styles.external}>
          <Text style={styles.externalTitle} numberOfLines={2}>
            {current.name}
          </Text>
          <Text style={styles.externalText}>
            {externalError ?? 'Lecture dans le lecteur externe (VLC, MX Player…).'}
          </Text>
          <View style={styles.externalActions}>
            <Button label="↗ Ouvrir dans le lecteur externe" onPress={() => void launchExternal()} hasTVPreferredFocus />
            <Button label="▶ Lire dans ICNTV" variant="secondary" onPress={() => setForceInternal(true)} />
            <Button label="Retour" variant="ghost" onPress={() => goBack()} />
          </View>
        </View>
      ) : (
        <VideoPlayer
          player={player}
          title={current.name}
          subtitle={isLive ? category?.name : subtitle}
          programme={isLive ? findCurrent(epg.programmes, now) : undefined}
          isLive={isLive}
          fullscreen
          onExitFullscreen={() => goBack()}
          channelNav={channelNav}
          onRetry={reload}
          onOpenExternal={canUseExternalPlayer ? () => void launchExternal() : undefined}
          audioUnsupported={audioUnsupported}
          onChangeSource={() => goBack()}
          onCast={() => setCastOpen(true)}
          notice={notice}
          knownDuration={isLive ? 0 : (toInt(params.durationMin) ?? 0) * 60}
          style={styles.hiddenPreview}
        />
      )}
      <CastDeviceModal
        visible={castOpen}
        onClose={() => setCastOpen(false)}
        getTarget={castTarget}
        onCastStarted={() => player.pause()}
      />
      {pinPrompt}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
  },
  hiddenPreview: {
    opacity: 0,
  },
  external: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    padding: 32,
    backgroundColor: colors.background,
  },
  externalTitle: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
  },
  externalText: {
    color: colors.textMuted,
    fontSize: 15,
    textAlign: 'center',
  },
  externalActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 12,
  },
});
