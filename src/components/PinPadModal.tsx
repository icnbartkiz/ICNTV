import { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';

import { Focusable } from './Focusable';
import { useDeviceType } from '@/hooks/useDeviceType';
import { PIN_LENGTH } from '@/storage/secureStore';
import { colors } from '@/theme';

const MAX_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 30;

type PinPadMode =
  /** Vérifie un PIN existant. */
  | { type: 'verify'; verify: (pin: string) => Promise<boolean> }
  /** Saisie d'un nouveau PIN + confirmation. */
  | { type: 'create' };

export interface PinPadModalProps {
  visible: boolean;
  title: string;
  subtitle?: string;
  mode: PinPadMode;
  onSuccess: (pin: string) => void;
  onCancel: () => void;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'] as const;
type Key = (typeof KEYS)[number];

/**
 * Pavé numérique modal. Grille 3×4 de touches focusables : navigation aux
 * flèches + OK sur TV, toucher sur mobile. Le bouton Retour de la télécommande
 * (ou d'Android) annule.
 *
 * Le compteur d'essais vit ici (et non dans le contenu, remonté à chaque
 * ouverture) pour que fermer/rouvrir le pavé ne contourne pas le blocage.
 */
export function PinPadModal(props: PinPadModalProps) {
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockSeconds, setLockSeconds] = useState(0);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = setTimeout(() => setLockSeconds((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [lockSeconds]);

  const registerFailure = () => {
    const failed = failedAttempts + 1;
    if (failed >= MAX_ATTEMPTS) {
      setFailedAttempts(0);
      setLockSeconds(LOCKOUT_SECONDS);
      return 0;
    }
    setFailedAttempts(failed);
    return MAX_ATTEMPTS - failed;
  };

  return (
    <Modal visible={props.visible} transparent animationType="fade" onRequestClose={props.onCancel}>
      {props.visible ? (
        <PinPadContent
          {...props}
          lockSeconds={lockSeconds}
          onFailure={registerFailure}
          onVerified={() => setFailedAttempts(0)}
        />
      ) : null}
    </Modal>
  );
}

interface ContentProps extends PinPadModalProps {
  lockSeconds: number;
  /** Renvoie le nombre d'essais restants (0 = blocage déclenché). */
  onFailure: () => number;
  onVerified: () => void;
}

/** Monté à chaque ouverture : l'état de saisie repart donc toujours de zéro. */
function PinPadContent({
  title,
  subtitle,
  mode,
  onSuccess,
  onCancel,
  lockSeconds,
  onFailure,
  onVerified,
}: ContentProps) {
  const { isTV } = useDeviceType();
  const [digits, setDigits] = useState('');
  const [firstEntry, setFirstEntry] = useState<string | null>(null); // mode création
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lockedOut = lockSeconds > 0;

  const submit = async (pin: string) => {
    if (mode.type === 'create') {
      if (firstEntry === null) {
        setFirstEntry(pin);
        setDigits('');
        setError(null);
      } else if (pin !== firstEntry) {
        setFirstEntry(null);
        setDigits('');
        setError('Les codes ne correspondent pas. Recommencez.');
      } else {
        onSuccess(pin);
      }
      return;
    }

    setBusy(true);
    const ok = await mode.verify(pin).catch(() => false);
    setBusy(false);
    if (ok) {
      onVerified();
      onSuccess(pin);
      return;
    }
    setDigits('');
    const remaining = onFailure();
    setError(remaining > 0 ? `Code incorrect (${remaining} essai(s) restant(s)).` : null);
  };

  const press = (key: Key) => {
    if (busy || lockedOut) return;
    if (key === 'clear') {
      setDigits('');
      return;
    }
    if (key === 'back') {
      setDigits((d) => d.slice(0, -1));
      return;
    }
    if (digits.length >= PIN_LENGTH) return;
    const next = digits + key;
    setDigits(next);
    setError(null);
    if (next.length === PIN_LENGTH) void submit(next);
  };

  const heading = mode.type === 'create' && firstEntry !== null ? 'Confirmez le code PIN' : title;
  const keySize = isTV ? 84 : 72;

  return (
    <View style={styles.overlay}>
      <View style={[styles.panel, isTV && styles.panelTV]}>
        <Text style={styles.title}>{heading}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}

        <View
          style={styles.dots}
          accessibilityLabel={`${digits.length} chiffres saisis sur ${PIN_LENGTH}`}
        >
          {Array.from({ length: PIN_LENGTH }, (_, i) => (
            <View key={i} style={[styles.dot, i < digits.length && styles.dotFilled]} />
          ))}
        </View>

        <Text style={styles.error}>
          {lockedOut ? `Trop d’essais. Réessayez dans ${lockSeconds} s.` : (error ?? ' ')}
        </Text>

        <View style={[styles.grid, { width: keySize * 3 + 24 }]}>
          {KEYS.map((key) => (
            <Focusable
              key={key}
              onPress={() => press(key)}
              hasTVPreferredFocus={key === '1'}
              disabled={busy || lockedOut}
              accessibilityLabel={key === 'clear' ? 'Effacer tout' : key === 'back' ? 'Effacer' : key}
              focusScale={1.1}
              style={[styles.key, { width: keySize, height: keySize }]}
            >
              <Text style={styles.keyText}>
                {key === 'clear' ? 'C' : key === 'back' ? '⌫' : key}
              </Text>
            </Focusable>
          ))}
        </View>

        <Focusable onPress={onCancel} style={styles.cancel} focusScale={1}>
          <Text style={styles.cancelText}>Annuler</Text>
        </Focusable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  panel: {
    backgroundColor: colors.surface,
    borderRadius: 20,
    padding: 24,
    alignItems: 'center',
    maxWidth: 420,
    width: '100%',
  },
  panelTV: {
    maxWidth: 520,
    padding: 32,
  },
  title: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    textAlign: 'center',
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    marginTop: 6,
  },
  dots: {
    flexDirection: 'row',
    gap: 16,
    marginTop: 20,
  },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: colors.textMuted,
  },
  dotFilled: {
    backgroundColor: colors.focus,
    borderColor: colors.focus,
  },
  error: {
    color: colors.danger,
    fontSize: 14,
    minHeight: 20,
    marginVertical: 12,
    textAlign: 'center',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  key: {
    borderRadius: 999,
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyText: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '700',
  },
  cancel: {
    marginTop: 16,
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 10,
  },
  cancelText: {
    color: colors.textMuted,
    fontSize: 16,
    fontWeight: '600',
  },
});
