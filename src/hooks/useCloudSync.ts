import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Network from 'expo-network';

import { flushProgressSoon, startSyncEngine, syncNow } from '@/services/sync/syncEngine';

/**
 * Déclencheurs de la synchronisation multi-appareils (sans effet tant
 * qu'aucun Code Foyer n'est configuré) :
 * - ouverture de l'app et changement de profil ;
 * - retour au premier plan (`AppState` → active) ; passage en arrière-plan :
 *   envoi immédiat des progressions en attente ;
 * - retour du réseau (`expo-network`) : rattrapage des envois hors-ligne.
 */
export function useCloudSync(activeProfileId: string | null) {
  useEffect(() => {
    startSyncEngine();
    void syncNow();
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void syncNow();
      else if (next === 'background') flushProgressSoon();
    });
    let wasOnline = true;
    const network = Network.addNetworkStateListener(({ isConnected, isInternetReachable }) => {
      const online = !!isConnected && isInternetReachable !== false;
      if (online && !wasOnline) void syncNow();
      wasOnline = online;
    });
    return () => {
      appState.remove();
      network.remove();
    };
  }, []);

  // Changement de profil : fusion de son historique et de ses favoris.
  const previous = useRef(activeProfileId);
  useEffect(() => {
    if (activeProfileId && activeProfileId !== previous.current) void syncNow();
    previous.current = activeProfileId;
  }, [activeProfileId]);
}
