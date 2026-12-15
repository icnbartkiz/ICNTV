import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View, type HostInstance, type LayoutChangeEvent } from 'react-native';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';

import { Focusable } from '@/components/Focusable';
import { openQuickListMenu } from '@/components/media/QuickListMenu';
import { requestFocus } from '@/components/player/tvFocus';
import { Screen, TAB_EDGES } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { FilterChipRow, type ChipOption } from '@/components/search/FilterChipRow';
import { EmptyView, LoadingView } from '@/components/StateViews';
import { showToast } from '@/components/ui/Toast';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useStableCallback } from '@/hooks/useStableCallback';
import { loadDiscoveryCatalog, type DiscoveryCatalog, type DiscoveryItem } from '@/services/discovery';
import { formatRating, resolveRating } from '@/services/ratings';
import {
  libraryItemKey,
  removeFromFavorites,
  removeFromWatchLater,
  useFavorites,
  useUserListsLoaded,
  useWatchLater,
  type UserListName,
} from '@/store/userListsStore';
import { colors } from '@/theme';
import { openDetail } from '@/utils/discoveryNavigation';
import { gridPerformance } from '@/utils/listPerformance';

type KindFilter = 'all' | 'vod' | 'series';

const GAP = 12;
const TV_COLUMNS = 6;
const MOBILE_MIN_CARD = 112;
const TITLE_HEIGHT = 40;
const REMOVE_HEIGHT = 40;

/**
 * Onglet « Mes listes » : ❤️ Favoris et 🔖 À regarder plus tard (films et
 * séries), sous-filtres Tous / Films / Séries avec compteurs. Grille
 * virtualisée ; « ✕ Retirer » donne le focus D-Pad à la carte voisine (jamais
 * au menu latéral). Seuls les titres encore présents et autorisés (catégories
 * verrouillées exclues) sont affichés.
 */
export function UserListsScreen() {
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const favorites = useFavorites();
  const watchLater = useWatchLater();
  const loaded = useUserListsLoaded();
  const [list, setList] = useState<UserListName>('favorites');
  const [kind, setKind] = useState<KindFilter>('all');
  const [catalog, setCatalog] = useState<DiscoveryCatalog | null>(null);
  const [gridWidth, setGridWidth] = useState(0);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      loadDiscoveryCatalog(profile.id)
        .then((c) => active && setCatalog((prev) => (prev?.signature === c.signature ? prev : c)))
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }, [profile.id]),
  );

  /** Entrées de la liste retrouvées dans le catalogue autorisé, ordre de la liste (plus récent d'abord). */
  const resolve = useCallback(
    (entries: typeof favorites) =>
      catalog
        ? entries
            .filter((e) => e.kind === 'vod' || e.kind === 'series')
            .map((e) => catalog.byKey.get(libraryItemKey(e)))
            .filter((d): d is DiscoveryItem => !!d)
        : [],
    [catalog],
  );
  const favoriteItems = useMemo(() => resolve(favorites), [resolve, favorites]);
  const watchLaterItems = useMemo(() => resolve(watchLater), [resolve, watchLater]);
  const source = list === 'favorites' ? favoriteItems : watchLaterItems;
  const counts = useMemo(
    () => ({
      all: source.length,
      vod: source.filter((d) => d.kind === 'vod').length,
      series: source.filter((d) => d.kind === 'series').length,
    }),
    [source],
  );
  const items = useMemo(() => (kind === 'all' ? source : source.filter((d) => d.kind === kind)), [source, kind]);
  const hidden = (list === 'favorites' ? favorites : watchLater).filter((e) => e.kind !== 'live').length - source.length;

  const listOptions: { value: UserListName; label: string }[] = [
    { value: 'favorites', label: `❤️ Favoris (${favoriteItems.length})` },
    { value: 'watchLater', label: `🔖 À regarder plus tard (${watchLaterItems.length})` },
  ];
  const kindOptions: ChipOption<KindFilter>[] = [
    { value: 'all', label: `Tous (${counts.all})` },
    { value: 'vod', label: `🎬 Films (${counts.vod})` },
    { value: 'series', label: `🎞️ Séries (${counts.series})` },
  ];

  // --- Grille ---------------------------------------------------------------------------

  const columns = isTV ? TV_COLUMNS : Math.max(3, Math.floor((gridWidth + GAP) / (MOBILE_MIN_CARD + GAP)));
  const cardWidth = gridWidth > 0 ? Math.floor((gridWidth - GAP * (columns - 1)) / columns) : 0;
  const cardHeight = Math.round(cardWidth * 1.5) + TITLE_HEIGHT + REMOVE_HEIGHT;
  const onGridLayout = (e: LayoutChangeEvent) => setGridWidth(Math.floor(e.nativeEvent.layout.width));

  /** Vues des affiches (focus impératif de la carte voisine après un retrait). */
  const posterRefs = useRef(new Map<string, HostInstance>());
  const registerPoster = useStableCallback((key: string, node: HostInstance | null) => {
    if (node) posterRefs.current.set(key, node);
    else posterRefs.current.delete(key);
  });

  const remove = useStableCallback((d: DiscoveryItem) => {
    const index = items.findIndex((i) => i.key === d.key);
    const neighbour = items[index + 1] ?? items[index - 1];
    if (list === 'favorites') removeFromFavorites(d.key);
    else removeFromWatchLater(d.key);
    showToast(list === 'favorites' ? `💔 « ${d.title} » retiré de vos favoris` : `« ${d.title} » retiré de « À regarder plus tard »`);
    // Focus D-Pad sur la carte voisine (la carte retirée disparaît au rendu suivant).
    if (isTV && neighbour) {
      const focusNeighbour = () => {
        const node = posterRefs.current.get(neighbour.key);
        if (node) requestFocus({ current: node });
      };
      setTimeout(focusNeighbour, 0);
      setTimeout(focusNeighbour, 120);
    }
  });
  const open = useStableCallback((d: DiscoveryItem) => openDetail(d));
  const quickMenu = useStableCallback((d: DiscoveryItem) =>
    openQuickListMenu({ playlistId: d.playlist.id, item: d.item, categoryName: d.categoryName }, d.title),
  );

  const emptyMessage =
    list === 'favorites'
      ? 'Aucun favori pour l’instant. Sur une fiche, appuyez sur « ❤️ Favoris » (ou appui long sur une affiche).'
      : 'Rien à regarder plus tard. Sur une fiche, appuyez sur « 🔖 À regarder plus tard » (ou appui long sur une affiche).';

  return (
    <Screen edges={TAB_EDGES}>
      <View style={[styles.root, isTV && styles.rootTV]}>
        {isTV ? <Text style={styles.tvTitle}>Mes listes</Text> : null}
        <SegmentedTabs options={listOptions} value={list} onChange={setList} changeOnFocus={false} />
        <FilterChipRow label="Type" options={kindOptions} value={kind} onChange={setKind} />
        {hidden > 0 ? (
          <Text style={styles.muted}>
            ℹ️ {hidden} titre{hidden > 1 ? 's' : ''} masqué{hidden > 1 ? 's' : ''} (playlist absente ou catégorie verrouillée).
          </Text>
        ) : null}
        <View style={styles.grid} onLayout={onGridLayout}>
          {!loaded || !catalog ? (
            <LoadingView label="Chargement de vos listes…" />
          ) : items.length === 0 ? (
            <EmptyView message={source.length > 0 ? 'Aucun titre de ce type dans la liste.' : emptyMessage} />
          ) : cardWidth > 0 ? (
            <FlatList
              key={`${list}-${columns}`}
              data={items}
              numColumns={columns}
              keyExtractor={(d) => d.key}
              columnWrapperStyle={{ gap: GAP }}
              contentContainerStyle={styles.gridContent}
              getItemLayout={(_, row) => ({ length: cardHeight + GAP, offset: (cardHeight + GAP) * row, index: row })}
              {...gridPerformance(columns)}
              renderItem={({ item }) => (
                <ListCard
                  item={item}
                  width={cardWidth}
                  height={cardHeight}
                  isTV={isTV}
                  removeLabel={list === 'favorites' ? '✕ Retirer' : '✓ Vu / Retirer'}
                  onOpen={open}
                  onRemove={remove}
                  onLongPress={quickMenu}
                  registerPoster={registerPoster}
                />
              )}
            />
          ) : null}
        </View>
      </View>
    </Screen>
  );
}

interface ListCardProps {
  item: DiscoveryItem;
  width: number;
  height: number;
  isTV: boolean;
  removeLabel: string;
  /** Callbacks d'identité stable (`useStableCallback`). */
  onOpen: (d: DiscoveryItem) => void;
  onRemove: (d: DiscoveryItem) => void;
  onLongPress: (d: DiscoveryItem) => void;
  registerPoster: (key: string, node: HostInstance | null) => void;
}

/** Carte de la grille : affiche (ouvre la fiche, appui long = menu rapide) + « ✕ Retirer ». */
const ListCard = memo(function ListCard({
  item,
  width,
  height,
  isTV,
  removeLabel,
  onOpen,
  onRemove,
  onLongPress,
  registerPoster,
}: ListCardProps) {
  const rating = formatRating(resolveRating(item.key, item.rating));
  const meta = [item.kind === 'series' ? 'Série' : 'Film', item.year, rating].filter(Boolean).join(' · ');
  return (
    <View style={{ width, height, marginBottom: GAP }}>
      <Focusable
        ref={(node) => registerPoster(item.key, node)}
        onPress={() => onOpen(item)}
        onLongPress={() => onLongPress(item)}
        focusScale={1.03}
        accessibilityLabel={`${item.title}, ${meta}`}
        style={[styles.poster, { height: Math.round(width * 1.5) }]}
      >
        {item.poster ? (
          <Image
            source={item.poster}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            recyclingKey={item.key}
            cachePolicy="memory-disk"
            // TV : aucune animation d'apparition (défilement D-Pad fluide).
            transition={isTV ? 0 : 120}
          />
        ) : (
          <Text style={styles.letter}>{item.title.charAt(0).toUpperCase()}</Text>
        )}
      </Focusable>
      <View style={styles.texts}>
        <Text style={styles.title} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {meta}
        </Text>
      </View>
      <Focusable
        // Jamais `disabled` : le retrait rend le focus à la carte voisine.
        onPress={() => onRemove(item)}
        focusScale={1.03}
        accessibilityLabel={`Retirer ${item.title} de la liste`}
        style={styles.remove}
      >
        <Text style={styles.removeText} numberOfLines={1}>
          {removeLabel}
        </Text>
      </Focusable>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    gap: 12,
    padding: 16,
  },
  rootTV: {
    paddingHorizontal: 32,
    paddingTop: 24,
  },
  tvTitle: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  muted: {
    color: colors.textMuted,
    fontSize: 13,
  },
  grid: {
    flex: 1,
  },
  gridContent: {
    paddingBottom: 32,
  },
  poster: {
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: {
    color: colors.textMuted,
    fontSize: 32,
    fontWeight: '800',
  },
  texts: {
    height: TITLE_HEIGHT,
    justifyContent: 'center',
  },
  title: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  meta: {
    color: colors.textMuted,
    fontSize: 12,
  },
  remove: {
    height: REMOVE_HEIGHT - 4,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
  },
  removeText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
});
