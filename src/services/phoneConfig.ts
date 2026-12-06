/**
 * « Envoyer depuis mon téléphone » : la TV héberge un mini formulaire sur le
 * réseau local (module natif icntv-device), le téléphone le remplit dans son
 * navigateur et les champs reviennent à l'application. Aucun service tiers :
 * les identifiants ne quittent jamais le réseau local.
 */
import * as Network from 'expo-network';

import IcntvDevice from '../../modules/icntv-device';
import { parsePlaylistLink, type PlaylistPrefill, toPrefill } from '@/utils/playlistLink';

export const PREFERRED_PORT = 8765;
/** Le serveur s'arrête tout seul après ce délai. */
export const SESSION_TTL_MS = 15 * 60 * 1000;

/** Disponible seulement avec un build natif récent (Android). */
export const isPhoneConfigSupported =
  !!IcntvDevice && typeof IcntvDevice.startConfigServer === 'function';

export interface PhoneConfigSession {
  url: string;
  stop: () => void;
}

export async function startPhoneConfigSession(
  onReceived: (prefill: PlaylistPrefill) => void,
): Promise<PhoneConfigSession> {
  const device = IcntvDevice;
  if (!device || !isPhoneConfigSupported) {
    throw new Error('Fonction disponible uniquement sur Android (nouveau build requis).');
  }
  const ip = await Network.getIpAddressAsync().catch(() => '');
  if (!ip || ip === '0.0.0.0' || ip.includes(':')) {
    throw new Error('Adresse IP locale introuvable : connectez l’appareil au Wi-Fi ou en Ethernet.');
  }

  const subscription = device.addListener('onConfigReceived', ({ fields }) => {
    const prefill = phoneFieldsToPrefill(fields);
    if (prefill) onReceived(prefill);
  });
  try {
    const { port, token } = await device.startConfigServer(FORM_HTML, DONE_HTML, PREFERRED_PORT);
    let stopped = false;
    return {
      url: `http://${ip}:${port}/?t=${token}`,
      stop: () => {
        if (stopped) return;
        stopped = true;
        subscription.remove();
        device.stopConfigServer();
      },
    };
  } catch (e) {
    subscription.remove();
    throw e;
  }
}

const withScheme = (value: string) => (/^https?:\/\//i.test(value) ? value : `http://${value}`);

/** Convertit les champs du formulaire web en valeurs à pré-remplir. */
export function phoneFieldsToPrefill(fields: Record<string, string>): PlaylistPrefill | null {
  const get = (key: string) => (fields[key] ?? '').trim();
  const parsed = parsePlaylistLink(get('link')) ?? {};

  const server = get('server');
  const username = get('username');
  const password = fields.password ?? '';
  if (server && username && password) {
    const fromUrl = parsePlaylistLink(withScheme(server))?.xtream;
    parsed.xtream = {
      server: (fromUrl?.server ?? withScheme(server)).replace(/\/+$/, ''),
      username,
      password,
    };
  } else if (server && !parsed.xtream) {
    // URL get.php complète collée dans le champ « Serveur ».
    Object.assign(parsed, parsePlaylistLink(withScheme(server)));
  }
  if (get('m3u')) parsed.m3uUrl = get('m3u');
  if (get('epg')) parsed.epgUrl = get('epg');
  if (get('xmltv') === 'on') parsed.useXmltv = true;

  if (!parsed.xtream && !parsed.m3uUrl && !parsed.epgUrl) return null;
  const mode = get('mode') === 'm3u' ? 'm3u' : 'xtream';
  return { ...toPrefill(parsed, mode), name: get('name') || undefined };
}

// --- Pages servies au téléphone ---------------------------------------------

const STYLE = `
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Roboto,sans-serif;
background:#0B0F19;color:#F1F5F9;padding:20px;max-width:520px;margin:auto}
h1{font-size:22px;margin:4px 0 4px}p{color:#A5ADC2;font-size:14px;line-height:1.45}
label{display:block;font-size:13px;color:#A5ADC2;margin:14px 0 6px;font-weight:600}
input,textarea{width:100%;padding:13px;border-radius:10px;border:2px solid #2A3352;
background:#1F2740;color:#F1F5F9;font-size:16px}input:focus,textarea:focus{outline:none;border-color:#4F46E5}
.tabs{display:flex;gap:8px;margin:16px 0 4px}.tabs label{flex:1;margin:0;text-align:center;padding:12px;
border-radius:10px;background:#1F2740;border:2px solid #2A3352;color:#F1F5F9;cursor:pointer}
.tabs input{display:none}.tabs input:checked+span{color:#4F46E5}
.check{display:flex;gap:10px;align-items:center;color:#F1F5F9;font-weight:500}.check input{width:auto}
button{width:100%;margin-top:22px;padding:15px;border:0;border-radius:12px;background:#4F46E5;
color:#fff;font-size:17px;font-weight:700}.or{text-align:center;margin:18px 0 0;color:#64748B}
`;

const FORM_HTML = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>ICNTV – Ajouter une playlist</title><style>${STYLE}</style></head><body>
<h1>📺 ICNTV</h1><p>Saisissez vos identifiants : ils sont envoyés directement à votre TV
sur le réseau local, sans passer par Internet.</p>
<form method="post" action="/submit?t={{TOKEN}}" accept-charset="UTF-8" autocomplete="off">
<label for="link">Lien complet (get.php, M3U…) – optionnel</label>
<textarea id="link" name="link" rows="3" autocapitalize="none" autocorrect="off" spellcheck="false"
placeholder="http://serveur:port/get.php?username=…&amp;password=…"></textarea>
<p class="or">— ou remplissez les champs —</p>
<div class="tabs">
<label><input type="radio" name="mode" value="xtream" checked onchange="sw()"><span>Xtream Codes</span></label>
<label><input type="radio" name="mode" value="m3u" onchange="sw()"><span>M3U</span></label>
</div>
<label for="name">Nom de la playlist</label><input id="name" name="name" placeholder="Mon abonnement">
<div id="xtream">
<label for="server">URL du serveur</label>
<input id="server" name="server" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="http://exemple.com:8080">
<label for="username">Identifiant</label>
<input id="username" name="username" autocapitalize="none" autocorrect="off" spellcheck="false">
<label for="password">Mot de passe</label>
<input id="password" name="password" type="password" autocapitalize="none" autocorrect="off" spellcheck="false">
<label class="check"><input type="checkbox" name="xmltv"> Guide TV complet (xmltv.php)</label>
</div>
<div id="m3u" style="display:none">
<label for="m3uurl">URL M3U / M3U8</label>
<input id="m3uurl" name="m3u" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false">
</div>
<label for="epg">URL du guide XMLTV (optionnel)</label>
<input id="epg" name="epg" type="url" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="http://exemple.com/epg.xml">
<button type="submit">Envoyer à la TV</button>
</form>
<script>function sw(){var m=document.querySelector('input[name=mode]:checked').value;
document.getElementById('xtream').style.display=m==='xtream'?'':'none';
document.getElementById('m3u').style.display=m==='m3u'?'':'none';}</script>
</body></html>`;

const DONE_HTML = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>ICNTV – Envoyé</title>
<style>${STYLE}</style></head><body style="text-align:center;padding-top:60px">
<h1>✅ Envoyé !</h1><p>Les informations ont été transmises à votre TV.<br>
Vérifiez-les à l’écran puis validez avec la télécommande.</p><p>Vous pouvez fermer cette page.</p>
</body></html>`;
