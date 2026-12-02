import * as IntentLauncher from 'expo-intent-launcher';

const LAUNCH_FAILURE_WINDOW_MS = 1500;

/**
 * Lance une activité Android. La promesse d'expo-intent-launcher ne se résout
 * qu'au retour dans ICNTV, alors qu'un échec (aucune appli pour cet intent) est
 * immédiat : on n'attend donc qu'un court instant.
 * @returns `true` si l'activité a démarré.
 */
export async function launchActivity(
  action: string,
  params?: IntentLauncher.IntentLauncherParams,
): Promise<boolean> {
  const launch = IntentLauncher.startActivityAsync(action, params).then(
    () => true,
    () => false,
  );
  const started = new Promise<boolean>((resolve) => setTimeout(() => resolve(true), LAUNCH_FAILURE_WINDOW_MS));
  return Promise.race([launch, started]);
}
