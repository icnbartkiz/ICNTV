import { memo, useRef, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { colors } from '@/theme';

export interface FocusableCardProps {
  title: string;
  subtitle?: string;
  /** Couleur de fond (variante « card », ou fond de secours d'une affiche). */
  color: string;
  onPress?: () => void;
  onLongPress?: () => void;
  /** Reçoit le focus D-Pad au montage (Android TV / tvOS). */
  hasTVPreferredFocus?: boolean;
  /** Mode TV : active zoom + halo au focus. */
  isTV?: boolean;
  style?: StyleProp<ViewStyle>;
  /** « poster » : affiche plein cadre avec titre en surimpression. */
  variant?: 'card' | 'poster';
  imageUri?: string;
  /** Pastille en haut à droite (« Disponible », « ⭐ »…). */
  badge?: string;
  /** Note sur 10 : badge « ★ 8.2 » en haut à gauche (masqué sans note). */
  rating?: number;
  /** Progression de visionnage 0-1 (barre en bas de l'affiche). */
  progress?: number;
  /** Couleur de la barre de progression (rouge par défaut). */
  progressColor?: string;
  /** `contain` pour les logos de chaînes (transparents, à ne pas rogner). */
  imageFit?: 'cover' | 'contain';
  /** Focus D-Pad reçu (auto-scroll, aperçu des métadonnées). */
  onFocus?: () => void;
  /**
   * Affiche : titre sous l'image plutôt qu'en surimpression. Évite le titre en
   * double sur les jaquettes qui portent déjà le titre dans l'image.
   * Réserver `POSTER_TITLE_HEIGHT` (×2 avec sous-titre) sous l'affiche.
   */
  titleBelow?: boolean;
}

/** Hauteur d'une ligne de titre sous l'affiche (`titleBelow`). */
export const POSTER_TITLE_HEIGHT = { tv: 22, mobile: 20 } as const;

/** Props d'affichage comparées strictement par `React.memo`. */
const DATA_PROPS = [
  'title',
  'subtitle',
  'color',
  'hasTVPreferredFocus',
  'isTV',
  'variant',
  'imageUri',
  'badge',
  'rating',
  'progress',
  'progressColor',
  'imageFit',
  'titleBelow',
] as const satisfies readonly (keyof FocusableCardProps)[];
const CALLBACK_PROPS = ['onPress', 'onLongPress', 'onFocus'] as const satisfies readonly (keyof FocusableCardProps)[];

function sameStyle(a: StyleProp<ViewStyle>, b: StyleProp<ViewStyle>): boolean {
  if (a === b) return true;
  const fa = (StyleSheet.flatten(a) ?? {}) as Record<string, unknown>;
  const fb = (StyleSheet.flatten(b) ?? {}) as Record<string, unknown>;
  const keys = Object.keys(fa);
  return keys.length === Object.keys(fb).length && keys.every((k) => fa[k] === fb[k]);
}

/**
 * Comparaison stricte pour `React.memo` : titre, image, note, progression,
 * badge… et dimensions. Les fonctions (recréées à chaque rendu des listes)
 * ne comptent que par leur présence : elles dérivent des mêmes données, donc
 * une carte inchangée n'est jamais redessinée pendant le scroll ou la
 * navigation D-Pad. L'état « focus » est interne à la carte.
 */
export function areCardPropsEqual(prev: FocusableCardProps, next: FocusableCardProps): boolean {
  for (const k of DATA_PROPS) if (prev[k] !== next[k]) return false;
  for (const k of CALLBACK_PROPS) if (!prev[k] !== !next[k]) return false;
  return sameStyle(prev.style, next.style);
}

const FOCUS_SCALE = 1.08;
const FOCUS_COLOR = '#FFD54F';

export const FocusableCard = memo(function FocusableCard({
  title,
  subtitle,
  color,
  onPress,
  onLongPress,
  hasTVPreferredFocus = false,
  isTV = Platform.isTV,
  style,
  variant = 'card',
  imageUri,
  badge,
  rating,
  progress,
  progressColor,
  imageFit = 'cover',
  onFocus,
  titleBelow = false,
}: FocusableCardProps) {
  const [focused, setFocused] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const animateTo = (toValue: number) =>
    Animated.spring(scale, {
      toValue,
      friction: 6,
      tension: 120,
      useNativeDriver: true,
    }).start();

  const handleFocus = () => {
    setFocused(true);
    animateTo(FOCUS_SCALE);
  };

  const handleBlur = () => {
    setFocused(false);
    animateTo(1);
  };

  const isPoster = variant === 'poster';
  const showImage = isPoster && !!imageUri && !imageFailed;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      onFocus={() => {
        if (isTV) handleFocus();
        onFocus?.();
      }}
      onBlur={isTV ? handleBlur : undefined}
      hasTVPreferredFocus={hasTVPreferredFocus}
      focusable
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
      android_ripple={isTV ? undefined : { color: 'rgba(255,255,255,0.2)' }}
      style={style}
    >
      {({ pressed }) => (
        <>
        <Animated.View
          style={[
            styles.card,
            isPoster && styles.poster,
            { backgroundColor: color, transform: [{ scale }] },
            focused && styles.focused,
            pressed && !isTV && styles.pressed,
          ]}
        >
          {isPoster ? (
            <>
              {showImage ? (
                <Image
                  source={imageUri}
                  style={imageFit === 'contain' ? styles.containedImage : StyleSheet.absoluteFill}
                  contentFit={imageFit}
                  transition={120}
                  recyclingKey={imageUri}
                  cachePolicy="memory-disk"
                  onError={() => setImageFailed(true)}
                />
              ) : (
                <View style={styles.posterFallback}>
                  <Text style={styles.posterLetter}>{title.charAt(0).toUpperCase()}</Text>
                </View>
              )}
              {titleBelow ? null : (
                <LinearGradient
                  colors={['transparent', 'rgba(0,0,0,0.85)']}
                  style={styles.posterFooter}
                  pointerEvents="none"
                >
                  <Text style={[styles.posterTitle, isTV && styles.posterTitleTV]} numberOfLines={2}>
                    {title}
                  </Text>
                  {subtitle ? (
                    <Text style={styles.posterSubtitle} numberOfLines={1}>
                      {subtitle}
                    </Text>
                  ) : null}
                </LinearGradient>
              )}
              {rating && rating > 0 ? (
                <View style={[styles.rating, isTV && styles.ratingTV]} accessibilityLabel={`Note ${rating.toFixed(1)} sur 10`}>
                  <Text style={[styles.ratingText, isTV && styles.ratingTextTV]}>★ {rating.toFixed(1)}</Text>
                </View>
              ) : null}
              {badge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{badge}</Text>
                </View>
              ) : null}
              {progress && progress > 0 ? (
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${Math.min(1, progress) * 100}%` },
                      progressColor ? { backgroundColor: progressColor } : null,
                    ]}
                  />
                </View>
              ) : null}
            </>
          ) : (
            <>
              <View style={styles.thumb}>
                <Text style={styles.thumbText}>{title.charAt(0)}</Text>
              </View>
              <View style={styles.texts}>
                <Text style={[styles.title, isTV && styles.titleTV]} numberOfLines={1}>
                  {title}
                </Text>
                {subtitle ? (
                  <Text style={[styles.subtitle, isTV && styles.subtitleTV]} numberOfLines={2}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>
            </>
          )}
        </Animated.View>
        {isPoster && titleBelow ? (
          <View style={styles.below}>
            <Text
              style={[styles.belowTitle, isTV && styles.belowTitleTV, focused && styles.belowTitleFocused]}
              numberOfLines={1}
            >
              {title}
            </Text>
            {subtitle ? (
              <Text style={[styles.belowSubtitle, isTV && styles.belowTitleTV]} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        ) : null}
        </>
      )}
    </Pressable>
  );
}, areCardPropsEqual);

const styles = StyleSheet.create({
  card: {
    flex: 1,
    borderRadius: 16,
    padding: 16,
    borderWidth: 3,
    borderColor: 'transparent',
    overflow: 'hidden',
  },
  poster: {
    padding: 0,
    borderRadius: 12,
    justifyContent: 'flex-end',
  },
  focused: {
    borderColor: FOCUS_COLOR,
    // Halo lumineux (iOS/tvOS : shadow, Android : elevation + bordure)
    shadowColor: FOCUS_COLOR,
    shadowOpacity: 0.9,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 0 },
    elevation: 16,
  },
  pressed: {
    opacity: 0.85,
  },
  thumb: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  thumbText: {
    color: '#fff',
    fontSize: 24,
    fontWeight: '700',
  },
  texts: {
    gap: 4,
  },
  title: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  titleTV: {
    fontSize: 24,
  },
  subtitle: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 14,
  },
  subtitleTV: {
    fontSize: 18,
  },
  containedImage: {
    position: 'absolute',
    top: 12,
    left: 16,
    right: 16,
    bottom: 34,
  },
  posterFallback: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterLetter: {
    color: 'rgba(255,255,255,0.5)',
    fontSize: 48,
    fontWeight: '800',
  },
  posterFooter: {
    paddingHorizontal: 8,
    paddingTop: 28,
    paddingBottom: 8,
  },
  posterTitle: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  posterTitleTV: {
    fontSize: 15,
  },
  below: {
    paddingHorizontal: 2,
  },
  belowTitle: {
    height: POSTER_TITLE_HEIGHT.mobile,
    lineHeight: POSTER_TITLE_HEIGHT.mobile,
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  belowTitleTV: {
    height: POSTER_TITLE_HEIGHT.tv,
    lineHeight: POSTER_TITLE_HEIGHT.tv,
    fontSize: 13,
  },
  belowTitleFocused: {
    color: FOCUS_COLOR,
    fontWeight: '800',
  },
  belowSubtitle: {
    height: POSTER_TITLE_HEIGHT.mobile,
    lineHeight: POSTER_TITLE_HEIGHT.mobile,
    color: 'rgba(255,255,255,0.6)',
    fontSize: 11,
  },
  posterSubtitle: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 11,
  },
  badge: {
    position: 'absolute',
    top: 6,
    right: 6,
    // Badges longs (« ✓ Disponible dans votre catalogue ») : retour à la ligne.
    maxWidth: '86%',
    backgroundColor: 'rgba(16,185,129,0.95)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  rating: {
    position: 'absolute',
    top: 6,
    left: 6,
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  ratingTV: {
    top: 8,
    left: 8,
    paddingHorizontal: 7,
  },
  ratingText: {
    color: '#FFD54F',
    fontSize: 11,
    fontWeight: '800',
  },
  ratingTextTV: {
    fontSize: 13,
  },
  badgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '800',
  },
  progressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  progressFill: {
    height: '100%',
    backgroundColor: '#EF4444',
  },
});
