import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../Button';
import { Focusable } from '../Focusable';
import { formatClock } from '../player/playerControls';
import {
  copyStreamUrl,
  householdTvController,
  sendToHouseholdTv,
  type CastTarget,
} from '@/services/cast/castService';
import { castActions, startCastSession, useActiveCast, type ActiveCast } from '@/services/cast/castSession';
import { castToDlnaDevice, discoverDlnaDevices, isDlnaAvailable, type DlnaDevice } from '@/services/cast/dlnaCastService';
import {
  castToGoogleDevice,
  isGoogleCastAvailable,
  watchGoogleCastDevices,
  type NativeCastDevice,
} from '@/services/cast/nativeCastService';
import { useSyncStatus } from '@/services/sync/syncEngine';
import { colors } from '@/theme';

const QUICK_BACK_S = 15;
const QUICK_FORWARD_S = 30;
const VOLUME_STEP = 0.1;

type GetTarget = () => CastTarget | Promise<CastTarget>;

/**
 * « Diffuser sur un écran » (mobile) : liste unifiée des écrans du Wi-Fi —
 * TV ICNTV du foyer, Chromecast / Google TV, Smart TV DLNA — puis
 * mini-contrôleur de la diffusion. Aucune feuille de partage ni application tierce.
 * `getTarget` n'est appelé qu'au choix d'un écran (l'URL peut demander un appel réseau).
 */
export function CastDeviceModal({
  visible,
  onClose,
  getTarget,
  onCastStarted,
}: {
  visible: boolean;
  onClose: () => void;
  getTarget: GetTarget;
  /** Diffusion lancée : le lecteur local peut se mettre en pause. */
  onCastStarted?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const active = useActiveCast();
  const [choosing, setChoosing] = useState(false);
  const showList = !active || choosing;

  const close = () => {
    setChoosing(false);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Fermer" />
      <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}>
        <View style={styles.header}>
          <Text style={styles.title}>📡 Diffuser sur un écran</Text>
          <Focusable onPress={close} style={styles.closeButton} accessibilityLabel="Fermer">
            <Text style={styles.closeText}>✕</Text>
          </Focusable>
        </View>
        {showList && visible ? (
          <DeviceList
            getTarget={getTarget}
            onStarted={() => {
              setChoosing(false);
              onCastStarted?.();
            }}
          />
        ) : active ? (
          <>
            <CastMiniController cast={active} />
            <Button label="🔁 Changer d’écran" variant="ghost" onPress={() => setChoosing(true)} />
          </>
        ) : null}
      </View>
    </Modal>
  );
}

// --- Liste des écrans ---------------------------------------------------------------------------

function DeviceList({ getTarget, onStarted }: { getTarget: GetTarget; onStarted: () => void }) {
  const sync = useSyncStatus();
  const [googleAvailable, setGoogleAvailable] = useState<boolean | null>(null);
  const [chromecasts, setChromecasts] = useState<NativeCastDevice[]>([]);
  const [dlna, setDlna] = useState<DlnaDevice[]>([]);
  const [dlnaScanning, setDlnaScanning] = useState(isDlnaAvailable());
  const [scan, setScan] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    void isGoogleCastAvailable().then((ok) => alive && setGoogleAvailable(ok));
    const stop = watchGoogleCastDevices(setChromecasts);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  useEffect(() => {
    if (!isDlnaAvailable()) return;
    return discoverDlnaDevices((device) => setDlna((list) => [...list.filter((d) => d.id !== device.id), device]), {
      onDone: () => setDlnaScanning(false),
    });
  }, [scan]);

  const rescan = () => {
    setDlna([]);
    setDlnaScanning(true);
    setScan((s) => s + 1);
  };

  const launch = async (key: string, run: (target: CastTarget) => Promise<void>) => {
    setBusy(key);
    setMessage(null);
    try {
      await run(await getTarget());
      onStarted();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), ok: false });
    } finally {
      setBusy(null);
    }
  };

  const isLiveOf = (t: CastTarget) => t.params.kind === 'live';
  const session = (t: CastTarget) => ({
    title: t.title,
    isLive: isLiveOf(t),
    startPosition: isLiveOf(t) ? 0 : t.positionSeconds,
    duration: t.durationSeconds,
  });

  const castIcntv = () =>
    launch('icntv', async (t) => {
      await sendToHouseholdTv(t);
      startCastSession({
        ...session(t),
        kind: 'icntv',
        deviceName: 'Ma TV ICNTV',
        controller: householdTvController(isLiveOf(t) ? 0 : t.positionSeconds),
      });
    });

  const castGoogle = (device: NativeCastDevice) =>
    launch(`gc:${device.id}`, async (t) => {
      const controller = await castToGoogleDevice(device.id, {
        url: t.url,
        title: t.title,
        posterUrl: t.posterUrl,
        startTime: t.positionSeconds,
        isLive: isLiveOf(t),
        seriesTitle: t.params.kind === 'episode' ? t.params.seriesTitle : undefined,
        durationSeconds: t.durationSeconds,
      });
      startCastSession({ ...session(t), kind: 'chromecast', deviceName: device.name, controller });
    });

  const castDlna = (device: DlnaDevice) =>
    launch(`dlna:${device.id}`, async (t) => {
      const controller = await castToDlnaDevice(device, {
        url: t.url,
        title: t.title,
        posterUrl: t.posterUrl,
        startTime: t.positionSeconds,
        isLive: isLiveOf(t),
      });
      startCastSession({ ...session(t), kind: 'dlna', deviceName: device.name, controller });
    });

  const copy = async () => {
    try {
      await copyStreamUrl(await getTarget());
      setMessage({ text: '📋 URL du flux copiée.', ok: true });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), ok: false });
    }
  };

  return (
    <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
      <SectionTitle label="Foyer ICNTV" />
      <DeviceRow
        icon="📺"
        label="Ma TV ICNTV"
        detail={
          sync.code
            ? `TV reliée au foyer ${sync.code} : lecture à la même position, tous formats (y compris .ts).`
            : 'Reliez ce téléphone et la TV au même Code Foyer (Paramètres › Synchronisation).'
        }
        disabled={!sync.code || busy !== null}
        busy={busy === 'icntv'}
        onPress={() => void castIcntv()}
      />

      <SectionTitle
        label="Chromecast / Google TV"
        scanning={googleAvailable === null || (googleAvailable && chromecasts.length === 0)}
      />
      {googleAvailable === false ? (
        <Text style={styles.empty}>
          Google Cast indisponible sur ce téléphone (services Google Play absents, ou version de l’application non
          compilée avec EAS Build).
        </Text>
      ) : chromecasts.length === 0 ? (
        <Text style={styles.empty}>Recherche des appareils Chromecast sur le Wi-Fi…</Text>
      ) : (
        chromecasts.map((d) => (
          <DeviceRow
            key={d.id}
            icon="📡"
            label={d.name}
            detail={d.model || 'Google Cast'}
            disabled={busy !== null}
            busy={busy === `gc:${d.id}`}
            onPress={() => void castGoogle(d)}
          />
        ))
      )}

      <SectionTitle label="Smart TV DLNA (Samsung, LG…)" scanning={dlnaScanning} />
      {!isDlnaAvailable() ? (
        <Text style={styles.empty}>Découverte DLNA indisponible dans cette version (build EAS requis).</Text>
      ) : dlna.length === 0 && !dlnaScanning ? (
        <Text style={styles.empty}>Aucune TV DLNA trouvée : vérifiez qu’elle est allumée sur le même Wi-Fi.</Text>
      ) : (
        dlna.map((d) => (
          <DeviceRow
            key={d.id}
            icon="🖥️"
            label={d.name}
            detail={[d.manufacturer, d.model].filter(Boolean).join(' · ') || 'DLNA / UPnP'}
            disabled={busy !== null}
            busy={busy === `dlna:${d.id}`}
            onPress={() => void castDlna(d)}
          />
        ))
      )}
      {isDlnaAvailable() && !dlnaScanning ? (
        <Button label="🔄 Rechercher à nouveau" variant="ghost" onPress={rescan} />
      ) : null}

      {message ? <Text style={[styles.message, message.ok ? styles.ok : styles.error]}>{message.text}</Text> : null}
      <Pressable onPress={() => void copy()} accessibilityRole="button" style={styles.copyLink}>
        <Text style={styles.copyText}>📋 Copier l’URL du flux</Text>
      </Pressable>
      <Text style={styles.warning}>⚠️ L’adresse du flux contient vos identifiants IPTV : elle n’est envoyée qu’à l’écran choisi.</Text>
    </ScrollView>
  );
}

function SectionTitle({ label, scanning }: { label: string; scanning?: boolean }) {
  return (
    <View style={styles.sectionTitle}>
      <Text style={styles.sectionText}>{label}</Text>
      {scanning ? <ActivityIndicator size="small" color={colors.textMuted} /> : null}
    </View>
  );
}

function DeviceRow({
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
      disabled={disabled}
      focusScale={1.02}
      accessibilityLabel={label}
      accessibilityHint={detail}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={[styles.option, disabled && !busy && styles.optionDisabled]}
    >
      <Text style={styles.optionIcon}>{icon}</Text>
      <View style={styles.optionTexts}>
        <Text style={styles.optionLabel} numberOfLines={1}>
          {label}
        </Text>
        {detail ? <Text style={styles.optionDetail}>{detail}</Text> : null}
      </View>
      {busy ? <ActivityIndicator color={colors.text} /> : null}
    </Focusable>
  );
}

// --- Mini-contrôleur -------------------------------------------------------------------------

const KIND_LABELS: Record<ActiveCast['kind'], string> = {
  icntv: 'TV ICNTV',
  chromecast: 'Chromecast',
  dlna: 'DLNA',
};

/** Pilotage de l'écran distant : Lecture/Pause, -15 s / +30 s, progression, volume, arrêt. */
export function CastMiniController({ cast, compact }: { cast: ActiveCast; compact?: boolean }) {
  const { state } = cast;
  const [barWidth, setBarWidth] = useState(0);
  const canSeek = !cast.isLive && state.duration > 0;
  const ratio = canSeek ? Math.min(1, Math.max(0, state.position / state.duration)) : 0;
  const volume = state.volume ?? 0.5;

  return (
    <View style={[styles.controller, compact && styles.controllerCompact]}>
      <View style={styles.controllerHeader}>
        <View style={styles.optionTexts}>
          <Text style={styles.castingLabel} numberOfLines={1}>
            📡 {KIND_LABELS[cast.kind]} · {cast.deviceName}
          </Text>
          <Text style={styles.castingTitle} numberOfLines={1}>
            {cast.isLive ? '🔴 ' : ''}
            {cast.title}
          </Text>
        </View>
        {state.ended ? <Text style={styles.ended}>Terminé</Text> : null}
      </View>

      {!cast.isLive && !compact ? (
        <View style={styles.progressRow}>
          <Text style={styles.time}>{formatClock(state.position)}</Text>
          <Pressable
            style={styles.progressTouch}
            disabled={!canSeek}
            onLayout={(e: LayoutChangeEvent) => setBarWidth(e.nativeEvent.layout.width)}
            onPress={(e) => {
              if (barWidth > 0) void castActions.seekTo((e.nativeEvent.locationX / barWidth) * state.duration);
            }}
            accessibilityRole="adjustable"
            accessibilityLabel="Progression sur la TV"
          >
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${ratio * 100}%` }]} />
            </View>
          </Pressable>
          <Text style={styles.time}>{state.duration > 0 ? formatClock(state.duration) : '--:--'}</Text>
        </View>
      ) : null}

      <View style={styles.controlRow}>
        {!cast.isLive ? (
          <ControlPill label={`↺ -${QUICK_BACK_S}s`} onPress={() => void castActions.seekBy(-QUICK_BACK_S)} />
        ) : null}
        <ControlPill
          label={state.playing ? '⏸ Pause' : '▶ Lecture'}
          primary
          onPress={() => void (state.playing ? castActions.pause() : castActions.play())}
        />
        {!cast.isLive ? (
          <ControlPill label={`+${QUICK_FORWARD_S}s ↻`} onPress={() => void castActions.seekBy(QUICK_FORWARD_S)} />
        ) : null}
        {compact ? <ControlPill label="⏹" danger onPress={() => void castActions.stop()} /> : null}
      </View>

      {compact ? null : (
        <View style={styles.controlRow}>
          <ControlPill label="🔉 −" onPress={() => void castActions.setVolume(volume - VOLUME_STEP)} />
          <ControlPill label="🔊 +" onPress={() => void castActions.setVolume(volume + VOLUME_STEP)} />
          <ControlPill label="⏹ Arrêter la diffusion" danger onPress={() => void castActions.stop()} />
        </View>
      )}

      {cast.error ? <Text style={[styles.message, styles.error]}>{cast.error}</Text> : null}
      {cast.kind === 'icntv' && !compact ? (
        <Text style={styles.warning}>Les commandes arrivent sur la TV en 3 s environ ; la position affichée est estimée.</Text>
      ) : null}
    </View>
  );
}

function ControlPill({
  label,
  onPress,
  primary,
  danger,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  danger?: boolean;
}) {
  return (
    <Focusable
      onPress={onPress}
      accessibilityLabel={label}
      style={[styles.pill, primary && styles.pillPrimary, danger && styles.pillDanger]}
    >
      <Text style={styles.pillText}>{label}</Text>
    </Focusable>
  );
}

/** Mini-contrôleur flottant de l'application (mobile), visible pendant une diffusion. */
export function CastMiniBar({ bottomOffset }: { bottomOffset: number }) {
  const active = useActiveCast();
  if (Platform.isTV || !active) return null;
  return (
    <View style={[styles.miniBar, { bottom: bottomOffset }]} pointerEvents="box-none">
      <CastMiniController cast={active} compact />
    </View>
  );
}

/** Bouton « 📡 Diffuser » des fiches (masqué sur TV). */
export function CastButton({ getTarget }: { getTarget: GetTarget }) {
  const [open, setOpen] = useState(false);
  if (Platform.isTV) return null;
  return (
    <>
      <Button label="📡 Diffuser" variant="secondary" onPress={() => setOpen(true)} />
      <CastDeviceModal visible={open} onClose={() => setOpen(false)} getTarget={getTarget} />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  sheet: {
    maxHeight: '85%',
    gap: 10,
    paddingHorizontal: 18,
    paddingTop: 18,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderColor: 'rgba(167,139,250,0.35)',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  title: {
    flex: 1,
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
  },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  closeText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '800',
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    gap: 10,
    paddingBottom: 8,
  },
  sectionTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  sectionText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  empty: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  optionDisabled: {
    opacity: 0.5,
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
  copyLink: {
    alignSelf: 'flex-start',
    paddingVertical: 6,
  },
  copyText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
    textDecorationLine: 'underline',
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
  controller: {
    gap: 12,
    padding: 14,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'rgba(167,139,250,0.35)',
  },
  controllerCompact: {
    gap: 8,
    padding: 10,
    backgroundColor: 'rgba(21,27,46,0.97)',
  },
  controllerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  castingLabel: {
    color: '#A78BFA',
    fontSize: 12,
    fontWeight: '800',
  },
  castingTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  ended: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  progressTouch: {
    flex: 1,
    height: 28,
    justifyContent: 'center',
  },
  progressTrack: {
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.focus,
  },
  time: {
    color: colors.text,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  controlRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  pillPrimary: {
    backgroundColor: '#6C47FF',
  },
  pillDanger: {
    backgroundColor: 'rgba(239,68,68,0.25)',
  },
  pillText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  miniBar: {
    position: 'absolute',
    left: 10,
    right: 10,
  },
});
