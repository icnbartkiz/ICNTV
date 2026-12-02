import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { useCategoryLockMenu } from '@/components/CategoryLockMenu';
import { Focusable } from '@/components/Focusable';
import { FocusableCard } from '@/components/FocusableCard';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { TextField } from '@/components/TextField';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { getCategories, getCategoryItems } from '@/services/catalog';
import { getMediaIndex } from '@/services/mediaIndex';
import { listFavorites } from '@/storage/libraryRepository';
import { getProgressMap, progressKey, progressRatio, type ProgressMap } from '@/storage/progressRepository';
import { colors } from '@/theme';
import type { CatalogItem, Category, Playlist } from '@/types/models';
import { normalizeForMatch } from '@/utils/mediaTitle';
import { openMediaDetail } from '@/utils/navigation';

const ALL_ID = '__all__';
const GAP = 12;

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
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(playlist.id, askPin);
  const lockMenu = useCategoryLockMenu(parental);

  const [categories, setCategories] = useState<Category[] | null>(null);
  const [selected, setSelected] = useState<Category | null>(null);
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [gridWidth, setGridWidth] = useState(0);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<ProgressMap>({});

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

  const openCategory = async (category: Category) => {
    if (category.id !== ALL_ID && !(await parental.requestAccess(category))) return;
    void loadItems(category, categories ?? []);
  };

  // Recherche instantanée : clés normalisées calculées une fois par liste.
  const searchKeys = useMemo(() => (items ?? []).map((i) => normalizeForMatch(i.name)), [items]);
  const visibleItems = useMemo(() => {
    if (!items) return [];
    const query = normalizeForMatch(deferredSearch);
    if (!query) return items;
    return items.filter((_, i) => searchKeys[i].includes(query));
  }, [items, searchKeys, deferredSearch]);

  const columns = Math.max(isTV ? 4 : 3, Math.floor((gridWidth + GAP) / ((isTV ? 180 : 120) + GAP)));
  const itemWidth = gridWidth > 0 ? (gridWidth - GAP * (columns - 1)) / columns : 0;
  const itemHeight = itemWidth * 1.5;

  const onGridLayout = (e: LayoutChangeEvent) => setGridWidth(Math.floor(e.nativeEvent.layout.width));

  const renderCategory = (category: Category, index: number, horizontal: boolean) => {
    const locked = category.id !== ALL_ID && parental.lockState(category).locked;
    const active = selected?.id === category.id;
    return (
      <Focusable
        key={category.id}
        onPress={() => void openCategory(category)}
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
    error ? (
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
        initialNumToRender={columns * 3}
        maxToRenderPerBatch={columns * 2}
        windowSize={5}
        removeClippedSubviews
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
    />
  );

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
        <View style={styles.header}>
          <Text style={styles.count} numberOfLines={1}>
            {selected?.name ?? ''} {items ? `· ${visibleItems.length.toLocaleString('fr-FR')} titres` : ''}
          </Text>
          {selected && selected.id !== ALL_ID ? (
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
          ) : null}
        </View>
        {!isTV ? <Text style={styles.hint}>Appui long sur une catégorie : options du code PIN</Text> : null}
        {searchField}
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
    gap: 24,
  },
  sidebar: {
    width: 260,
    gap: 8,
  },
  main: {
    flex: 1,
    gap: 10,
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
    height: 52,
    marginBottom: 6,
    justifyContent: 'center',
    paddingHorizontal: 14,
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
  gridContent: {
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 12,
  },
});
