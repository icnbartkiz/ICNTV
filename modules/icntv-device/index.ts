import { requireOptionalNativeModule } from 'expo';

export interface VpnInfo {
  /** Le réseau par défaut passe par un VPN (TRANSPORT_VPN). */
  activeNetworkIsVpn: boolean;
  /** Un réseau VPN existe (même s'il n'est pas le réseau par défaut). */
  anyVpnNetwork: boolean;
  /** Interfaces VPN actives (tun0, ppp0, wg0…). */
  interfaces: string[];
}

interface IcntvDeviceModule {
  getVpnInfo(): VpnInfo;
  isAppInstalled(packageName: string): boolean;
  launchApp(packageName: string): boolean;
}

/**
 * Module natif local (Android uniquement). `null` dans Expo Go, sur iOS / web,
 * ou tant qu'un nouveau build natif n'a pas été fait : prévoir un repli.
 */
export default requireOptionalNativeModule<IcntvDeviceModule>('IcntvDevice');
