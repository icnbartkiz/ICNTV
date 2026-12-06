import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { useDeviceType } from '@/hooks/useDeviceType';
import { colors } from '@/theme';

interface BootScreenProps {
  /** Avancement réel (0 – 100) : la barre le rejoint en douceur. */
  progress: number;
  label: string;
}

/**
 * Écran de démarrage : logo ICNTV, barre de progression fluide avec pourcentage
 * en temps réel et libellé de l'étape en cours. Mobile et TV.
 */
export function BootScreen({ progress, label }: BootScreenProps) {
  const { isTV } = useDeviceType();
  const [animated] = useState(() => new Animated.Value(0));
  const [shown, setShown] = useState(0);

  useEffect(() => {
    const id = animated.addListener(({ value }) => setShown(Math.round(value)));
    return () => animated.removeListener(id);
  }, [animated]);

  useEffect(() => {
    Animated.timing(animated, {
      toValue: progress,
      duration: progress >= 100 ? 260 : 450,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [animated, progress]);

  const width = animated.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'], extrapolate: 'clamp' });

  return (
    <View style={styles.root} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: shown }}>
      <Text style={[styles.logo, isTV && styles.logoTV]}>ICNTV</Text>
      <Text style={styles.tagline}>TV · Films · Séries</Text>
      <View style={[styles.barBox, isTV && styles.barBoxTV]}>
        <View style={styles.track}>
          <Animated.View style={[styles.fill, { width }]} />
        </View>
        <View style={styles.meta}>
          <Text style={styles.label} numberOfLines={2}>
            {label}
          </Text>
          <Text style={styles.percent}>{shown} %</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 10,
  },
  logo: {
    color: '#00D2FF',
    fontSize: 52,
    fontWeight: '900',
    letterSpacing: 10,
  },
  logoTV: {
    fontSize: 72,
    letterSpacing: 14,
  },
  tagline: {
    color: colors.textMuted,
    fontSize: 14,
    letterSpacing: 3,
    marginBottom: 28,
  },
  barBox: {
    width: '100%',
    maxWidth: 360,
    gap: 10,
  },
  barBoxTV: {
    maxWidth: 560,
  },
  track: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceAlt,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: '#00D2FF',
  },
  meta: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  label: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 19,
  },
  percent: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    minWidth: 44,
    textAlign: 'right',
  },
});
