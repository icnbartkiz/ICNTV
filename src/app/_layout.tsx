import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { BootScreen } from '@/components/BootScreen';
import { useCloudSync } from '@/hooks/useCloudSync';
import { useActiveProfileId, useHasActiveProfile, useProfilesReady, ProfileProvider } from '@/context/ProfileContext';
import { BOOT_MAX_MS, BOOT_STEPS, runBootSequence, type BootProgress } from '@/services/boot';
import { loadDeviceSettings } from '@/storage/deviceSettings';
import { colors } from '@/theme';

// Réglages de l'appareil (format live, lecteur, VPN) chargés dès le démarrage.
void loadDeviceSettings();

export default function RootLayout() {
  return (
    <ProfileProvider>
      <StatusBar style="light" />
      <CloudSync />
      <View style={styles.root}>
        <RootStack />
        <BootOverlay />
      </View>
    </ProfileProvider>
  );
}

/** Synchronisation multi-appareils en arrière-plan (Code Foyer). */
function CloudSync() {
  useCloudSync(useActiveProfileId());
  return null;
}

/** Le démarrage ne s'affiche qu'une fois par lancement (pas au changement de profil). */
let bootCompleted = false;
/** « Prêt » reste visible un court instant avant le fondu. */
const READY_HOLD_MS = 350;
const FADE_MS = 380;

/**
 * Écran de chargement au-dessus de la navigation : suit la séquence réelle de
 * démarrage, puis disparaît en fondu vers « Qui regarde ? » / l'accueil.
 */
function BootOverlay() {
  const ready = useProfilesReady();
  const [state, setState] = useState<BootProgress>({ progress: 0, label: BOOT_STEPS.profiles.label });
  const [sequenceDone, setSequenceDone] = useState(bootCompleted);
  const [hidden, setHidden] = useState(bootCompleted);
  const [opacity] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (bootCompleted) return;
    let active = true;
    const finish = () => {
      if (!active) return;
      active = false;
      setState({ progress: BOOT_STEPS.ready.at, label: BOOT_STEPS.ready.label });
      setSequenceDone(true);
    };
    // Délai de sécurité : jamais bloqué par un réseau lent.
    const cap = setTimeout(finish, BOOT_MAX_MS);
    runBootSequence((p) => active && setState(p))
      .catch(() => undefined)
      .finally(finish);
    return () => {
      clearTimeout(cap);
      active = false;
    };
  }, []);

  // Fondu une fois la séquence terminée ET les profils chargés.
  const done = sequenceDone && ready;
  useEffect(() => {
    if (!done || bootCompleted) return;
    bootCompleted = true;
    const animation = Animated.sequence([
      Animated.delay(READY_HOLD_MS),
      Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: true }),
    ]);
    animation.start(() => setHidden(true));
    return () => animation.stop();
  }, [done, opacity]);

  if (hidden) return null;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity }]} pointerEvents={done ? 'none' : 'auto'}>
      <BootScreen progress={state.progress} label={state.label} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
});

function RootStack() {
  const hasProfile = useHasActiveProfile();
  return (
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
          contentStyle: { backgroundColor: colors.background },
          // Écrans recouverts gelés (react-native-screens) : ni rendu ni effet en arrière-plan.
          freezeOnBlur: true,
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="profile-editor" options={{ title: 'Profil' }} />
        {/* Accessible uniquement avec un profil actif ; retiré de l'historique sinon. */}
        <Stack.Protected guard={hasProfile}>
          {/* Pas de geste « retour » vers « Qui regarde ? » : on change de profil via le menu. */}
          <Stack.Screen name="(main)" options={{ headerShown: false, gestureEnabled: false }} />
        </Stack.Protected>
        <Stack.Screen name="sync" options={{ title: 'Synchronisation & Multi-appareils' }} />
      </Stack>
  );
}
