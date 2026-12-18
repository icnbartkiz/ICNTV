import { memo, useEffect, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, TVFocusGuideView, View, type HostInstance } from 'react-native';

import { Focusable } from '@/components/Focusable';
import { FocusableCard } from '@/components/FocusableCard';
import { requestFocus } from '@/components/player/tvFocus';
import { openActionMenu, type MenuAction } from '@/components/ui/ActionMenu';
import { useFrozenOrder } from '@/hooks/useFrozenOrder';
import { useStableCallback } from '@/hooks/useStableCallback';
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
  /**
   * Carte retirable (« Reprendre la lecture », « Chaînes favorites ») : bouton ✕
   * sur mobile, mini-menu à l'appui long (doigt ou OK). Le focus D-Pad passe à
   * la carte voisine (ou au titre de la ligne si elle se vide).
   */
  onRemove?: () => void;
  /** Libellé de l'action de retrait (« Retirer de Reprendre la lecture »). */
  removeLabel?: string;
  /** Actions supplémentaires du mini-menu (« Ouvrir la fiche »…). */
  menuActions?: MenuAction[];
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
  /** Ligne vidée par un retrait : affichée avec ce message (cible du focus) au lieu de disparaître. */
  emptyLabel?: string;
  /** Le dernier élément vient d'être retiré. Identité stable attendue. */
  onEmptied?: (rowKey: string) => void;
  /**
   * Ordre figé tant que le focus est dans la ligne (données encore en cours de
   * fusion) : aucune carte ne saute sous le focus D-Pad.
   */
  freezeWhileFocused?: boolean;
}

const SIZES = {
  poster: { tv: { w: 170, h: 255 }, mobile: { w: 112, h: 168 } },
  landscape: { tv: { w: 300, h: 169 }, mobile: { w: 208, h: 117 } },
} as const;
const GAP_TV = 22;
const GAP_MOBILE = 10;
const META_DELAY_MS = 600;
/** Tentatives de focus après un retrait (la liste est redessinée entre-temps). */
const FOCUS_RETRY_MS = [0, 120, 320];
const IS_TV = Platform.isTV;
/** Délai avant de considérer que le focus a quitté la ligne (passage d'une carte à l'autre). */
const ROW_BLUR_MS = 80;
const cardKey = (c: RowCard) => c.key;

/**
 * Ligne horizontale façon Netflix. Sur TV : la carte focalisée est centrée
 * horizontalement, zoomée avec halo (FocusableCard) et ses métadonnées
 * s'affichent sous le titre de la ligne.
 */
export const MediaRow = memo(function MediaRow({
  rowKey,
  title,
  cards: incoming,
  variant,
  isTV,
  onRowFocus,
  emptyLabel,
  onEmptied,
  freezeWhileFocused = false,
}: MediaRowProps) {
  /** Focus D-Pad (ou toucher) dans la ligne ; le délai absorbe le passage d'une carte à l'autre. */
  const [rowFocused, setRowFocused] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
  }, []);
  const cards = useFrozenOrder(incoming, freezeWhileFocused && rowFocused, cardKey);
  const listRef = useRef<FlatList<RowCard>>(null);
  /** Vues des cartes (focus impératif) et du titre de ligne vide. */
  const cardRefs = useRef(new Map<string, HostInstance>());
  const emptyRef = useRef<HostInstance>(null);
  const registerCard = useStableCallback((key: string, node: HostInstance | null) => {
    if (node) cardRefs.current.set(key, node);
    else cardRefs.current.delete(key);
  });

  /** Retire la carte puis donne le focus à sa voisine (jamais au menu latéral). */
  const removeCard = useStableCallback((key: string) => {
    const index = cards.findIndex((c) => c.key === key);
    const card = cards[index];
    if (!card?.onRemove) return;
    const neighbour = cards[index + 1] ?? cards[index - 1];
    card.onRemove();
    if (!neighbour) onEmptied?.(rowKey);
    if (!IS_TV) return;
    for (const ms of FOCUS_RETRY_MS) {
      setTimeout(() => {
        const node = neighbour ? cardRefs.current.get(neighbour.key) : emptyRef.current;
        if (node) requestFocus({ current: node });
      }, ms);
    }
  });

  /** Appui long : mini-menu (retrait + actions de la carte), sinon action propre de la carte. */
  const longPress = useStableCallback((key: string) => {
    const card = cards.find((c) => c.key === key);
    if (!card) return;
    if (!card.onRemove) {
      card.onLongPress?.();
      return;
    }
    openActionMenu(card.title, [
      { label: card.removeLabel ?? '✕ Retirer', destructive: true, onPress: () => removeCard(key) },
      ...(card.menuActions ?? []),
    ]);
  });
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

  if (cards.length === 0) {
    if (!emptyLabel) return null;
    // Ligne vidée par un retrait : son titre reste focusable (le focus ne saute pas au menu latéral).
    return (
      <View style={styles.root}>
        <Focusable ref={emptyRef} onPress={() => undefined} focusScale={1} accessibilityLabel={`${title} : ${emptyLabel}`} style={[styles.header, isTV && styles.headerTV, styles.emptyHeader]}>
          <Text style={[styles.title, isTV && styles.titleTV]} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.preview} numberOfLines={1}>
            {emptyLabel}
          </Text>
        </Focusable>
      </View>
    );
  }

  const onCardFocus = (index: number, key: string) => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    if (freezeWhileFocused) setRowFocused(true);
    setFocusedKey(key);
    onRowFocus?.(rowKey);
    if (isTV) listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  };

  const onCardBlur = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = setTimeout(() => setRowFocused(false), ROW_BLUR_MS);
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
          <View>
          <FocusableCard
            ref={(node) => registerCard(item.key, node)}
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
            onLongPress={item.onLongPress || item.onRemove ? () => longPress(item.key) : undefined}
            onFocus={() => onCardFocus(index, item.key)}
            onBlur={freezeWhileFocused ? onCardBlur : undefined}
            style={{ width: size.w, height: size.h }}
          />
          {/* Mobile : petit ✕ discret en haut à droite (TV : appui long sur OK). */}
          {item.onRemove && !isTV ? (
            <Pressable
              onPress={() => removeCard(item.key)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`${item.removeLabel ?? 'Retirer'} : ${item.title}`}
              style={styles.remove}
            >
              <Text style={styles.removeText}>✕</Text>
            </Pressable>
          ) : null}
          </View>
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
  emptyHeader: {
    paddingVertical: 10,
    borderRadius: 10,
  },
  remove: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
  removeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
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
