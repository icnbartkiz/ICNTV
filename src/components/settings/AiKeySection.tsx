import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { TextField } from '@/components/TextField';
import { getAiKeyInfo, setAiApiKey, testAiKey, type AiKeyInfo } from '@/services/ai/aiSearchService';
import { colors } from '@/theme';

/**
 * Options techniques avancées — clé Google AI Studio (Gemini) :
 * - clé chargée au build (`EXPO_PUBLIC_AI_API_KEY`, masquée) ou « Aucune clé détectée » ;
 * - clé collée sur l'appareil (format `AQ.…` ou `AIza…`), vérifiée puis stockée
 *   dans SecureStore, sans recompiler l'APK ; retour à la clé du build ;
 * - « Tester la connexion Gemini » : appel minimal, statut exact (Succès 200 ou détail HTTP).
 */
export function AiKeySection() {
  const [info, setInfo] = useState<AiKeyInfo | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    void getAiKeyInfo().then(setInfo);
  }, []);

  // Android TV : aucun bouton n'est désactivé pendant une action (le focus sauterait au menu
  // latéral) ; les appuis pendant le chargement sont simplement ignorés.
  const save = async () => {
    if (busy !== null || !value.trim()) return;
    setBusy('save');
    setMessage(null);
    try {
      const result = await testAiKey(value);
      if (!result.ok) {
        setMessage({ text: `Clé non enregistrée : ${result.message}`, ok: false });
        return;
      }
      await setAiApiKey(value);
      setValue('');
      setInfo(await getAiKeyInfo());
      setMessage({ text: `Clé IA personnalisée enregistrée. ${result.message}`, ok: true });
    } finally {
      setBusy(null);
    }
  };

  const reset = async () => {
    if (busy !== null) return;
    await setAiApiKey(null);
    setInfo(await getAiKeyInfo());
    setMessage({ text: 'Clé personnalisée supprimée : retour à la clé par défaut (si elle est configurée).', ok: true });
  };

  /** Teste la clé saisie si le champ est rempli, sinon la clé active. */
  const test = async () => {
    if (busy !== null) return;
    setBusy('test');
    setMessage(null);
    try {
      const typed = value.trim();
      const result = await testAiKey(typed || undefined);
      const target = typed ? 'Clé saisie' : 'Clé active';
      setMessage({
        text: result.ok
          ? `✓ ${target} : ${result.message}`
          : `✗ ${target} : ${result.message}${typed ? '' : " La recherche IA utilisera l'analyse hors-ligne."}`,
        ok: result.ok,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.root}>
      <Text style={styles.section}>⚙️ Options techniques avancées</Text>
      <Text style={styles.subsection}>Recherche IA (Google AI Studio / Gemini)</Text>
      <Text style={styles.help}>
        Clé chargée au build :{' '}
        <Text style={styles.mono}>{info === null ? '…' : info.buildMasked || 'Aucune clé détectée'}</Text>
        {info && !info.buildMasked ? ' (secret GitHub EXPO_PUBLIC_AI_API_KEY vide au moment du build)' : ''}
      </Text>
      <Text style={[styles.status, info?.source === 'none' && { color: colors.warning }]}>
        {info === null
          ? '…'
          : info.source === 'custom'
            ? `✓ Clé collée sur l’appareil active (${info.masked})`
            : info.source === 'default'
              ? `✓ Clé du build active (${info.masked})`
              : 'Aucune clé IA : saisissez une clé Google AI Studio pour activer Gemini.'}
      </Text>
      <Text style={styles.help}>
        La recherche « ✨ Recherche IA » comprend les phrases naturelles (« une comédie familiale sans horreur »). Sans
        réseau ou en cas de quota atteint, une analyse hors-ligne prend le relais.
      </Text>
      <TextField
        label="Coller une clé API Gemini sur cet appareil (optionnel)"
        value={value}
        onChangeText={setValue}
        autoCapitalize="none"
        secureTextEntry
        placeholder="AIza… ou AQ.… (Google AI Studio)"
      />
      {message ? <Text style={[styles.help, { color: message.ok ? colors.success : colors.danger }]}>{message.text}</Text> : null}
      <View style={styles.row}>
        <Button label="🔌 Tester la connexion Gemini" variant="secondary" onPress={() => void test()} loading={busy === 'test'} />
        <Button
          label="Vérifier et enregistrer"
          onPress={() => void save()}
          loading={busy === 'save'}
        />
        {info?.source === 'custom' ? (
          <Button label="Revenir à la clé par défaut" variant="ghost" onPress={() => void reset()} />
        ) : null}
      </View>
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
  subsection: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
  },
  mono: {
    color: colors.text,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  status: {
    color: colors.success,
    fontSize: 15,
    fontWeight: '700',
  },
  help: {
    color: colors.textMuted,
    fontSize: 14,
    lineHeight: 20,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
});
