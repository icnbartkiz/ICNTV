import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';

import { Button } from '@/components/Button';
import { TrendingPlaylistChips, type PlaylistChoice } from '@/components/home/TrendingPlaylistChips';
import type { DiscoveryItem } from '@/services/discovery';
import { colors } from '@/theme';
import { optimizeImageUrl } from '@/utils/imageUrl';
import { formatDuration } from '@/utils/mediaTitle';

const AUTOPLAY_MS = 8000;
/** Fondu croisé entre deux slides (natif, 60 FPS sur Android TV). */
const CROSSFADE_MS = 450;
/** Délai avant de considérer que le focus a quitté le hero (passage d'un bouton à l'autre). */
const HERO_BLUR_MS = 80;

/** Calque du fondu croisé : une slide et son opacité propre. */
interface Layer {
  slide: DiscoveryItem;
  opacity: Animated.Value;
}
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
  /** Sélecteur de source (coin supérieur droit), affiché dès 2 playlists. Callback stable attendu. */
  sourceChoices?: PlaylistChoice[];
  sourceValue?: string;
  sourceAllValue?: string;
  onSourceChange?: (playlistId: string) => void;
}

/**
 * Bannière vedette plein écran : backdrop (w780), dégradé cinéma, actions
 * immédiates. Mémoïsée : la navigation D-Pad dans les lignes de l'accueil ne la
 * redessine pas (callbacks stables fournis par l'écran).
 */
export const HeroBanner = memo(function HeroBanner({
  slides: incomingSlides,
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
  sourceChoices,
  sourceValue,
  sourceAllValue = 'all',
  onSourceChange,
}: HeroBannerProps) {
  /** Focus D-Pad sur un bouton ou une puce du hero : la slide ne change jamais sous les yeux. */
  const [heroFocused, setHeroFocused] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (blurTimer.current) clearTimeout(blurTimer.current);
    },
    [],
  );
  const focusHero = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    setHeroFocused(true);
    onFocusHero?.();
  };
  const blurHero = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = setTimeout(() => setHeroFocused(false), HERO_BLUR_MS);
  };
  const stopped = paused || heroFocused;

  // Liste déjà figée en amont (`useHomeFeed`) : seul un changement de source la remplace,
  // même quand une puce a le focus.
  const slides = incomingSlides;
  /** Slide affichée, suivie par sa clé : elle reste à l'écran quand la liste est rafraîchie. */
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // Focus initial appliqué une seule fois : dès que le bouton Lecture l'a reçu,
  // `hasTVPreferredFocus` repasse à false et ne revient jamais (changement de
  // slide, nouveau rendu, retour sur l'écran).
  const [initialFocusDone, setInitialFocusDone] = useState(false);
  const count = slides.length;
  const found = slides.findIndex((s) => s.key === activeKey);
  const index = found >= 0 ? found : 0;
  const current = count > 0 ? slides[index] : null;

  // Fondu croisé : la nouvelle slide (calque du dessus, opacité 0 → 1) recouvre
  // l'ancienne, qui reste visible dessous : jamais d'écran noir ni d'image qui saute.
  const [layers, setLayers] = useState<{ top: Layer | null; under: Layer | null }>(() => ({
    top: current ? { slide: current, opacity: new Animated.Value(1) } : null,
    under: null,
  }));
  if (current && layers.top?.slide.key !== current.key) {
    setLayers({ under: layers.top, top: { slide: current, opacity: new Animated.Value(layers.top ? 0 : 1) } });
  } else if (current && layers.top && layers.top.slide !== current) {
    // Même slide, données enrichies (backdrop HD, synopsis) : mise à jour sur place.
    setLayers({ ...layers, top: { ...layers.top, slide: current } });
  }

  useEffect(() => {
    const { top, under } = layers;
    if (!top || !under) return;
    const animation = Animated.timing(top.opacity, { toValue: 1, duration: CROSSFADE_MS, useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished) setLayers((l) => (l.top?.slide.key === top.slide.key ? { ...l, under: null } : l));
    });
    return () => animation.stop();
  }, [layers]);

  const goTo = (next: number) => {
    const target = slides[next];
    if (target) setActiveKey(target.key);
  };

  // Carrousel discret : slide suivante toutes les 8 s, sauf pendant une interaction ou un focus sur le hero.
  useEffect(() => {
    if (stopped || count < 2) return;
    const timer = setTimeout(() => setActiveKey(slides[(index + 1) % count].key), AUTOPLAY_MS);
    return () => clearTimeout(timer);
  }, [stopped, count, index, slides]);

  if (!current || !layers.top) return null;

  /** Libellé propre à chaque calque (l'ancienne slide garde le sien pendant le fondu). */
  const labelOf = (s: DiscoveryItem) =>
    source === 'trending'
      ? `🔥 TENDANCE N°${Math.max(1, slides.findIndex((x) => x.key === s.key) + 1)}`
      : '✨ NOUVEAUTÉ DANS VOTRE CATALOGUE';

  return (
    <View style={[styles.root, { height }]}>
      {layers.under ? <HeroSlide layer={layers.under} label={labelOf(layers.under.slide)} isTV={isTV} /> : null}
      <HeroSlide layer={layers.top} label={labelOf(layers.top.slide)} isTV={isTV} />

      {/* Actions hors de l'animation : le focus D-Pad reste stable pendant le carrousel. */}
      <View style={[styles.actions, isTV && styles.actionsTV]}>
        <HeroButton
          label="▶ Lecture"
          onPress={() => onPlay(current)}
          preferred={isTV && takeInitialFocus && !initialFocusDone}
          onFocus={() => {
            if (!initialFocusDone) setInitialFocusDone(true);
            focusHero();
          }}
          onBlur={blurHero}
        />
        <HeroButton
          label="ℹ Infos / Casting"
          variant="secondary"
          onPress={() => onInfo(current)}
          onFocus={focusHero}
          onBlur={blurHero}
        />
        <HeroButton
          label={inList(current.key) ? '✓ Ma Liste' : '+ Ma Liste'}
          variant="secondary"
          onPress={() => onToggleList(current)}
          onFocus={focusHero}
          onBlur={blurHero}
        />
        <HeroButton label="🎲 Surprends-moi" variant="secondary" onPress={onSurprise} onFocus={focusHero} onBlur={blurHero} />
      </View>

      {/* Source « À la une » : coin supérieur droit, hors des calques animés (focus stable). */}
      {sourceChoices && sourceChoices.length >= 2 && sourceValue && onSourceChange ? (
        <View style={[styles.source, isTV && styles.sourceTV]}>
          <TrendingPlaylistChips
            value={sourceValue}
            allValue={sourceAllValue}
            choices={sourceChoices}
            isTV={isTV}
            onChange={onSourceChange}
            onFocus={focusHero}
            onBlur={blurHero}
            label="À la une :"
            overlay
          />
        </View>
      ) : null}

      {count > 1 ? (
        <View style={[styles.dots, isTV && styles.dotsTV]}>
          {slides.map((s, i) => (
            <Pressable
              key={s.key}
              focusable={false}
              onPress={() => goTo(i)}
              hitSlop={8}
              accessibilityLabel={`Afficher ${s.title}`}
              style={[styles.dot, i === index && styles.dotActive]}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
});

/** Visuel d'une slide (image, dégradés, textes). Mémoïsé : seul le calque qui change est redessiné. */
const HeroSlide = memo(function HeroSlide({ layer, label, isTV }: { layer: Layer; label: string; isTV: boolean }) {
  const { slide: current, opacity } = layer;
  const meta = useMemo(
    () =>
      [
        current.year ? String(current.year) : null,
        current.rating ? `★ ${current.rating.toFixed(1)}` : null,
        formatDuration(current.durationMin),
        current.kind === 'series' ? 'Série' : 'Film',
        current.hd ? 'HD' : null,
      ].filter(Boolean),
    [current],
  );
  const image = current.backdrop ? optimizeImageUrl(current.backdrop, 'backdrop') : optimizeImageUrl(current.poster, 'poster');

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity }]}>
      {image ? (
        <Image
          source={image}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          contentPosition="top"
          // Le fondu croisé est fait par le calque : aucune transition d'image en plus.
          transition={0}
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
          <Text style={[styles.overview, isTV && styles.overviewTV]} numberOfLines={3}>
            {current.overview}
          </Text>
        ) : null}
      </View>
    </Animated.View>
  );
});

function HeroButton({
  label,
  onPress,
  variant = 'primary',
  preferred,
  onFocus,
  onBlur,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  preferred?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  return (
    <Button
      label={label}
      onPress={onPress}
      variant={variant}
      hasTVPreferredFocus={preferred}
      onFocus={onFocus}
      onBlur={onBlur}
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
  source: {
    position: 'absolute',
    top: 10,
    right: 16,
    left: '35%',
    alignItems: 'flex-end',
  },
  sourceTV: {
    top: 18,
    right: 64,
    left: '45%',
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
