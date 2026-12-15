import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Modal, Platform, StyleSheet, Text, View, type HostInstance } from 'react-native';

import { Button } from '@/components/Button';
import { Focusable } from '@/components/Focusable';
import { QrCodeView } from '@/components/QrCodeView';
import { requestFocus } from '@/components/player/tvFocus';
import { useActiveProfile } from '@/context/ProfileContext';
import {
  buildShareContent,
  householdCode,
  recommendToHousehold,
  shareMediaNative,
  type ShareableMedia,
  type ShareOrigin,
} from '@/services/share/mediaShareService';
import { useSyncStatus } from '@/services/sync/syncEngine';
import { colors } from '@/theme';
import { encodeQr } from '@/utils/qrCode';

/** Délais de reprise du focus après la fermeture de la modale (fin d'animation native). */
const FOCUS_RESTORE_DELAYS_MS = [0, 120, 320];

interface ShareMediaButtonProps {
  media: ShareableMedia;
  origin?: ShareOrigin;
}

/**
 * Bouton « Partager » de la barre d'actions des fiches Film et Série.
 * - Mobile (`!Platform.isTV`) : feuille de partage du système (`Share.share`).
 * - Android TV : ouvre `ShareMediaModal` (QR code + « Recommander au Foyer »).
 *   Jamais `disabled` ; à la fermeture le focus revient sur ce bouton (et non
 *   sur le menu latéral).
 */
export function ShareMediaButton({ media, origin }: ShareMediaButtonProps) {
  const buttonRef = useRef<HostInstance>(null);
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const wasOpen = useRef(false);

  // Fermeture (Retour ou « Fermer ») : focus rendu au bouton « Partager », en plusieurs
  // tentatives car Android TV redonne parfois le focus au premier élément de l'écran.
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const timers = FOCUS_RESTORE_DELAYS_MS.map((ms) => setTimeout(() => requestFocus(buttonRef), ms));
    return () => timers.forEach(clearTimeout);
  }, [open]);

  const onPress = () => {
    if (Platform.isTV) {
      setOpen(true);
      return;
    }
    if (sharing) return;
    setSharing(true);
    shareMediaNative(media)
      .catch((e: unknown) => Alert.alert('Partage impossible', e instanceof Error ? e.message : String(e)))
      .finally(() => setSharing(false));
  };

  return (
    <>
      <Button ref={buttonRef} label="📤 Partager" variant="secondary" loading={sharing} onPress={onPress} />
      {Platform.isTV ? <ShareMediaModal visible={open} media={media} origin={origin} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

type RecommendState = { phase: 'idle' } | { phase: 'sending' } | { phase: 'sent' } | { phase: 'error'; message: string };

interface ShareMediaModalProps {
  visible: boolean;
  media: ShareableMedia;
  origin?: ShareOrigin;
  onClose: () => void;
}

/**
 * Partage depuis Android TV : QR code scannable vers la fiche (à ouvrir et
 * partager depuis le smartphone), et « Recommander au Foyer » qui dépose la
 * fiche dans `households.shared_recommendations` (Code Foyer connecté).
 */
export function ShareMediaModal({ visible, media, origin, onClose }: ShareMediaModalProps) {
  const profile = useActiveProfile();
  const { code } = useSyncStatus();
  const [recommend, setRecommend] = useState<RecommendState>({ phase: 'idle' });
  const content = useMemo(() => buildShareContent(media), [media]);
  // QR code en TypeScript pur (`encodeQr`) : une URL trop longue est seulement affichée en texte.
  const qrOk = useMemo(() => {
    try {
      encodeQr(content.url);
      return true;
    } catch {
      return false;
    }
  }, [content.url]);

  const close = () => {
    setRecommend({ phase: 'idle' });
    onClose();
  };

  const onRecommend = () => {
    // Jamais `disabled` (focus TV conservé) : appuis ignorés pendant l'envoi.
    if (recommend.phase === 'sending') return;
    if (!householdCode()) {
      setRecommend({ phase: 'error', message: 'Aucun Code Foyer connecté : Paramètres › Synchronisation & Multi-appareils.' });
      return;
    }
    setRecommend({ phase: 'sending' });
    recommendToHousehold(media, { origin, fromProfile: profile.name })
      .then(() => setRecommend({ phase: 'sent' }))
      .catch((e: unknown) => setRecommend({ phase: 'error', message: e instanceof Error ? e.message : String(e) }));
  };

  const recommendLabel =
    recommend.phase === 'sending'
      ? '⏳ Envoi au foyer…'
      : recommend.phase === 'sent'
        ? '✓ Recommandé au foyer'
        : '🏠 Recommander au Foyer';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close} statusBarTranslucent supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.qrColumn}>
            {qrOk ? <QrCodeView value={content.url} size={280} /> : null}
            <Text style={styles.qrHint}>📱 Scannez avec votre smartphone pour ouvrir la fiche et la partager.</Text>
          </View>
          <View style={styles.info}>
            <Text style={styles.title} numberOfLines={2}>
              📤 Partager « {media.title} »
            </Text>
            <Text style={styles.message} numberOfLines={9}>
              {content.message}
            </Text>
            <Text style={styles.url} numberOfLines={2}>
              {content.url}
            </Text>
            <View style={styles.actions}>
              <Focusable
                onPress={onRecommend}
                focusScale={1.04}
                accessibilityLabel="Recommander cette fiche aux autres appareils du foyer"
                accessibilityState={{ busy: recommend.phase === 'sending' }}
                style={[styles.action, styles.actionPrimary]}
              >
                <Text style={styles.actionText}>{recommendLabel}</Text>
              </Focusable>
              <Focusable onPress={close} focusScale={1.04} hasTVPreferredFocus accessibilityLabel="Fermer" style={styles.action}>
                <Text style={styles.actionText}>✕ Fermer</Text>
              </Focusable>
            </View>
            {recommend.phase === 'sent' ? (
              <Text style={styles.success}>La fiche apparaîtra sur les autres appareils du foyer {code ?? ''}.</Text>
            ) : recommend.phase === 'error' ? (
              <Text style={styles.error}>⚠️ {recommend.message}</Text>
            ) : !code ? (
              <Text style={styles.muted}>ℹ️ Reliez cet appareil à un Code Foyer pour recommander la fiche aux autres appareils.</Text>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  card: {
    flexDirection: 'row',
    gap: 32,
    maxWidth: 1100,
    width: '100%',
    padding: 32,
    borderRadius: 20,
    backgroundColor: colors.surface,
  },
  qrColumn: {
    alignItems: 'center',
    gap: 12,
    width: 300,
  },
  qrHint: {
    color: colors.textMuted,
    fontSize: 15,
    textAlign: 'center',
  },
  info: {
    flex: 1,
    gap: 12,
  },
  title: {
    color: colors.text,
    fontSize: 26,
    fontWeight: '900',
  },
  message: {
    color: colors.text,
    fontSize: 16,
    lineHeight: 23,
  },
  url: {
    color: colors.focus,
    fontSize: 15,
    fontWeight: '700',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 8,
  },
  action: {
    minHeight: 52,
    paddingHorizontal: 22,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
  },
  actionPrimary: {
    backgroundColor: colors.primary,
  },
  actionText: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
  success: {
    color: colors.success,
    fontSize: 15,
    fontWeight: '600',
  },
  error: {
    color: colors.danger,
    fontSize: 15,
  },
  muted: {
    color: colors.textMuted,
    fontSize: 14,
  },
});
