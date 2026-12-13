import { memo, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';

import { FocusableCard } from '@/components/FocusableCard';
import { colors } from '@/theme';
import { LIST_PERFORMANCE } from '@/utils/listPerformance';

export interface RowCard {
  key: string;
  title: string;
  subtitle?: string;
  image?: string;
  imageFit?: 'cover' | 'contain';
  badge?: string;
  /** Note sur 10 (badge « ★ 8.2 »). */
  rating?: number;
  progress?: number;
  /** Métadonnées affichées au focus D-Pad (note, année…). */
  meta?: string;
  /** Métadonnées complémentaires chargées au focus prolongé (durée…). */
  loadMeta?: () => Promise<string | undefined>;
  onPress: () => void;
  onLongPress?: () => void;
}

interface MediaRowProps {
  /** Identifiant de la ligne, renvoyé à `onRowFocus` (callback stable côté écran). */
  rowKey: string;
  title: string;
  cards: RowCard[];
  variant: 'poster' | 'landscape';
  isTV: boolean;
  /** Une carte de la ligne reçoit le focus : la page centre la ligne. Identité stable attendue. */
  onRowFocus?: (rowKey: string) => void;
}

const SIZES = {
  poster: { tv: { w: 170, h: 255 }, mobile: { w: 112, h: 168 } },
  landscape: { tv: { w: 300, h: 169 }, mobile: { w: 208, h: 117 } },
} as const;
const GAP_TV = 22;
const GAP_MOBILE = 10;
const META_DELAY_MS = 600;

/**
 * Ligne horizontale façon Netflix. Sur TV : la carte focalisée est centrée
 * horizontalement, zoomée avec halo (FocusableCard) et ses métadonnées
 * s'affichent sous le titre de la ligne.
 */
export const MediaRow = memo(function MediaRow({ rowKey, title, cards, variant, isTV, onRowFocus }: MediaRowProps) {
  const listRef = useRef<FlatList<RowCard>>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [extraMeta, setExtraMeta] = useState<Record<string, string>>({});
  const size = SIZES[variant][isTV ? 'tv' : 'mobile'];
  const gap = isTV ? GAP_TV : GAP_MOBILE;
  const padding = isTV ? 64 : 16;

  const focused = cards.find((c) => c.key === focusedKey);

  // Focus prolongé : charge la durée (fiche détaillée, mise en cache).
  useEffect(() => {
    if (!focused?.loadMeta || extraMeta[focused.key] !== undefined) return;
    const { key, loadMeta } = focused;
    let active = true;
    const timer = setTimeout(() => {
      void loadMeta()
        .then((meta) => active && setExtraMeta((prev) => ({ ...prev, [key]: meta ?? '' })))
        .catch(() => undefined);
    }, META_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [focused, extraMeta]);

  if (cards.length === 0) return null;

  const onCardFocus = (index: number, key: string) => {
    setFocusedKey(key);
    onRowFocus?.(rowKey);
    if (isTV) listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  };

  const previewMeta = focused
    ? [focused.meta, extraMeta[focused.key]].filter((m) => !!m).join('  ·  ')
    : '';

  return (
    <View style={styles.root}>
      <View style={[styles.header, isTV && styles.headerTV]}>
        <Text style={[styles.title, isTV && styles.titleTV]} numberOfLines={1}>
          {title}
        </Text>
        {isTV && focused ? (
          <Text style={styles.preview} numberOfLines={1}>
            {focused.title}
            {previewMeta ? `  ·  ${previewMeta}` : ''}
          </Text>
        ) : null}
      </View>
      {/* TV : en revenant sur la ligne, le focus retrouve la dernière carte visitée. */}
      <TVFocusGuideView autoFocus={isTV}>
      <FlatList
        ref={listRef}
        horizontal
        data={cards}
        keyExtractor={(c) => c.key}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.list, { gap }, isTV && styles.listTV]}
        getItemLayout={(_, index) => ({ length: size.w + gap, offset: padding + (size.w + gap) * index, index })}
        {...LIST_PERFORMANCE}
        onScrollToIndexFailed={() => undefined}
        renderItem={({ item, index }) => (
          <FocusableCard
            variant="poster"
            isTV={isTV}
            title={item.title}
            subtitle={item.subtitle}
            imageUri={item.image}
            imageFit={item.imageFit}
            imageSize={variant === 'landscape' ? 'backdrop' : 'poster'}
            badge={item.badge}
            rating={item.rating}
            progress={item.progress}
            progressColor="#00D2FF"
            color={colors.surfaceAlt}
            onPress={item.onPress}
            onLongPress={item.onLongPress}
            onFocus={() => onCardFocus(index, item.key)}
            style={{ width: size.w, height: size.h }}
          />
        )}
      />
      </TVFocusGuideView>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 14,
    paddingHorizontal: 16,
  },
  headerTV: {
    paddingHorizontal: 64,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '800',
    flexShrink: 0,
    maxWidth: '60%',
  },
  titleTV: {
    fontSize: 24,
  },
  preview: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 15,
  },
  list: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  listTV: {
    paddingHorizontal: 64,
    // Place pour le zoom + halo de la carte focalisée.
    paddingVertical: 18,
  },
});
