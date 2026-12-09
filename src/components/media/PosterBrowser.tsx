import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useFocusEffect } from 'expo-router';

import { useCategoryLockMenu } from '@/components/CategoryLockMenu';
import { Focusable } from '@/components/Focusable';
import { FocusableCard, POSTER_TITLE_HEIGHT } from '@/components/FocusableCard';
import { LockedCategoryView } from '@/components/LockedCategoryView';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { getCategories, getCategoryItems } from '@/services/catalog';
import { getMediaIndex, type IndexedMedia } from '@/services/mediaIndex';
import { resolveRating } from '@/services/ratings';
import { listFavorites } from '@/storage/libraryRepository';
import { getProgressMap, progressKey, progressRatio, type ProgressMap } from '@/storage/progressRepository';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';
import type { CatalogItem, Category, Playlist } from '@/types/models';
import { cleanMediaTitle, normalizeForMatch } from '@/utils/mediaTitle';
import { openMediaDetail } from '@/utils/navigation';

const ALL_ID = '__all__';
const GAP_MOBILE = 12;
/** Grille TV compacte : 6 colonnes, 7 sur grand écran (≥ 1280 dp). */
const GAP_TV = 10;
const TV_COLUMNS = 6;
const TV_COLUMNS_LARGE = 7;
const TV_LARGE_SCREEN = 1280;
/** `gridContent.paddingHorizontal`, à déduire de la largeur utile. */
const GRID_PADDING_X = 6;

export type CatalogSort = 'default' | 'added' | 'rating' | 'year' | 'alpha';

const SORT_OPTIONS: { value: CatalogSort; label: string }[] = [
  { value: 'default', label: 'Par défaut' },
  { value: 'added', label: '🆕 Derniers ajouts' },
  { value: 'rating', label: '★ Meilleures notes' },
  { value: 'year', label: '📅 Année' },
  { value: 'alpha', label: 'A → Z' },
];

/** Dernier tri choisi (Films / Séries), conservé pendant la session. */
const lastSort: Record<'vod' | 'series', CatalogSort> = { vod: 'default', series: 'default' };
const rememberSort = (kind: 'vod' | 'series', sort: CatalogSort) => {
  lastSort[kind] = sort;
};

interface ItemInfo {
  rating?: number;
  year?: number;
  addedAt?: number;
  alphaKey: string;
  /** Position dans la playlist (ordre par défaut). */
  position: number;
}

/** Plus grand d'abord ; valeurs absentes en fin de liste, puis ordre de la playlist. */
const desc = (a: number | undefined, b: number | undefined) =>
  a === undefined ? (b === undefined ? 0 : 1) : b === undefined ? -1 : b - a;

function compareBy(sort: CatalogSort, a: ItemInfo, b: ItemInfo): number {
  switch (sort) {
    case 'added':
      // Sans date d'ajout (M3U) : la fin de la playlist correspond aux ajouts récents.
      return desc(a.addedAt, b.addedAt) || b.position - a.position;
    case 'rating':
      return desc(a.rating, b.rating) || a.position - b.position;
    case 'year':
      return desc(a.year, b.year) || a.position - b.position;
    case 'alpha':
      return a.alphaKey < b.alphaKey ? -1 : a.alphaKey > b.alphaKey ? 1 : a.position - b.position;
    default:
      return a.position - b.position;
  }
}

interface PosterBrowserProps {
  playlist: Playlist;
  kind: 'vod' | 'series';
}

/**
 * Catalogue Films / Séries : catégories (avec verrou parental), recherche
 * instantanée et grille d'affiches virtualisée (seules les lignes visibles
 * sont rendues, quelle que soit la taille du catalogue).
 */
export function PosterBrowser({ playlist, kind }: PosterBrowserProps) {
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const { width: windowWidth } = useWindowDimensions();
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(playlist.id, askPin);
  const lockMenu = useCategoryLockMenu(parental);

  const [categories, setCategories] = useState<Category[] | null>(null);
  const [selected, setSelected] = useState<Category | null>(null);
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const deferredSearch = useDebouncedValue(search, 250);
  const [gridWidth, setGridWidth] = useState(0);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<ProgressMap>({});
  const [sort, setSortState] = useState<CatalogSort>(lastSort[kind]);
  /** Note, année, date d'ajout de chaque titre (index de la playlist). */
  const [indexById, setIndexById] = useState<Map<string, IndexedMedia> | null>(null);
  /** Incrémenté au retour sur l'écran : notes TMDB découvertes entre-temps. */
  const [ratingsTick, setRatingsTick] = useState(0);

  const setSort = (next: CatalogSort) => {
    rememberSort(kind, next);
    setSortState(next);
  };

  useEffect(() => {
    let active = true;
    getMediaIndex(playlist)
      .then((index) => new Map(index.entries.filter((e) => e.kind === kind).map((e) => [e.item.id, e])))
      .catch(() => new Map<string, IndexedMedia>())
      .then((map) => active && setIndexById(map));
    return () => {
      active = false;
    };
  }, [playlist, kind]);

  const allCategory: Category = useMemo(
    () => ({ id: ALL_ID, kind, name: kind === 'vod' ? '🔎 Tous les films' : '🔎 Toutes les séries' }),
    [kind],
  );

  // Badges favoris / progression, rafraîchis au retour d'une fiche ou du lecteur.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void Promise.all([listFavorites(profile.id), getProgressMap(profile.id)]).then(([favs, prog]) => {
        if (!active) return;
        setFavoriteIds(new Set(favs.filter((f) => f.playlistId === playlist.id && f.kind === kind).map((f) => f.itemId)));
        setProgress(prog);
        setRatingsTick((t) => t + 1);
      });
      return () => {
        active = false;
      };
    }, [profile.id, playlist.id, kind]),
  );

  const loadItems = useCallback(
    async (category: Category, allCategories: Category[]) => {
      setSelected(category);
      setItems(null);
      setError(null);
      setSearch('');
      try {
        if (category.id !== ALL_ID) {
          setItems(await getCategoryItems(playlist, category));
          return;
        }
        // « Tout » : on exclut le contenu des catégories verrouillées non déverrouillées.
        const byId = new Map(allCategories.map((c) => [c.id, c]));
        const index = await getMediaIndex(playlist);
        setItems(
          index.entries
            .filter((e) => e.kind === kind)
            .filter((e) => {
              const c = byId.get(e.item.categoryId);
              return !c || parental.isAccessible(c);
            })
            .map((e) => e.item),
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Chargement impossible.');
      }
    },
    [playlist, kind, parental],
  );

  // Catégories, puis première catégorie accessible sans PIN.
  useEffect(() => {
    if (!parental.ready || categories) return;
    let active = true;
    getCategories(playlist, kind)
      .then((list) => {
        if (!active) return;
        setCategories(list);
        const first = list.find((c) => parental.isAccessible(c));
        if (first) void loadItems(first, list);
        else setItems([]);
      })
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Erreur'));
    return () => {
      active = false;
    };
  }, [playlist, kind, parental, categories, loadItems]);

  const handleSelectCategory = async (category: Category) => {
    // Autre catégorie : `unlockedCategoryId` repasse à null AVANT de changer la catégorie active.
    parental.handleSelectCategory(category);
    // « Tout » : la catégorie temporairement déverrouillée se reverrouille (son contenu en est exclu).
    if (category.id === ALL_ID) parental.relock();
    else if (!(await parental.requestAccess(category))) return;
    void loadItems(category, categories ?? []);
  };

  /** Catégorie affichée reverrouillée (écran quitté puis retrouvé) : contenu masqué. */
  const selectedLocked = !!selected && selected.id !== ALL_ID && !parental.isAccessible(selected);

  // Recherche : clés normalisées calculées une fois par liste, filtrage après 250 ms sans frappe.
  const searchKeys = useMemo(() => (items ?? []).map((i) => normalizeForMatch(i.name)), [items]);
  const infos = useMemo(() => {
    const map = new Map<string, ItemInfo>();
    (items ?? []).forEach((item, position) => {
      const indexed = indexById?.get(item.id);
      map.set(item.id, {
        rating: resolveRating(`${playlist.id}:${item.kind}:${item.id}`, indexed?.rating),
        year: indexed?.year ?? cleanMediaTitle(item.name).year,
        addedAt: indexed?.addedAt,
        alphaKey: indexed?.titleKey ?? normalizeForMatch(cleanMediaTitle(item.name).title),
        position,
      });
    });
    return map;
    // ratingsTick : relit le registre des notes TMDB au retour sur l'écran.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, indexById, playlist.id, ratingsTick]);

  const visibleItems = useMemo(() => {
    if (!items) return [];
    const query = normalizeForMatch(deferredSearch);
    const filtered = query ? items.filter((_, i) => searchKeys[i].includes(query)) : items;
    if (sort === 'default') return filtered;
    return [...filtered].sort((a, b) => compareBy(sort, infos.get(a.id)!, infos.get(b.id)!));
  }, [items, searchKeys, deferredSearch, sort, infos]);

  const GAP = isTV ? GAP_TV : GAP_MOBILE;
  const columns = isTV
    ? windowWidth >= TV_LARGE_SCREEN
      ? TV_COLUMNS_LARGE
      : TV_COLUMNS
    : Math.max(3, Math.floor((gridWidth + GAP) / (120 + GAP)));
  const usableWidth = gridWidth - GRID_PADDING_X * 2;
  const itemWidth = usableWidth > 0 ? Math.floor((usableWidth - GAP * (columns - 1)) / columns) : 0;
  // Affiche 2:3 + titre (et année selon le tri) sous l'image, jamais par-dessus.
  const showYear = sort === 'year' || sort === 'added';
  const titleBlock = (isTV ? POSTER_TITLE_HEIGHT.tv : POSTER_TITLE_HEIGHT.mobile) + (showYear ? POSTER_TITLE_HEIGHT.mobile : 0);
  const itemHeight = itemWidth * 1.5 + 4 + titleBlock;

  const onGridLayout = (e: LayoutChangeEvent) => setGridWidth(Math.floor(e.nativeEvent.layout.width));

  const renderCategory = (category: Category, index: number, horizontal: boolean) => {
    const locked = category.id !== ALL_ID && parental.lockState(category).locked;
    const active = selected?.id === category.id;
    return (
      <Focusable
        key={category.id}
        onPress={() => void handleSelectCategory(category)}
        onLongPress={category.id === ALL_ID ? undefined : () => lockMenu.openMenu(category)}
        hasTVPreferredFocus={isTV && index === 1}
        focusScale={1.03}
        accessibilityLabel={`${category.name}${locked ? ', verrouillée' : ''}`}
        style={[horizontal ? styles.chip : styles.categoryRow, active && styles.categoryActive]}
      >
        <Text style={styles.categoryText} numberOfLines={1}>
          {locked ? '🔒 ' : ''}
          {category.name}
        </Text>
      </Focusable>
    );
  };

  const categoryRows = categories ? [allCategory, ...categories] : [];

  const grid =
    selectedLocked && selected ? (
      <LockedCategoryView name={selected.name} onUnlock={() => void handleSelectCategory(selected)} />
    ) : error ? (
      <ErrorView message={error} onRetry={() => selected && void loadItems(selected, categories ?? [])} />
    ) : items === null ? (
      <LoadingView label="Chargement du catalogue…" />
    ) : visibleItems.length === 0 ? (
      <EmptyView message={search ? 'Aucun résultat.' : 'Aucun titre dans cette catégorie.'} />
    ) : itemWidth > 0 ? (
      <FlatList
        key={`grid-${columns}`}
        data={visibleItems}
        numColumns={columns}
        keyExtractor={(i) => i.id}
        columnWrapperStyle={{ gap: GAP }}
        contentContainerStyle={styles.gridContent}
        // Avec numColumns, l'index est celui de la ligne.
        getItemLayout={(_, row) => ({ length: itemHeight + GAP, offset: (itemHeight + GAP) * row, index: row })}
        // Avec numColumns, ces réglages comptent des lignes de la grille.
        {...LIST_PERFORMANCE}
        renderItem={({ item }) => {
          const p = progress[progressKey(playlist.id, 'vod', item.id)];
          return (
            <View style={{ width: itemWidth, height: itemHeight, marginBottom: GAP }}>
              <FocusableCard
                variant="poster"
                isTV={isTV}
                title={item.name}
                imageUri={item.logo}
                color={colors.surfaceAlt}
                rating={infos.get(item.id)?.rating}
                titleBelow
                subtitle={showYear ? (infos.get(item.id)?.year?.toString() ?? ' ') : undefined}
                badge={favoriteIds.has(item.id) ? '⭐' : undefined}
                progress={kind === 'vod' ? progressRatio(p) : undefined}
                onPress={() => openMediaDetail(playlist, item, selected?.id === ALL_ID ? undefined : selected?.name)}
                style={styles.fill}
              />
            </View>
          );
        }}
      />
    ) : null;

  const searchField = (
    <TextField
      label=""
      value={search}
      onChangeText={setSearch}
      placeholder={kind === 'vod' ? '🔍 Rechercher un film' : '🔍 Rechercher une série'}
      containerStyle={isTV ? styles.searchTV : undefined}
      style={isTV ? styles.searchInputTV : undefined}
    />
  );

  const lockChip =
    selected && selected.id !== ALL_ID ? (
      <Focusable
        onPress={() => lockMenu.openMenu(selected)}
        focusScale={1.05}
        accessibilityLabel={`Code PIN de la catégorie ${selected.name}`}
        style={styles.lockChip}
      >
        <Text style={styles.lockChipText}>
          {parental.lockState(selected).locked ? '🔒 Verrouillée' : '🔓 Code PIN'}
        </Text>
      </Focusable>
    ) : null;

  if (categories === null && !error) return <LoadingView label="Chargement des catégories…" />;

  return (
    <View style={[styles.root, isTV && styles.rootTV]}>
      {isTV ? (
        <View style={styles.sidebar}>
          <FlatList
            data={categoryRows}
            keyExtractor={(c) => c.id}
            renderItem={({ item, index }) => renderCategory(item, index, false)}
          />
          <Text style={styles.hint}>Appui long : code PIN (verrouiller / retirer / modifier)</Text>
        </View>
      ) : (
        <FlatList
          horizontal
          data={categoryRows}
          keyExtractor={(c) => c.id}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
          style={styles.chipsList}
          renderItem={({ item, index }) => renderCategory(item, index, true)}
        />
      )}
      <View style={styles.main}>
        {/* En-tête compact : ligne 1 = catégorie, compteur, PIN (+ recherche sur TV) ; ligne 2 = tri. */}
        <View style={styles.header}>
          <Text style={[styles.count, isTV && styles.countTV]} numberOfLines={1}>
            <Text style={styles.countName}>{selected?.name ?? ''}</Text>
            {items ? `  ·  ${visibleItems.length.toLocaleString('fr-FR')} titre${visibleItems.length > 1 ? 's' : ''}` : ''}
          </Text>
          {lockChip}
          {isTV ? searchField : null}
        </View>
        {!isTV ? <Text style={styles.hint}>Appui long sur une catégorie : options du code PIN</Text> : null}
        {!isTV ? searchField : null}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.sortList}
          contentContainerStyle={styles.sortBar}
        >
          <Text style={styles.sortLabel}>Trier :</Text>
          {SORT_OPTIONS.map((o) => (
            <Focusable
              key={o.value}
              onPress={() => setSort(o.value)}
              focusScale={1.05}
              accessibilityRole="button"
              accessibilityState={{ selected: sort === o.value }}
              accessibilityLabel={`Trier : ${o.label}`}
              style={[styles.sortChip, sort === o.value && styles.categoryActive]}
            >
              <Text style={styles.categoryText}>{o.label}</Text>
            </Focusable>
          ))}
        </ScrollView>
        <View style={styles.fill} onLayout={onGridLayout}>
          {grid}
        </View>
      </View>
      {lockMenu.menu}
      {pinPrompt}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    gap: 12,
  },
  rootTV: {
    flexDirection: 'row',
    gap: 14,
  },
  sidebar: {
    width: 210,
    gap: 6,
  },
  main: {
    flex: 1,
    gap: 8,
  },
  searchTV: {
    width: 260,
  },
  searchInputTV: {
    paddingVertical: 6,
    fontSize: 15,
  },
  countTV: {
    fontSize: 15,
  },
  countName: {
    color: colors.text,
    fontWeight: '800',
  },
  fill: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  count: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: 14,
  },
  lockChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
  },
  lockChipText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  categoryRow: {
    height: 42,
    marginBottom: 5,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  chipsList: {
    flexGrow: 0,
  },
  chips: {
    gap: 8,
    paddingVertical: 4,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
  },
  categoryActive: {
    backgroundColor: colors.primary,
  },
  categoryText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  sortList: {
    flexGrow: 0,
  },
  sortBar: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
    paddingHorizontal: 2,
  },
  sortLabel: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  sortChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
  },
  gridContent: {
    // Marge pour le zoom + halo de focus des cartes.
    paddingVertical: 8,
    paddingHorizontal: GRID_PADDING_X,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 12,
  },
});
