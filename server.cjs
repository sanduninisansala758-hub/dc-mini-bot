const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const admin = require("firebase-admin");
const { PDFDocument } = require("pdf-lib");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
  delay,
  downloadContentFromMessage
} = require("@whiskeysockets/baileys");

const app = express();
const PORT = process.env.PORT || 3000;

const SESSIONS_ROOT = path.join(__dirname, "sessions");
const STATE_FILE = path.join(__dirname, "bot-state.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MENU_IMAGE = path.join(PUBLIC_DIR, "menu.png");
const OWNER_IMAGE = path.join(PUBLIC_DIR, "owner.png");
const GROUP_LINK = "https://chat.whatsapp.com/Jk1R7GckPptJ0gbcjx6NPf?s=cl&p=a&iam=2";
const TG_LINK = "https://t.me/Dc_sell_store";
const OWNER_NAME = "Cyber Dilishan (D. C. Dilah)";
const OWNER_PHONE = String(process.env.OWNER_PHONE || "94765529447").replace(/\D/g, "");
const CRICKET_API_KEY = process.env.CRICKET_API_KEY || "";
const DOWNLOAD_API_URL = process.env.DOWNLOAD_API_URL || "";

app.use(cors());
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

if (!fs.existsSync(SESSIONS_ROOT)) {
  fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
}

// Initialize Firebase Admin & Firestore for persistent session storage
let firestoreDb = null;
try {
  if (!admin.apps.length) {
    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      admin.initializeApp({
        credential: admin.credential.cert(sa)
      });
    } else if (process.env.FIREBASE_PROJECT_ID) {
      admin.initializeApp({
        projectId: process.env.FIREBASE_PROJECT_ID
      });
    }
  }
  if (admin.apps.length) {
    firestoreDb = admin.firestore();
    console.log("Firestore initialized for session persistence.");
  }
} catch (e) {
  console.warn("Firestore init skipped:", e.message);
}

const SESSION_COLLECTION = "wa_bot_sessions";
const CHUNK_SIZE = 700000; // Safe below Firestore 1MB document limit

function splitToChunks(str) {
  const chunks = [];
  for (let i = 0; i < str.length; i += CHUNK_SIZE) {
    chunks.push(str.slice(i, i + CHUNK_SIZE));
  }
  return chunks;
}

function serializeAuthDir(dirPath) {
  if (!fs.existsSync(dirPath)) return null;
  const filesMap = {};
  const entries = fs.readdirSync(dirPath);
  for (const fname of entries) {
    const full = path.join(dirPath, fname);
    if (fs.statSync(full).isFile()) {
      filesMap[fname] = fs.readFileSync(full, "utf8");
    }
  }
  if (!filesMap["creds.json"]) return null;
  return JSON.stringify(filesMap);
}

function deserializeAuthDir(dirPath, rawJsonStr) {
  const filesMap = JSON.parse(rawJsonStr);
  if (!filesMap || !filesMap["creds.json"]) return false;
  fs.mkdirSync(dirPath, { recursive: true });
  for (const [fname, content] of Object.entries(filesMap)) {
    fs.writeFileSync(path.join(dirPath, fname), content, "utf8");
  }
  return true;
}

async function saveSessionToFirestore(phone) {
  if (!firestoreDb) return;
  try {
    const dirPath = path.join(SESSIONS_ROOT, phone);
    const serialized = serializeAuthDir(dirPath);
    if (!serialized) return;
    const chunks = splitToChunks(serialized);
    await firestoreDb.collection(SESSION_COLLECTION).doc(phone).set({
      phone,
      chunks,
      chunkCount: chunks.length,
      updatedAt: Date.now()
    });
  } catch (e) {
    console.error(`Firestore save error (${phone}):`, e.message);
  }
}

async function restoreSessionsFromFirestore() {
  if (!firestoreDb) return [];
  const restoredPhones = [];
  try {
    const snap = await firestoreDb.collection(SESSION_COLLECTION).get();
    for (const doc of snap.docs) {
      const data = doc.data();
      const phone = String(data?.phone || doc.id || "").replace(/\D/g, "");
      const chunks = Array.isArray(data?.chunks) ? data.chunks : [];
      if (!phone || !chunks.length) continue;
      const joined = chunks.join("");
      const dirPath = path.join(SESSIONS_ROOT, phone);
      if (deserializeAuthDir(dirPath, joined)) {
        restoredPhones.push(phone);
      }
    }
  } catch (e) {
    console.error("Firestore restore error:", e.message);
  }
  return restoredPhones;
}

const COMMAND_CATEGORIES = [
  {
    category: "Core",
    items: [
      { cmd: "menu", desc: "Menu card" },
      { cmd: "alive", desc: "Bot status" },
      { cmd: "ping", desc: "Speed test" },
      { cmd: "owner", desc: "Dev info" },
      { cmd: "group", desc: "WA group" },
      { cmd: "pair", desc: "Pair num" }
    ]
  },
  {
    category: "Channel & Poll",
    items: [
      { cmd: "follow", desc: "Follow ch" },
      { cmd: "react", desc: "Bulk react" },
      { cmd: "vote", desc: "Poll vote" }
    ]
  },
  {
    category: "Fun & Sport",
    items: [
      { cmd: "score", desc: "Live score" },
      { cmd: "ship", desc: "Love meter" }
    ]
  },
  {
    category: "Tools & AI",
    items: [
      { cmd: "pp", desc: "Get DP" },
      { cmd: "vv", desc: "View-once" },
      { cmd: "pdf", desc: "Img to PDF" },
      { cmd: "link", desc: "Short URL" },
      { cmd: "ai", desc: "AI photo" }
    ]
  },
  {
    category: "Media & Group",
    items: [
      { cmd: "film", desc: "Movie info" },
      { cmd: "ytmp4", desc: "Video DL" },
      { cmd: "song", desc: "Audio DL" },
      { cmd: "tagall", desc: "Tag all" },
      { cmd: "kick", desc: "Kick user" }
    ]
  }
];

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch (_) {}
  return { sessionsMeta: {} };
}

function saveState(st) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), "utf8");
  } catch (_) {}
}

let dbState = loadState();
const activeSessions = new Map();
const botSentIds = new Set();
const recentViewOnceByChat = new Map();
const recentPollByChat = new Map();

const cleanPhone = (num) => String(num || "").replace(/\D/g, "");

function getConnectedSockets() {
  const list = [];
  for (const rec of activeSessions.values()) {
    if (rec?.sock && rec.status === "connected") {
      list.push(rec.sock);
    }
  }
  return list;
}

function parseChannelTarget(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const urlMatch = raw.match(/whatsapp\.com\/channel\/([A-Za-z0-9@._-]+)(?:\/(\d+))?/i);
  if (urlMatch) {
    const idPart = urlMatch[1];
    const jid = idPart.endsWith("@newsletter") ? idPart : `${idPart}@newsletter`;
    return { jid, msgId: urlMatch[2] || null, raw };
  }
  if (raw.endsWith("@newsletter")) {
    return { jid: raw, msgId: null, raw };
  }
  return { jid: null, msgId: null, raw };
}

async function runChannelFollow(primarySock, targetInput) {
  const parsed = parseChannelTarget(targetInput);
  if (!parsed?.raw) {
    return { ok: false, message: "Usage: .follow https://whatsapp.com/channel/..." };
  }
  const sockets = getConnectedSockets();
  const pool = sockets.length ? sockets : [primarySock];
  let resolvedJid = parsed.jid;
  if (!resolvedJid && primarySock.newsletterMetadata) {
    try {
      const code = parsed.raw.split("/").filter(Boolean).pop();
      const meta = await primarySock.newsletterMetadata("invite", code);
      if (meta?.id) resolvedJid = meta.id;
    } catch (_) {}
  }
  if (!resolvedJid) {
    return { ok: false, message: "Could not resolve @newsletter JID from link." };
  }
  let successCount = 0;
  let lastErr = "";
  for (const s of pool) {
    try {
      if (typeof s.newsletterFollow === "function") {
        await s.newsletterFollow(resolvedJid);
        successCount++;
      } else if (typeof s.newsletterAction === "function") {
        await s.newsletterAction(resolvedJid, "follow");
        successCount++;
      } else {
        lastErr = "newsletterFollow not supported in installed Baileys";
      }
      await delay(650);
    } catch (e) {
      lastErr = e.message || "Follow failed";
    }
  }
  if (successCount > 0) {
    return { ok: true, message: `✅ Followed *${resolvedJid}* using *${successCount}* session(s).` };
  }
  return { ok: false, message: `❌ Follow failed (${resolvedJid}): ${lastErr || "Rejected"}` };
}

async function runChannelBulkReact(primarySock, argText) {
  const parts = String(argText || "").trim().split(/\s+/);
  const targetArg = parts[0] || "";
  const emoji = parts.slice(1).join(" ").trim() || "🔥";
  const parsed = parseChannelTarget(targetArg);
  if (!parsed?.jid || !parsed?.msgId) {
    return { ok: false, message: "Usage: .react https://whatsapp.com/channel/<id>/<postId> ❤️" };
  }
  const sockets = getConnectedSockets();
  const pool = sockets.length ? sockets : [primarySock];
  let reacted = 0;
  let lastErr = "";
  for (const s of pool) {
    try {
      if (typeof s.newsletterReactMessage === "function") {
        await s.newsletterReactMessage(parsed.jid, parsed.msgId, emoji);
        reacted++;
      } else {
        await s.sendMessage(parsed.jid, {
          react: { text: emoji, key: { remoteJid: parsed.jid, id: parsed.msgId, fromMe: false } }
        });
        reacted++;
      }
      await delay(550);
    } catch (e) {
      lastErr = e.message || "React failed";
    }
  }
  if (reacted > 0) {
    return { ok: true, message: `⚡ Sent *${emoji}* on post *${parsed.msgId}* from *${reacted}* session(s).` };
  }
  return { ok: false, message: `❌ React failed: ${lastErr || "Not permitted"}` };
}

function cachePollIfPresent(chatJid, rawMsg) {
  if (!chatJid || !rawMsg) return;
  const poll = rawMsg?.pollCreationMessage || rawMsg?.pollCreationMessageV2 || rawMsg?.pollCreationMessageV3;
  if (poll) {
    recentPollByChat.set(chatJid, {
      name: poll.name || "Poll",
      options: (poll.options || []).map((o) => o.optionName).filter(Boolean),
      savedAt: Date.now()
    });
  }
}

async function runBulkPollVote(primarySock, msg, chatJid, argText) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
  const quotedPoll =
    ctx?.quotedMessage?.pollCreationMessage ||
    ctx?.quotedMessage?.pollCreationMessageV2 ||
    ctx?.quotedMessage?.pollCreationMessageV3;
  let options = (quotedPoll?.options || []).map((o) => o.optionName).filter(Boolean);
  if (!options.length && chatJid) {
    const cached = recentPollByChat.get(chatJid);
    if (cached && Date.now() - cached.savedAt < 30 * 60 * 1000) options = cached.options;
  }
  if (!options.length) {
    return { ok: false, message: "📊 Reply to a poll with *.vote 1* (or option number/text)." };
  }
  const query = String(argText || "1").trim();
  const idxNum = parseInt(query, 10);
  let chosen = [];
  if (!Number.isNaN(idxNum) && idxNum >= 1 && idxNum <= options.length) {
    chosen = [options[idxNum - 1]];
  } else {
    const found = options.find((opt) => opt.toLowerCase().includes(query.toLowerCase()));
    chosen = [found || options[0]];
  }
  const sockets = getConnectedSockets();
  const pool = sockets.length ? sockets : [primarySock];
  let voted = 0;
  let lastErr = "";
  const pollKey = ctx?.stanzaId
    ? { remoteJid: chatJid, id: ctx.stanzaId, participant: ctx.participant || undefined }
    : msg.key;
  for (const s of pool) {
    try {
      await s.sendMessage(chatJid, {
        pollUpdateMessage: { pollCreationMessageKey: pollKey, vote: { selectedOptions: chosen } }
      });
      voted++;
      await delay(500);
    } catch (e) {
      lastErr = e.message || "Vote failed";
    }
  }
  if (voted > 0) {
    return { ok: true, message: `🗳️ Voted *${chosen[0]}* from *${voted}* session(s).` };
  }
  return { ok: false, message: `❌ Vote failed: ${lastErr || "Could not vote"}` };
}

function getTextFromMessage(msg) {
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

function resolveTargetJid(msg, argText, defaultFrom) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
  if (ctx?.mentionedJid?.[0]) return ctx.mentionedJid[0];
  if (ctx?.participant) return ctx.participant;
  const digits = cleanPhone(argText);
  if (digits && digits.length >= 8) return `${digits}@s.whatsapp.net`;
  return defaultFrom;
}

function computeShipPercent(jidA, jidB) {
  const pair = [String(jidA || ""), String(jidB || "")].sort().join("|");
  let hash = 0;
  for (let i = 0; i < pair.length; i++) hash = (hash * 31 + pair.charCodeAt(i)) % 100000;
  return (hash % 89) + 12;
}

function buildLoveBar(pct) {
  const filled = Math.max(1, Math.min(10, Math.round(pct / 10)));
  return "🌸".repeat(filled) + "🤍".repeat(10 - filled);
}

async function shortenUrl(longUrl) {
  const clean = String(longUrl || "").trim();
  if (!/^https?:\/\//i.test(clean)) return null;
  try {
    const res = await fetch(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(clean)}`);
    const txt = (await res.text()).trim();
    if (/^https?:\/\//i.test(txt)) return txt;
  } catch (_) {}
  try {
    const res = await fetch(`https://is.gd/create.php?format=simple&url=${encodeURIComponent(clean)}`);
    const txt = (await res.text()).trim();
    if (/^https?:\/\//i.test(txt)) return txt;
  } catch (_) {}
  return null;
}

async function imageMessageToPdfBuffer(msg) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
  const quotedImg = ctx?.quotedMessage?.imageMessage;
  const directImg = msg?.message?.imageMessage;
  const imgObj = quotedImg || directImg;
  if (!imgObj) return null;
  const stream = await downloadContentFromMessage(imgObj, "image");
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const imgBytes = Buffer.concat(chunks);
  const pdfDoc = await PDFDocument.create();
  let embedded;
  try {
    embedded = await pdfDoc.embedJpg(imgBytes);
  } catch (_) {
    embedded = await pdfDoc.embedPng(imgBytes);
  }
  const page = pdfDoc.addPage([embedded.width, embedded.height]);
  page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
  return Buffer.from(await pdfDoc.save());
}

async function fetchCricketScoreText(query) {
  const q = String(query || "").trim().toLowerCase();
  if (CRICKET_API_KEY) {
    try {
      const url = `https://api.cricapi.com/v1/cricScore?apikey=${encodeURIComponent(CRICKET_API_KEY)}`;
      const resp = await fetch(url);
      const json = await resp.json();
      const matches = Array.isArray(json?.data) ? json.data : [];
      const filtered = q
        ? matches.filter((m) => `${m.name || ""} ${m.t1 || ""} ${m.t2 || ""} ${m.status || ""}`.toLowerCase().includes(q))
        : matches;
      const list = (filtered.length ? filtered : matches).slice(0, 4);
      if (list.length) {
        let out = "🏏 *DC MINI BOT — LIVE SCORE*\n";
        for (const m of list) {
          out += `• *${m.name || "Match"}*: ${m.t1s || "-"} | ${m.t2s || "-"} (${m.status || "Live"})\n`;
        }
        return out.trim();
      }
    } catch (_) {}
  }
  return `🏏 *SCORE*${q ? ` (${query})` : ""}: Set CRICKET_API_KEY for live scores.`;
}

async function callDownloadApi(mode, query) {
  if (DOWNLOAD_API_URL) {
    try {
      const sep = DOWNLOAD_API_URL.includes("?") ? "&" : "?";
      const url = `${DOWNLOAD_API_URL}${sep}type=${encodeURIComponent(mode)}&q=${encodeURIComponent(query)}`;
      const resp = await fetch(url);
      return await resp.json();
    } catch (_) {}
  }
  if (mode === "song") {
    try {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=1`;
      const resp = await fetch(url);
      const data = await resp.json();
      const item = data?.results?.[0];
      if (item) return { title: item.trackName, artist: item.artistName, previewUrl: item.previewUrl || null };
    } catch (_) {}
  }
  return null;
}

function unwrapAnyMessage(rawMsg) {
  let m = rawMsg;
  for (let i = 0; i < 5 && m; i++) {
    if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
    else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
    else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
    else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
    else if (m.documentWithCaptionMessage?.message) m = m.documentWithCaptionMessage.message;
    else break;
  }
  return m || null;
}

function detectViewOncePayload(rawMsg) {
  const m = unwrapAnyMessage(rawMsg);
  if (!m) return null;
  if (m.imageMessage) return { kind: "image", mediaObj: m.imageMessage, caption: m.imageMessage.caption || "" };
  if (m.videoMessage) return { kind: "video", mediaObj: m.videoMessage, caption: m.videoMessage.caption || "" };
  if (m.audioMessage) {
    return {
      kind: "audio",
      mediaObj: m.audioMessage,
      mimetype: m.audioMessage.mimetype || "audio/mp4",
      ptt: Boolean(m.audioMessage.ptt)
    };
  }
  return null;
}

function cacheViewOnceIfPresent(chatJid, rawMsg) {
  if (!chatJid || !rawMsg) return;
  const unwrapped = unwrapAnyMessage(rawMsg);
  const isVo =
    Boolean(rawMsg?.viewOnceMessage) ||
    Boolean(rawMsg?.viewOnceMessageV2) ||
    Boolean(rawMsg?.viewOnceMessageV2Extension) ||
    Boolean(unwrapped?.imageMessage?.viewOnce) ||
    Boolean(unwrapped?.videoMessage?.viewOnce) ||
    Boolean(unwrapped?.audioMessage?.viewOnce);
  if (isVo && detectViewOncePayload(rawMsg)) {
    recentViewOnceByChat.set(chatJid, { rawMsg, savedAt: Date.now() });
  }
}

async function extractViewOnceMedia(msg, chatJid) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
  let payload = detectViewOncePayload(ctx?.quotedMessage);
  if (!payload && chatJid) {
    const cached = recentViewOnceByChat.get(chatJid);
    if (cached && Date.now() - cached.savedAt < 15 * 60 * 1000) {
      payload = detectViewOncePayload(cached.rawMsg);
    }
  }
  if (!payload) return { ok: false, reason: "Reply to a View-Once media with .vv" };
  const mediaObj = payload.mediaObj;
  const hasMediaSource = Boolean(mediaObj?.mediaKey || mediaObj?.directPath || mediaObj?.url);
  if (!hasMediaSource) return { ok: false, reason: "View-Once media key/URL missing in quoted message." };
  const stream = await downloadContentFromMessage(mediaObj, payload.kind);
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const buffer = Buffer.concat(chunks);
  if (!buffer.length) return { ok: false, reason: "Empty media buffer." };
  return {
    ok: true,
    type: payload.kind,
    buffer,
    caption: payload.caption,
    mimetype: payload.mimetype,
    ptt: payload.ptt
  };
}

async function fetchFilmInfo(query) {
  const q = String(query || "").trim();
  if (!q) return null;
  try {
    const url = `https://www.omdbapi.com/?t=${encodeURIComponent(q)}&apikey=trilogy`;
    const resp = await fetch(url);
    const data = await resp.json();
    if (data && data.Response !== "False" && data.Title) {
      return {
        title: data.Title,
        year: data.Year || "N/A",
        genre: data.Genre || "N/A",
        rating: data.imdbRating || "N/A",
        plot: data.Plot || "N/A",
        poster: data.Poster && data.Poster !== "N/A" ? data.Poster : null
      };
    }
  } catch (_) {}
  return { title: q, year: "N/A", genre: "Film", rating: "N/A", plot: `Film query: ${q}`, poster: null };
}

function buildCompactMenuCard() {
  let out = `🌸 *DC MINI BOT 0.0* | _${OWNER_NAME}_\n`;
  for (const cat of COMMAND_CATEGORIES) {
    out += `\n╭─ *${cat.category.toUpperCase()}*\n`;
    for (const item of cat.items) {
      out += `│ \` .${item.cmd} \` — _${item.desc}_\n`;
    }
    out += `╰───────────`;
  }
  return out.trim();
}

async function sendTracked(sock, jid, content) {
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    if (botSentIds.size > 1200) botSentIds.delete(botSentIds.values().next().value);
  }
  return sent;
}

async function startBotSession(phoneNumber, requestPairing = false) {
  const phone = cleanPhone(phoneNumber);
  if (!phone || phone.length < 8) throw new Error("Invalid phone number");

  const sessionDir = path.join(SESSIONS_ROOT, phone);
  fs.mkdirSync(sessionDir, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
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

  const existing = activeSessions.get(phone) || {};
  const record = {
    phone,
    status: existing.status || "starting",
    pairingCode: existing.pairingCode || null,
    updatedAt: Date.now(),
    sock
  };
  activeSessions.set(phone, record);
  dbState.sessionsMeta[phone] = { phone, updatedAt: Date.now() };
  saveState(dbState);

  sock.ev.on("creds.update", async () => {
    await saveCreds();
    await saveSessionToFirestore(phone);
  });

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === "open") {
      record.status = "connected";
      record.pairingCode = null;
      record.updatedAt = Date.now();
      await saveSessionToFirestore(phone);
      if (sock.user?.id) {
        try {
          await sendTracked(sock, sock.user.id, {
            text: `⚡ *DC MINI BOT 0.0* Active\n👑 _${OWNER_NAME}_\n📞 +94 76 552 9447\nType *.menu*`
          });
        } catch (_) {}
      }
    } else if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      record.status = "disconnected";
      record.updatedAt = Date.now();
      if (code !== DisconnectReason.loggedOut) {
        await delay(3000);
        startBotSession(phone, false).catch(() => {});
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    const msg = messages?.[0];
    if (!msg?.message) return;
    if (msg.key?.id && botSentIds.has(msg.key.id)) return;

    const from = msg.key.remoteJid;
    if (from && msg.message) {
      cacheViewOnceIfPresent(from, msg.message);
      cachePollIfPresent(from, msg.message);
    }

    const isFromLinkedAccount = Boolean(msg.key?.fromMe);
    const senderDigits = cleanPhone(msg.key?.participant || msg.key?.remoteJid || "");
    const isOwnerOrLinked = isFromLinkedAccount || (OWNER_PHONE && senderDigits === OWNER_PHONE);

    const text = getTextFromMessage(msg);
    if (!from || !text) return;

    if (!isFromLinkedAccount && !text.startsWith(".")) {
      if (text.toLowerCase() === "hi" || text.toLowerCase() === "hello") {
        await sendTracked(sock, from, { text: "🌸 *DC MINI BOT 0.0* Online! Type *.menu*" });
      }
      return;
    }

    if (!text.startsWith(".")) return;

    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() || "").toLowerCase();
    const argText = parts.join(" ").trim();

    if (cmd === "menu" || cmd === "help") {
      const caption = buildCompactMenuCard();
      if (fs.existsSync(MENU_IMAGE)) {
        await sendTracked(sock, from, { image: fs.readFileSync(MENU_IMAGE), caption });
      } else {
        await sendTracked(sock, from, { text: caption });
      }
    } else if (cmd === "follow") {
      const res = await runChannelFollow(sock, argText);
      await sendTracked(sock, from, { text: res.message });
    } else if (cmd === "react") {
      const res = await runChannelBulkReact(sock, argText);
      await sendTracked(sock, from, { text: res.message });
    } else if (cmd === "vote") {
      const res = await runBulkPollVote(sock, msg, from, argText);
      await sendTracked(sock, from, { text: res.message });
    } else if (cmd === "pair" || cmd === "activate") {
      const targetPhone = cleanPhone(argText || (isOwnerOrLinked ? phone : ""));
      if (!targetPhone || targetPhone.length < 8) {
        await sendTracked(sock, from, { text: "Usage: .pair 947xxxxxxxx" });
        return;
      }
      const rec = await startBotSession(targetPhone, true);
      await sendTracked(sock, from, {
        text: `🔐 *Code:* *${rec.pairingCode || "Pending"}* (${rec.phone})`
      });
    } else if (cmd === "alive") {
      await sendTracked(sock, from, { text: `⚡ *DC MINI BOT 0.0* Live | _${OWNER_NAME}_` });
    } else if (cmd === "ping") {
      const start = Date.now();
      await sendTracked(sock, from, { text: `🏓 *${Date.now() - start}ms*` });
    } else if (cmd === "owner") {
      const vcard =
        "BEGIN:VCARD\n" +
        "VERSION:3.0\n" +
        `FN:${OWNER_NAME}\n` +
        "ORG:Dark Cyber;\n" +
        "TEL;type=CELL;type=VOICE;waid=94765529447:+94 76 552 9447\n" +
        "END:VCARD";
      const caption =
        `👑 *OWNER & DEVELOPER*\n` +
        `• *Name:* ${OWNER_NAME}\n` +
        `• *Role:* Software & Web Dev • Ethical Hacking Engineer • Dark Cyber Leader\n` +
        `• *WhatsApp:* +94 76 552 9447\n` +
        `• *Telegram:* ${TG_LINK}\n` +
        `• *Group:* ${GROUP_LINK}`;
      if (fs.existsSync(OWNER_IMAGE)) {
        await sendTracked(sock, from, { image: fs.readFileSync(OWNER_IMAGE), caption });
      } else {
        await sendTracked(sock, from, { text: caption });
      }
      await sendTracked(sock, from, {
        contacts: { displayName: OWNER_NAME, contacts: [{ vcard }] }
      });
    } else if (cmd === "group") {
      await sendTracked(sock, from, { text: `👥 *Group:* ${GROUP_LINK}` });
    } else if (cmd === "score") {
      await sendTracked(sock, from, { text: await fetchCricketScoreText(argText) });
    } else if (cmd === "ship") {
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
      const mentioned = ctx?.mentionedJid || [];
      const senderJid = msg.key?.participant || sock.user?.id || from;
      const jid1 = mentioned[0] || senderJid;
      const jid2 = mentioned[1] || ctx?.participant || (mentioned[0] ? senderJid : null);
      if (!jid2 || jid1 === jid2) {
        await sendTracked(sock, from, { text: "Usage: .ship @user1 @user2" });
        return;
      }
      const pct = computeShipPercent(jid1, jid2);
      await sendTracked(sock, from, {
        text: `💘 @${jid1.split("@")[0]} + @${jid2.split("@")[0]} = *${pct}%*\n${buildLoveBar(pct)}`,
        mentions: [jid1, jid2]
      });
    } else if (cmd === "pp") {
      try {
        const targetJid = resolveTargetJid(msg, argText, from);
        const ppUrl = await sock.profilePictureUrl(targetJid, "image").catch(() => null);
        if (!ppUrl) {
          await sendTracked(sock, from, { text: "🖼️ No public DP found." });
          return;
        }
        await sendTracked(sock, from, {
          image: { url: ppUrl },
          caption: `🖼️ @${targetJid.split("@")[0]}`,
          mentions: targetJid.endsWith("@s.whatsapp.net") ? [targetJid] : []
        });
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ ${e.message}` });
      }
    } else if (cmd === "vv") {
      try {
        const res = await extractViewOnceMedia(msg, from);
        if (!res.ok) {
          await sendTracked(sock, from, { text: `❌ ${res.reason}` });
          return;
        }
        if (res.type === "image") {
          await sendTracked(sock, from, {
            image: res.buffer,
            caption: res.caption ? `🔓 .vv — ${res.caption}` : "🔓 .vv"
          });
        } else if (res.type === "video") {
          await sendTracked(sock, from, {
            video: res.buffer,
            caption: res.caption ? `🔓 .vv — ${res.caption}` : "🔓 .vv"
          });
        } else if (res.type === "audio") {
          await sendTracked(sock, from, {
            audio: res.buffer,
            mimetype: res.mimetype,
            ptt: res.ptt
          });
        }
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ ${e.message}` });
      }
    } else if (cmd === "pdf") {
      try {
        const pdfBuf = await imageMessageToPdfBuffer(msg);
        if (!pdfBuf) {
          await sendTracked(sock, from, { text: "📄 Reply to or send a photo with .pdf" });
          return;
        }
        await sendTracked(sock, from, {
          document: pdfBuf,
          mimetype: "application/pdf",
          fileName: "dc-mini-bot.pdf"
        });
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ PDF error: ${e.message}` });
      }
    } else if (cmd === "link") {
      if (!argText) {
        await sendTracked(sock, from, { text: "🔗 Usage: .link https://example.com" });
        return;
      }
      const shortUrl = await shortenUrl(argText);
      await sendTracked(sock, from, {
        text: shortUrl ? `🔗 *Short Link:* ${shortUrl}` : "❌ Invalid URL"
      });
    } else if (cmd === "ai") {
      if (!argText) {
        await sendTracked(sock, from, { text: "🎨 Usage: .ai <prompt>" });
        return;
      }
      const aiUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(argText)}?nologo=true`;
      await sendTracked(sock, from, { image: { url: aiUrl }, caption: `🎨 *AI:* ${argText}` });
    } else if (cmd === "film") {
      if (!argText) {
        await sendTracked(sock, from, { text: "🎬 Usage: .film <movie>" });
        return;
      }
      const info = await fetchFilmInfo(argText);
      const cap = `🎬 *${info.title}* (${info.year})\n🎭 ${info.genre} | ⭐ ${info.rating}\n${info.plot}`;
      if (info.poster) {
        await sendTracked(sock, from, { image: { url: info.poster }, caption: cap });
      } else {
        await sendTracked(sock, from, { text: cap });
      }
    } else if (cmd === "ytmp4" || cmd === "song") {
      if (!argText) {
        await sendTracked(sock, from, { text: `📥 Usage: .${cmd} <query/url>` });
        return;
      }
      const apiRes = await callDownloadApi(cmd, argText);
      if (apiRes?.previewUrl && cmd === "song") {
        await sendTracked(sock, from, { audio: { url: apiRes.previewUrl }, mimetype: "audio/mpeg" });
      } else if (apiRes?.url || apiRes?.downloadUrl) {
        const u = apiRes.url || apiRes.downloadUrl;
        if (cmd === "ytmp4") {
          await sendTracked(sock, from, { video: { url: u }, caption: `🎥 ${apiRes.title || argText}` });
        } else {
          await sendTracked(sock, from, { audio: { url: u }, mimetype: "audio/mpeg" });
        }
      } else {
        await sendTracked(sock, from, { text: `📥 ${cmd.toUpperCase()}: ${argText}` });
      }
    } else if (cmd === "tagall") {
      if (!from.endsWith("@g.us")) {
        await sendTracked(sock, from, { text: "Groups only." });
        return;
      }
      const meta = await sock.groupMetadata(from);
      const mentions = (meta?.participants || []).map((p) => p.id);
      const body = (argText ? `${argText}\n` : "") + mentions.map((j) => `@${j.split("@")[0]}`).join(" ");
      await sendTracked(sock, from, { text: body, mentions });
    } else if (cmd === "kick") {
      if (!from.endsWith("@g.us")) {
        await sendTracked(sock, from, { text: "Groups only." });
        return;
      }
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
      const target = ctx?.mentionedJid?.[0] || ctx?.participant;
      if (!target) {
        await sendTracked(sock, from, { text: "Reply or tag user." });
        return;
      }
      await sock.groupParticipantsUpdate(from, [target], "remove");
      await sendTracked(sock, from, { text: `👢 @${target.split("@")[0]}`, mentions: [target] });
    }
  });

  if (requestPairing && !sock.authState.creds.registered) {
    await delay(2000);
    const rawCode = await sock.requestPairingCode(phone);
    const formattedCode = rawCode?.match(/.{1,4}/g)?.join("-") || rawCode;
    record.pairingCode = formattedCode;
    record.status = "pairing";
    record.updatedAt = Date.now();
  }

  return record;
}

app.get("/", (_req, res) => {
  res.json({ ok: true, bot: "DC MINI BOT 0.0", owner: OWNER_NAME, status: "online" });
});
app.get("/health", (_req, res) => res.status(200).send("OK"));
app.get("/api/menu", (_req, res) => {
  res.json({ ok: true, bot: "DC MINI BOT 0.0", owner: OWNER_NAME, categories: COMMAND_CATEGORIES });
});
app.post("/api/pair", async (req, res) => {
  try {
    const phone = cleanPhone(req.body?.phone || req.body?.number);
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Invalid phone" });
    const rec = await startBotSession(phone, true);
    res.json({ ok: true, phone: rec.phone, code: rec.pairingCode, status: rec.status });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Pairing failed" });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`DC MINI BOT 0.0 backend listening on port ${PORT}`);
  const restored = await restoreSessionsFromFirestore();
  for (const ph of restored) {
    console.log(`Restoring session from Firestore: ${ph}`);
    startBotSession(ph, false).catch((e) => console.error(`Restore start failed (${ph}):`, e.message));
  }
});
