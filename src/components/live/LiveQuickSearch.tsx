import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import { CHANNEL_ROW_HEIGHT, ChannelRow } from './ChannelRow';
import { EmptyView, ErrorView, LoadingView } from '@/components/StateViews';
import { useDeviceType } from '@/hooks/useDeviceType';
import { useParentalControl } from '@/hooks/useParentalControl';
import { usePinPrompt } from '@/hooks/usePinPrompt';
import { getCategories } from '@/services/catalog';
import { itemKey } from '@/services/discovery';
import { loadLiveSchedules, prepareChannels, searchLive, type LiveMatch, type LiveSchedules } from '@/services/liveSearch';
import { getLiveIndex } from '@/services/mediaIndex';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';
import type { CatalogItem, Category, Playlist } from '@/types/models';
import { openPlayer } from '@/utils/navigation';

/** Libellé du badge quand la chaîne correspond par son programme en cours. */
export const nowBadge = (m: LiveMatch) =>
  m.via.includes('epg') && m.programme ? `En ce moment : ${m.programme.title}` : undefined;

export function playLiveMatch(m: Pick<LiveMatch, 'playlist' | 'item' | 'categoryName'>) {
  openPlayer({
    playlistId: m.playlist.id,
    kind: 'live',
    itemId: m.item.id,
    categoryId: m.item.categoryId,
    categoryName: m.categoryName,
    title: m.item.name,
    logo: m.item.logo,
  });
}

/**
 * Résultats de la recherche rapide de l'onglet « TV en direct » : chaînes de la
 * playlist affichée, par nom, catégorie ou programme en cours. Les catégories
 * verrouillées restent exclues tant qu'elles ne sont pas déverrouillées.
 */
export function LiveQuickSearch({ playlist, query }: { playlist: Playlist; query: string }) {
  const { isTV } = useDeviceType();
  const { askPin, pinPrompt } = usePinPrompt();
  const parental = useParentalControl(playlist.id, askPin);
  const deferredQuery = useDeferredValue(query);
  const [data, setData] = useState<{ items: CatalogItem[]; categories: Category[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [schedules, setSchedules] = useState<LiveSchedules | null>(null);
  const [epgState, setEpgState] = useState<'loading' | 'ready' | 'none'>('loading');

  useEffect(() => {
    let active = true;
    Promise.all([getLiveIndex(playlist), getCategories(playlist, 'live')])
      .then(([items, categories]) => active && setData({ items, categories }))
      .catch((e: unknown) => active && setError(e instanceof Error ? e.message : 'Chaînes indisponibles.'));
    return () => {
      active = false;
    };
  }, [playlist]);

  // Catégories ouvrables sans PIN (non verrouillées ou déverrouillées pendant la session).
  const allowedSignature = data && parental.ready
    ? data.categories.filter((c) => parental.isAccessible(c)).map((c) => c.id).join('\u0001')
    : null;

  const prepared = useMemo(() => {
    if (!data || allowedSignature === null) return null;
    const allowed = new Set(allowedSignature.split('\u0001'));
    const names = new Map(data.categories.map((c) => [c.id, c.name]));
    const visible = data.items.filter((i) =>
      names.has(i.categoryId)
        ? allowed.has(i.categoryId)
        : parental.isAccessible({ id: i.categoryId, kind: 'live', name: '' }),
    );
    return prepareChannels(
      visible.map((item) => ({
        key: itemKey(playlist.id, 'live', item.id),
        playlist,
        item,
        categoryName: names.get(item.categoryId) ?? '',
      })),
    );
    // `parental` change à chaque rendu ; l'accès est résumé par `allowedSignature`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, allowedSignature, playlist]);

  // Grilles EPG connues (guide XMLTV / cache Xtream), chargées en arrière-plan.
  useEffect(() => {
    if (!prepared) return;
    let active = true;
    loadLiveSchedules(prepared.map((p) => p.candidate))
      .then((s) => {
        if (!active) return;
        setSchedules(s);
        setEpgState(s.size > 0 ? 'ready' : 'none');
      })
      .catch(() => active && setEpgState('none'));
    return () => {
      active = false;
    };
  }, [prepared]);

  const results = useMemo(
    () => (prepared ? searchLive(prepared, deferredQuery, schedules) : []),
    [prepared, deferredQuery, schedules],
  );

  const epgHint =
    epgState === 'loading'
      ? '⏳ Guide TV en cours de chargement : les programmes en cours seront inclus dès qu’il sera prêt.'
      : epgState === 'none'
        ? 'Recherche par nom de chaîne et catégorie (aucun guide TV en cache pour cette playlist).'
        : 'Recherche par chaîne, catégorie et programme en cours.';

  return (
    <View style={styles.root}>
      {error ? (
        <ErrorView message={error} />
      ) : !prepared ? (
        <LoadingView label="Préparation de la recherche…" />
      ) : (
        <>
          <Text style={styles.hint}>
            {results.length > 0 ? `${results.length} chaîne${results.length > 1 ? 's' : ''} · ` : ''}
            {epgHint}
          </Text>
          {results.length === 0 ? (
            <EmptyView message={deferredQuery.trim().length < 2 ? 'Tapez au moins 2 lettres.' : `Aucune chaîne pour « ${deferredQuery.trim()} ».`} />
          ) : (
            <FlatList
              data={results}
              keyExtractor={(m) => m.key}
              getItemLayout={(_, i) => ({ length: CHANNEL_ROW_HEIGHT + 6, offset: (CHANNEL_ROW_HEIGHT + 6) * i, index: i })}
              {...LIST_PERFORMANCE}
              keyboardShouldPersistTaps="handled"
              ItemSeparatorComponent={Separator}
              contentContainerStyle={isTV ? styles.listTV : undefined}
              renderItem={({ item }) => (
                <ChannelRow
                  playlist={item.playlist}
                  item={item.item}
                  favorite={false}
                  subtitle={item.categoryName || undefined}
                  badge={nowBadge(item)}
                  onPress={() => playLiveMatch(item)}
                />
              )}
            />
          )}
        </>
      )}
      {pinPrompt}
    </View>
  );
}

const Separator = () => <View style={{ height: 6 }} />;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    gap: 8,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 13,
  },
  listTV: {
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
});
