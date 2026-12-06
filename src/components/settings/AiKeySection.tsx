import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { TextField } from '@/components/TextField';
import { getAiKeyInfo, setAiApiKey, testAiKey, type AiKeyInfo } from '@/services/ai/aiSearchService';
import { colors } from '@/theme';

/**
 * Clé Google AI Studio de la recherche IA : clé intégrée active par défaut,
 * clé personnalisée (vérifiée puis stockée dans SecureStore), retour à la clé
 * intégrée et test de connexion en direct.
 */
export function AiKeySection() {
  const [info, setInfo] = useState<AiKeyInfo | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    void getAiKeyInfo().then(setInfo);
  }, []);

  const save = async () => {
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
    await setAiApiKey(null);
    setInfo(await getAiKeyInfo());
    setMessage({ text: 'Clé personnalisée supprimée : retour à la clé par défaut (si elle est configurée).', ok: true });
  };

  const test = async () => {
    setBusy('test');
    setMessage(null);
    try {
      const result = await testAiKey();
      setMessage({
        text: result.ok ? `✓ ${result.message}` : `✗ ${result.message} La recherche IA utilisera l'analyse hors-ligne.`,
        ok: result.ok,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.root}>
      <Text style={styles.section}>Recherche IA (Google AI Studio)</Text>
      <Text style={[styles.status, info?.source === 'none' && { color: colors.warning }]}>
        {info === null
          ? '…'
          : info.source === 'custom'
            ? `✓ Clé personnalisée active (${info.masked})`
            : info.source === 'default'
              ? `✓ Clé par défaut active (${info.masked})`
              : 'Aucune clé IA : saisissez une clé Google AI Studio pour activer Gemini.'}
      </Text>
      <Text style={styles.help}>
        La recherche « ✨ Recherche IA » comprend les phrases naturelles (« une comédie familiale sans horreur »). Sans
        réseau ou en cas de quota atteint, une analyse hors-ligne prend le relais.
      </Text>
      <TextField
        label="Clé API Google AI Studio personnalisée (optionnelle)"
        value={value}
        onChangeText={setValue}
        autoCapitalize="none"
        secureTextEntry
        placeholder="Collez votre clé Gemini"
      />
      {message ? <Text style={[styles.help, { color: message.ok ? colors.success : colors.danger }]}>{message.text}</Text> : null}
      <View style={styles.row}>
        <Button label="🔌 Tester la clé IA" variant="secondary" onPress={() => void test()} loading={busy === 'test'} disabled={busy !== null} />
        <Button
          label="Vérifier et enregistrer"
          onPress={() => void save()}
          loading={busy === 'save'}
          disabled={!value.trim() || busy !== null}
        />
        {info?.source === 'custom' ? (
          <Button label="Revenir à la clé par défaut" variant="ghost" onPress={() => void reset()} disabled={busy !== null} />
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
