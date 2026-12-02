/**
 * VPN : détection de l'état, réglages VPN Android et lancement du client VPN favori.
 */
import { Platform } from 'react-native';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Network from 'expo-network';

import { launchActivity } from './intents';
import IcntvDevice from '../../modules/icntv-device';

export type VpnStatus = 'connected' | 'disconnected' | 'offline' | 'unknown';

export interface VpnCheck {
  status: VpnStatus;
  /** Origine de la détection, affichée dans les Paramètres. */
  detail: string;
}

export interface VpnApp {
  name: string;
  packageName: string;
}

/** Clients VPN courants (le paquet peut aussi être saisi à la main). */
export const KNOWN_VPN_APPS: VpnApp[] = [
  { name: 'WireGuard', packageName: 'com.wireguard.android' },
  { name: 'OpenVPN Connect', packageName: 'net.openvpn.openvpn' },
  { name: 'OpenVPN for Android', packageName: 'de.blinkt.openvpn' },
  { name: 'NordVPN', packageName: 'com.nordvpn.android' },
  { name: 'Surfshark', packageName: 'com.surfshark.vpnclient.android' },
  { name: 'Proton VPN', packageName: 'ch.protonvpn.android' },
  { name: 'ExpressVPN', packageName: 'com.expressvpn.vpn' },
  { name: 'CyberGhost', packageName: 'de.mobileconcepts.cyberghost' },
  { name: 'Private Internet Access', packageName: 'com.privateinternetaccess.android' },
  { name: 'Mullvad', packageName: 'net.mullvad.mullvadvpn' },
  { name: 'Windscribe', packageName: 'com.windscribe.vpn' },
];

const PACKAGE_REGEX = /^[a-zA-Z][\w]*(\.[a-zA-Z_][\w]*)+$/;

export const isValidPackageName = (value: string) => PACKAGE_REGEX.test(value.trim());

export const vpnAppName = (packageName: string) =>
  KNOWN_VPN_APPS.find((a) => a.packageName === packageName)?.name ?? packageName;

/** Le module natif ICNTV est présent (build natif à jour, Android). */
export const hasNativeVpnDetection = IcntvDevice !== null;

export async function checkVpn(): Promise<VpnCheck> {
  let network: Network.NetworkState | null = null;
  try {
    network = await Network.getNetworkStateAsync();
  } catch {
    // Réseau illisible : on se fie au module natif seul.
  }
  if (network?.isConnected === false) return { status: 'offline', detail: 'Aucune connexion réseau' };

  if (IcntvDevice) {
    try {
      const info = IcntvDevice.getVpnInfo();
      if (info.activeNetworkIsVpn || info.anyVpnNetwork || info.interfaces.length > 0) {
        const where = info.interfaces.length > 0 ? `interface ${info.interfaces.join(', ')}` : 'réseau VPN Android';
        return { status: 'connected', detail: `Tunnel détecté (${where})` };
      }
      return { status: 'disconnected', detail: 'Aucun tunnel VPN actif' };
    } catch {
      // Repli sur expo-network ci-dessous.
    }
  }

  // expo-network ne signale « VPN » que si aucun autre transport n'est visible :
  // un VPN sur Wi-Fi est souvent classé « WIFI » (détection partielle).
  if (network?.type === Network.NetworkStateType.VPN) {
    return { status: 'connected', detail: 'Réseau de type VPN' };
  }
  if (network?.type) {
    return {
      status: Platform.OS === 'android' ? 'disconnected' : 'unknown',
      detail: `Réseau ${network.type} (détection simplifiée)`,
    };
  }
  return { status: 'unknown', detail: 'État réseau indisponible' };
}

/** Ouvre Paramètres Android › VPN (téléphone ou box Android TV). */
export async function openVpnSettings(): Promise<void> {
  if (Platform.OS !== 'android') throw new Error('Réglages VPN disponibles uniquement sur Android.');
  if (await launchActivity(IntentLauncher.ActivityAction.VPN_SETTINGS)) return;
  // Certaines box TV n'exposent pas l'écran VPN : réglages réseau à la place.
  if (await launchActivity(IntentLauncher.ActivityAction.WIRELESS_SETTINGS)) return;
  if (await launchActivity(IntentLauncher.ActivityAction.SETTINGS)) return;
  throw new Error('Impossible d’ouvrir les réglages Android sur cet appareil.');
}

export function isAppInstalled(packageName: string): boolean | null {
  if (!IcntvDevice) return null;
  try {
    return IcntvDevice.isAppInstalled(packageName);
  } catch {
    return null;
  }
}

/** Lance le client VPN ; renvoie `false` s'il n'est pas installé. */
export function launchVpnApp(packageName: string): boolean {
  if (Platform.OS !== 'android') return false;
  if (IcntvDevice) {
    try {
      return IcntvDevice.launchApp(packageName);
    } catch {
      return false;
    }
  }
  try {
    IntentLauncher.openApplication(packageName);
    return true;
  } catch {
    return false;
  }
}
