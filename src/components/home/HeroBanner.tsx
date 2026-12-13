import { memo, useEffect, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { Button } from '@/components/Button';
import type { DiscoveryItem } from '@/services/discovery';
import { colors } from '@/theme';
import { optimizeImageUrl } from '@/utils/imageUrl';
import { formatDuration } from '@/utils/mediaTitle';

const AUTOPLAY_MS = 8000;
const BRAND_BG = '#0B0F19';

interface HeroBannerProps {
  slides: DiscoveryItem[];
  /** Origine des slides : tendances TMDB ou derniers ajouts. */
  source: 'trending' | 'latest';
  isTV: boolean;
  height: number;
  /** Carrousel suspendu (navigation D-Pad, toucher, écran masqué). */
  paused: boolean;
  inList: (key: string) => boolean;
  onPlay: (item: DiscoveryItem) => void;
  onInfo: (item: DiscoveryItem) => void;
  onToggleList: (item: DiscoveryItem) => void;
  onSurprise: () => void;
  onFocusHero?: () => void;
  /**
   * Le bouton Lecture prend le focus D-Pad à l'arrivée sur l'accueil. Désactivé
   * ensuite pour ne pas voler le focus au retour d'une fiche.
   */
  takeInitialFocus?: boolean;
}

/**
 * Bannière vedette plein écran : backdrop (w780), dégradé cinéma, actions
 * immédiates. Mémoïsée : la navigation D-Pad dans les lignes de l'accueil ne la
 * redessine pas (callbacks stables fournis par l'écran).
 */
export const HeroBanner = memo(function HeroBanner({
  slides,
  source,
  isTV,
  height,
  paused,
  inList,
  onPlay,
  onInfo,
  onToggleList,
  onSurprise,
  onFocusHero,
  takeInitialFocus = true,
}: HeroBannerProps) {
  const [index, setIndex] = useState(0);
  // Focus initial appliqué une seule fois : dès que le bouton Lecture l'a reçu,
  // `hasTVPreferredFocus` repasse à false et ne revient jamais (changement de
  // slide, nouveau rendu, retour sur l'écran).
  const [initialFocusDone, setInitialFocusDone] = useState(false);
  const [fade] = useState(() => new Animated.Value(1));
  const count = slides.length;
  const current = count > 0 ? slides[index % count] : null;

  const goTo = (next: number) => {
    Animated.timing(fade, { toValue: 0, duration: 260, useNativeDriver: true }).start(() => {
      setIndex(next);
      Animated.timing(fade, { toValue: 1, duration: 420, useNativeDriver: true }).start();
    });
  };

  // Carrousel discret : slide suivante toutes les 8 s, sauf pendant une interaction.
  useEffect(() => {
    if (paused || count < 2) return;
    const timer = setTimeout(() => goTo((index + 1) % count), AUTOPLAY_MS);
    return () => clearTimeout(timer);
    // goTo ne dépend que de valeurs stables (Animated.Value).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, count, index]);

  if (!current) return null;

  const meta = [
    current.year ? String(current.year) : null,
    current.rating ? `★ ${current.rating.toFixed(1)}` : null,
    formatDuration(current.durationMin),
    current.kind === 'series' ? 'Série' : 'Film',
    current.hd ? 'HD' : null,
  ].filter(Boolean);
  const label =
    source === 'trending' ? `🔥 TENDANCE N°${(index % count) + 1}` : '✨ NOUVEAUTÉ DANS VOTRE CATALOGUE';
  const image = current.backdrop ? optimizeImageUrl(current.backdrop, 'backdrop') : optimizeImageUrl(current.poster, 'poster');

  return (
    <View style={[styles.root, { height }]}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
        {image ? (
          <Image
            source={image}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            contentPosition="top"
            transition={Platform.isTV ? 0 : 300}
            cachePolicy="memory-disk"
            // Affiche seule (pas de backdrop) : floutée en fond.
            blurRadius={current.backdrop ? 0 : 24}
          />
        ) : null}
        {/* Dégradé cinéma : se fond dans le fond de l'app en bas et à gauche. */}
        <LinearGradient
          colors={['rgba(11,15,25,0.15)', 'rgba(11,15,25,0.55)', BRAND_BG]}
          locations={[0, 0.6, 1]}
          style={StyleSheet.absoluteFill}
        />
        <LinearGradient
          colors={['rgba(11,15,25,0.92)', 'rgba(11,15,25,0.55)', 'transparent']}
          locations={[0, 0.45, 0.8]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={StyleSheet.absoluteFill}
        />

        <View style={[styles.content, isTV && styles.contentTV]}>
          <Text style={styles.label}>{label}</Text>
          <Text style={[styles.title, isTV && styles.titleTV]} numberOfLines={2}>
            {current.title}
          </Text>
          {meta.length > 0 ? <Text style={styles.meta}>{meta.join('  ·  ')}</Text> : null}
          {current.genres.length > 0 ? (
            <View style={styles.genres}>
              {current.genres.slice(0, 4).map((g) => (
                <Text key={g} style={styles.genre}>
                  {g}
                </Text>
              ))}
            </View>
          ) : null}
          {current.overview ? (
            <Text style={[styles.overview, isTV && styles.overviewTV]} numberOfLines={isTV ? 3 : 3}>
              {current.overview}
            </Text>
          ) : null}
        </View>
      </Animated.View>

      {/* Actions hors de l'animation : le focus D-Pad reste stable pendant le carrousel. */}
      <View style={[styles.actions, isTV && styles.actionsTV]}>
        <HeroButton
          label="▶ Lecture"
          onPress={() => onPlay(current)}
          preferred={isTV && takeInitialFocus && !initialFocusDone}
          onFocus={() => {
            if (!initialFocusDone) setInitialFocusDone(true);
            onFocusHero?.();
          }}
        />
        <HeroButton label="ℹ Infos / Casting" variant="secondary" onPress={() => onInfo(current)} onFocus={onFocusHero} />
        <HeroButton
          label={inList(current.key) ? '✓ Ma Liste' : '+ Ma Liste'}
          variant="secondary"
          onPress={() => onToggleList(current)}
          onFocus={onFocusHero}
        />
        <HeroButton label="🎲 Surprends-moi" variant="secondary" onPress={onSurprise} onFocus={onFocusHero} />
      </View>

      {count > 1 ? (
        <View style={[styles.dots, isTV && styles.dotsTV]}>
          {slides.map((s, i) => (
            <Pressable
              key={s.key}
              focusable={false}
              onPress={() => goTo(i)}
              hitSlop={8}
              accessibilityLabel={`Afficher ${s.title}`}
              style={[styles.dot, i === index % count && styles.dotActive]}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
});

function HeroButton({
  label,
  onPress,
  variant = 'primary',
  preferred,
  onFocus,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  preferred?: boolean;
  onFocus?: () => void;
}) {
  return (
    <Button
      label={label}
      onPress={onPress}
      variant={variant}
      hasTVPreferredFocus={preferred}
      onFocus={onFocus}
      style={variant === 'secondary' ? styles.secondary : undefined}
    />
  );
}

const styles = StyleSheet.create({
  root: {
    width: '100%',
    backgroundColor: BRAND_BG,
    overflow: 'hidden',
  },
  content: {
    position: 'absolute',
    left: 16,
    right: 16,
    // Mobile : place pour deux rangées de boutons.
    bottom: 150,
    gap: 8,
    maxWidth: 760,
  },
  contentTV: {
    left: 64,
    bottom: 120,
    maxWidth: 900,
  },
  label: {
    color: '#00D2FF',
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 2,
  },
  title: {
    color: colors.text,
    fontSize: 30,
    fontWeight: '900',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 12,
  },
  titleTV: {
    fontSize: 52,
  },
  meta: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  genres: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  genre: {
    color: colors.text,
    fontSize: 12,
    backgroundColor: 'rgba(255,255,255,0.14)',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  overview: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 14,
    lineHeight: 20,
  },
  overviewTV: {
    fontSize: 18,
    lineHeight: 26,
  },
  actions: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 28,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  actionsTV: {
    left: 64,
    bottom: 40,
    gap: 14,
  },
  secondary: {
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  dots: {
    position: 'absolute',
    right: 16,
    bottom: 10,
    flexDirection: 'row',
    gap: 6,
  },
  dotsTV: {
    right: 64,
    bottom: 24,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  dotActive: {
    width: 22,
    backgroundColor: '#00D2FF',
  },
});
