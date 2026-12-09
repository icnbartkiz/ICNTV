import { useEffect, useMemo, useState } from 'react';
import { FlatList, Image, StyleSheet, Text, View } from 'react-native';
import { router, Stack, useIsFocused, useLocalSearchParams } from 'expo-router';

import { Focusable } from '@/components/Focusable';
import { CHANNEL_ROW_HEIGHT, ChannelRow } from '@/components/live/ChannelRow';
import { Screen } from '@/components/Screen';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { getCategoryItems } from '@/services/catalog';
import { listFavorites, toggleFavorite } from '@/storage/libraryRepository';
import { getPlaylist } from '@/storage/playlistRepository';
import { goBack, openMediaDetail } from '@/utils/navigation';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';
import type { CatalogItem, Category, ContentKind, Playlist } from '@/types/models';

const ITEM_ROW_HEIGHT = 72;

type Params = { playlistId: string; kind: ContentKind; categoryId: string; name: string };

export default function CategoryScreen() {
  const { playlistId, kind, categoryId, name } = useLocalSearchParams<Params>();
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(playlistId, askPin);

  const category = useMemo<Category>(
    () => ({ id: categoryId, kind, name }),
    [categoryId, kind, name],
  );

  const [access, setAccess] = useState<'pending' | 'granted'>('pending');
  const [playlist, setPlaylist] = useState<Playlist | null>(null);
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const rowHeight = kind === 'live' ? CHANNEL_ROW_HEIGHT : ITEM_ROW_HEIGHT;
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const retry = () => {
    setItems(null);
    setError(null);
    setReloadToken((t) => t + 1);
  };

  // 1. Contrôle parental AVANT tout chargement de contenu.
  useEffect(() => {
    let active = true;
    void parental.requestAccess(category).then((granted) => {
      if (!active) return;
      if (granted) setAccess('granted');
      else goBack();
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une seule demande par catégorie
  }, [category]);

  // 1 bis. Retour sur l'écran après l'avoir quitté : catégorie reverrouillée, code de nouveau obligatoire
  // (sauf retour de la fiche / du lecteur ouvert depuis cette catégorie, qui rétablit l'accès).
  const focused = useIsFocused();
  const accessible = parental.isAccessible(category);
  useEffect(() => {
    if (access !== 'granted' || !focused || accessible || !parental.ready) return;
    let active = true;
    void parental.requestAccess(category).then((granted) => {
      if (active && !granted) goBack();
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- relancé seulement au retour sur l'écran
  }, [access, focused, accessible, parental.ready]);

  // 2. Chargement des éléments.
  useEffect(() => {
    if (access !== 'granted') return;
    const controller = new AbortController();
    (async () => {
      const p = await getPlaylist(profile.id, playlistId);
      if (!p) throw new Error('Playlist introuvable.');
      const [list, favorites] = await Promise.all([
        getCategoryItems(p, category),
        listFavorites(profile.id),
      ]);
      if (controller.signal.aborted) return;
      setPlaylist(p);
      setFavoriteIds(
        new Set(favorites.filter((f) => f.playlistId === playlistId).map((f) => `${f.kind}:${f.itemId}`)),
      );
      setItems(list);
    })().catch((e: unknown) => {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : 'Chargement impossible.');
      }
    });
    return () => controller.abort();
  }, [access, profile.id, playlistId, category, reloadToken]);

  const onToggleFavorite = async (item: CatalogItem) => {
    const added = await toggleFavorite(profile.id, playlistId, item, name);
    setFavoriteIds((prev) => {
      const next = new Set(prev);
      const key = `${item.kind}:${item.id}`;
      if (added) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const onOpenItem = (item: CatalogItem) => {
    if (item.kind !== 'live') {
      // Films et séries : fiche détaillée (casting, bande-annonce, épisodes…).
      if (playlist) openMediaDetail(playlist, item, name);
      return;
    }
    // L'historique est enregistré par le lecteur.
    router.push({
      pathname: '/player',
      params: { playlistId, kind: item.kind, categoryId, categoryName: name, itemId: item.id },
    });
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: name }} />

      {/* Contenu masqué tant que le code n'est pas validé pour cette visite de la catégorie. */}
      {access === 'pending' || !accessible ? (
        <LoadingView label="Vérification du contrôle parental…" />
      ) : error ? (
        <ErrorView message={error} onRetry={retry} />
      ) : items === null ? (
        <LoadingView label="Chargement du contenu…" />
      ) : items.length === 0 ? (
        <EmptyView message="Cette catégorie est vide." />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          getItemLayout={(_, index) => ({ length: rowHeight + 8, offset: (rowHeight + 8) * index, index })}
          {...LIST_PERFORMANCE}
          contentContainerStyle={styles.list}
          renderItem={({ item, index }) => {
            const favorite = favoriteIds.has(`${item.kind}:${item.id}`);
            return (
              <View style={[styles.row, { height: rowHeight }]}>
                {kind === 'live' && playlist ? (
                  <View style={styles.channel}>
                    <ChannelRow
                      playlist={playlist}
                      item={item}
                      number={index + 1}
                      favorite={favorite}
                      hasTVPreferredFocus={isTV && index === 0}
                      onPress={onOpenItem}
                      onLongPress={(c) => void onToggleFavorite(c)}
                    />
                  </View>
                ) : (
                <Focusable
                  onPress={() => onOpenItem(item)}
                  hasTVPreferredFocus={isTV && index === 0}
                  focusScale={1.02}
                  accessibilityLabel={item.name}
                  style={styles.rowMain}
                >
                  {item.logo ? (
                    <Image source={{ uri: item.logo }} style={styles.logo} resizeMode="contain" />
                  ) : (
                    <View style={[styles.logo, styles.logoPlaceholder]}>
                      <Text style={styles.logoLetter}>{item.name.charAt(0).toUpperCase()}</Text>
                    </View>
                  )}
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {item.name}
                  </Text>
                </Focusable>
                )}
                <Focusable
                  onPress={() => void onToggleFavorite(item)}
                  accessibilityLabel={favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                  focusScale={1.1}
                  style={styles.favButton}
                >
                  <Text style={styles.favIcon}>{favorite ? '⭐' : '☆'}</Text>
                </Focusable>
              </View>
            );
          }}
        />
      )}
      {pinPrompt}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: {
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  channel: {
    flex: 1,
    minWidth: 0,
  },
  row: {
    width: '100%',
    marginBottom: 8,
    flexDirection: 'row',
    gap: 8,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  logo: {
    width: 56,
    height: 48,
    borderRadius: 8,
  },
  logoPlaceholder: {
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoLetter: {
    color: colors.textMuted,
    fontSize: 20,
    fontWeight: '800',
  },
  rowTitle: {
    flex: 1,
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
  },
  favButton: {
    // Compact : laisse le maximum de largeur au nom de la chaîne.
    width: 48,
    flexShrink: 0,
    borderRadius: 12,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  favIcon: {
    fontSize: 20,
    color: colors.focus,
  },
});
