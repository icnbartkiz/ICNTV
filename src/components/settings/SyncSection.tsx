import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { TextField } from '@/components/TextField';
import {
  connectToHousehold,
  createSyncedHousehold,
  disconnectHousehold,
  startSyncEngine,
  syncNow,
  useSyncStatus,
  type SyncStatus,
} from '@/services/sync/syncEngine';
import {
  envDiagnostic,
  getSupabaseConfig,
  hasEnvSupabaseConfig,
  setSupabaseConfig,
  testSupabaseConnection,
} from '@/services/sync/supabaseSyncService';
import { colors } from '@/theme';

function formatDate(ms: number | null): string {
  if (!ms) return 'jamais';
  return new Date(ms).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
}

function statusLine(s: SyncStatus): { text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } {
  if (!s.configured) return { text: '⚪ Supabase non configuré', tone: 'muted' };
  if (!s.code) return { text: '⚪ Cet appareil n’est relié à aucun foyer', tone: 'muted' };
  switch (s.phase) {
    case 'syncing':
      return { text: '🔄 Synchronisation en cours…', tone: 'muted' };
    case 'offline':
      return { text: '📴 Hors-ligne : données conservées sur l’appareil', tone: 'warn' };
    case 'error':
      return { text: `⚠️ ${s.message ?? 'Erreur de synchronisation'}`, tone: 'error' };
    default:
      return { text: '🟢 Connecté à Supabase', tone: 'ok' };
  }
}

/**
 * Paramètres › Synchronisation & Multi-appareils : création d'un espace
 * synchronisé (Code Foyer), connexion d'un autre appareil (saisie au clavier
 * ou à la télécommande), état, dernière synchronisation, « Synchroniser
 * maintenant ». Configuration Supabase de repli si le build n'en a pas.
 */
export function SyncSection({ preferFocus = false }: { preferFocus?: boolean }) {
  const status = useSyncStatus();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'create' | 'connect' | 'sync' | 'config' | 'test' | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const envConfig = hasEnvSupabaseConfig();
  // Section repliée si le build contient déjà les variables Supabase.
  const [showConfig, setShowConfig] = useState(!envConfig);

  useEffect(() => {
    startSyncEngine();
    void syncNow();
  }, []);

  // Android TV : aucun bouton désactivé pendant une action (le focus sauterait sur « Accueil »
  // du menu latéral) ; les appuis pendant le chargement sont ignorés ici.
  const run = async (kind: NonNullable<typeof busy>, task: () => Promise<string>) => {
    if (busy !== null) return;
    setBusy(kind);
    setMessage(null);
    try {
      setMessage({ text: await task(), ok: true });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), ok: false });
    } finally {
      setBusy(null);
    }
  };

  // Création : aucune lecture ni validation du champ « Code Foyer » (réservé au 2e appareil).
  const create = () =>
    run('create', async () => {
      const created = await createSyncedHousehold();
      return `Espace créé : saisissez le code ${created} sur vos autres appareils (TV, téléphone).`;
    });

  const connect = () =>
    run('connect', async () => {
      const joined = await connectToHousehold(code);
      setCode('');
      return `Appareil connecté au foyer ${joined} : profils, playlists et historique récupérés.`;
    });

  const saveConfig = () =>
    run('config', async () => {
      if (!/^https:\/\/.+/i.test(url.trim())) throw new Error('URL Supabase invalide (https://…supabase.co).');
      if (!key.trim()) throw new Error('Clé publique manquante (sb_publishable_… ou anon).');
      await setSupabaseConfig(url, key);
      setUrl('');
      setKey('');
      const result = await testSupabaseConnection();
      void syncNow();
      return `Configuration enregistrée sur cet appareil. ${result}`;
    });

  const test = () => run('test', testSupabaseConnection);

  const disconnect = () =>
    Alert.alert(
      'Déconnecter cet appareil ?',
      'Les profils, playlists et l’historique restent sur cet appareil, mais ne seront plus synchronisés.',
      [
        { text: 'Annuler', style: 'cancel' },
        { text: 'Déconnecter', style: 'destructive', onPress: () => void disconnectHousehold() },
      ],
    );

  const line = statusLine(status);

  return (
    <View style={styles.root}>
      <Text style={styles.section}>Synchronisation & Multi-appareils</Text>
      <Text style={styles.help}>
        Retrouvez profils, playlists, Ma Liste et « Reprendre la lecture » sur tous vos appareils (téléphone, Android TV).
        Tout reste enregistré sur l’appareil et se synchronise en arrière-plan dès que le réseau est disponible.
      </Text>

      <View style={styles.card}>
        <Text style={[styles.status, styles[line.tone]]}>{line.text}</Text>
        {status.code ? (
          <>
            <Text style={styles.codeLabel}>Code Foyer</Text>
            <Text style={styles.code} selectable accessibilityLabel={`Code Foyer ${status.code.split('').join(' ')}`}>
              {status.code}
            </Text>
            <Text style={styles.help}>
              Dernière synchronisation : {formatDate(status.lastSyncAt)}
              {status.pending > 0 ? ` · ${status.pending} progression(s) en attente d’envoi` : ''}
            </Text>
          </>
        ) : null}
      </View>

      {status.configured && status.code ? (
        <View style={styles.row}>
          <Button
            label="🔄 Synchroniser maintenant"
            onPress={() => void run('sync', async () => {
              await syncNow();
              return 'Synchronisation terminée.';
            })}
            loading={busy === 'sync'}
            hasTVPreferredFocus={preferFocus}
          />
          <Button label="Déconnecter cet appareil" variant="secondary" onPress={disconnect} />
        </View>
      ) : null}

      {status.configured && !status.code ? (
        <>
          <Text style={styles.subsection}>Premier appareil</Text>
          <View style={styles.row}>
            <Button
              label="✨ Créer un espace synchronisé"
              onPress={() => void create()}
              loading={busy === 'create'}
              hasTVPreferredFocus={preferFocus}
            />
          </View>
          <Text style={styles.subsection}>Autre appareil (TV, téléphone)</Text>
          <View style={styles.row}>
            <TextField
              label="Code Foyer"
              value={code}
              onChangeText={(v) => setCode(v.toUpperCase())}
              placeholder="ICN-XXXXXX"
              autoCapitalize="characters"
              maxLength={12}
              returnKeyType="go"
              onSubmitEditing={() => void connect()}
              containerStyle={styles.codeInput}
              accessibilityLabel="Code Foyer à 6 caractères"
            />
            <Button label="📲 Connecter cet appareil" onPress={() => void connect()} loading={busy === 'connect'} />
          </View>
        </>
      ) : null}

      <Button
        label={`${showConfig ? '▾' : '▸'} Configuration Supabase`}
        variant="ghost"
        onPress={() => setShowConfig((v) => !v)}
      />
      {showConfig ? (
        <View style={styles.card}>
          <ConfigInfo />
          {!envConfig ? (
            <>
              <Text style={styles.help}>
                Champs de secours (stockés dans le trousseau sécurisé de l’appareil), utilisés tant que le build ne contient pas
                les variables EAS.
              </Text>
              <TextField
                label="URL du projet"
                value={url}
                onChangeText={setUrl}
                placeholder="https://xxxx.supabase.co"
                autoCapitalize="none"
                keyboardType="url"
              />
              <TextField
                label="Clé publique"
                value={key}
                onChangeText={setKey}
                placeholder="sb_publishable_…"
                autoCapitalize="none"
                secureTextEntry
              />
            </>
          ) : null}
          <View style={styles.row}>
            {!envConfig ? (
              <Button label="Enregistrer et tester" variant="secondary" onPress={() => void saveConfig()} loading={busy === 'config'} />
            ) : null}
            <Button label="🩺 Tester la connexion" variant="secondary" onPress={() => void test()} loading={busy === 'test'} />
          </View>
        </View>
      ) : null}

      {message ? <Text style={[styles.help, message.ok ? styles.ok : styles.error]}>{message.text}</Text> : null}
    </View>
  );
}

const KEY_FORMATS = {
  publishable: 'sb_publishable_… ✓',
  jwt: 'JWT (eyJ…) ✓',
  other: 'format inattendu ⚠️',
  missing: 'absente ✗',
} as const;

/** Diagnostic : variables du build, configuration active (jamais la clé elle-même). */
function ConfigInfo() {
  const [active, setActive] = useState('');
  const status = useSyncStatus();
  const env = envDiagnostic();
  useEffect(() => {
    void getSupabaseConfig().then((c) =>
      setActive(
        c
          ? `Active : ${c.url.replace(/^https?:\/\//i, '')} (${c.source === 'env' ? 'variables du build' : 'saisie sur l’appareil'})`
          : 'Aucune configuration active',
      ),
    );
  }, [status.configured]);
  return (
    <>
      <Text style={styles.help}>
        Build : EXPO_PUBLIC_SUPABASE_URL {env.url ? 'présente ✓' : 'absente ✗'} · EXPO_PUBLIC_SUPABASE_ANON_KEY{' '}
        {KEY_FORMATS[env.keyFormat]}
      </Text>
      <Text style={styles.help}>{active}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: 12,
  },
  section: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 8,
  },
  subsection: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  help: {
    color: colors.textMuted,
    fontSize: 15,
    lineHeight: 21,
  },
  card: {
    gap: 6,
    padding: 14,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  status: {
    fontSize: 15,
    fontWeight: '700',
  },
  codeLabel: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 4,
  },
  code: {
    color: colors.text,
    fontSize: 30,
    fontWeight: '900',
    letterSpacing: 4,
  },
  codeInput: {
    minWidth: 220,
    flexGrow: 1,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: 12,
  },
  ok: {
    color: colors.success,
  },
  warn: {
    color: colors.warning,
  },
  error: {
    color: colors.danger,
  },
  muted: {
    color: colors.textMuted,
  },
});
