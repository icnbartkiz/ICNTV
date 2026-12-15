import { useEffect, useRef, type ReactNode } from 'react';
import { BackHandler, Platform, StyleSheet, Text, ToastAndroid, View } from 'react-native';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Focusable } from '@/components/Focusable';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import { useActiveProfileOrNull, useProfileActions } from '@/context/ProfileContext';
import { colors } from '@/theme';

export type TabName = 'home' | 'search' | 'live' | 'movies' | 'series' | 'lists' | 'playlists' | 'settings';

interface NavItem {
  name: TabName;
  icon: string;
  label: string;
  /** Libellé court, toujours visible sous l'icône du rail TV. */
  short: string;
}

const ITEMS: Record<TabName, NavItem> = {
  home: { name: 'home', icon: '🏠', label: 'À la une', short: 'Accueil' },
  search: { name: 'search', icon: '🔍', label: 'Recherche', short: 'Recherche' },
  live: { name: 'live', icon: '📺', label: 'Direct', short: 'Direct' },
  movies: { name: 'movies', icon: '🎬', label: 'Films', short: 'Films' },
  series: { name: 'series', icon: '🎞️', label: 'Séries', short: 'Séries' },
  lists: { name: 'lists', icon: '❤️', label: 'Mes listes (favoris, à regarder plus tard)', short: 'Mes listes' },
  playlists: { name: 'playlists', icon: '📂', label: 'Playlists', short: 'Playlists' },
  settings: { name: 'settings', icon: '⚙️', label: 'Paramètres', short: 'Réglages' },
};

/** Mobile : toutes les destinations, libellés courts (même ordre que le rail TV). */
const MOBILE_ORDER: TabName[] = ['home', 'search', 'live', 'movies', 'series', 'lists', 'playlists', 'settings'];
/** Android TV : rail latéral complet. */
const TV_ORDER: TabName[] = ['home', 'search', 'live', 'movies', 'series', 'lists', 'playlists', 'settings'];

/** Largeur fixe et permanente du rail TV : aucun re-layout au focus. */
const RAIL_WIDTH = 84;
const EXIT_DELAY_MS = 2000;
interface AppNavBarProps extends Omit<BottomTabBarProps, 'insets'> {
  isTV: boolean;
  /** Les onglets sont l'écran affiché (pas de fiche / lecteur par-dessus). */
  active: boolean;
}

/**
 * Navigation principale : barre inférieure (mobile, safe area incluse) ou rail
 * latéral de largeur fixe (Android TV, accessible par la flèche Gauche). Gère aussi
 * le bouton Retour sur les onglets : onglet précédent, puis « À la une », puis
 * « Appuyez encore pour quitter ».
 */
export function AppNavBar({ state, emitter, navigateToTab, isTV, active }: AppNavBarProps) {
  const activeProfile = useActiveProfileOrNull();
  const { signOut } = useProfileActions();
  // Encoche / barre de gestes ou boutons système Android (edge-to-edge).
  const insets = useSafeAreaInsets();
  const current = state.routes[state.index]?.name as TabName;
  const history = useRef<TabName[]>([]);
  const lastBackAt = useRef(0);

  const goTo = (name: TabName) => {
    const route = state.routes.find((r) => r.name === name);
    if (!route) return;
    const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    if (name !== current && !event.defaultPrevented) navigateToTab(route.key);
  };

  // Historique des onglets visités (un onglet n'y figure qu'une fois).
  useEffect(() => {
    const h = history.current;
    if (h[h.length - 1] !== current) history.current = [...h.filter((n) => n !== current), current];
  }, [current]);

  // Retour : jamais vers « Qui regarde ? » par erreur.
  const goToRef = useRef(goTo);
  useEffect(() => {
    goToRef.current = goTo;
  });
  useEffect(() => {
    if (!active || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      const h = history.current;
      if (h.length > 1) {
        history.current = h.slice(0, -1);
        goToRef.current(h[h.length - 2]);
        return true;
      }
      if (current !== 'home') {
        history.current = [];
        goToRef.current('home');
        return true;
      }
      const now = Date.now();
      if (now - lastBackAt.current < EXIT_DELAY_MS) {
        BackHandler.exitApp();
        return true;
      }
      lastBackAt.current = now;
      ToastAndroid.show('Appuyez encore sur Retour pour quitter ICNTV', ToastAndroid.SHORT);
      return true;
    });
    return () => subscription.remove();
  }, [active, current]);

  return isTV ? (
    <TvRail current={current} onSelect={goTo} onProfile={signOut} profileAvatar={activeProfile?.avatar} profileName={activeProfile?.name} />
  ) : (
    <View
      accessibilityRole="tablist"
      style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 6), paddingLeft: insets.left, paddingRight: insets.right }]}
    >
      {MOBILE_ORDER.map((name) => {
        const item = ITEMS[name];
        const selected = current === name;
        return (
          <Focusable
            key={name}
            onPress={() => goTo(name)}
            focusScale={1}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={item.label}
            style={styles.bottomItem}
          >
            <Text style={[styles.bottomIcon, !selected && styles.dimmed]}>{item.icon}</Text>
            <Text
              style={[styles.bottomLabel, selected && styles.bottomLabelActive]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {item.short}
            </Text>
            {selected ? <View style={styles.bottomIndicator} /> : null}
          </Focusable>
        );
      })}
    </View>
  );
}

// --- Rail Android TV ---------------------------------------------------------------

/**
 * Rail de largeur fixe (84 px) : icône + libellé court toujours visibles. Le
 * focus ne change ni la largeur ni la hauteur d'un élément (fond, bordure et
 * zoom de l'icône seulement) : aucun re-layout, donc aucune perte de focus.
 * Aucun élément n'a `hasTVPreferredFocus` : le focus initial va au contenu.
 */
function TvRail({
  current,
  onSelect,
  onProfile,
  profileAvatar,
  profileName,
}: {
  current: TabName;
  onSelect: (name: TabName) => void;
  onProfile: () => void;
  profileAvatar?: { emoji: string; color: string };
  profileName?: string;
}) {
  const row = (
    key: string,
    icon: (focused: boolean) => ReactNode,
    short: string,
    label: string,
    selected: boolean,
    onPress: () => void,
  ) => (
    <Focusable
      key={key}
      onPress={onPress}
      focusScale={1}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      style={[styles.railItem, selected && styles.railItemActive]}
      focusedStyle={styles.railItemFocused}
    >
      {({ focused }) => (
        <>
          {selected ? <View style={styles.railAccent} /> : null}
          <View style={[styles.railIconBox, focused && styles.railIconFocused]}>{icon(focused)}</View>
          <Text
            style={[styles.railLabel, selected && styles.railLabelActive, focused && styles.railLabelFocused]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
          >
            {short}
          </Text>
        </>
      )}
    </Focusable>
  );

  return (
    <View style={styles.rail}>
      <Text style={styles.brand}>ICNTV</Text>
      <View style={styles.railItems}>
        {TV_ORDER.map((name) => {
          const item = ITEMS[name];
          return row(
            name,
            (focused) => <Text style={[styles.railIcon, current !== name && !focused && styles.dimmed]}>{item.icon}</Text>,
            item.short,
            item.label,
            current === name,
            () => onSelect(name),
          );
        })}
        {row(
          'profile',
          () => (profileAvatar ? <ProfileAvatar avatar={profileAvatar} size={28} /> : <Text style={styles.railIcon}>👤</Text>),
          'Profil',
          profileName ? `Profil ${profileName} : changer de profil` : 'Changer de profil',
          false,
          onProfile,
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dimmed: {
    opacity: 0.7,
  },
  // Mobile
  bottomBar: {
    flexDirection: 'row',
    backgroundColor: 'rgba(11,15,25,0.98)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 6,
  },
  bottomItem: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    gap: 2,
    borderRadius: 12,
  },
  bottomIcon: {
    fontSize: 20,
  },
  bottomLabel: {
    alignSelf: 'stretch',
    textAlign: 'center',
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  bottomLabelActive: {
    color: colors.text,
    fontWeight: '800',
  },
  bottomIndicator: {
    position: 'absolute',
    top: -6,
    width: 28,
    height: 3,
    borderRadius: 2,
    backgroundColor: '#00D2FF',
  },
  // TV
  rail: {
    width: RAIL_WIDTH,
    flexShrink: 0,
    paddingVertical: 14,
    paddingHorizontal: 6,
    gap: 8,
    backgroundColor: colors.background,
    borderRightWidth: 1,
    borderRightColor: colors.border,
  },
  brand: {
    color: '#00D2FF',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 1,
    textAlign: 'center',
  },
  railItems: {
    flex: 1,
    gap: 4,
    justifyContent: 'center',
  },
  railItem: {
    height: 58,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderRadius: 12,
  },
  railItemActive: {
    backgroundColor: 'rgba(79,70,229,0.28)',
  },
  railItemFocused: {
    backgroundColor: colors.surfaceAlt,
  },
  railAccent: {
    position: 'absolute',
    left: -6,
    top: 12,
    bottom: 12,
    width: 4,
    borderRadius: 2,
    backgroundColor: '#00D2FF',
  },
  railIconBox: {
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railIconFocused: {
    transform: [{ scale: 1.18 }],
  },
  railIcon: {
    fontSize: 22,
  },
  railLabel: {
    alignSelf: 'stretch',
    textAlign: 'center',
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  railLabelActive: {
    color: colors.text,
    fontWeight: '800',
  },
  railLabelFocused: {
    color: colors.focus,
    fontWeight: '800',
  },
});
