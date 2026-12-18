import { useCallback, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { Screen, TAB_EDGES } from '@/components/Screen';
import { SubscriptionStatus } from '@/components/playlists/SubscriptionStatus';
import { LoadingView } from '@/components/StateViews';
import { useActiveProfile, useProfileList } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { describeSharing, listPlaylists } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { Playlist } from '@/types/models';

/** Playlists accessibles au profil actif (les siennes et celles partagées avec lui). */
export default function PlaylistsScreen() {
  const profile = useActiveProfile();
  const profiles = useProfileList();
  const { isTV } = useDeviceType();
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      // Mêmes playlists : objets conservés (l'état des abonnements n'est pas réinterrogé).
      void listPlaylists(profile.id).then(
        (p) => active && setPlaylists((prev) => (prev && JSON.stringify(prev) === JSON.stringify(p) ? prev : p)),
      );
      return () => {
        active = false;
      };
    }, [profile.id]),
  );

  const ownerName = (p: Playlist) =>
    p.ownerProfileId && p.ownerProfileId !== profile.id
      ? profiles.find((o) => o.id === p.ownerProfileId)?.name
      : undefined;

  return (
    <Screen edges={TAB_EDGES} contentStyle={styles.content}>
      <View style={styles.header}>
        {isTV ? <Text style={styles.tvTitle}>Mes playlists</Text> : null}
        <Button label="＋ Ajouter une playlist" onPress={() => router.push('/playlist/add')} />
      </View>
      {playlists === null ? (
        <LoadingView label="Chargement…" />
      ) : playlists.length === 0 ? (
        <Text style={styles.muted}>
          Aucune playlist pour ce profil. Ajoutez un compte Xtream Codes ou une URL M3U, ou demandez
          au profil qui l’a ajoutée de la partager.
        </Text>
      ) : (
        <FlatList
          data={playlists}
          keyExtractor={(p) => p.id}
          contentContainerStyle={styles.list}
          renderItem={({ item, index }) => {
            const owner = ownerName(item);
            return (
              <View style={styles.item}>
              <Focusable
                onPress={() => router.push({ pathname: '/playlist/[playlistId]', params: { playlistId: item.id } })}
                hasTVPreferredFocus={isTV && index === 0}
                focusScale={1.02}
                accessibilityLabel={`Playlist ${item.name}`}
                style={styles.row}
              >
                <View style={[styles.icon, { backgroundColor: item.type === 'xtream' ? '#3A7BD5' : '#0EA5E9' }]}>
                  <Text style={styles.iconText}>{item.type === 'xtream' ? 'X' : 'M3U'}</Text>
                </View>
                <View style={styles.texts}>
                  <Text style={styles.name} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {item.type === 'xtream' ? 'Xtream Codes' : `M3U · ${item.entryCount ?? '?'} entrées`}
                  </Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {item.sharedWith === 'all' ? '👥 ' : '🔒 '}
                    {describeSharing(item)}
                    {owner ? ` · ajoutée par ${owner}` : ''}
                  </Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Focusable>
              {/* Statut, expiration, sessions ; « Actualiser » est une cible D-Pad à part entière. */}
              <SubscriptionStatus playlist={item} isTV={isTV} />
              </View>
            );
          }}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
  },
  tvTitle: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  list: {
    gap: 10,
    paddingBottom: 24,
    maxWidth: 900,
  },
  item: {
    gap: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    borderRadius: 14,
    backgroundColor: colors.surface,
  },
  icon: {
    width: 52,
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '900',
  },
  texts: {
    flex: 1,
    gap: 2,
  },
  name: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
  meta: {
    color: colors.textMuted,
    fontSize: 13,
  },
  chevron: {
    color: colors.textMuted,
    fontSize: 28,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
  },
});
