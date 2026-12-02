import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  useTVEventHandler,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { router, Stack, useFocusEffect } from 'expo-router';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { FocusableCard } from '@/components/FocusableCard';
import { VpnBadge } from '@/components/VpnBadge';
import { HeroBanner } from '@/components/home/HeroBanner';
import { MediaRow, type RowCard } from '@/components/home/MediaRow';
import { SurpriseModal } from '@/components/home/SurpriseModal';
import { useActiveProfile, useProfiles } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useHomeFeed } from '@/hooks/useHomeFeed';
import { useVpnStatus } from '@/hooks/useVpnStatus';
import { getDetails, type DiscoveryItem, type Suggestion } from '@/services/discovery';
import { toggleFavorite } from '@/storage/libraryRepository';
import { listPlaylists } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { Playlist } from '@/types/models';
import { openDetail, playNow, resume, zapTo } from '@/utils/discoveryNavigation';
import { describeAccount } from '@/utils/format';
import { formatDuration } from '@/utils/mediaTitle';

/** Reprise du carrousel du hero après 15 s sans interaction. */
const IDLE_RESUME_MS = 15_000;

/**
 * Accueil « À la une » (écran par défaut après le choix du profil) :
 * hero vedette, lignes façon Netflix et assistant « Surprends-moi ».
 * Aucun contenu d'une catégorie verrouillée n'y apparaît.
 */
export default function HomeScreen() {
  const profile = useActiveProfile();
  const { signOut } = useProfiles();
  const { isTV, height } = useDeviceType();
  const vpn = useVpnStatus();
  const feed = useHomeFeed(profile.id);
  const { catalog, library, rows, reloadLibrary } = feed;

  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [surpriseOpen, setSurpriseOpen] = useState(false);
  const [screenFocused, setScreenFocused] = useState(true);
  const [idle, setIdle] = useState(true);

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
      };
    }, [profile.id]),
  );

  /** Navigation D-Pad ou toucher : le carrousel se met en pause. */
  const interact = useCallback(() => {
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

  const favoriteKeys = useMemo(
    () => new Set(library.favorites.map((f) => `${f.playlistId}:${f.kind}:${f.itemId}`)),
    [library.favorites],
  );
  const inList = useCallback((key: string) => favoriteKeys.has(key), [favoriteKeys]);

  const toggleList = useCallback(
    async (d: DiscoveryItem) => {
      await toggleFavorite(profile.id, d.playlist.id, d.item, d.categoryName);
      await reloadLibrary();
    },
    [profile.id, reloadLibrary],
  );

  const play = (d: DiscoveryItem) => {
    if (d.kind === 'vod') {
      playNow(d, null, library.progress);
      return;
    }
    void getDetails(d)
      .catch(() => null)
      .then((details) => playNow(d, details, library.progress));
  };

  const launchSuggestion = (s: Suggestion) => {
    setSurpriseOpen(false);
    playNow(s.item, s.details, library.progress);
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
    (d: DiscoveryItem): RowCard => ({
      key: d.key,
      title: d.title,
      subtitle: [d.kind === 'series' ? 'Série' : 'Film', d.year].filter(Boolean).join(' · '),
      image: d.poster,
      badge: favoriteKeys.has(d.key) ? '✓' : d.hd ? 'HD' : undefined,
      meta: [d.rating ? `★ ${d.rating.toFixed(1)}` : null, d.year ? String(d.year) : null, d.genres[0]]
        .filter(Boolean)
        .join('  ·  '),
      loadMeta: async () => {
        const details = await getDetails(d);
        return [formatDuration(details.durationMin), details.rating && !d.rating ? `★ ${details.rating.toFixed(1)}` : null]
          .filter(Boolean)
          .join('  ·  ');
      },
      onPress: () => openDetail(d),
      onLongPress: () => void toggleList(d),
    }),
    [favoriteKeys, toggleList],
  );

  const sections = useMemo(() => {
    if (!rows) return [];
    const list: { key: string; title: string; variant: 'poster' | 'landscape'; cards: RowCard[] }[] = [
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
        })),
      },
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
        })),
      },
      { key: 'mylist', title: '📌 Ma Liste', variant: 'poster', cards: rows.myList.map(mediaCard) },
      { key: 'best', title: '🔥 Tendances & Meilleures sorties', variant: 'poster', cards: rows.best.map(mediaCard) },
      {
        key: 'latest',
        title: '🆕 Derniers ajouts dans votre catalogue',
        variant: 'poster',
        cards: rows.latest.map(mediaCard),
      },
    ];
    if (feed.seed && feed.similar.length > 0) {
      list.push({
        key: 'similar',
        title: `💡 Parce que vous avez aimé « ${feed.seed.title} »`,
        variant: 'poster',
        cards: feed.similar.map(mediaCard),
      });
    }
    return list.filter((s) => s.cards.length > 0);
  }, [rows, feed.seed, feed.similar, mediaCard]);

  // --- Rendu ---------------------------------------------------------------------------

  const heroHeight = isTV ? Math.round(height * 0.78) : Math.max(440, Math.min(Math.round(height * 0.66), 600));
  const heroFromTrending = feed.trending.filter((t) => t.backdrop).length >= 3;
  const cardSize = isTV ? { width: 300, height: 150 } : { width: 220, height: 120 };

  return (
    <View style={styles.root}>
      <Stack.Screen
        options={{
          title: 'ICNTV',
          headerRight: () => (
            <View style={styles.headerRight}>
              <Focusable
                onPress={() => setSurpriseOpen(true)}
                focusScale={1.05}
                accessibilityLabel="Surprends-moi : trouver un film"
                style={styles.headerButton}
              >
                <Text style={styles.headerButtonText}>🎲 Surprends-moi</Text>
              </Focusable>
              <VpnBadge status={vpn.status} compact />
            </View>
          ),
        }}
      />

      <ScrollView
        ref={scrollRef}
        style={styles.root}
        contentContainerStyle={styles.content}
        onTouchStart={interact}
        onScrollBeginDrag={interact}
      >
        {feed.hero.length > 0 ? (
          <HeroBanner
            slides={feed.hero}
            source={heroFromTrending ? 'trending' : 'latest'}
            isTV={isTV}
            height={heroHeight}
            paused={!idle || !screenFocused || surpriseOpen}
            inList={inList}
            onPlay={play}
            onInfo={openDetail}
            onToggleList={(d) => void toggleList(d)}
            onSurprise={() => setSurpriseOpen(true)}
            onFocusHero={() => isTV && scrollRef.current?.scrollTo({ y: 0, animated: true })}
          />
        ) : feed.loading && playlists.length > 0 ? (
          <View style={[styles.placeholder, { height: heroHeight * 0.6 }]}>
            <ActivityIndicator size="large" color="#00D2FF" />
            <Text style={styles.muted}>Préparation de votre accueil…</Text>
          </View>
        ) : (
          <View style={[styles.welcome, isTV && styles.padTV]}>
            <Text style={[styles.welcomeTitle, isTV && styles.welcomeTitleTV]}>Bonjour {profile.name} 👋</Text>
            <Text style={styles.muted}>
              {playlists.length === 0
                ? 'Ajoutez un compte Xtream Codes ou une URL M3U pour remplir votre accueil.'
                : feed.error
                  ? `Accueil indisponible : ${feed.error}`
                  : 'Aucun film ni série accessible pour ce profil (catégories verrouillées exclues).'}
            </Text>
            <View style={styles.actions}>
              <Button label="＋ Ajouter une playlist" onPress={() => router.push('/playlist/add')} hasTVPreferredFocus />
            </View>
          </View>
        )}

        {sections.map((s) =>
          rowWrapper(
            s.key,
            <MediaRow
              title={s.title}
              cards={s.cards}
              variant={s.variant}
              isTV={isTV}
              onRowFocus={() => scrollToRow(s.key)}
            />,
          ),
        )}

        {rowWrapper(
          'playlists',
          <View style={styles.block}>
            <Text style={[styles.section, isTV && styles.padTV]}>📂 Mes playlists</Text>
            <FlatList
              horizontal
              data={playlists}
              keyExtractor={(p) => p.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={[styles.row, isTV && styles.padTV]}
              ListFooterComponent={
                <FocusableCard
                  isTV={isTV}
                  title="＋ Ajouter"
                  subtitle="Xtream Codes ou M3U"
                  color={colors.surface}
                  onPress={() => router.push('/playlist/add')}
                  onFocus={() => scrollToRow('playlists')}
                  style={cardSize}
                />
              }
              renderItem={({ item }) => (
                <FocusableCard
                  isTV={isTV}
                  title={item.name}
                  subtitle={
                    item.type === 'xtream'
                      ? `Xtream Codes · ${item.account ? describeAccount(item.account).label : ''}`
                      : `M3U · ${item.entryCount ?? '?'} entrées`
                  }
                  color={item.type === 'xtream' ? '#3A7BD5' : '#0EA5E9'}
                  onPress={() => router.push({ pathname: '/playlist/[playlistId]', params: { playlistId: item.id } })}
                  onFocus={() => scrollToRow('playlists')}
                  style={cardSize}
                />
              )}
            />
          </View>,
        )}

        <View style={[styles.actions, styles.footer, isTV && styles.padTV]}>
          <Button label="🎲 Surprends-moi" variant="secondary" onPress={() => setSurpriseOpen(true)} />
          <Button label="⚙️ Paramètres" variant="secondary" onPress={() => router.push('/settings')} />
          <Button label="👥 Changer de profil" variant="secondary" onPress={signOut} />
        </View>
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
    paddingBottom: 48,
    gap: 18,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(0,210,255,0.16)',
  },
  headerButtonText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '800',
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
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
    paddingHorizontal: 64,
  },
  block: {
    gap: 4,
  },
  section: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
    paddingHorizontal: 16,
  },
  row: {
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  footer: {
    paddingHorizontal: 16,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 15,
  },
});
