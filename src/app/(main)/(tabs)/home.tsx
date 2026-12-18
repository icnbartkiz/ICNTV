import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  ScrollView,
  StyleSheet,
  Text,
  useTVEventHandler,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import { VpnBadge } from '@/components/VpnBadge';
import { HeroBanner } from '@/components/home/HeroBanner';
import { MediaRow, type RowCard } from '@/components/home/MediaRow';
import { TrendingPlaylistChips } from '@/components/home/TrendingPlaylistChips';
import { openQuickListMenu } from '@/components/media/QuickListMenu';
import { toggleFavoriteWithToast } from '@/components/media/UserListButtons';
import { HomeSkeletonLoader } from '@/components/ui/HomeSkeletonLoader';
import { showToast } from '@/components/ui/Toast';
import { SurpriseModal } from '@/components/home/SurpriseModal';
import { useActiveProfile, useProfileActions } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { ALL_PLAYLISTS, useHomeFeed } from '@/hooks/useHomeFeed';
import { useStableCallback } from '@/hooks/useStableCallback';
import { useVpnStatus } from '@/hooks/useVpnStatus';
import { setSearchMode } from '@/services/ai/aiSearchStore';
import { getDetails, type DiscoveryItem, type Suggestion } from '@/services/discovery';
import { formatRating, resolveRating } from '@/services/ratings';
import { removeFromFavorites, useFavoriteKeys, useWatchLaterKeys } from '@/store/userListsStore';
import { listPlaylists } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { Playlist } from '@/types/models';
import { openContinueDetail, openDetail, playNow, resume, zapTo } from '@/utils/discoveryNavigation';
import { formatDuration } from '@/utils/mediaTitle';

/** Reprise du carrousel du hero après 15 s sans interaction. */
const IDLE_RESUME_MS = 15_000;

type Section = {
  key: string;
  title: string;
  variant: 'poster' | 'landscape';
  cards: RowCard[];
  emptyLabel?: string;
  /** Affichée même vide (avec `emptyLabel`) : Tendances filtrées sur une playlist sans résultat. */
  keepEmpty?: boolean;
};

const TRENDING_ROWS = new Set(['trending-movies', 'trending-series']);
/** Changement de filtre Tendances : fondu sortant puis entrant (≈ 400 ms au total, natif). */
const TREND_FADE_OUT_MS = 150;
const TREND_FADE_IN_MS = 260;

/** Lignes dont les cartes se retirent : vidées, elles restent affichées (titre focusable) pendant la visite. */
const EMPTY_LABELS: Record<string, string> = {
  continue: 'Plus rien à reprendre.',
  live: 'Aucune chaîne favorite ni récente.',
};

/**
 * Accueil « À la une » (écran par défaut après le choix du profil) : barre
 * supérieure (recherche globale, Surprends-moi, VPN, profil), hero vedette et
 * lignes façon Netflix où films et séries ne sont jamais mélangés.
 * Aucun contenu d'une catégorie verrouillée n'y apparaît.
 */
export default function HomeScreen() {
  const profile = useActiveProfile();
  const { signOut } = useProfileActions();
  const { isTV, height } = useDeviceType();
  const insets = useSafeAreaInsets();
  const vpn = useVpnStatus();
  const feed = useHomeFeed(profile.id);
  /** Rail latéral TV ouvert : carrousel en pause, aucun vol de focus. */
  const { catalog, library, rows, removeContinue, removeRecent, hide, trendingFilter, setTrendingFilter } = feed;
  /** Lignes vidées par un retrait pendant cette visite (gardées pour y laisser le focus). */
  const [emptiedRows, setEmptiedRows] = useState<ReadonlySet<string>>(() => new Set());
  const onRowEmptied = useCallback((key: string) => setEmptiedRows((prev) => new Set(prev).add(key)), []);

  /** `null` : pas encore relues (ni écran d'accueil vide, ni « Ajoutez une playlist » prématuré). */
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);
  const [surpriseOpen, setSurpriseOpen] = useState(false);
  const [screenFocused, setScreenFocused] = useState(true);
  const [idle, setIdle] = useState(true);
  /** Le hero ne prend le focus qu'à la toute première arrivée sur l'accueil. */
  const [initialFocus, setInitialFocus] = useState(true);

  const scrollRef = useRef<ScrollViewInstance>(null);
  const rowY = useRef<Record<string, number>>({});
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleRef = useRef(true);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setScreenFocused(true);
      void listPlaylists(profile.id).then((p) => active && setPlaylists(p));
      return () => {
        active = false;
        setScreenFocused(false);
        setInitialFocus(false);
      };
    }, [profile.id]),
  );

  /** Navigation D-Pad ou toucher : le carrousel se met en pause. */
  const interact = useCallback(() => {
    setInitialFocus(false);
    if (idleRef.current) {
      idleRef.current = false;
      setIdle(false);
    }
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      idleRef.current = true;
      setIdle(true);
    }, IDLE_RESUME_MS);
  }, []);

  useEffect(
    () => () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
    },
    [],
  );

  useTVEventHandler((event) => {
    if (Number(event.eventKeyAction) === 1) return; // relâchement
    if (['up', 'down', 'left', 'right', 'select'].includes(event.eventType)) interact();
  });

  // --- Actions --------------------------------------------------------------------

  // ❤️ / 🔖 : store de listes (état instantané, synchronisé avec le foyer).
  const favoriteKeys = useFavoriteKeys();
  const watchLaterKeys = useWatchLaterKeys();
  const inList = useCallback((key: string) => favoriteKeys.has(key), [favoriteKeys]);

  const toggleList = useCallback((d: DiscoveryItem) => {
    toggleFavoriteWithToast({ playlistId: d.playlist.id, item: d.item, categoryName: d.categoryName });
  }, []);
  /** Appui long (doigt ou OK télécommande) : menu rapide ❤️ Favoris / 🔖 À regarder plus tard. */
  const quickMenu = useCallback(
    (d: DiscoveryItem) => openQuickListMenu({ playlistId: d.playlist.id, item: d.item, categoryName: d.categoryName }, d.title),
    [],
  );

  const play = useStableCallback((d: DiscoveryItem) => {
    if (d.kind === 'vod') {
      playNow(d, null, library.progress);
      return;
    }
    void getDetails(d)
      .catch(() => null)
      .then((details) => playNow(d, details, library.progress));
  });
  const toggleListAction = useStableCallback((d: DiscoveryItem) => toggleList(d));
  const openSurprise = useCallback(() => setSurpriseOpen(true), []);

  const launchSuggestion = (s: Suggestion) => {
    setSurpriseOpen(false);
    playNow(s.item, s.details, library.progress);
  };

  const openSearch = () => router.navigate('/search');
  const openAiSearch = () => {
    setSearchMode('ai');
    router.navigate({ pathname: '/search', params: { mode: 'ai' } });
  };

  // --- Auto-scroll vertical (TV) : la ligne focalisée remonte vers le centre ----------

  const scrollToRow = useCallback(
    (key: string) => {
      if (!isTV) return;
      const y = rowY.current[key];
      if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - height * 0.3), animated: true });
    },
    [isTV, height],
  );
  const scrollToTop = useCallback(() => {
    if (isTV) scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [isTV]);

  const rowWrapper = (key: string, content: ReactNode) => (
    <View
      key={key}
      onLayout={(e) => {
        rowY.current[key] = e.nativeEvent.layout.y;
      }}
    >
      {content}
    </View>
  );

  // --- Cartes ------------------------------------------------------------------------

  const mediaCard = useCallback(
    (d: DiscoveryItem): RowCard => {
      const rating = resolveRating(d.key, d.rating);
      return {
        key: d.key,
        title: d.title,
        subtitle: [d.kind === 'series' ? 'Série' : 'Film', d.year].filter(Boolean).join(' · '),
        image: d.poster,
        rating,
        badge: favoriteKeys.has(d.key) ? '❤️' : watchLaterKeys.has(d.key) ? '🔖' : d.hd ? 'HD' : undefined,
        meta: [formatRating(rating), d.year ? String(d.year) : null, d.genres[0]].filter(Boolean).join('  ·  '),
        loadMeta: async () => {
          const details = await getDetails(d);
          return [formatDuration(details.durationMin), !rating ? formatRating(details.rating) : null]
            .filter(Boolean)
            .join('  ·  ');
        },
        onPress: () => openDetail(d),
        onLongPress: () => quickMenu(d),
      };
    },
    [favoriteKeys, watchLaterKeys, quickMenu],
  );

  const sections = useMemo(() => {
    if (!rows) return [];
    const trendingMovies = rows.trendingMovies.length > 0;
    const trendingSeries = rows.trendingSeries.length > 0;
    const filtered = trendingFilter !== ALL_PLAYLISTS;
    const filteredName = filtered ? (feed.trendingChoices ?? []).find((p) => p.id === trendingFilter)?.name : undefined;
    const suffix = filteredName ? ` · ${filteredName}` : '';
    const list: Section[] = [
      {
        key: 'continue',
        title: '⏯ Reprendre la lecture',
        variant: 'landscape',
        cards: rows.continueItems.map((c) => ({
          key: c.key,
          title: c.title,
          subtitle: c.subtitle,
          image: c.logo,
          progress: c.ratio,
          meta: `${Math.round(c.ratio * 100)} % vu`,
          onPress: () => resume(c),
          removeLabel: '⏯ Retirer de Reprendre la lecture',
          onRemove: () => {
            removeContinue(c.key);
            showToast(`« ${c.title} » retiré de Reprendre la lecture`);
          },
          menuActions: [
            { label: '▶ Reprendre', onPress: () => resume(c) },
            { label: 'ℹ️ Ouvrir la fiche', onPress: () => openContinueDetail(c) },
          ],
        })),
      },
      // Juste sous « Reprendre la lecture » (masquée tant qu'elle est vide).
      { key: 'watch-later', title: '🔖 À regarder plus tard', variant: 'poster', cards: rows.watchLater.map(mediaCard) },
      {
        key: 'live',
        title: '📡 Chaînes favorites & récentes',
        variant: 'landscape',
        cards: rows.live.map((s) => ({
          key: s.key,
          title: s.item.name,
          subtitle: `${s.favorite ? '⭐ Favori' : '🕘 Récent'}${s.item.categoryName ? ` · ${s.item.categoryName}` : ''}`,
          image: s.item.logo,
          imageFit: 'contain' as const,
          meta: 'OK : plein écran avec zapping',
          onPress: () => zapTo(s),
          removeLabel: s.favorite ? '❤️ Retirer des favoris' : '🕘 Retirer des chaînes récentes',
          onRemove: () => {
            if (s.favorite) {
              // Masquée aussi : elle ne réapparaît pas en « Récent » à la même place.
              hide(s.key);
              removeFromFavorites(s.key);
              showToast(`💔 « ${s.item.name} » retirée des favoris`);
            } else {
              removeRecent(s.key);
              showToast(`« ${s.item.name} » retirée des chaînes récentes`);
            }
          },
          menuActions: [{ label: '▶ Regarder la chaîne', onPress: () => zapTo(s) }],
        })),
      },
      { key: 'mylist', title: '❤️ Mes favoris', variant: 'poster', cards: rows.myList.map(mediaCard) },
      {
        key: 'trending-movies',
        title: (trendingMovies ? '🔥 Tendances Films' : '⭐ Films les mieux notés') + suffix,
        variant: 'poster',
        cards: (trendingMovies ? rows.trendingMovies : rows.topMovies).map(mediaCard),
        keepEmpty: filtered,
        emptyLabel: filtered ? 'Aucun film en tendance dans cette playlist.' : undefined,
      },
      {
        key: 'trending-series',
        title: (trendingSeries ? '🔥 Tendances Séries' : '⭐ Séries les mieux notées') + suffix,
        variant: 'poster',
        cards: (trendingSeries ? rows.trendingSeries : rows.topSeries).map(mediaCard),
        keepEmpty: filtered,
        emptyLabel: filtered ? 'Aucune série en tendance dans cette playlist.' : undefined,
      },
      { key: 'latest-movies', title: '🆕 Derniers ajouts — Films', variant: 'poster', cards: rows.latestMovies.map(mediaCard) },
      { key: 'latest-series', title: '🆕 Derniers ajouts — Séries', variant: 'poster', cards: rows.latestSeries.map(mediaCard) },
    ];
    if (feed.seed && feed.similar.length > 0) {
      list.push({
        key: 'similar',
        title: `💡 Parce que vous avez aimé « ${feed.seed.title} »`,
        variant: 'poster',
        cards: feed.similar.map(mediaCard),
      });
    }
    return list
      .filter((s) => s.cards.length > 0 || s.keepEmpty || emptiedRows.has(s.key))
      .map((s) => (EMPTY_LABELS[s.key] ? { ...s, emptyLabel: EMPTY_LABELS[s.key] } : s));
  }, [
    rows,
    feed.seed,
    feed.similar,
    feed.trendingChoices,
    trendingFilter,
    mediaCard,
    removeContinue,
    removeRecent,
    hide,
    emptiedRows,
  ]);

  // --- Filtre Tendances par playlist ---------------------------------------------------

  /** Puces dès 2 playlists (liste locale tant que le catalogue charge : pas de saut de mise en page). */
  const trendingChoices = useMemo(
    () => (feed.trendingChoices ?? playlists ?? []).map((p) => ({ id: p.id, name: p.name })),
    [feed.trendingChoices, playlists],
  );
  const firstTrendingKey = sections.find((s) => TRENDING_ROWS.has(s.key))?.key;
  const [trendFade] = useState(() => new Animated.Value(1));
  /** Fondu sortant, filtre appliqué (aucun rechargement du catalogue), fondu entrant. */
  const selectTrendingPlaylist = useCallback(
    (id: string) => {
      Animated.timing(trendFade, { toValue: 0, duration: TREND_FADE_OUT_MS, useNativeDriver: true }).start(() => {
        setTrendingFilter(id);
        Animated.timing(trendFade, { toValue: 1, duration: TREND_FADE_IN_MS, useNativeDriver: true }).start();
      });
    },
    [trendFade, setTrendingFilter],
  );
  const onChipsFocus = useCallback(() => {
    if (firstTrendingKey) scrollToRow(firstTrendingKey);
  }, [firstTrendingKey, scrollToRow]);

  // --- Rendu ---------------------------------------------------------------------------

  const heroHeight = isTV ? Math.round(height * 0.72) : Math.max(420, Math.min(Math.round(height * 0.62), 580));
  const noPlaylist = playlists !== null && playlists.length === 0;

  const topBar = (
    <View style={[styles.topBar, isTV ? styles.padTV : { paddingTop: insets.top + 8 }]}>
      {isTV ? null : <Text style={styles.brand}>ICNTV</Text>}
      <Focusable
        onPress={openSearch}
        onFocus={scrollToTop}
        focusScale={1.02}
        accessibilityLabel="Rechercher des chaînes, films et séries"
        style={styles.search}
      >
        <Text style={styles.searchText} numberOfLines={1}>
          🔍 {isTV ? 'Rechercher une chaîne, un film, une série…' : 'Chaînes, films, séries…'}
        </Text>
      </Focusable>
      <Focusable
        onPress={openAiSearch}
        onFocus={scrollToTop}
        focusScale={1.05}
        accessibilityLabel="Recherche IA en langage naturel"
        style={[styles.pill, styles.pillAi]}
      >
        <Text style={styles.pillText}>{isTV ? '✨ Recherche IA' : '✨ IA'}</Text>
      </Focusable>
      <Focusable
        onPress={() => setSurpriseOpen(true)}
        onFocus={scrollToTop}
        focusScale={1.05}
        accessibilityLabel="Surprends-moi : trouver un film"
        style={styles.pill}
      >
        <Text style={styles.pillText}>{isTV ? '🎲 Surprends-moi' : '🎲'}</Text>
      </Focusable>
      <VpnBadge status={vpn.status} compact />
      <Focusable
        onPress={signOut}
        onFocus={scrollToTop}
        focusScale={1.08}
        accessibilityLabel={`Profil ${profile.name} : changer de profil`}
        style={styles.profile}
      >
        <ProfileAvatar avatar={profile.avatar} size={isTV ? 40 : 34} />
      </Focusable>
    </View>
  );

  return (
    <View style={styles.root}>
      <ScrollView
        ref={scrollRef}
        style={styles.root}
        contentContainerStyle={styles.content}
        onTouchStart={interact}
        onScrollBeginDrag={interact}
      >
        {topBar}

        {feed.hero.length > 0 ? (
          <HeroBanner
            slides={feed.hero}
            source={feed.heroSource}
            isTV={isTV}
            height={heroHeight}
            paused={!idle || !screenFocused || surpriseOpen}
            inList={inList}
            onPlay={play}
            onInfo={openDetail}
            onToggleList={toggleListAction}
            onSurprise={openSurprise}
            onFocusHero={scrollToTop}
            takeInitialFocus={initialFocus}
            sourceChoices={trendingChoices}
            sourceValue={feed.heroFilter}
            sourceAllValue={ALL_PLAYLISTS}
            onSourceChange={feed.setHeroFilter}
          />
        ) : feed.showSkeleton && !noPlaylist ? (
          // Premier lancement (aucun cache) : squelette à la mise en page exacte de l'accueil.
          <HomeSkeletonLoader isTV={isTV} heroHeight={heroHeight} stage={feed.stage} progress={feed.progress} />
        ) : feed.hydrating || feed.fromCache || playlists === null ? null : (
          <View style={[styles.welcome, isTV && styles.padTV]}>
            <Text style={[styles.welcomeTitle, isTV && styles.welcomeTitleTV]}>Bonjour {profile.name} 👋</Text>
            <Text style={styles.muted}>
              {noPlaylist
                ? 'Ajoutez un compte Xtream Codes ou une URL M3U (ou demandez l’accès à une playlist partagée) pour remplir votre accueil.'
                : feed.error
                  ? `Accueil indisponible : ${feed.error}`
                  : 'Aucun film ni série accessible pour ce profil (catégories verrouillées exclues).'}
            </Text>
            <View style={styles.actions}>
              <Button
                label="＋ Ajouter une playlist"
                onPress={() => router.push('/playlist/add')}
                hasTVPreferredFocus={initialFocus}
              />
            </View>
          </View>
        )}

        {sections.map((s) => {
          const row = (
            <MediaRow
              rowKey={s.key}
              title={s.title}
              cards={s.cards}
              variant={s.variant}
              isTV={isTV}
              onRowFocus={scrollToRow}
              emptyLabel={s.emptyLabel}
              onEmptied={onRowEmptied}
              // Tendances : ordre figé sous le focus pendant la fusion des playlists.
              freezeWhileFocused={TRENDING_ROWS.has(s.key)}
            />
          );
          if (!TRENDING_ROWS.has(s.key)) return rowWrapper(s.key, row);
          return rowWrapper(
            s.key,
            <View style={styles.trending}>
              {s.key === firstTrendingKey && trendingChoices.length >= 2 ? (
                <TrendingPlaylistChips
                  value={trendingFilter}
                  allValue={ALL_PLAYLISTS}
                  choices={trendingChoices}
                  isTV={isTV}
                  onChange={selectTrendingPlaylist}
                  onFocus={onChipsFocus}
                />
              ) : null}
              <Animated.View style={{ opacity: trendFade }}>{row}</Animated.View>
            </View>,
          );
        })}
      </ScrollView>

      {surpriseOpen ? (
        <SurpriseModal
          visible
          catalog={catalog}
          trending={feed.trending}
          progress={library.progress}
          onClose={() => setSurpriseOpen(false)}
          onLaunch={launchSuggestion}
          onOpenDetail={(item) => {
            setSurpriseOpen(false);
            openDetail(item);
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingBottom: 32,
    gap: 18,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 20,
  },
  brand: {
    color: '#00D2FF',
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: 3,
  },
  search: {
    flex: 1,
    minHeight: 42,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderColor: colors.border,
  },
  searchText: {
    color: colors.textMuted,
    fontSize: 15,
  },
  pill: {
    minHeight: 42,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(0,210,255,0.16)',
  },
  pillAi: {
    backgroundColor: 'rgba(168,85,247,0.28)',
  },
  pillText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  profile: {
    borderRadius: 12,
  },
  trending: {
    gap: 6,
  },
  welcome: {
    padding: 16,
    paddingTop: 32,
    gap: 12,
  },
  welcomeTitle: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  welcomeTitleTV: {
    fontSize: 40,
  },
  padTV: {
    paddingHorizontal: 48,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 15,
  },
});
