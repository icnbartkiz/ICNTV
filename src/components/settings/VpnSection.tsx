import { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { TextField } from '@/components/TextField';
import { VpnBadge } from '@/components/VpnBadge';
import { useVpnStatus } from '@/hooks/useVpnStatus';
import {
  hasNativeVpnDetection,
  isAppInstalled,
  isValidPackageName,
  KNOWN_VPN_APPS,
  launchVpnApp,
  openVpnSettings,
  vpnAppName,
} from '@/services/vpn';
import { updateDeviceSettings, useDeviceSettings } from '@/storage/deviceSettings';
import { colors } from '@/theme';

/** Paramètres › VPN & Réseau : état en temps réel, réglages Android, client VPN favori. */
export function VpnSection() {
  const vpn = useVpnStatus();
  const { vpnPackage } = useDeviceSettings();
  const [customPackage, setCustomPackage] = useState('');
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const isAndroid = Platform.OS === 'android';

  // `null` = inconnu (module natif absent) : tous les clients restent proposés.
  const installed = useMemo(
    () => new Map(KNOWN_VPN_APPS.map((app) => [app.packageName, isAppInstalled(app.packageName)])),
    [],
  );

  const choose = async (packageName: string | null) => {
    await updateDeviceSettings({ vpnPackage: packageName });
    setMessage(
      packageName ? { text: `Client VPN favori : ${vpnAppName(packageName)}.`, ok: true } : null,
    );
  };

  const saveCustom = () => {
    const value = customPackage.trim();
    if (!isValidPackageName(value)) {
      setMessage({ text: 'Nom de paquet invalide (ex. com.wireguard.android).', ok: false });
      return;
    }
    setCustomPackage('');
    void choose(value);
  };

  const launch = () => {
    if (!vpnPackage) return;
    const ok = launchVpnApp(vpnPackage);
    setMessage(
      ok
        ? { text: `${vpnAppName(vpnPackage)} ouvert. Revenez dans ICNTV une fois connecté.`, ok: true }
        : { text: `${vpnAppName(vpnPackage)} n’est pas installé sur cet appareil.`, ok: false },
    );
  };

  const settings = () =>
    void openVpnSettings().catch((e: unknown) =>
      setMessage({ text: e instanceof Error ? e.message : 'Ouverture impossible.', ok: false }),
    );

  return (
    <View style={styles.root}>
      <Text style={styles.section}>VPN & Réseau</Text>

      <View style={styles.statusRow}>
        <VpnBadge status={vpn.status} />
        <Text style={styles.help}>{vpn.checking ? 'Vérification…' : vpn.detail}</Text>
      </View>
      {!hasNativeVpnDetection && isAndroid ? (
        <Text style={styles.help}>
          Détection simplifiée : un VPN passant par le Wi-Fi peut ne pas être reconnu tant que
          l’application n’a pas été recompilée (build EAS).
        </Text>
      ) : null}

      <View style={styles.row}>
        <Button label="↻ Actualiser" variant="secondary" onPress={() => void vpn.refresh()} />
        {isAndroid ? (
          <Button label="⚙️ Ouvrir les réglages VPN Android" variant="secondary" onPress={settings} />
        ) : null}
        {vpnPackage && isAndroid ? (
          <Button label={`🛡️ Lancer ${vpnAppName(vpnPackage)}`} onPress={launch} />
        ) : null}
      </View>

      {isAndroid ? (
        <>
          <Text style={styles.label}>Application VPN favorite (raccourci 1 clic)</Text>
          <View style={styles.chips}>
            {KNOWN_VPN_APPS.map((app) => {
              const selected = vpnPackage === app.packageName;
              const isInstalled = installed.get(app.packageName);
              return (
                <Focusable
                  key={app.packageName}
                  onPress={() => void choose(app.packageName)}
                  focusScale={1.05}
                  accessibilityLabel={`${app.name}${selected ? ', sélectionné' : ''}`}
                  style={[styles.chip, selected && styles.chipSelected, isInstalled === false && styles.chipMissing]}
                >
                  <Text style={styles.chipText}>
                    {selected ? '✓ ' : ''}
                    {app.name}
                    {isInstalled ? ' · installé' : ''}
                  </Text>
                </Focusable>
              );
            })}
          </View>
          <TextField
            label="Autre client VPN : nom du paquet Android"
            value={customPackage}
            onChangeText={setCustomPackage}
            autoCapitalize="none"
            placeholder="ex. com.fortinet.forticlient_vpn"
            onSubmitEditing={saveCustom}
          />
          <View style={styles.row}>
            <Button label="Enregistrer ce paquet" variant="secondary" onPress={saveCustom} disabled={!customPackage.trim()} />
            {vpnPackage ? <Button label="Retirer le favori" variant="ghost" onPress={() => void choose(null)} /> : null}
          </View>
        </>
      ) : null}

      {message ? (
        <Text style={[styles.help, { color: message.ok ? colors.success : colors.danger }]}>{message.text}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 10,
  },
  section: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 8,
  },
  label: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 4,
  },
  help: {
    flexShrink: 1,
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
  },
  chipSelected: {
    backgroundColor: colors.primary,
  },
  chipMissing: {
    opacity: 0.55,
  },
  chipText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
