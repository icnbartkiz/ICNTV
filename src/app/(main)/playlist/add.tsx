import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';


import { Button } from '@/components/Button';
import { PhoneConfigPanel } from '@/components/PhoneConfigPanel';
import { Screen } from '@/components/Screen';
import { SegmentedTabs } from '@/components/SegmentedTabs';
import { SharingPicker } from '@/components/SharingPicker';
import { TextField } from '@/components/TextField';
import { useActiveProfile } from '@/context/ProfileContext';
import { primeM3UCache } from '@/services/catalog';
import { isLikelyValidUrl, NetworkError } from '@/services/http';
import { fetchAndParseM3U, type M3UParseResult } from '@/services/m3uParser';
import { createXtreamClient, normalizeXtreamServerUrl } from '@/services/xtreamApi';
import { addPlaylist } from '@/storage/playlistRepository';
import { colors } from '@/theme';
import type { PlaylistSharing, XtreamAccountInfo } from '@/types/models';
import { describeAccount } from '@/utils/format';
import { createId } from '@/utils/id';
import {
  describePrefill,
  parsePlaylistLink,
  type PlaylistPrefill,
  toPrefill,
} from '@/utils/playlistLink';
import { goBack } from '@/utils/navigation';

type Tab = 'xtream' | 'm3u';
type EpgMode = 'api' | 'xmltv';
type Notice = { tone: 'success' | 'warning'; text: string };
type FormProps = { prefill?: PlaylistPrefill; sharing: PlaylistSharing };

const errorMessage = (error: unknown) =>
  error instanceof NetworkError || error instanceof Error ? error.message : 'Erreur inconnue.';

const hostOf = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/:?]/)[0];

export default function AddPlaylistScreen() {
  const profile = useActiveProfile();
  const [tab, setTab] = useState<Tab>('xtream');
  const [sharing, setSharing] = useState<PlaylistSharing>('all');
  // `id` change à chaque remplissage : remonte le formulaire avec les valeurs.
  const [prefill, setPrefill] = useState<{ id: number; data: PlaylistPrefill } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pasting, setPasting] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);

  const apply = (data: PlaylistPrefill, source: string) => {
    setPrefill((current) => ({ id: (current?.id ?? 0) + 1, data }));
    setTab(data.tab);
    setNotice({ tone: 'success', text: `${source} — ${describePrefill(data)}` });
  };

  const pasteFromClipboard = async () => {
    setPasting(true);
    setNotice(null);
    try {
      // Import paresseux : un ancien build sans le module natif ne plante pas.
      const Clipboard = await import('expo-clipboard');
      const text = await Clipboard.getStringAsync();
      const parsed = parsePlaylistLink(text);
      if (parsed) {
        apply(toPrefill(parsed, tab), '📋 Lien collé');
      } else {
        setNotice({
          tone: 'warning',
          text: text.trim()
            ? 'Aucun lien Xtream / M3U reconnu dans le presse-papiers.'
            : 'Le presse-papiers est vide : copiez un lien, ou utilisez « Envoyer depuis mon téléphone ».',
        });
      }
    } catch {
      setNotice({ tone: 'warning', text: 'Presse-papiers inaccessible sur cet appareil.' });
    } finally {
      setPasting(false);
    }
  };

  const formPrefill = prefill?.data.tab === tab ? prefill.data : undefined;
  const formKey = `${tab}-${prefill?.id ?? 0}`;

  return (
    <Screen scroll>
      <View style={styles.quickActions}>
        <Button
          label="📋 Coller un lien complet (Xtream / M3U)"
          onPress={() => void pasteFromClipboard()}
          loading={pasting}
          hasTVPreferredFocus
        />
        <Button
          label="📱 Envoyer depuis mon téléphone"
          variant="secondary"
          onPress={() => setPhoneOpen((open) => !open)}
        />
      </View>
      {notice ? (
        <Text style={[styles.notice, { color: colors[notice.tone] }]}>{notice.text}</Text>
      ) : null}
      {phoneOpen ? (
        <View style={styles.phonePanel}>
          <PhoneConfigPanel
            onReceived={(data) => {
              setPhoneOpen(false);
              apply(data, '📱 Reçu du téléphone');
            }}
            onClose={() => setPhoneOpen(false)}
          />
        </View>
      ) : null}
      <SegmentedTabs<Tab>
        value={tab}
        onChange={setTab}
        options={[
          { value: 'xtream', label: 'Xtream Codes API' },
          { value: 'm3u', label: 'Playlist M3U / M3U8' },
        ]}
      />
      {tab === 'xtream' ? (
        <XtreamForm key={formKey} prefill={formPrefill} sharing={sharing} />
      ) : (
        <M3UForm key={formKey} prefill={formPrefill} sharing={sharing} />
      )}
      <View style={styles.sharing}>
        <Text style={styles.label}>Profils</Text>
        <SharingPicker value={sharing} onChange={setSharing} ownerProfileId={profile.id} />
      </View>
    </Screen>
  );
}

// --- Xtream Codes -------------------------------------------------------------

function XtreamForm({ prefill, sharing }: FormProps) {
  const profile = useActiveProfile();
  const [name, setName] = useState(prefill?.name ?? '');
  const [server, setServer] = useState(prefill?.server ?? '');
  const [username, setUsername] = useState(prefill?.username ?? '');
  const [password, setPassword] = useState(prefill?.password ?? '');
  const [epgMode, setEpgMode] = useState<EpgMode>(prefill?.useXmltv ? 'xmltv' : 'api');
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<XtreamAccountInfo | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Toute modification invalide le test précédent.
  const edit = (setter: (v: string) => void) => (value: string) => {
    setter(value);
    setAccount(null);
    setError(null);
  };

  // URL complète (get.php?username=…&password=…) saisie ou collée dans « Serveur ».
  const changeServer = (value: string) => {
    const parsed = /username=/i.test(value) ? parsePlaylistLink(value) : null;
    if (parsed?.xtream) {
      setServer(parsed.xtream.server);
      setUsername(parsed.xtream.username);
      setPassword(parsed.xtream.password);
      if (parsed.useXmltv) setEpgMode('xmltv');
    } else {
      setServer(value);
    }
    setAccount(null);
    setError(null);
  };

  const canTest = server.trim() && username.trim() && password;

  const testConnection = async () => {
    // Android TV : bouton jamais désactivé pendant l'action (focus conservé), appuis ignorés.
    if (checking || saving || !canTest) return;
    if (!isLikelyValidUrl(server)) {
      setError('URL du serveur invalide (ex. http://exemple.com:8080).');
      return;
    }
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    setChecking(true);
    setError(null);
    setAccount(null);
    try {
      const client = createXtreamClient({ serverUrl: server, username, password });
      const result = await client.authenticate({ signal: abortRef.current.signal });
      setAccount(result.account);
    } catch (e) {
      if (!(e instanceof NetworkError && e.code === 'aborted')) setError(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    if (!account || saving) return;
    setSaving(true);
    try {
      const serverUrl = normalizeXtreamServerUrl(server);
      await addPlaylist(
        profile.id,
        {
          id: createId(),
          type: 'xtream',
          name: name.trim() || hostOf(serverUrl),
          serverUrl,
          account,
          useXmltv: epgMode === 'xmltv',
          createdAt: Date.now(),
        },
        { type: 'xtream', username: username.trim(), password },
        sharing,
      );
      goBack();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const summary = account ? describeAccount(account) : null;

  return (
    <View style={styles.form}>
      <TextField label="Nom de la playlist" value={name} onChangeText={setName} placeholder="Mon abonnement" />
      <TextField
        label="URL du serveur"
        value={server}
        onChangeText={changeServer}
        placeholder="http://exemple.com:8080"
        autoCapitalize="none"
        keyboardType="url"
      />
      <TextField
        label="Identifiant (username)"
        value={username}
        onChangeText={edit(setUsername)}
        autoCapitalize="none"
      />
      <TextField
        label="Mot de passe (password)"
        value={password}
        onChangeText={edit(setPassword)}
        autoCapitalize="none"
        secureTextEntry
      />
      <Text style={styles.label}>Guide TV (XMLTV)</Text>
      <SegmentedTabs<EpgMode>
        value={epgMode}
        onChange={setEpgMode}
        options={[
          { value: 'api', label: 'Par chaîne (léger)' },
          { value: 'xmltv', label: 'xmltv.php (complet)' },
        ]}
      />

      {error ? <Text style={styles.error}>⚠️ {error}</Text> : null}

      {account && summary ? (
        <View style={styles.statusCard}>
          <Text style={styles.statusTitle}>Connexion réussie</Text>
          <StatusLine label="État du compte" value={summary.label} tone={summary.tone} />
          <StatusLine label="Expiration" value={summary.expiry} />
          {account.maxConnections !== null ? (
            <StatusLine
              label="Connexions"
              value={`${account.activeConnections ?? 0} / ${account.maxConnections}`}
            />
          ) : null}
          {summary.tone === 'danger' ? (
            <Text style={styles.warning}>
              Le compte n’est pas actif : la playlist peut être enregistrée mais les flux ne seront
              probablement pas lisibles.
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          label="Tester la connexion"
          variant={account ? 'secondary' : 'primary'}
          onPress={() => void testConnection()}
          loading={checking}
          disabled={!canTest}
          hasTVPreferredFocus={!!prefill && !account}
        />
        {account ? (
          <Button
            label="Enregistrer la playlist"
            onPress={() => void save()}
            loading={saving}
            hasTVPreferredFocus
          />
        ) : null}
      </View>
    </View>
  );
}

// --- M3U ----------------------------------------------------------------------

function M3UForm({ prefill, sharing }: FormProps) {
  const profile = useActiveProfile();
  const [name, setName] = useState(prefill?.name ?? '');
  const [url, setUrl] = useState(prefill?.m3uUrl ?? '');
  const [epgUrl, setEpgUrl] = useState(prefill?.epgUrl ?? '');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<M3UParseResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const load = async () => {
    if (loading || saving || !url.trim()) return;
    if (!isLikelyValidUrl(url)) {
      setError('URL invalide (ex. http://exemple.com/playlist.m3u).');
      return;
    }
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    setLoading(true);
    setProgress(0);
    setError(null);
    setResult(null);
    try {
      const parsed = await fetchAndParseM3U(url, {
        signal: abortRef.current.signal,
        onProgress: setProgress,
      });
      setResult(parsed);
      // Guide déclaré dans l'en-tête (#EXTM3U url-tvg="…") : proposé par défaut.
      if (parsed.epgUrl) setEpgUrl((current) => current || parsed.epgUrl!);
    } catch (e) {
      if (!(e instanceof NetworkError && e.code === 'aborted')) setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const cancel = () => abortRef.current?.abort();

  const save = async () => {
    if (!result || saving) return;
    if (epgUrl.trim() && !isLikelyValidUrl(epgUrl)) {
      setError('URL du guide EPG invalide.');
      return;
    }
    setSaving(true);
    try {
      const id = createId();
      await addPlaylist(
        profile.id,
        {
          id,
          type: 'm3u',
          name: name.trim() || hostOf(url),
          entryCount: result.entries.length,
          epgUrl: epgUrl.trim() || undefined,
          createdAt: Date.now(),
        },
        { type: 'm3u', url: url.trim() },
        sharing,
      );
      primeM3UCache(id, result, url.trim()); // évite un second téléchargement (session et prochains lancements)
      goBack();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  const kindCounts = useMemo(() => {
    if (!result) return null;
    const counts = { live: 0, vod: 0, series: 0 };
    for (const entry of result.entries) counts[entry.kind]++;
    return counts;
  }, [result]);

  return (
    <View style={styles.form}>
      <TextField label="Nom de la playlist" value={name} onChangeText={setName} placeholder="Ma playlist" />
      <TextField
        label="URL M3U / M3U8"
        value={url}
        onChangeText={(v) => {
          setUrl(v);
          setResult(null);
          setError(null);
        }}
        placeholder="http://exemple.com/get.php?username=…&type=m3u_plus"
        autoCapitalize="none"
        keyboardType="url"
      />
      <TextField
        label="URL du guide EPG XMLTV (optionnel)"
        value={epgUrl}
        onChangeText={setEpgUrl}
        placeholder="http://exemple.com/epg.xml"
        autoCapitalize="none"
        keyboardType="url"
      />

      {error ? <Text style={styles.error}>⚠️ {error}</Text> : null}

      {loading ? (
        <View style={styles.progress}>
          <ActivityIndicator color={colors.text} />
          <Text style={styles.progressText}>
            Analyse en cours… {progress.toLocaleString('fr-FR')} entrées
          </Text>
          <Button label="Annuler" variant="ghost" onPress={cancel} />
        </View>
      ) : null}

      {result && kindCounts ? (
        <View style={styles.statusCard}>
          <Text style={styles.statusTitle}>Playlist chargée</Text>
          <StatusLine label="Entrées" value={result.entries.length.toLocaleString('fr-FR')} />
          <StatusLine label="Groupes" value={String(result.groups.length)} />
          <StatusLine
            label="Répartition"
            value={`${kindCounts.live} TV · ${kindCounts.vod} films · ${kindCounts.series} séries`}
          />
          {result.epgUrl ? <StatusLine label="Guide EPG" value="Détecté" /> : null}
        </View>
      ) : null}

      <View style={styles.actions}>
        <Button
          label="Charger la playlist"
          variant={result ? 'secondary' : 'primary'}
          onPress={() => void load()}
          loading={loading}
          disabled={!url.trim()}
          hasTVPreferredFocus={!!prefill?.m3uUrl && !result}
        />
        {result ? (
          <Button
            label="Enregistrer la playlist"
            onPress={() => void save()}
            loading={saving}
            hasTVPreferredFocus
          />
        ) : null}
      </View>
    </View>
  );
}

function StatusLine({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'success' | 'warning' | 'danger';
}) {
  return (
    <View style={styles.statusLine}>
      <Text style={styles.statusLabel}>{label}</Text>
      <Text style={[styles.statusValue, tone && { color: colors[tone] }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  quickActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 12,
  },
  notice: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 12,
    maxWidth: 640,
  },
  sharing: {
    gap: 8,
    maxWidth: 640,
    marginTop: 8,
  },
  phonePanel: {
    marginBottom: 16,
    maxWidth: 760,
  },
  label: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '600',
  },
  form: {
    gap: 14,
    maxWidth: 640,
  },
  error: {
    color: colors.danger,
    fontSize: 15,
  },
  warning: {
    color: colors.warning,
    fontSize: 13,
    marginTop: 4,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 4,
  },
  progress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  progressText: {
    color: colors.textMuted,
    fontSize: 15,
  },
  statusCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 16,
    gap: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  statusTitle: {
    color: colors.success,
    fontSize: 17,
    fontWeight: '800',
  },
  statusLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  statusLabel: {
    color: colors.textMuted,
    fontSize: 15,
  },
  statusValue: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'right',
  },
});
