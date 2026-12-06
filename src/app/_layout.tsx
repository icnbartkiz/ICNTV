import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { ProfileProvider, useProfiles } from '@/context/ProfileContext';
import { loadDeviceSettings } from '@/storage/deviceSettings';
import { colors } from '@/theme';

// Réglages de l'appareil (format live, lecteur, VPN) chargés dès le démarrage.
void loadDeviceSettings();

export default function RootLayout() {
  return (
    <ProfileProvider>
      <StatusBar style="light" />
      <RootStack />
    </ProfileProvider>
  );
}

function RootStack() {
  const { activeProfile } = useProfiles();
  return (
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="profile-editor" options={{ title: 'Profil' }} />
        {/* Accessible uniquement avec un profil actif ; retiré de l'historique sinon. */}
        <Stack.Protected guard={!!activeProfile}>
          {/* Pas de geste « retour » vers « Qui regarde ? » : on change de profil via le menu. */}
          <Stack.Screen name="(main)" options={{ headerShown: false, gestureEnabled: false }} />
        </Stack.Protected>
      </Stack>
  );
}
