import express from 'express';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} from '@whiskeysockets/baileys';
import P from 'pino';
import fs from 'fs';
import path from 'path';
import os from 'os';

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
app.use(express.static('public'));

const PORT = process.env.PORT || 3000;
// Termux home dir එකේ session තියන එක /sdcard වලට වඩා safe
const SESSIONS_DIR = path.join(os.homedir(), 'dc-mini-sessions');
const MENU_IMG_PATH = path.resolve('./public/menu.png');

const ALL_CMD_KEYS = [
  'ping', 'alive', 'time',
  'groupinfo', 'tagall', 'kick',
  'owner', 'setprefix',
  'ytmp3', 'ytmp4', 'ig', 'tiktok',
];

fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const sessions = new Map();
const userCommandMap = new Map();

function cleanPhone(num = '') {
  return num.replace(/[^0-9]/g, '');
}

function getEnabledCommands(userId) {
  if (!userId || !userCommandMap.has(userId)) {
    return new Set(ALL_CMD_KEYS);
  }
  return userCommandMap.get(userId);
}

async function startSession(rawPhone, { requestPairing = false, userId = '' } = {}) {
  const phone = cleanPhone(rawPhone);
  if (!phone || phone.length < 8) {
    throw new Error('වලංගු country code සහිත දුරකථන අංකයක් ඇතුළත් කරන්න (උදා: 947XXXXXXXX).');
  }

  const sessionPath = path.join(SESSIONS_DIR, phone);
  fs.mkdirSync(sessionPath, { recursive: true });

  console.log(`⏳ [${phone}] Loading auth state from ${sessionPath}...`);
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

  let version;
  try {
    const vData = await fetchLatestBaileysVersion();
    version = vData.version;
    console.log(`ℹ️ [${phone}] Baileys version:`, version);
  } catch (e) {
    console.error(`⚠️ [${phone}] fetchLatestBaileysVersion error:`, e.message);
    version = [2, 3000, 1015901307];
  }

  const record = {
    phone,
    userId: userId || '',
    status: 'connecting',
    pairingCode: null,
    activatedSent: false,
    error: null,
    sock: null,
  };
  sessions.set(phone, record);

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
    browser: Browsers.ubuntu('Chrome'),
  });

  record.sock = sock;
  sock.ev.on('creds.update', async () => {
    try {
      fs.mkdirSync(sessionPath, { recursive: true });
      await saveCreds();
    } catch (e) {
      console.error(`⚠️ [${phone}] saveCreds error:`, e.message);
    }
  });

  let pairingRequested = false;

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    const current = sessions.get(phone);
    if (!current) return;

    console.log(`📡 [${phone}] connection=${connection || 'none'} qr=${Boolean(qr)}`);

    if (requestPairing && qr && !sock.authState.creds.registered && !pairingRequested) {
      pairingRequested = true;
      try {
        const code = await sock.requestPairingCode(phone);
        current.pairingCode = code;
        current.status = 'awaiting_pair';
        current.error = null;
        console.log(`🔑 [${phone}] Pairing Code: ${code}`);
      } catch (err) {
        current.status = 'error';
        current.error = err?.message || String(err);
        console.error(`❌ [${phone}] requestPairingCode failed:`, err);
      }
    }

    if (connection === 'open') {
      current.status = 'connected';
      current.pairingCode = null;
      current.error = null;
      console.log(`✅ [${phone}] Connected!`);

      if (!current.activatedSent) {
        current.activatedSent = true;
        try {
          await sock.sendMessage(`${phone}@s.whatsapp.net`, {
            text: '⚡ *DC MINI BOT ACTIVATE*\n👑 Owner: *DC DILA*\n🛠️ Dev: *94765529447*\nType *.menu* to view active commands.',
          });
        } catch (e) {
          console.error(`⚠️ [${phone}] Auto activate msg failed:`, e.message);
        }
      }
    } else if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const reasonMsg = lastDisconnect?.error?.message || '';
      console.log(`🔌 [${phone}] Closed. statusCode=${code} msg=${reasonMsg}`);

      if (code === DisconnectReason.loggedOut) {
        current.status = 'logged_out';
        current.pairingCode = null;
        setTimeout(() => {
          try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch {}
        }, 1500);
      } else if (current.status !== 'error') {
        current.status = current.pairingCode ? 'awaiting_pair' : 'reconnecting';
        setTimeout(() => {
          startSession(phone, { requestPairing: false, userId: current.userId }).catch(() => {});
        }, 2000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    const msg = messages[0];
    if (!msg?.message || msg.key.fromMe) return;

    const jid = msg.key.remoteJid;
    const body = (msg.message.conversation || msg.message.extendedTextMessage?.text || '').trim();
    if (!body || !body.startsWith('.')) return;

    const [cmdRaw, ...args] = body.slice(1).trim().split(/\s+/);
    const cmd = (cmdRaw || '').toLowerCase();
    const argText = args.join(' ').trim();

    const current = sessions.get(phone);
    const allowed = getEnabledCommands(current?.userId);

    if (cmd === 'menu') {
      const activeLines = ALL_CMD_KEYS.filter((k) => allowed.has(k)).map((k) => `• .${k}`);
      const menuCaption =
        `⚡ *DC MINI BOT 0.0*\n👑 Owner: DC DILA\n🛠️ Dev: 94765529447\n\n` +
        (activeLines.length ? activeLines.join('\n') : '• _No commands enabled_');

      if (fs.existsSync(MENU_IMG_PATH)) {
        await sock.sendMessage(jid, { image: fs.readFileSync(MENU_IMG_PATH), caption: menuCaption }, { quoted: msg });
      } else {
        await sock.sendMessage(jid, { text: menuCaption }, { quoted: msg });
      }
      return;
    }

    if (!allowed.has(cmd)) return;

    if (cmd === 'ping') {
      await sock.sendMessage(jid, { text: '⚡ *DC MINI BOT 0.0* Pong!' }, { quoted: msg });
    } else if (cmd === 'alive') {
      await sock.sendMessage(jid, { text: '🟢 *DC MINI BOT ACTIVATE* — Online!' }, { quoted: msg });
    } else if (cmd === 'time') {
      await sock.sendMessage(jid, { text: `🕒 ${new Date().toLocaleString('si-LK', { timeZone: 'Asia/Colombo' })}` }, { quoted: msg });
    } else if (cmd === 'owner') {
      await sock.sendMessage(jid, { text: '👑 *Owner:* DC DILA\n🛠️ *De