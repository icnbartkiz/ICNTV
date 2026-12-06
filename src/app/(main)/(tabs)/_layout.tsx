import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';

import { Focusable } from '@/components/Focusable';
import { AppNavBar } from '@/components/navigation/AppNavBar';
import { useDeviceType } from '@/hooks/useDeviceType';
import { colors } from '@/theme';

/**
 * Destinations principales. Mobile : barre inférieure (5 onglets) avec accès
 * Playlists / Paramètres en haut à droite. Android TV : rail latéral à gauche.
 * Les onglets restent montés : défilement et focus sont conservés.
 */
export default function TabsLayout() {
  const { isTV } = useDeviceType();
  // Le gestionnaire Retour des onglets n'agit que s'ils sont à l'écran
  // (pas quand une fiche ou le lecteur est empilé par-dessus).
  const [active, setActive] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setActive(true);
      return () => setActive(false);
    }, []),
  );

  return (
    <Tabs
      backBehavior="history"
      tabBar={(props) => <AppNavBar {...props} isTV={isTV} active={active} />}
      screenOptions={({ navigation }) => ({
        tabBarPosition: isTV ? 'left' : 'bottom',
        headerShown: !isTV,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '800' },
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: colors.background },
        headerRight: () => (
          <View style={styles.headerActions}>
            <HeaderIcon icon="📂" label="Playlists" onPress={() => navigation.navigate('playlists')} />
            <HeaderIcon icon="⚙️" label="Paramètres" onPress={() => navigation.navigate('settings')} />
          </View>
        ),
      })}
    >
      <Tabs.Screen name="home" options={{ title: 'À la une', headerShown: false }} />
      <Tabs.Screen name="live" options={{ title: 'TV en direct' }} />
      <Tabs.Screen name="movies" options={{ title: 'Films' }} />
      <Tabs.Screen name="series" options={{ title: 'Séries' }} />
      <Tabs.Screen name="search" options={{ title: 'Recherche' }} />
      <Tabs.Screen name="playlists" options={{ title: 'Mes playlists' }} />
      <Tabs.Screen name="settings" options={{ title: 'Paramètres' }} />
    </Tabs>
  );
}

function HeaderIcon({ icon, label, onPress }: { icon: string; label: string; onPress: () => void }) {
  return (
    <Focusable onPress={onPress} accessibilityLabel={label} focusScale={1.1} style={styles.headerIcon}>
      <Text style={styles.headerIconText}>{icon}</Text>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  headerActions: {
    flexDirection: 'row',
    gap: 6,
    marginRight: 10,
  },
  headerIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  headerIconText: {
    fontSize: 18,
  },
});
