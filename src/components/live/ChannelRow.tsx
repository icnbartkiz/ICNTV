import { memo } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { EpgNowLine } from '@/components/epg/EpgViews';
import { useNowNext } from '@/hooks/useEpg';
import { colors } from '@/theme';
import type { CatalogItem, Playlist } from '@/types/models';

export const CHANNEL_ROW_HEIGHT = 76;

interface ChannelRowProps {
  playlist: Playlist;
  item: CatalogItem;
  number?: number;
  favorite: boolean;
  /** Chaîne actuellement en aperçu / lecture. */
  active?: boolean;
  hasTVPreferredFocus?: boolean;
  onPress: (item: CatalogItem) => void;
  onLongPress?: (item: CatalogItem) => void;
  onFocus?: (item: CatalogItem) => void;
  /** Remplace la ligne EPG (ex. « En ce moment : … » pour un résultat de recherche). */
  badge?: string;
  /** Sous-titre affiché après le nom (catégorie d'un résultat de recherche). */
  subtitle?: string;
}

/** Ligne de chaîne : logo, numéro, nom, programme en cours avec progression. */
export const ChannelRow = memo(function ChannelRow({
  playlist,
  item,
  number,
  favorite,
  active,
  hasTVPreferredFocus,
  onPress,
  onLongPress,
  onFocus,
  badge,
  subtitle,
}: ChannelRowProps) {
  const epg = useNowNext(playlist, item);
  // Filet de sécurité : jamais de ligne sans nom (favoris enregistrés avant correctif…).
  const name = item.name.trim() || (number !== undefined ? `Chaîne ${number}` : 'Chaîne sans nom');
  return (
    <Focusable
      onPress={() => onPress(item)}
      onLongPress={onLongPress ? () => onLongPress(item) : undefined}
      onFocus={onFocus ? () => onFocus(item) : undefined}
      hasTVPreferredFocus={hasTVPreferredFocus}
      focusScale={1.02}
      accessibilityLabel={`${name}${favorite ? ', favori' : ''}`}
      style={[styles.row, active && styles.active]}
    >
      {number !== undefined ? <Text style={styles.number}>{number}</Text> : null}
      {item.logo ? (
        <Image source={{ uri: item.logo }} style={styles.logo} resizeMode="contain" />
      ) : (
        <View style={[styles.logo, styles.logoPlaceholder]}>
          <Text style={styles.logoLetter}>{name.charAt(0).toUpperCase()}</Text>
        </View>
      )}
      <View style={styles.texts}>
        <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
          {favorite ? '⭐ ' : ''}
          {name}
          {subtitle ? <Text style={styles.subtitle}>{`  ·  ${subtitle}`}</Text> : null}
        </Text>
        {badge ? (
          <Text style={styles.badge} numberOfLines={1}>
            {badge}
          </Text>
        ) : (
          <EpgNowLine programmes={epg.programmes} loading={epg.loading} />
        )}
      </View>
    </Focusable>
  );
});

const styles = StyleSheet.create({
  row: {
    height: CHANNEL_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  active: {
    backgroundColor: colors.surfaceAlt,
  },
  number: {
    color: colors.textMuted,
    fontSize: 11,
    width: 24,
    flexShrink: 0,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  logo: {
    width: 50,
    height: 40,
    borderRadius: 6,
    flexShrink: 0,
  },
  logoPlaceholder: {
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoLetter: {
    color: colors.textMuted,
    fontSize: 18,
    fontWeight: '800',
  },
  // Le bloc texte prend toute la place restante sans jamais être écrasé
  // par le logo ou la ligne EPG (minWidth: 0 autorise l'ellipse).
  texts: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    justifyContent: 'center',
    gap: 4,
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '500',
  },
  badge: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    color: colors.focus,
    backgroundColor: 'rgba(255,213,79,0.14)',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  name: {
    color: colors.text,
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    includeFontPadding: false,
  },
});
