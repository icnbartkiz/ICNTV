import { useCallback, useState } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';

import { AppNavBar } from '@/components/navigation/AppNavBar';
import { colors } from '@/theme';

/**
 * Destinations principales.
 * - Android TV (`Platform.isTV`) : rail latéral fixe de 84 px à gauche, sans
 *   en-tête ni barre inférieure.
 * - Mobile (`!Platform.isTV`, y compris tablette en paysage) : barre inférieure
 *   avec tous les onglets, au-dessus des boutons / gestes système (safe area).
 * Le choix repose uniquement sur `Platform.isTV` : une rotation ou un grand
 * écran ne fait jamais disparaître la barre du téléphone.
 * Les onglets restent montés : défilement et focus sont conservés.
 * `lazy` : un onglet n'est monté qu'à sa première visite. `freezeOnBlur` : un
 * onglet quitté est gelé (aucun rendu ni effet) tant qu'il n'est pas à l'écran.
 */
export default function TabsLayout() {
  const isTV = Platform.isTV;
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
      screenOptions={{
        tabBarPosition: isTV ? 'left' : 'bottom',
        headerShown: !isTV,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '800' },
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: colors.background },
        lazy: true,
        freezeOnBlur: true,
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'À la une', headerShown: false }} />
      <Tabs.Screen name="live" options={{ title: 'TV en direct' }} />
      <Tabs.Screen name="movies" options={{ title: 'Films' }} />
      <Tabs.Screen name="series" options={{ title: 'Séries' }} />
      <Tabs.Screen name="search" options={{ title: 'Recherche' }} />
      <Tabs.Screen name="lists" options={{ title: 'Mes listes' }} />
      <Tabs.Screen name="playlists" options={{ title: 'Mes playlists' }} />
      <Tabs.Screen name="settings" options={{ title: 'Paramètres' }} />
    </Tabs>
  );
}
