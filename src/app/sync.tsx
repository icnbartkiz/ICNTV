import { Screen } from '@/components/Screen';
import { SyncSection } from '@/components/settings/SyncSection';

/**
 * Synchronisation & Multi-appareils, accessible depuis « Qui regarde ? » (sans
 * profil actif) : un nouvel appareil saisit le Code Foyer pour récupérer
 * profils, playlists et historique avant même de créer un profil.
 */
export default function SyncScreen() {
  return (
    <Screen scroll>
      <SyncSection preferFocus />
    </Screen>
  );
}
