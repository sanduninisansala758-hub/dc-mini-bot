const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
  delay
} = require("@whiskeysockets/baileys");

const app = express();
const PORT = process.env.PORT || 3000;
const STARTED_AT = Date.now();

const BOT_NAME = "DC MINI BOT 0.0";
const OWNER_NAME = "Cyber Dilishan (D. C. Dilah)";
const CHANNEL_URL = "https://whatsapp.com/channel/0029Vb9BAcI23n3Xew9aur1i";
const SESSIONS_DIR = path.join(__dirname, "sessions");
const PUBLIC_DIR = path.join(__dirname, "public");

app.use(cors());
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

fs.mkdirSync(SESSIONS_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

const sessions = new Map();

const cleanPhone = (num) => {
  let d = String(num || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("094")) d = d.slice(1);
  else if (d.length === 10 && d.startsWith("0")) d = `94${d.slice(1)}`;
  return d;
};

function formatUptime(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}h ${m}m ${s}s`;
}

function getMessageText(msg) {
  const m = msg?.message;
  if (!m) return "";
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  ).trim();
}

async function startSession(rawPhone, requestPair = false) {
  const phone = cleanPhone(rawPhone);
  if (!phone || phone.length < 8) {
    throw new Error("Invalid phone number");
  }

  const existing = sessions.get(phone);
  if (existing?.sock) {
    try {
      existing.sock.end?.(new Error("Restarting session"));
    } catch (_) {}
  }

  const authPath = path.join(SESSIONS_DIR, phone);
  if (requestPair && fs.existsSync(authPath)) {
    fs.rmSync(authPath, { recursive: true, force: true });
  }
  fs.mkdirSync(authPath, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(authPath);
  let version = [2, 3000, 1015901307];
  try {
    const latest = await fetchLatestBaileysVersion();
    if (latest?.version) version = latest.version;
  } catch (_) {}

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.ubuntu("Chrome")
  });

  const entry = {
    phone,
    status: "starting",
    pairingCode: null,
    updatedAt: Date.now(),
    sock
  };
  sessions.set(phone, entry);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === "open") {
      entry.status = "connected";
      entry.pairingCode = null;
      entry.updatedAt = Date.now();
      console.log(`[${BOT_NAME}] Connected: +${phone}`);
    } else if (connection === "close") {
      entry.status = "disconnected";
      entry.updatedAt = Date.now();
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut && code !== 401) {
        await delay(4000);
        if (sessions.get(phone)?.sock === sock) {
          startSession(phone, false).catch(() => {});
        }
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    const msg = messages?.[0];
    if (!msg?.message || msg.key?.fromMe) return;

    const from = msg.key?.remoteJid;
    const text = getMessageText(msg);
    if (!from || !text.startsWith(".")) return;

    const cmd = text.slice(1).trim().split(/\s+/)[0].toLowerCase();
    if (cmd === "ping") {
      const t0 = Date.now();
      await sock.sendMessage(from, { text: `🏓 Pong! ${Date.now() - t0}ms` });
    } else if (cmd === "alive") {
      await sock.sendMessage(from, {
        text: `🌸 *${BOT_NAME}* is ONLINE\n⏱️ Uptime: ${formatUptime(Date.now() - STARTED_AT)}\n📢 ${CHANNEL_URL}`
      });
    } else if (cmd === "menu") {
      await sock.sendMessage(from, {
        text: `🏮 *${BOT_NAME}*\n👑 By ${OWNER_NAME}\n\n• *.ping*\n• *.alive*\n• *.menu*\n\n📢 ${CHANNEL_URL}`
      });
    }
  });

  if (requestPair && !sock.authState.creds.registered) {
    await delay(2000);
    for (let i = 1; i <= 5; i++) {
      try {
        const rawCode = await sock.requestPairingCode(phone);
        if (rawCode) {
          entry.pairingCode = rawCode.match(/.{1,4}/g)?.join("-") || rawCode;
          entry.status = "pairing";
          entry.updatedAt = Date.now();
          break;
        }
      } catch (err) {
        if (i === 5) throw new Error(err?.message || "Failed to request pairing code");
        await delay(1500);
      }
    }
  }

  return entry;
}

app.get("/", (_req, res) => {
  res.json({ ok: true, bot: BOT_NAME, owner: OWNER_NAME, status: "running" });
});

app.get("/health", (_req, res) => {
  res.status(200).send("OK");
});

app.post("/api/pair", async (req, res) => {
  try {
    const phone = cleanPhone(req.body?.phone);
    if (!phone || phone.length < 8) {
      return res.status(400).json({ ok: false, error: "Valid phone number required" });
    }
    const session = await startSession(phone, true);
    if (!session.pairingCode) {
      return res.status(500).json({ ok: false, error: "Could not generate pairing code" });
    }
    res.json({ ok: true, phone: session.phone, code: session.pairingCode });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Pairing error" });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`${BOT_NAME} running on port ${PORT}`);
  const saved = fs.existsSync(SESSIONS_DIR)
    ? fs.readdirSync(SESSIONS_DIR).filter((d) => fs.existsSync(path.join(SESSIONS_DIR, d, "creds.json")))
    : [];
  for (const ph of saved) {
    try {
      await startSession(ph, false);
    } catch (_) {}
    await delay(3000);
  }
});
