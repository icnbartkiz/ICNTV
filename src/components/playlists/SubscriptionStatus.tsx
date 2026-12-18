import { memo, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { showToast } from '@/components/ui/Toast';
import {
  describeSubscription,
  getCachedSubscription,
  getSubscription,
  refreshCooldownSeconds,
  type SubscriptionInfo,
  type SubscriptionTone,
} from '@/services/iptv/xtreamAccountService';
import { colors } from '@/theme';
import type { Playlist } from '@/types/models';

const TONES: Record<SubscriptionTone, string> = {
  success: colors.success,
  warning: colors.warning,
  danger: colors.danger,
  muted: colors.textMuted,
};

function checkedAgo(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 1) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `il y a ${hours} h`;
  return `il y a ${Math.round(hours / 24)} j`;
}

interface Props {
  playlist: Playlist;
  isTV: boolean;
  /** Affiche le nom de la playlist en tête (carte « État de mes abonnements IPTV »). */
  showName?: boolean;
}

/**
 * État d'un abonnement IPTV : badge coloré, expiration et jours restants,
 * sessions actives avec jauge, bouton « Actualiser ». Le cache s'affiche
 * aussitôt, puis le serveur est interrogé (au plus une fois par minute).
 * Le bouton n'est jamais `disabled` : pendant une actualisation, l'appui est
 * simplement ignoré et le focus D-Pad reste en place.
 */
export const SubscriptionStatus = memo(function SubscriptionStatus({ playlist, isTV, showName = false }: Props) {
  const [info, setInfo] = useState<SubscriptionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(playlist.type === 'xtream');

  const refresh = useCallback(
    async (manual: boolean) => {
      setLoading(true);
      const result = await getSubscription(playlist);
      setLoading(false);
      if (result.info) setInfo(result.info);
      setError(result.error ?? null);
      if (!manual) return;
      if (result.throttled) {
        const wait = refreshCooldownSeconds(playlist.id);
        showToast(wait > 0 ? `Déjà actualisé · nouvel essai possible dans ${wait} s` : 'Déjà à jour');
      } else {
        showToast(result.error ? `⚠️ ${result.error}` : `✓ Abonnement « ${playlist.name} » actualisé`);
      }
    },
    [playlist],
  );

  // Ouverture de la section : cache instantané, puis actualisation automatique (garde-fou 60 s).
  useEffect(() => {
    let active = true;
    void getCachedSubscription(playlist).then((cached) => active && cached && setInfo(cached));
    void getSubscription(playlist).then((result) => {
      if (!active) return;
      if (result.info) setInfo(result.info);
      setError(result.error ?? null);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [playlist]);

  const onRefresh = () => {
    if (loading) return;
    void refresh(true);
  };

  const summary = info ? describeSubscription(info) : null;
  const tone = summary ? TONES[summary.tone] : colors.textMuted;

  return (
    <View style={[styles.root, isTV && styles.rootTV]}>
      <View style={styles.header}>
        {showName ? (
          <Text style={styles.name} numberOfLines={1}>
            {playlist.name}
          </Text>
        ) : null}
        <View style={[styles.badge, { borderColor: tone }]}>
          <Text style={[styles.badgeText, { color: tone }]}>{summary?.badge ?? (loading ? 'Vérification…' : '● Inconnu')}</Text>
        </View>
        <View style={styles.spacer} />
        {playlist.type === 'xtream' ? (
          <Focusable
            onPress={onRefresh}
            focusScale={1.06}
            accessibilityRole="button"
            accessibilityLabel={`Actualiser l'état de l'abonnement ${playlist.name}`}
            accessibilityState={{ busy: loading }}
            style={styles.refresh}
          >
            {loading ? <ActivityIndicator size="small" color={colors.text} /> : null}
            <Text style={styles.refreshText}>{loading ? 'Actualisation…' : '↻ Actualiser'}</Text>
          </Focusable>
        ) : null}
      </View>

      {summary ? (
        <>
          <Text style={[styles.line, isTV && styles.lineTV]}>{summary.expiry}</Text>
          {summary.sessions ? (
            <View style={styles.sessions}>
              <Text style={[styles.line, isTV && styles.lineTV, summary.sessionsFull && { color: colors.warning }]}>
                {summary.sessionsFull ? '⚠️ ' : ''}
                {summary.sessions}
              </Text>
              {summary.sessionRatio !== null ? (
                <View style={styles.gauge}>
                  <View
                    style={[
                      styles.gaugeFill,
                      {
                        width: `${Math.max(4, Math.round(summary.sessionRatio * 100))}%`,
                        backgroundColor: summary.sessionsFull ? colors.warning : colors.success,
                      },
                    ]}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
          {summary.sessionsFull ? (
            <Text style={styles.hint}>Toutes les connexions autorisées sont utilisées : une nouvelle lecture peut échouer.</Text>
          ) : null}
        </>
      ) : !loading && playlist.type === 'xtream' ? (
        <Text style={styles.line}>État de l’abonnement indisponible.</Text>
      ) : null}

      {info?.supported ? (
        <Text style={styles.hint}>
          Vérifié {checkedAgo(info.checkedAt)}
          {error ? ` · ⚠️ ${error}` : ''}
        </Text>
      ) : error ? (
        <Text style={styles.hint}>⚠️ {error}</Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    gap: 6,
    padding: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  rootTV: {
    padding: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  name: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '800',
    maxWidth: '50%',
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 13,
    fontWeight: '800',
  },
  spacer: {
    flex: 1,
  },
  refresh: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
  },
  refreshText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  line: {
    color: colors.text,
    fontSize: 14,
  },
  lineTV: {
    fontSize: 16,
  },
  sessions: {
    gap: 4,
  },
  gauge: {
    height: 6,
    maxWidth: 260,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  gaugeFill: {
    height: 6,
    borderRadius: 3,
  },
  hint: {
    color: colors.textMuted,
    fontSize: 12,
  },
});
