import { memo, useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { colors } from '@/theme';

/** Mêmes dimensions que les cartes « affiche » de `MediaRow` (format 2:3). */
const CARD = { tv: { w: 170, h: 255 }, mobile: { w: 112, h: 168 } } as const;
const GAP = { tv: 22, mobile: 10 } as const;
const PADDING = { tv: 64, mobile: 16 } as const;
const CARDS_PER_ROW = 8;
const SHIMMER_MS = 1400;
const LOGO_PULSE_MS = 900;
const TIP_MS = 4500;
const TIP_FADE_MS = 300;
const BAR_MS = 450;
const ACCENT = '#00D2FF';

export type LoaderStage = 'connect' | 'index' | 'trending';

const STAGE_LABELS: Record<LoaderStage, string> = {
  connect: 'Connexion à vos playlists…',
  index: 'Indexation des films et séries…',
  trending: 'Préparation des tendances…',
};

const TIPS = [
  'Astuce : décrivez une scène dans la Recherche IA pour retrouver un film.',
  'Astuce : en Direct, utilisez Haut / Bas pour zapper rapidement.',
  'Astuce : appui long sur une affiche pour l’ajouter à vos favoris ou à « À regarder plus tard ».',
  'Astuce : 🎲 Surprends-moi trouve un film selon votre humeur du moment.',
  'Astuce : avec plusieurs playlists, filtrez les Tendances par playlist.',
];

interface Props {
  isTV: boolean;
  /** `home` : logo, hero + 2 rangées ; `catalog` : 2 rangées seules (onglets Films / Séries). */
  variant?: 'home' | 'catalog';
  /** Hauteur du hero (identique à celle de l'accueil chargé : aucun saut de mise en page). */
  heroHeight?: number;
  /** Étape du chargement (message dynamique + barre de progression). Absente : barre indéterminée. */
  stage?: LoaderStage;
  /** Playlists prêtes / total (« Playlist 1/2 prête »). */
  progress?: { ready: number; total: number } | null;
  /** Message fixe, à la place des messages d'étape. */
  label?: string;
}

/** Avancement affiché (0-1) selon l'étape et les playlists prêtes. */
function stageRatio(stage: LoaderStage | undefined, progress: Props['progress']): number {
  if (stage === 'connect' || !stage) return 0.12;
  if (stage === 'trending') return 0.9;
  const share = progress && progress.total > 0 ? progress.ready / progress.total : 0;
  return 0.2 + 0.6 * share;
}

/**
 * Chargement de l'accueil sans écran vide (zéro dépendance native) : logo
 * ICNTV pulsant, squelette à la forme exacte du hero et de 2 rangées
 * d'affiches 2:3 traversées d'un reflet lumineux, barre de progression,
 * messages d'étape et astuces tournantes. Toutes les animations portent sur
 * `opacity` / `transform` avec `useNativeDriver: true` (60 FPS sur Android TV).
 */
export const HomeSkeletonLoader = memo(function HomeSkeletonLoader({
  isTV,
  variant = 'home',
  heroHeight = 360,
  stage,
  progress,
  label,
}: Props) {
  const { width: screenWidth } = useWindowDimensions();
  const [shimmer] = useState(() => new Animated.Value(0));
  const [logoPulse] = useState(() => new Animated.Value(0));
  const [bar] = useState(() => new Animated.Value(stageRatio(stage, progress)));
  const [tipOpacity] = useState(() => new Animated.Value(1));
  const [tip, setTip] = useState(0);
  const [trackWidth, setTrackWidth] = useState(0);

  // Reflet lumineux + logo pulsant : deux boucles natives partagées par tous les blocs.
  useEffect(() => {
    const loops = [
      Animated.loop(
        Animated.timing(shimmer, { toValue: 1, duration: SHIMMER_MS, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ),
      Animated.loop(
        Animated.sequence([
          Animated.timing(logoPulse, { toValue: 1, duration: LOGO_PULSE_MS, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
          Animated.timing(logoPulse, { toValue: 0, duration: LOGO_PULSE_MS, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        ]),
      ),
    ];
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [shimmer, logoPulse]);

  // Barre de progression : glisse vers l'étape atteinte (jamais en arrière).
  const ratio = stageRatio(stage, progress);
  useEffect(() => {
    const animation = Animated.timing(bar, { toValue: ratio, duration: BAR_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [bar, ratio]);

  // Astuce suivante toutes les 4,5 s, en fondu.
  useEffect(() => {
    const timer = setInterval(() => {
      Animated.timing(tipOpacity, { toValue: 0, duration: TIP_FADE_MS, useNativeDriver: true }).start(() => {
        setTip((t) => (t + 1) % TIPS.length);
        Animated.timing(tipOpacity, { toValue: 1, duration: TIP_FADE_MS, useNativeDriver: true }).start();
      });
    }, TIP_MS);
    return () => clearInterval(timer);
  }, [tipOpacity]);

  const size = isTV ? 'tv' : 'mobile';
  const card = CARD[size];
  const padding = PADDING[size];
  const ready = progress && progress.total > 1 && stage === 'index' ? `  ·  Playlist ${progress.ready}/${progress.total} prête` : '';
  const status = label ?? `${STAGE_LABELS[stage ?? 'connect']}${ready}`;
  const onTrackLayout = (e: LayoutChangeEvent) => setTrackWidth(e.nativeEvent.layout.width);

  return (
    <View style={styles.root} accessible accessibilityRole="progressbar" accessibilityLabel={status}>
      {variant === 'home' ? (
        <View style={{ height: heroHeight }}>
          <ShimmerBlock width={screenWidth} height={heroHeight} shimmer={shimmer} radius={0} />
          <View style={[styles.heroText, { left: padding }]}>
            <Animated.Text
              style={[
                styles.logo,
                isTV && styles.logoTV,
                {
                  opacity: logoPulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }),
                  transform: [{ scale: logoPulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] }) }],
                },
              ]}
            >
              ICNTV
            </Animated.Text>
            <View style={[styles.line, { width: isTV ? 420 : 220, height: isTV ? 30 : 22 }]} />
            <View style={[styles.line, { width: isTV ? 620 : 280 }]} />
            <View style={[styles.line, { width: isTV ? 520 : 240 }]} />
          </View>
        </View>
      ) : null}

      <View style={[styles.status, { paddingHorizontal: padding }]}>
        <Text style={[styles.statusText, isTV && styles.statusTextTV]} numberOfLines={1}>
          {status}
        </Text>
        <View style={styles.track} onLayout={onTrackLayout}>
          {trackWidth > 0 ? (
            <Animated.View
              style={[
                styles.fill,
                {
                  width: trackWidth,
                  // Largeur fixe décalée vers la gauche : `translateX` reste sur le pilote natif.
                  transform: [{ translateX: bar.interpolate({ inputRange: [0, 1], outputRange: [-trackWidth, 0] }) }],
                },
              ]}
            />
          ) : null}
        </View>
        <Animated.Text style={[styles.tip, { opacity: tipOpacity }]} numberOfLines={2}>
          💡 {TIPS[tip]}
        </Animated.Text>
      </View>

      {[0, 1].map((row) => (
        <View key={row} style={styles.row}>
          <View style={{ marginLeft: padding }}>
            <ShimmerBlock width={isTV ? 260 : 170} height={20} shimmer={shimmer} radius={6} />
          </View>
          <View style={[styles.cards, { gap: GAP[size], paddingHorizontal: padding }]}>
            {Array.from({ length: CARDS_PER_ROW }, (_, i) => (
              <ShimmerBlock key={i} width={card.w} height={card.h} shimmer={shimmer} radius={10} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
});

/** Bloc fantôme traversé par un reflet lumineux (translation native d'un dégradé). */
function ShimmerBlock({ width, height, shimmer, radius }: { width: number; height: number; shimmer: Animated.Value; radius: number }) {
  const band = Math.max(60, Math.min(width * 0.6, 320));
  const translateX = shimmer.interpolate({ inputRange: [0, 1], outputRange: [-band, width] });
  return (
    <View style={[styles.block, { width, height, borderRadius: radius }]}>
      <Animated.View style={[styles.shine, { width: band, transform: [{ translateX }] }]}>
        <LinearGradient
          colors={['transparent', 'rgba(255,255,255,0.09)', 'transparent']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 18,
    overflow: 'hidden',
  },
  block: {
    overflow: 'hidden',
    backgroundColor: colors.surfaceAlt,
  },
  shine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  heroText: {
    position: 'absolute',
    bottom: 32,
    gap: 12,
  },
  logo: {
    color: ACCENT,
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 6,
  },
  logoTV: {
    fontSize: 34,
  },
  line: {
    height: 14,
    borderRadius: 7,
    backgroundColor: colors.border,
  },
  status: {
    gap: 8,
  },
  statusText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  statusTextTV: {
    fontSize: 18,
  },
  track: {
    height: 4,
    maxWidth: 520,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  fill: {
    height: 4,
    borderRadius: 2,
    backgroundColor: ACCENT,
  },
  tip: {
    color: colors.textMuted,
    fontSize: 13,
  },
  row: {
    gap: 10,
  },
  cards: {
    flexDirection: 'row',
    overflow: 'hidden',
  },
});
