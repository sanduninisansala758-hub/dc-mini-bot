const express = require("express"), cors = require("cors"), fs = require("fs"), path = require("path");
const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, Browsers, delay } = require("@whiskeysockets/baileys");
const app = express(), PORT = process.env.PORT || 3000;
const SESSIONS_ROOT = path.join(__dirname, "sessions"), STATE_FILE = path.join(__dirname, "bot-state.json");
app.use(cors()); app.use(express.json()); app.use(express.static(path.join(__dirname, "public")));
if (!fs.existsSync(SESSIONS_ROOT)) fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
const DEFAULT_COMMANDS = {
  ping: { enabled: true, category: "Basic", desc: "Check bot latency" },
  alive: { enabled: true, category: "Basic", desc: "Check DC MINI BOT 0.0 status" },
  menu: { enabled: true, category: "Basic", desc: "Show active command list" },
  tagall: { enabled: true, category: "Group", desc: "Mention group members" },
  kick: { enabled: true, category: "Group", desc: "Remove a member" },
  owner: { enabled: true, category: "Owner", desc: "Owner & developer info" },
  ytmp4: { enabled: true, category: "Download", desc: "Download media request" }
};
function loadState() { try { if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch (_) {} return { users: {} }; }
function saveState(st) { try { fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), "utf8"); } catch (_) {} }
let dbState = loadState();
function getUserConfig(u = "default") {
  const k = String(u || "default");
  if (!dbState.users[k]) { dbState.users[k] = { autoReply: true, commands: JSON.parse(JSON.stringify(DEFAULT_COMMANDS)) }; saveState(dbState); }
  return dbState.users[k];
}
const activeSessions = new Map(), cleanPhone = (n) => String(n || "").replace(/\D/g, "");
const getText = (m) => { const x = m?.message; return x ? (x.conversation || x.extendedTextMessage?.text || x.imageMessage?.caption || x.videoMessage?.caption || "").trim() : ""; };
async function startBotSession(phoneNumber, userId = "default", requestPairing = false) {
  const phone = cleanPhone(phoneNumber);
  if (!phone || phone.length < 8) throw new Error("Invalid phone number");
  const sessionDir = path.join(SESSIONS_ROOT, phone);
  fs.mkdirSync(sessionDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  let version = [2, 3000, 1015901307];
  try { const l = await fetchLatestBaileysVersion(); if (l?.version) version = l.version; } catch (_) {}
  const sock = makeWASocket({ version, auth: state, printQRInTerminal: false, browser: Browsers.ubuntu("Chrome") });
  const ex = activeSessions.get(phone) || {};
  const rec = { phone, userId, status: ex.status || "starting", pairingCode: ex.pairingCode || null, updatedAt: Date.now(), sock };
  activeSessions.set(phone, rec);
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async (up) => {
    const { connection, lastDisconnect } = up;
    if (connection === "open") {
      rec.status = "connected"; rec.pairingCode = null; rec.updatedAt = Date.now();
      const cfg = getUserConfig(rec.userId);
      if (cfg.autoReply && sock.user?.id) { try { await sock.sendMessage(sock.user.id, { text: "*DC MINI BOT 0.0* Activated!\nOwner: *DC DILA*\nDev: *94765529447*\nType *.menu* for commands." }); } catch (_) {} }
    } else if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      rec.status = "disconnected"; rec.updatedAt = Date.now();
      if (code !== DisconnectReason.loggedOut) { await delay(3000); startBotSession(phone, rec.userId, false).catch(() => {}); }
    }
  });
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    const msg = messages?.[0];
    if (!msg?.message || msg.key?.fromMe) return;
    const from = msg.key.remoteJid, text = getText(msg);
    if (!from || !text) return;
    const cfg = getUserConfig(rec.userId);
    if (!text.startsWith(".")) {
      if (cfg.autoReply && text.toLowerCase() === "hi") await sock.sendMessage(from, { text: "Hello! *DC MINI BOT 0.0* is online. Send *.menu* for commands." });
      return;
    }
    const args = text.slice(1).trim().split(/\s+/), cmd = (args.shift() || "").toLowerCase(), meta = cfg.commands[cmd];
    if (!meta) return;
    if (!meta.enabled) { await sock.sendMessage(from, { text: `Command *${cmd}* is disabled on your dashboard.` }); return; }
    if (cmd === "ping") await sock.sendMessage(from, { text: "Pong! *DC MINI BOT 0.0* speed is optimal." });
    else if (cmd === "alive") await sock.sendMessage(from, { text: "*DC MINI BOT 0.0* is *ACTIVE & RUNNING*.\nOwner: DC DILA | Dev: 94765529447" });
    else if (cmd === "menu") {
      const g = {};
      for (const [k, v] of Object.entries(cfg.commands)) { if (!v.enabled) continue; g[v.category] = g[v.category] || []; g[v.category].push(`.${k} — ${v.desc}`); }
      let out = "*DC MINI BOT 0.0 — COMMAND MENU*\nOwner: DC DILA | Dev: 94765529447\n\n";
      for (const [cat, list] of Object.entries(g)) out += `*${cat}*\n${list.map((i) => `• ${i}`).join("\n")}\n\n`;
      await sock.sendMessage(from, { text: out.trim() });
    } else if (cmd === "owner") await sock.sendMessage(from, { text: "*Owner:* DC DILA\n*Developer:* +94 76 552 9447\n*Bot:* DC MINI BOT 0.0" });
    else if (cmd === "tagall" || cmd === "kick" || cmd === "ytmp4") await sock.sendMessage(from, { text: `Executing *.${cmd}* on *DC MINI BOT 0.0*...` });
  });
  if (requestPairing && !sock.authState.creds.registered) {
    await delay(2000);
    const raw = await sock.requestPairingCode(phone);
    rec.pairingCode = raw?.match(/.{1,4}/g)?.join("-") || raw;
    rec.status = "pairing"; rec.updatedAt = Date.now();
  }
  return rec;
}
app.get("/", (_req, res) => res.json({ ok: true, bot: "DC MINI BOT 0.0", owner: "DC DILA", developer: "94765529447", status: "online" }));
app.get("/health", (_req, res) => res.status(200).send("OK"));
app.post("/api/pair", async (req, res) => {
  try {
    const phone = cleanPhone(req.body?.phone || req.body?.number), userId = req.body?.userId || "default";
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Valid phone number required" });
    const rec = await startBotSession(phone, userId, true);
    res.json({ ok: true, phone: rec.phone, code: rec.pairingCode, status: rec.status });
  } catch (e) { res.status(500).json({ ok: false, error: e.message || "Pairing failed" }); }
});
app.get("/api/sessions", (_req, res) => res.json({ ok: true, sessions: Array.from(activeSessions.values()).map(({ phone, userId, status, pairingCode, updatedAt }) => ({ phone, userId, status, pairingCode, updatedAt })) }));
app.get("/api/config/:userId", (req, res) => res.json({ ok: true, config: getUserConfig(req.params.userId) }));
app.post("/api/config/:userId", (req, res) => {
  const cfg = getUserConfig(req.params.userId);
  if (typeof req.body?.autoReply === "boolean") cfg.autoReply = req.body.autoReply;
  if (req.body?.commands && typeof req.body.commands === "object") { for (const [k, v] of Object.entries(req.body.commands)) if (cfg.commands[k] && typeof v?.enabled === "boolean") cfg.commands[k].enabled = v.enabled; }
  saveState(dbState);
  res.json({ ok: true, config: cfg });
});
app.listen(PORT, "0.0.0.0", () => console.log(`DC MINI BOT 0.0 backend listening on port ${PORT}`));
