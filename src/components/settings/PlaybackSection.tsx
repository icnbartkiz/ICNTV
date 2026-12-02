import { StyleSheet, Text, View } from 'react-native';

import { SegmentedTabs } from '@/components/SegmentedTabs';
import { canUseExternalPlayer, LIVE_FORMAT_LABELS } from '@/services/playback';
import {
  updateDeviceSettings,
  useDeviceSettings,
  type LiveFormatPreference,
  type PlayerPreference,
} from '@/storage/deviceSettings';
import { colors } from '@/theme';

const FORMAT_HELP: Record<LiveFormatPreference, string> = {
  auto: 'Utilise le format défini dans chaque playlist Xtream (MPEG-TS par défaut).',
  ts: 'MPEG-TS : le plus compatible et le plus réactif au zapping.',
  m3u8: 'HLS : utile si le serveur coupe les flux .ts ou derrière certains VPN / proxys.',
};

/** Paramètres › Lecture & Formats (réglages de l'appareil, tous profils). */
export function PlaybackSection() {
  const settings = useDeviceSettings();

  return (
    <View style={styles.root}>
      <Text style={styles.section}>Lecture & Formats</Text>

      <Text style={styles.label}>Format de flux Live TV</Text>
      <SegmentedTabs<LiveFormatPreference>
        value={settings.liveFormat}
        onChange={(liveFormat) => void updateDeviceSettings({ liveFormat })}
        options={(Object.keys(LIVE_FORMAT_LABELS) as LiveFormatPreference[]).map((value) => ({
          value,
          label: LIVE_FORMAT_LABELS[value],
        }))}
      />
      <Text style={styles.help}>{FORMAT_HELP[settings.liveFormat]} Les URL Xtream sont adaptées à la volée.</Text>

      <Text style={styles.label}>Lecteur vidéo par défaut</Text>
      <SegmentedTabs<PlayerPreference>
        value={settings.player}
        onChange={(player) => void updateDeviceSettings({ player })}
        options={[
          { value: 'internal', label: 'Lecteur intégré ICNTV (ExoPlayer)' },
          { value: 'external', label: 'Lecteur externe (VLC, MX Player…)' },
        ]}
      />
      <Text style={styles.help}>
        {!canUseExternalPlayer
          ? 'Le lecteur externe est disponible sur Android uniquement.'
          : settings.player === 'external'
            ? 'Les chaînes, films et épisodes s’ouvrent dans le lecteur vidéo installé (Android propose le choix de l’application). Le bouton « ↗ Lecteur externe » reste aussi disponible dans le lecteur intégré.'
            : 'Lecture dans ICNTV. Depuis le lecteur, « ↗ Lecteur externe » ouvre le flux en cours dans VLC ou MX Player, et « 📡 » change le format live.'}
      </Text>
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
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
});
