import { NativeModule, requireOptionalNativeModule } from 'expo';

export interface VpnInfo {
  /** Le réseau par défaut passe par un VPN (TRANSPORT_VPN). */
  activeNetworkIsVpn: boolean;
  /** Un réseau VPN existe (même s'il n'est pas le réseau par défaut). */
  anyVpnNetwork: boolean;
  /** Interfaces VPN actives (tun0, ppp0, wg0…). */
  interfaces: string[];
}

export interface ConfigServerSession {
  port: number;
  /** Jeton aléatoire exigé dans chaque requête (`?t=`). */
  token: string;
}

type IcntvDeviceEvents = {
  /** Formulaire envoyé depuis le navigateur du téléphone. */
  onConfigReceived(event: { fields: Record<string, string> }): void;
  /** Touche micro / recherche de la télécommande (capture activée par `setVoiceKeyCapture`). */
  onVoiceKey(): void;
};

declare class IcntvDeviceModule extends NativeModule<IcntvDeviceEvents> {
  getVpnInfo(): VpnInfo;
  isAppInstalled(packageName: string): boolean;
  launchApp(packageName: string): boolean;
  /** `{{TOKEN}}` dans `formHtml` est remplacé par le jeton de session. */
  startConfigServer(formHtml: string, doneHtml: string, preferredPort: number): Promise<ConfigServerSession>;
  stopConfigServer(): void;
  /** Absente des builds natifs antérieurs : vérifier `typeof` avant l'appel. */
  setVoiceKeyCapture?(enabled: boolean): void;
}

/**
 * Module natif local (Android uniquement). `null` dans Expo Go, sur iOS / web,
 * ou tant qu'un nouveau build natif n'a pas été fait : prévoir un repli.
 */
export default requireOptionalNativeModule<IcntvDeviceModule>('IcntvDevice');
