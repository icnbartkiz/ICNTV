import { useCallback, useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { useCategoryLockMenu } from '@/components/CategoryLockMenu';
import { Focusable } from '@/components/Focusable';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { getCategories } from '@/services/catalog';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';
import type { Category, Playlist } from '@/types/models';

const ROW_HEIGHT = 64;

/**
 * Catégories TV en direct d'une playlist (mobile) : ouverture de la liste des
 * chaînes, verrouillage parental par appui long ou bouton 🔒.
 */
export function LiveCategoryList({ playlist, reloadToken = 0 }: { playlist: Playlist; reloadToken?: number }) {
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(playlist.id, askPin);
  const lockMenu = useCategoryLockMenu(parental);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    getCategories(playlist, 'live')
      .then((list) => active && setCategories(list))
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Chargement impossible.'));
    return () => {
      active = false;
    };
  }, [playlist, reloadToken, attempt]);

  const openCategory = useCallback(
    (category: Category) =>
      router.push({
        pathname: '/playlist/[playlistId]/category',
        params: { playlistId: playlist.id, kind: category.kind, categoryId: category.id, name: category.name },
      }),
    [playlist.id],
  );

  const retry = () => {
    setError(null);
    setCategories(null);
    setAttempt((n) => n + 1);
  };

  const hasUnprotectedLocks =
    !parental.hasParentalPin && (categories ?? []).some((c) => parental.lockState(c).locked);

  return (
    <View style={styles.root}>
      {!isTV && categories && categories.length > 0 ? (
        <Text style={styles.meta}>🔒 / appui long sur une catégorie : verrouiller, retirer ou modifier le code PIN.</Text>
      ) : null}
      {hasUnprotectedLocks ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>
            🔞 Des catégories sont verrouillées mais aucun code PIN parental n’est défini. Il vous
            sera demandé d’en créer un à leur ouverture (ou via Paramètres).
          </Text>
        </View>
      ) : null}

      {error ? (
        <ErrorView message={error} onRetry={retry} />
      ) : categories === null || !parental.ready ? (
        <LoadingView label="Chargement des catégories…" />
      ) : categories.length === 0 ? (
        <EmptyView message="Aucune catégorie." />
      ) : (
        <FlatList
          data={categories}
          keyExtractor={(c) => `${c.kind}:${c.id}`}
          getItemLayout={(_, index) => ({ length: ROW_HEIGHT + 8, offset: (ROW_HEIGHT + 8) * index, index })}
          {...LIST_PERFORMANCE}
          contentContainerStyle={styles.list}
          renderItem={({ item, index }) => {
            const { locked, autoDetected } = parental.lockState(item);
            return (
              <View style={styles.row}>
                <Focusable
                  onPress={() => openCategory(item)}
                  onLongPress={() => lockMenu.openMenu(item)}
                  hasTVPreferredFocus={isTV && index === 0}
                  focusScale={1.02}
                  accessibilityLabel={`${item.name}${locked ? ', verrouillée' : ''}`}
                  style={styles.rowMain}
                >
                  <View style={styles.rowTitleBox}>
                    <Text style={styles.rowTitle} numberOfLines={1} ellipsizeMode="tail">
                      {locked ? '🔒 ' : ''}
                      {item.name}
                    </Text>
                  </View>
                  {autoDetected ? <Text style={styles.autoBadge}>Adulte détecté</Text> : null}
                </Focusable>
                <Focusable
                  onPress={() => lockMenu.openMenu(item)}
                  accessibilityLabel={`Code PIN de la catégorie ${item.name} (${locked ? 'verrouillée' : 'non verrouillée'})`}
                  focusScale={1.1}
                  style={[styles.lockButton, locked && styles.lockButtonActive]}
                >
                  <Text style={styles.lockIcon}>{locked ? '🔒' : '🔓'}</Text>
                </Focusable>
              </View>
            );
          }}
        />
      )}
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
  meta: {
    color: colors.textMuted,
    fontSize: 14,
  },
  banner: {
    backgroundColor: 'rgba(245,158,11,0.15)',
    borderColor: colors.warning,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  bannerText: {
    color: colors.warning,
    fontSize: 14,
  },
  list: {
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  row: {
    width: '100%',
    height: ROW_HEIGHT,
    marginBottom: 8,
    flexDirection: 'row',
    gap: 8,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingHorizontal: 16,
  },
  rowTitleBox: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 17,
    fontWeight: '600',
  },
  autoBadge: {
    flexShrink: 0,
    color: colors.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  lockButton: {
    width: ROW_HEIGHT,
    flexShrink: 0,
    borderRadius: 12,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockButtonActive: {
    backgroundColor: 'rgba(239,68,68,0.25)',
  },
  lockIcon: {
    fontSize: 22,
  },
});
