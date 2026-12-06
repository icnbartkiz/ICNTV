import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { Button } from './Button';
import { QrCodeView } from './QrCodeView';
import {
  isPhoneConfigSupported,
  SESSION_TTL_MS,
  startPhoneConfigSession,
} from '@/services/phoneConfig';
import { colors } from '@/theme';
import type { PlaylistPrefill } from '@/utils/playlistLink';

type State =
  | { status: 'starting' }
  | { status: 'ready'; url: string }
  | { status: 'expired' }
  | { status: 'error'; message: string };

interface PhoneConfigPanelProps {
  onReceived: (prefill: PlaylistPrefill) => void;
  onClose: () => void;
}

/**
 * Affiche un QR code / une URL locale : le téléphone ouvre un formulaire servi
 * par la TV et y renvoie les identifiants. Le serveur ne vit que tant que ce
 * panneau est affiché (15 min maximum).
 */
export function PhoneConfigPanel({ onReceived, onClose }: PhoneConfigPanelProps) {
  if (!isPhoneConfigSupported) {
    return (
      <View style={styles.card}>
        <Text style={styles.title}>📱 Envoyer depuis mon téléphone</Text>
        <Text style={styles.text}>
          Disponible sur Android / Android TV avec la dernière version de l’application. Utilisez
          « Coller un lien complet » en attendant.
        </Text>
        <Button label="Fermer" variant="ghost" onPress={onClose} />
      </View>
    );
  }
  return <ActivePanel onReceived={onReceived} onClose={onClose} />;
}

function ActivePanel({ onReceived, onClose }: PhoneConfigPanelProps) {
  const [state, setState] = useState<State>({ status: 'starting' });
  const [attempt, setAttempt] = useState(0);
  const onReceivedRef = useRef(onReceived);
  useEffect(() => {
    onReceivedRef.current = onReceived;
  });

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    startPhoneConfigSession((prefill) => onReceivedRef.current(prefill))
      .then((session) => {
        if (cancelled) {
          session.stop();
          return;
        }
        stop = session.stop;
        setState({ status: 'ready', url: session.url });
        timer = setTimeout(() => {
          session.stop();
          setState({ status: 'expired' });
        }, SESSION_TTL_MS);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', message: e instanceof Error ? e.message : 'Erreur inconnue.' });
        }
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      stop?.();
    };
  }, [attempt]);

  const restart = () => {
    setState({ status: 'starting' });
    setAttempt((n) => n + 1);
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>📱 Envoyer depuis mon téléphone</Text>

      {state.status === 'starting' ? (
        <View style={styles.row}>
          <ActivityIndicator color={colors.text} />
          <Text style={styles.text}>Préparation…</Text>
        </View>
      ) : null}

      {state.status === 'ready' ? (
        <View style={styles.body}>
          <QrCodeView value={state.url} size={220} />
          <View style={styles.steps}>
            <Text style={styles.text}>1. Connectez le téléphone au même Wi-Fi que cet appareil.</Text>
            <Text style={styles.text}>2. Scannez le QR code avec l’appareil photo, ou ouvrez :</Text>
            <Text style={styles.url} selectable>
              {state.url}
            </Text>
            <Text style={styles.text}>3. Saisissez vos identifiants puis « Envoyer à la TV ».</Text>
            <Text style={styles.hint}>
              Les données restent sur votre réseau local. Lien valable 15 minutes.
            </Text>
          </View>
        </View>
      ) : null}

      {state.status === 'expired' ? <Text style={styles.text}>Lien expiré.</Text> : null}
      {state.status === 'error' ? <Text style={styles.error}>⚠️ {state.message}</Text> : null}

      <View style={styles.row}>
        {state.status === 'expired' || state.status === 'error' ? (
          <Button label="Générer un nouveau lien" onPress={restart} />
        ) : null}
        <Button label="Fermer" variant="ghost" onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
  body: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 20,
    alignItems: 'center',
  },
  steps: {
    flex: 1,
    minWidth: 240,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
  },
  text: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
  },
  url: {
    color: colors.focus,
    fontSize: 17,
    fontWeight: '700',
  },
  hint: {
    color: colors.textMuted,
    fontSize: 13,
    fontStyle: 'italic',
  },
  error: {
    color: colors.danger,
    fontSize: 15,
  },
});
