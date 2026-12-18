import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { SubscriptionStatus } from '@/components/playlists/SubscriptionStatus';
import { useActiveProfile } from '@/context/ProfileContext';
import { useDeviceType } from '@/hooks/useDeviceType';
import { listPlaylists } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { Playlist } from '@/types/models';

/**
 * Carte « État de mes abonnements IPTV » (Réglages › Profil) : un bloc par
 * playlist du profil, Xtream (statut, expiration, sessions) ou M3U (non communiqué).
 */
export function SubscriptionsCard() {
  const profile = useActiveProfile();
  const { isTV } = useDeviceType();
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      void listPlaylists(profile.id).then((p) =>
        // Mêmes playlists : objets conservés (pas de nouvelle interrogation des serveurs).
        active && setPlaylists((prev) => (prev && JSON.stringify(prev) === JSON.stringify(p) ? prev : p)),
      );
      return () => {
        active = false;
      };
    }, [profile.id]),
  );

  return (
    <View style={styles.root}>
      <Text style={styles.title}>📡 État de mes abonnements IPTV</Text>
      {playlists === null ? null : playlists.length === 0 ? (
        <Text style={styles.muted}>Aucune playlist pour ce profil.</Text>
      ) : (
        playlists.map((p) => <SubscriptionStatus key={p.id} playlist={p} isTV={isTV} showName />)
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
    padding: 14,
    borderRadius: 14,
    backgroundColor: colors.surface,
    maxWidth: 900,
  },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
  muted: {
    color: colors.textMuted,
    fontSize: 14,
  },
});
