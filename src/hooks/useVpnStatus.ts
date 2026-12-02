import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Network from 'expo-network';

import { checkVpn, type VpnCheck } from '@/services/vpn';

const POLL_MS = 15_000;

/**
 * État VPN en temps réel : revérifié à chaque changement de réseau, au retour
 * dans l'app (après être passé par le client VPN) et toutes les 15 s.
 */
export function useVpnStatus() {
  const [check, setCheck] = useState<VpnCheck>({ status: 'unknown', detail: 'Vérification…' });
  const [checking, setChecking] = useState(true);
  const mounted = useRef(true);

  // État mis à jour uniquement après la vérification (asynchrone).
  const update = useCallback(async () => {
    const result = await checkVpn();
    if (!mounted.current) return;
    setCheck(result);
    setChecking(false);
  }, []);

  /** Vérification manuelle (bouton « Actualiser »). */
  const refresh = useCallback(() => {
    setChecking(true);
    return update();
  }, [update]);

  useEffect(() => {
    mounted.current = true;
    void update();
    const network = Network.addNetworkStateListener(() => void update());
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void update();
    });
    const timer = setInterval(() => void update(), POLL_MS);
    return () => {
      mounted.current = false;
      network.remove();
      appState.remove();
      clearInterval(timer);
    };
  }, [update]);

  return { ...check, checking, refresh };
}
