import { memo, useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/theme';

/** Mêmes dimensions que les cartes « affiche » de `MediaRow` (format 2:3). */
const CARD = { tv: { w: 170, h: 255 }, mobile: { w: 112, h: 168 } } as const;
const GAP = { tv: 22, mobile: 10 } as const;
const PADDING = { tv: 64, mobile: 16 } as const;
const CARDS_PER_ROW = 8;
const PULSE_MS = 750;

interface Props {
  isTV: boolean;
  /** `home` : hero + 2 rangées ; `catalog` : 2 rangées seules (onglets Films / Séries / Live). */
  variant?: 'home' | 'catalog';
  /** Hauteur du hero (identique à celle de l'accueil chargé : aucun saut de mise en page). */
  heroHeight?: number;
  /** Playlists prêtes / total (« Playlist 1/2 prête »), affiché si le chargement dure. */
  progress?: { ready: number; total: number } | null;
  label?: string;
}

/**
 * Squelette animé de l'accueil (zéro dépendance native) : grand bloc hero et
 * deux rangées de cartes fantômes 2:3. Une seule animation d'opacité en
 * `Animated.loop`, exécutée sur le thread natif (`useNativeDriver: true`),
 * partagée par tous les blocs : 60 FPS même sur Android TV.
 */
export const HomeSkeletonLoader = memo(function HomeSkeletonLoader({
  isTV,
  variant = 'home',
  heroHeight = 360,
  progress,
  label = 'Chargement de vos catalogues…',
}: Props) {
  const [pulse] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const half = { duration: PULSE_MS, easing: Easing.inOut(Easing.quad), useNativeDriver: true } as const;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { ...half, toValue: 1 }),
        Animated.timing(pulse, { ...half, toValue: 0 }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const opacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0.9] });
  const size = isTV ? 'tv' : 'mobile';
  const card = CARD[size];
  const status =
    progress && progress.total > 1 && progress.ready > 0
      ? `${label}  ·  Playlist ${progress.ready}/${progress.total} prête`
      : label;

  return (
    <View
      style={styles.root}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={status}
      // Aucun élément focusable : le D-Pad reste sur la barre supérieure / le rail.
      importantForAccessibility="yes"
    >
      {variant === 'home' ? (
        <Animated.View style={[styles.block, styles.hero, { height: heroHeight, opacity }]}>
          <View style={[styles.heroText, { left: PADDING[size] }]}>
            <View style={[styles.line, { width: isTV ? 420 : 220, height: isTV ? 34 : 24 }]} />
            <View style={[styles.line, { width: isTV ? 620 : 280 }]} />
            <View style={[styles.line, { width: isTV ? 520 : 240 }]} />
            <View style={styles.buttons}>
              <View style={[styles.line, styles.button]} />
              <View style={[styles.line, styles.button]} />
            </View>
          </View>
        </Animated.View>
      ) : null}

      <Text style={[styles.status, { paddingHorizontal: PADDING[size] }]} numberOfLines={1}>
        ⏳ {status}
      </Text>

      {[0, 1].map((row) => (
        <View key={row} style={styles.row}>
          <Animated.View
            style={[styles.block, styles.rowTitle, { marginLeft: PADDING[size], width: isTV ? 260 : 170, opacity }]}
          />
          <View style={[styles.cards, { gap: GAP[size], paddingHorizontal: PADDING[size] }]}>
            {Array.from({ length: CARDS_PER_ROW }, (_, i) => (
              <Animated.View key={i} style={[styles.block, styles.card, { width: card.w, height: card.h, opacity }]} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    gap: 18,
    overflow: 'hidden',
  },
  block: {
    backgroundColor: colors.surfaceAlt,
  },
  hero: {
    justifyContent: 'flex-end',
  },
  heroText: {
    position: 'absolute',
    bottom: 32,
    gap: 12,
  },
  line: {
    height: 14,
    borderRadius: 7,
    backgroundColor: colors.border,
  },
  buttons: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
  },
  button: {
    width: 120,
    height: 40,
    borderRadius: 999,
  },
  status: {
    color: colors.textMuted,
    fontSize: 14,
  },
  row: {
    gap: 10,
  },
  rowTitle: {
    height: 20,
    borderRadius: 6,
  },
  cards: {
    flexDirection: 'row',
    overflow: 'hidden',
  },
  card: {
    borderRadius: 10,
  },
});
