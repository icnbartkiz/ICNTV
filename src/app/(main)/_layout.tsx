import { View } from 'react-native';
import { Stack, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActiveProfileId, useHasActiveProfile } from '@/context/ProfileContext';
import { CastMiniBar } from '@/components/cast/CastDeviceModal';
import { QuickListMenuHost } from '@/components/media/QuickListMenu';
import { ActionMenuHost } from '@/components/ui/ActionMenu';
import { showToast, ToastHost } from '@/components/ui/Toast';
import { useCastReceiver } from '@/hooks/useCastReceiver';
import { onWatchLaterAutoClean, useUserListsBootstrap } from '@/store/userListsStore';
import { colors } from '@/theme';

// 🔖 Élément vu jusqu'au bout : retiré de « À regarder plus tard » (toast au retour du lecteur).
onWatchLaterAutoClean((title) => showToast(`✓ « ${title} » vu : retiré de « À regarder plus tard »`));

/**
 * Routes nécessitant un profil actif (protégées par `Stack.Protected` dans le
 * layout racine). Les fiches, le lecteur et la gestion des playlists sont
 * empilés au-dessus des onglets : Retour revient toujours à l'écran précédent. Le `return null` évite de rendre les écrans pendant la frame
 * où le profil vient d'être retiré.
 */
export default function MainLayout() {
  const hasProfile = useHasActiveProfile();
  // Android TV : lecture envoyée depuis un téléphone du foyer (📡 Caster).
  useCastReceiver();
  // ❤️ Favoris / 🔖 À regarder plus tard du profil actif, en mémoire (sélecteurs atomiques).
  useUserListsBootstrap(useActiveProfileId());
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  if (!hasProfile) return null;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
          contentStyle: { backgroundColor: colors.background },
          // Écrans recouverts (onglets sous une fiche ou le lecteur) gelés : aucun cycle CPU pendant la lecture.
          freezeOnBlur: true,
        }}
      >
        {/* Destinations principales (barre inférieure mobile / rail latéral TV). */}
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'ICNTV' }} />
        <Stack.Screen name="playlist/add" options={{ title: 'Ajouter une playlist' }} />
        <Stack.Screen name="playlist/[playlistId]/index" options={{ title: 'Playlist' }} />
        <Stack.Screen name="playlist/[playlistId]/category" options={{ title: 'Catégorie' }} />
        <Stack.Screen name="playlist/[playlistId]/edit" options={{ title: 'Modifier la playlist' }} />
        <Stack.Screen name="playlist/[playlistId]/movie/[itemId]" options={{ title: 'Film' }} />
        <Stack.Screen name="playlist/[playlistId]/series/[itemId]" options={{ title: 'Série' }} />
        <Stack.Screen name="playlist/[playlistId]/actor" options={{ title: 'Acteur' }} />
        <Stack.Screen name="player" options={{ headerShown: false }} />
      </Stack>
      {/* Mobile : mini-contrôleur de diffusion (Chromecast, DLNA, TV ICNTV), au-dessus de la barre d'onglets. */}
      {pathname !== '/player' ? <CastMiniBar bottomOffset={insets.bottom + 74} /> : null}
      <QuickListMenuHost />
      <ActionMenuHost />
      {pathname !== '/player' ? <ToastHost bottomOffset={insets.bottom + 84} /> : null}
    </View>
  );
}
