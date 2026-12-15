import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { ToggleRow } from '@/components/ToggleRow';
import {
  describeEstimate,
  QUALITY_LABELS,
  QUALITY_PREFERENCES,
  useBandwidthEstimate,
} from '@/services/player/adaptiveBitrateService';
import { canUseExternalPlayer, LIVE_FORMAT_LABELS } from '@/services/playback';
import {
  RECOMMENDED_VIDEO_SETTINGS,
  resetVideoSettings,
  updateDeviceSettings,
  useDeviceSettings,
  type LiveFormatPreference,
  type PlayerPreference,
  type TrailerLanguage,
  type VideoQualityPreference,
} from '@/storage/deviceSettings';
import { colors } from '@/theme';

const FORMAT_HELP: Record<LiveFormatPreference, string> = {
  auto: 'Format de chaque playlist Xtream (MPEG-TS par défaut) ; en qualité Auto, HLS (.m3u8) est essayé d’abord, avec retour automatique au format de la playlist s’il échoue.',
  ts: 'MPEG-TS : le plus compatible et le plus réactif au zapping.',
  m3u8: 'HLS : utile si le serveur coupe les flux .ts ou derrière certains VPN / proxys.',
};

const TRAILER_HELP: Record<TrailerLanguage, string> = {
  fr: 'Bandes-annonces françaises (VF ou VOSTFR) en priorité ; anglais en repli si aucune n’existe.',
  en: 'Bandes-annonces américaines / anglaises (en-US) en priorité.',
  original: 'Bande-annonce dans la langue originale de l’œuvre (VO) ; anglais en repli.',
};

/** Paramètres › Lecture & Formats (réglages de l'appareil, tous profils). */
export function PlaybackSection() {
  const settings = useDeviceSettings();
  const estimate = useBandwidthEstimate();
  const isRecommended = (Object.keys(RECOMMENDED_VIDEO_SETTINGS) as (keyof typeof RECOMMENDED_VIDEO_SETTINGS)[]).every(
    (key) => settings[key] === RECOMMENDED_VIDEO_SETTINGS[key],
  );

  return (
    <View style={styles.root}>
      <Text style={styles.section}>Lecture & Formats</Text>

      <Button
        label="⚡ Rétablir les réglages vidéo recommandés (Auto)"
        variant="secondary"
        onPress={() => void resetVideoSettings()}
      />
      <Text style={styles.help}>
        {isRecommended
          ? '✓ Réglages recommandés actifs : qualité Auto (adaptatif), économie de données désactivée, format live Auto.'
          : 'Qualité Auto (adaptatif), économie de données désactivée et format live Auto : démarrage le plus rapide des chaînes et des films.'}
      </Text>

      <Text style={styles.label}>Qualité vidéo</Text>
      <SegmentedTabs<VideoQualityPreference>
        value={settings.videoQuality}
        onChange={(videoQuality) => void updateDeviceSettings({ videoQuality })}
        // Jamais de changement au simple passage du focus D-Pad (« 1080p » choisi en traversant la ligne).
        changeOnFocus={false}
        options={QUALITY_PREFERENCES.map((value) => ({ value, label: QUALITY_LABELS[value] }))}
      />
      <Text style={styles.help}>
        {settings.videoQuality === 'auto'
          ? 'Auto : le débit est mesuré au lancement (HLS privilégié en direct) ; en cas de coupures, la qualité baisse d’un cran sans perdre la position.'
          : 'Plafond fixe pour les flux adaptatifs (HLS) ; les flux à qualité unique ne changent pas.'}{' '}
        Débit actuel : {describeEstimate(estimate)}.
      </Text>
      <ToggleRow
        label="🍃 Économie de données / Connexion faible"
        description="Limite la qualité à SD (480p) : moins de données mobiles, moins de coupures."
        value={settings.dataSaver}
        onChange={(dataSaver) => void updateDeviceSettings({ dataSaver })}
      />
      <ToggleRow
        label="🔖 Nettoyer « À regarder plus tard »"
        description="Un film (ou le dernier épisode d'une série) vu à plus de 90 % quitte la liste ; il reste dans vos Favoris."
        value={settings.autoCleanWatchLater}
        onChange={(autoCleanWatchLater) => void updateDeviceSettings({ autoCleanWatchLater })}
      />

      <Text style={styles.label}>Format de flux Live TV</Text>
      <SegmentedTabs<LiveFormatPreference>
        value={settings.liveFormat}
        onChange={(liveFormat) => void updateDeviceSettings({ liveFormat })}
        changeOnFocus={false}
        options={(Object.keys(LIVE_FORMAT_LABELS) as LiveFormatPreference[]).map((value) => ({
          value,
          label: LIVE_FORMAT_LABELS[value],
        }))}
      />
      <Text style={styles.help}>{FORMAT_HELP[settings.liveFormat]} Les URL Xtream sont adaptées à la volée.</Text>

      <Text style={styles.label}>Langue préférée des bandes-annonces</Text>
      <SegmentedTabs<TrailerLanguage>
        value={settings.trailerLanguage}
        onChange={(trailerLanguage) => void updateDeviceSettings({ trailerLanguage })}
        changeOnFocus={false}
        options={[
          { value: 'fr', label: 'Français (VF/VOSTFR)' },
          { value: 'en', label: 'Anglais (en-US)' },
          { value: 'original', label: 'Langue originale' },
        ]}
      />
      <Text style={styles.help}>
        {TRAILER_HELP[settings.trailerLanguage]} Le bouton indique la langue trouvée (FR, VO…).
      </Text>

      <Text style={styles.label}>Lecteur vidéo par défaut</Text>
      <SegmentedTabs<PlayerPreference>
        value={settings.player}
        onChange={(player) => void updateDeviceSettings({ player })}
        changeOnFocus={false}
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
            : 'Lecture dans ICNTV. Depuis le lecteur, « ↗ Lecteur externe » ouvre le flux en cours dans VLC ou MX Player, et « 🎛️ Pistes & Qualité » change pistes, qualité et format live.'}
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
