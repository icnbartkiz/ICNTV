import { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../Button';
import { Focusable } from '../Focusable';
import {
  copyStreamUrl,
  openInCastApp,
  sendToHouseholdTv,
  shareStreamUrl,
  type CastTarget,
} from '@/services/cast/castService';
import { canUseExternalPlayer } from '@/services/playback';
import { useSyncStatus } from '@/services/sync/syncEngine';
import { colors } from '@/theme';

type Action = 'tv' | 'app' | 'share' | 'copy';

/**
 * Feuille « Caster » (mobile uniquement) : TV ICNTV du foyer, applications de
 * cast (Chromecast / Smart TV / DLNA), partage système, copie de l'URL.
 * `getTarget` n'est appelé qu'au choix d'une action (l'URL peut demander un appel réseau).
 */
export function CastSheet({
  visible,
  onClose,
  getTarget,
}: {
  visible: boolean;
  onClose: () => void;
  getTarget: () => CastTarget | Promise<CastTarget>;
}) {
  const insets = useSafeAreaInsets();
  const sync = useSyncStatus();
  const [busy, setBusy] = useState<Action | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const run = async (action: Action, task: (t: CastTarget) => Promise<void>, success: string) => {
    setBusy(action);
    setMessage(null);
    try {
      await task(await getTarget());
      setMessage({ text: success, ok: true });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), ok: false });
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    setMessage(null);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Fermer" />
      <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}>
        <Text style={styles.title}>📡 Caster</Text>

        <Option
          icon="📺"
          label="Envoyer vers ma TV ICNTV"
          detail={
            sync.code
              ? `La TV reliée au foyer ${sync.code} lance la lecture à la même position (application ICNTV ouverte).`
              : 'Reliez d’abord ce téléphone et la TV au même Code Foyer (Paramètres › Synchronisation).'
          }
          disabled={!sync.code}
          busy={busy === 'tv'}
          onPress={() => void run('tv', sendToHouseholdTv, '✅ Envoyé : la lecture démarre sur la TV dans quelques secondes.')}
        />
        {canUseExternalPlayer ? (
          <Option
            icon="📡"
            label="Chromecast / Smart TV / DLNA"
            detail="Ouvre le flux avec une application de cast installée : BubbleUPnP, Web Video Caster, VLC…"
            busy={busy === 'app'}
            onPress={() => void run('app', openInCastApp, 'Flux ouvert dans l’application choisie.')}
          />
        ) : null}
        <Option
          icon="↗"
          label="Partager le lien du flux"
          detail="Google Home, applications de cast, autre appareil…"
          busy={busy === 'share'}
          onPress={() => void run('share', shareStreamUrl, '')}
        />
        <Option
          icon="📋"
          label="Copier l’URL du flux"
          busy={busy === 'copy'}
          onPress={() => void run('copy', copyStreamUrl, '📋 URL copiée dans le presse-papiers.')}
        />

        <Text style={styles.warning}>⚠️ Le lien du flux contient vos identifiants IPTV : ne le partagez qu’avec vos appareils.</Text>
        {message?.text ? <Text style={[styles.message, message.ok ? styles.ok : styles.error]}>{message.text}</Text> : null}
        <Button label="Fermer" variant="ghost" onPress={close} />
      </View>
    </Modal>
  );
}

function Option({
  icon,
  label,
  detail,
  disabled,
  busy,
  onPress,
}: {
  icon: string;
  label: string;
  detail?: string;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
}) {
  return (
    <Focusable
      onPress={onPress}
      disabled={disabled || busy}
      focusScale={1.02}
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={styles.option}
    >
      <Text style={styles.optionIcon}>{busy ? '⏳' : icon}</Text>
      <View style={styles.optionTexts}>
        <Text style={styles.optionLabel}>{label}</Text>
        {detail ? <Text style={styles.optionDetail}>{detail}</Text> : null}
      </View>
    </Focusable>
  );
}

/** Bouton « 📡 Caster » des fiches (masqué sur TV). */
export function CastButton({ getTarget }: { getTarget: () => CastTarget | Promise<CastTarget> }) {
  const [open, setOpen] = useState(false);
  if (Platform.isTV) return null;
  return (
    <>
      <Button label="📡 Caster" variant="secondary" onPress={() => setOpen(true)} />
      <CastSheet visible={open} onClose={() => setOpen(false)} getTarget={getTarget} />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  sheet: {
    gap: 10,
    paddingHorizontal: 18,
    paddingTop: 18,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderColor: 'rgba(167,139,250,0.35)',
  },
  title: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  optionIcon: {
    width: 28,
    fontSize: 22,
    textAlign: 'center',
    color: colors.text,
  },
  optionTexts: {
    flex: 1,
    gap: 2,
  },
  optionLabel: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  optionDetail: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  warning: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  message: {
    fontSize: 14,
    fontWeight: '600',
  },
  ok: {
    color: colors.success,
  },
  error: {
    color: colors.danger,
  },
});
