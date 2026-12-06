import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BackHandler, Platform, StyleSheet, Text, ToastAndroid, View } from 'react-native';
import type { BottomTabBarProps } from 'expo-router/js-tabs';

import { Focusable } from '@/components/Focusable';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import { useProfiles } from '@/context/ProfileContext';
import { colors } from '@/theme';

export type TabName = 'home' | 'search' | 'live' | 'movies' | 'series' | 'playlists' | 'settings';

interface NavItem {
  name: TabName;
  icon: string;
  label: string;
}

const ITEMS: Record<TabName, NavItem> = {
  home: { name: 'home', icon: '🏠', label: 'À la une' },
  search: { name: 'search', icon: '🔍', label: 'Recherche' },
  live: { name: 'live', icon: '📺', label: 'Direct' },
  movies: { name: 'movies', icon: '🎬', label: 'Films' },
  series: { name: 'series', icon: '🎞️', label: 'Séries' },
  playlists: { name: 'playlists', icon: '📂', label: 'Playlists' },
  settings: { name: 'settings', icon: '⚙️', label: 'Paramètres' },
};

/** Mobile : 5 destinations clés (Playlists / Paramètres sont en haut à droite). */
const MOBILE_ORDER: TabName[] = ['home', 'live', 'movies', 'series', 'search'];
/** Android TV : rail latéral complet. */
const TV_ORDER: TabName[] = ['home', 'search', 'live', 'movies', 'series', 'playlists', 'settings'];

const RAIL_COLLAPSED = 84;
const RAIL_EXPANDED = 250;
const EXIT_DELAY_MS = 2000;

interface AppNavBarProps extends BottomTabBarProps {
  isTV: boolean;
  /** Les onglets sont l'écran affiché (pas de fiche / lecteur par-dessus). */
  active: boolean;
}

/**
 * Navigation principale : barre inférieure (mobile, safe area incluse) ou rail
 * latéral rétractable (Android TV, accessible par la flèche Gauche). Gère aussi
 * le bouton Retour sur les onglets : onglet précédent, puis « À la une », puis
 * « Appuyez encore pour quitter ».
 */
export function AppNavBar({ state, emitter, navigateToTab, insets, isTV, active }: AppNavBarProps) {
  const { activeProfile, signOut } = useProfiles();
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
    <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 6) }]}>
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
            <Text style={[styles.bottomLabel, selected && styles.bottomLabelActive]} numberOfLines={1}>
              {item.label}
            </Text>
            {selected ? <View style={styles.bottomIndicator} /> : null}
          </Focusable>
        );
      })}
    </View>
  );
}

// --- Rail Android TV ---------------------------------------------------------------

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
  const [expanded, setExpanded] = useState(false);
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Le rail s'ouvre dès qu'un de ses éléments a le focus, se replie quand le
  // focus retourne au contenu (léger délai : passage d'un élément à l'autre).
  const onItemFocus = () => {
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
    setExpanded(true);
  };
  const onItemBlur = () => {
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
    collapseTimer.current = setTimeout(() => setExpanded(false), 80);
  };
  useEffect(
    () => () => {
      if (collapseTimer.current) clearTimeout(collapseTimer.current);
    },
    [],
  );

  const row = (key: string, icon: ReactNode, label: string, selected: boolean, onPress: () => void) => (
    <Focusable
      key={key}
      onPress={onPress}
      onFocus={onItemFocus}
      onBlur={onItemBlur}
      focusScale={1}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      style={[styles.railItem, selected && styles.railItemActive]}
      focusedStyle={styles.railItemFocused}
    >
      {selected ? <View style={styles.railAccent} /> : null}
      <View style={styles.railIconBox}>{icon}</View>
      {expanded ? (
        <Text style={[styles.railLabel, selected && styles.railLabelActive]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Focusable>
  );

  return (
    <View style={styles.railSlot}>
      <View style={[styles.rail, { width: expanded ? RAIL_EXPANDED : RAIL_COLLAPSED }, expanded && styles.railExpanded]}>
        <Text style={styles.brand}>{expanded ? 'ICNTV' : 'IC'}</Text>
        <View style={styles.railItems}>
          {TV_ORDER.map((name) => {
            const item = ITEMS[name];
            return row(
              name,
              <Text style={[styles.railIcon, current !== name && styles.dimmed]}>{item.icon}</Text>,
              item.label,
              current === name,
              () => onSelect(name),
            );
          })}
        </View>
        {row(
          'profile',
          profileAvatar ? <ProfileAvatar avatar={profileAvatar} size={34} /> : <Text style={styles.railIcon}>👤</Text>,
          profileName ? `Profil · ${profileName}` : 'Changer de profil',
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
  railSlot: {
    width: RAIL_COLLAPSED,
    zIndex: 20,
    elevation: 20,
  },
  rail: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    paddingVertical: 28,
    paddingHorizontal: 12,
    gap: 18,
    backgroundColor: colors.background,
    borderRightWidth: 1,
    borderRightColor: colors.border,
  },
  railExpanded: {
    backgroundColor: 'rgba(11,15,25,0.97)',
    shadowColor: '#000',
    shadowOpacity: 0.6,
    shadowRadius: 24,
    elevation: 24,
  },
  brand: {
    color: '#00D2FF',
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 3,
    textAlign: 'center',
  },
  railItems: {
    flex: 1,
    gap: 6,
    justifyContent: 'center',
  },
  railItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    height: 52,
    paddingHorizontal: 8,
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
    left: -12,
    top: 10,
    bottom: 10,
    width: 4,
    borderRadius: 2,
    backgroundColor: '#00D2FF',
  },
  railIconBox: {
    width: 40,
    alignItems: 'center',
  },
  railIcon: {
    fontSize: 24,
  },
  railLabel: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 18,
    fontWeight: '600',
  },
  railLabelActive: {
    color: colors.text,
    fontWeight: '800',
  },
});
