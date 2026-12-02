import { useState } from 'react';
import { Linking, Modal, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { Focusable } from '@/components/Focusable';
import { colors } from '@/theme';

interface TrailerModalProps {
  youtubeId: string | null;
  title?: string;
  onClose: () => void;
}

/** Ouvre la vidéo dans l'app YouTube (Android / Android TV), sinon dans le navigateur. */
export async function openInYoutubeApp(youtubeId: string) {
  try {
    await Linking.openURL(`vnd.youtube:${youtubeId}`);
  } catch {
    await Linking.openURL(`https://www.youtube.com/watch?v=${youtubeId}`).catch(() => undefined);
  }
}

/**
 * Bande-annonce YouTube dans l'app, via le lecteur intégré officiel (iframe)
 * dans une WebView. La page est servie avec une origine HTTPS pour que YouTube
 * accepte la lecture intégrée. Repli : bouton « Ouvrir dans YouTube », proposé
 * automatiquement si la WebView échoue.
 */
export function TrailerModal({ youtubeId, title, onClose }: TrailerModalProps) {
  const [failed, setFailed] = useState(false);
  const visible = youtubeId !== null;

  const html = youtubeId
    ? `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;width:100%;height:100%}</style>
</head><body><iframe src="https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&playsinline=1&rel=0&modestbranding=1&fs=1"
allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe></body></html>`
    : '';

  const close = () => {
    setFailed(false);
    onClose();
  };

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={close} statusBarTranslucent supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.root}>
        <View style={styles.bar}>
          <Text style={styles.title} numberOfLines={1}>
            🎬 {title ?? 'Bande-annonce'}
          </Text>
          {youtubeId ? (
            <Focusable onPress={() => void openInYoutubeApp(youtubeId)} style={styles.button}>
              <Text style={styles.buttonText}>Ouvrir dans YouTube</Text>
            </Focusable>
          ) : null}
          <Focusable onPress={close} style={styles.button} hasTVPreferredFocus>
            <Text style={styles.buttonText}>✕ Fermer</Text>
          </Focusable>
        </View>

        {visible && !failed ? (
          <WebView
            source={{ html, baseUrl: 'https://www.youtube-nocookie.com' }}
            originWhitelist={['*']}
            style={styles.web}
            javaScriptEnabled
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            allowsFullscreenVideo
            onError={() => setFailed(true)}
            onHttpError={() => setFailed(true)}
          />
        ) : null}

        {failed && youtubeId ? (
          <View style={styles.fallback}>
            <Text style={styles.fallbackText}>
              La lecture intégrée n’est pas disponible sur cet appareil.
            </Text>
            <Focusable onPress={() => void openInYoutubeApp(youtubeId)} style={styles.button} hasTVPreferredFocus>
              <Text style={styles.buttonText}>▶ Lire dans l’app YouTube</Text>
            </Focusable>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 28,
    paddingBottom: 10,
  },
  title: {
    flex: 1,
    color: colors.text,
    fontSize: 17,
    fontWeight: '800',
  },
  button: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  buttonText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  web: {
    flex: 1,
    backgroundColor: '#000',
  },
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    padding: 24,
  },
  fallbackText: {
    color: colors.textMuted,
    fontSize: 16,
    textAlign: 'center',
  },
});
