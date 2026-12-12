const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const admin = require("firebase-admin");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  Browsers,
  delay,
  downloadContentFromMessage
} = require("@whiskeysockets/baileys");

let sharpLib = null;
try {
  sharpLib = require("sharp");
  console.log("sharp image library loaded.");
} catch (e) {
  console.warn("sharp not available, using raw buffer fallback:", e.message);
}

const app = express();
const PORT = process.env.PORT || 3000;
const STARTED_AT = Date.now();

const BOT_NAME = "DC MINI BOT 0.0";
const SESSIONS_ROOT = path.join(__dirname, "sessions");
const STATE_FILE = path.join(__dirname, "bot-state.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MENU_IMAGE = path.join(PUBLIC_DIR, "menu.png");
const OWNER_IMAGE = path.join(PUBLIC_DIR, "owner.png");
const CHANNEL_NAME = "𓆩♛𓆪 𝘿𝘾 𝗗𝗜𝗟𝗔𝗛𓆩♛𓆪";
const CHANNEL_URL = "https://whatsapp.com/channel/0029Vb9BAcI23n3Xew9aur1i";
const GROUP_LINK = "https://chat.whatsapp.com/Jk1R7GckPptJ0gbcjx6NPf?s=cl&p=a&iam=2";
const TG_LINK = "https://t.me/Dc_sell_store";
const WEB_APP_URL = process.env.WEB_APP_URL || "https://dc-mini-bot-production-f248c583.up.railway.app";
const OWNER_NAME = "Cyber Dilishan (D. C. Dilah)";
const OWNER_PHONE = String(process.env.OWNER_PHONE || "94765529447").replace(/\D/g, "");

const ADMIN_EMAILS = String(
  process.env.ADMIN_EMAILS || process.env.ADMIN_EMAIL || "cyberdilishan@gmail.com"
)
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

function isAuthorizedAdminEmail(emailInput) {
  const clean = String(emailInput || "").trim().toLowerCase();
  return Boolean(clean) && ADMIN_EMAILS.includes(clean);
}

app.use(cors());
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

if (!fs.existsSync(SESSIONS_ROOT)) {
  fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
}

function resolveServiceAccount() {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SA_JSON || "";
  const rawB64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64 || "";

  if (rawB64) {
    const decoded = Buffer.from(rawB64.trim(), "base64").toString("utf8");
    return JSON.parse(decoded);
  }
  if (rawJson) {
    return JSON.parse(rawJson.trim());
  }
  return null;
}

let firestoreDb = null;
try {
  if (!admin.apps.length) {
    const sa = resolveServiceAccount();
    if (sa) {
      admin.initializeApp({
        credential: admin.credential.cert(sa)
      });
    } else if (process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT) {
      admin.initializeApp({
        projectId: process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT
      });
    }
  }
  if (admin.apps.length) {
    firestoreDb = admin.firestore();
    console.log("Firestore initialized for session persistence.");
  } else {
    console.warn("Firestore not initialized: missing FIREBASE_SERVICE_ACCOUNT_JSON / B64 or project ID.");
  }
} catch (e) {
  console.warn("Firestore init warning:", e.message);
}

const SESSION_COLLECTION = "wa_bot_sessions";
const CHUNK_SIZE = 700000;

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
  for (const fname of fs.readdirSync(dirPath)) {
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
    const serialized = serializeAuthDir(path.join(SESSIONS_ROOT, phone));
    if (!serialized) return;
    const chunks = splitToChunks(serialized);
    await firestoreDb.collection(SESSION_COLLECTION).doc(phone).set({
      phone,
      chunks,
      chunkCount: chunks.length,
      updatedAt: Date.now()
    });
    console.log(`Saved session to Firestore: ${phone}`);
  } catch (e) {
    console.error(`Firestore save error (${phone}):`, e.message);
  }
}

async function deleteSessionFromFirestore(phone) {
  if (!firestoreDb || !phone) return;
  try {
    await firestoreDb.collection(SESSION_COLLECTION).doc(phone).delete();
    console.log(`Deleted session from Firestore: ${phone}`);
  } catch (e) {
    console.error(`Firestore delete error (${phone}):`, e.message);
  }
}

async function restoreSingleSessionFromFirestore(phone) {
  const clean = cleanPhone(phone);
  if (!firestoreDb || !clean) return false;
  try {
    const doc = await firestoreDb.collection(SESSION_COLLECTION).doc(clean).get();
    if (!doc.exists) return false;
    const data = doc.data();
    const chunks = Array.isArray(data?.chunks) ? data.chunks : [];
    if (!chunks.length) return false;
    return deserializeAuthDir(path.join(SESSIONS_ROOT, clean), chunks.join(""));
  } catch (e) {
    console.error(`Firestore single restore error (${clean}):`, e.message);
    return false;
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
      if (deserializeAuthDir(path.join(SESSIONS_ROOT, phone), chunks.join(""))) {
        restoredPhones.push(phone);
      }
    }
    console.log(`Restored ${restoredPhones.length} session(s) from Firestore.`);
  } catch (e) {
    console.error("Firestore restore error:", e.message);
  }
  return restoredPhones;
}

const FONT_MAP = {
  A: "𝐴", B: "𝐵", C: "𝐶", D: "𝐷", E: "𝐸", F: "𝐹", G: "𝐺", H: "𝐻", I: "𝐼", J: "𝐽",
  K: "𝐾", L: "𝐿", M: "𝑀", N: "𝑁", O: "𝑂", P: "𝑃", Q: "𝑄", R: "𝑅", S: "𝑆", T: "𝑇",
  U: "𝑈", V: "𝑉", W: "𝑊", X: "𝑋", Y: "𝑌", Z: "𝑍",
  a: "𝑎", b: "𝑏", c: "𝑐", d: "𝑑", e: "𝑒", f: "𝑓", g: "𝑔", h: "ℎ", i: "𝑖", j: "𝑗",
  k: "𝑘", l: "𝑙", m: "𝑚", n: "𝑛", o: "𝑜", p: "𝑝", q: "𝑞", r: "𝑟", s: "𝑠", t: "𝑡",
  u: "𝑢", v: "𝑣", w: "𝑤", x: "𝑥", y: "𝑦", z: "𝑧"
};

function toFancyFont(str) {
  return String(str || "")
    .split("")
    .map((ch) => FONT_MAP[ch] || ch)
    .join("");
}

const MENU_SECTIONS = [
  {
    id: "basic",
    title: "Basic & Growth",
    cmds: [".menu", ".ping", ".alive", ".runtime", ".info", ".owner", ".pair", ".share", ".invite"]
  },
  {
    id: "tools",
    title: "Tool Commands",
    cmds: [".vv", ".pp", ".fulldp", ".sticker", ".toimg", ".ai", ".link", ".film", ".quote", ".calc", ".time", ".weather"]
  },
  {
    id: "group",
    title: "Group Commands",
    cmds: [".promote", ".demote", ".tagall", ".kick", ".mute", ".unmute", ".antilink", ".warn", ".ginfo", ".welcome"]
  }
];

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      return {
        sessionsMeta: parsed.sessionsMeta || {},
        warns: parsed.warns || {},
        autoStatusView: true,
        autoStatusReply: true,
        antiLinkEnabled: parsed.antiLinkEnabled !== false,
        welcomeEnabled: parsed.welcomeEnabled !== false,
        statusReplyText: parsed.statusReplyText || "✨ Status viewed by DC MINI BOT 0.0!"
      };
    }
  } catch (_) {}
  return {
    sessionsMeta: {},
    warns: {},
    autoStatusView: true,
    autoStatusReply: true,
    antiLinkEnabled: true,
    welcomeEnabled: true,
    statusReplyText: "✨ Status viewed by DC MINI BOT 0.0!"
  };
}

function saveState(st) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), "utf8");
  } catch (_) {}
}

let dbState = loadState();
const activeSessions = new Map();
const botSentIds = new Set();
const processedMsgIds = new Set();
const recentViewOnceByChat = new Map();
const recentViewOnceGlobal = [];

const cleanPhone = (num) => {
  let d = String(num || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("094")) d = d.slice(1);
  else if (d.length === 10 && d.startsWith("0")) d = `94${d.slice(1)}`;
  return d;
};

const extractPhoneFromJid = (jid) => {
  if (!jid || typeof jid !== "string") return "";
  if (jid.endsWith("@lid")) return "";
  const base = jid.split("@")[0].split(":")[0];
  return cleanPhone(base);
};

function formatUptime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}h ${m}m ${s}s`;
}

function formatSriLankaTime() {
  try {
    return new Intl.DateTimeFormat("si-LK", {
      timeZone: "Asia/Colombo",
      dateStyle: "full",
      timeStyle: "medium"
    }).format(new Date());
  } catch (_) {
    return new Date().toISOString();
  }
}

function containsLink(text) {
  if (!text) return false;
  return /(https?:\/\/|www\.|chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|t\.me\/|telegram\.me\/|discord\.gg\/)/i.test(text);
}

async function sendTracked(sock, jid, content) {
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    if (botSentIds.size > 2500) botSentIds.delete(botSentIds.values().next().value);
  }
  return sent;
}

async function handleStatusAutoViewAndReply(sock, msg) {
  if (msg?.key?.remoteJid !== "status@broadcast") return;
  if (msg?.key?.fromMe) return;

  if (dbState.autoStatusView) {
    try {
      await sock.readMessages([msg.key]);
    } catch (_) {}
  }

  const senderJid = msg.key?.participant || msg.participant;
  if (dbState.autoStatusReply && senderJid && !senderJid.endsWith("@lid")) {
    try {
      await sendTracked(sock, senderJid, {
        text: dbState.statusReplyText || "✨ Status viewed by DC MINI BOT 0.0!"
      });
    } catch (_) {}
  }
}

async function handleAntiLinkInGroup(sock, msg, chatJid, text, isFromLinkedAccount, senderDigits) {
  if (!dbState.antiLinkEnabled) return false;
  if (!chatJid?.endsWith("@g.us")) return false;
  if (isFromLinkedAccount) return false;
  if (OWNER_PHONE && senderDigits && senderDigits === OWNER_PHONE) return false;
  if (!containsLink(text)) return false;

  try {
    const meta = await sock.groupMetadata(chatJid);
    const botJid = sock.user?.id ? `${sock.user.id.split(":")[0]}@s.whatsapp.net` : "";
    const senderJid = msg.key?.participant || "";
    const participants = meta?.participants || [];
    const botMember = participants.find((p) => p.id === botJid || p.id.startsWith(botJid.split("@")[0] || "___"));
    const senderMember = participants.find((p) => p.id === senderJid);

    const botIsAdmin = Boolean(botMember?.admin === "admin" || botMember?.admin === "superadmin");
    const senderIsAdmin = Boolean(senderMember?.admin === "admin" || senderMember?.admin === "superadmin");

    if (botIsAdmin && !senderIsAdmin) {
      await sock.sendMessage(chatJid, { delete: msg.key });
      await sendTracked(sock, chatJid, {
        text: `🛡️ *ANTI-LINK*: @${senderJid.split("@")[0] || "user"}, links are not allowed here.`,
        mentions: senderJid ? [senderJid] : []
      });
      return true;
    }
  } catch (_) {}
  return false;
}

function unwrapAnyMessage(rawMsg) {
  let m = rawMsg;
  for (let i = 0; i < 8 && m; i++) {
    if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
    else if (m.viewOnceMessage?.message) m = m.viewOnceMessage.message;
    else if (m.viewOnceMessageV2?.message) m = m.viewOnceMessageV2.message;
    else if (m.viewOnceMessageV2Extension?.message) m = m.viewOnceMessageV2Extension.message;
    else if (m.documentWithCaptionMessage?.message) m = m.documentWithCaptionMessage.message;
    else if (m.editedMessage?.message) m = m.editedMessage.message;
    else break;
  }
  return m || null;
}

function getTextFromMessage(msg) {
  const m = unwrapAnyMessage(msg?.message);
  if (!m) return "";
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  ).trim();
}

function getContextInfo(msg) {
  const unwrapped = unwrapAnyMessage(msg?.message);
  return (
    unwrapped?.extendedTextMessage?.contextInfo ||
    unwrapped?.imageMessage?.contextInfo ||
    unwrapped?.videoMessage?.contextInfo ||
    unwrapped?.audioMessage?.contextInfo ||
    unwrapped?.stickerMessage?.contextInfo ||
    msg?.message?.extendedTextMessage?.contextInfo ||
    null
  );
}

function resolveTargetJid(msg, argText, defaultFrom) {
  const ctx = getContextInfo(msg);
  if (ctx?.mentionedJid?.[0]) return ctx.mentionedJid[0];
  if (ctx?.participant) return ctx.participant;
  const digits = cleanPhone(argText);
  if (digits && digits.length >= 8) return `${digits}@s.whatsapp.net`;
  return defaultFrom;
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

function detectMediaPayload(rawMsg) {
  const m = unwrapAnyMessage(rawMsg);
  if (!m) return null;
  if (m.imageMessage) {
    return { kind: "image", mediaObj: m.imageMessage, caption: m.imageMessage.caption || "" };
  }
  if (m.videoMessage) {
    return { kind: "video", mediaObj: m.videoMessage, caption: m.videoMessage.caption || "" };
  }
  if (m.audioMessage) {
    return {
      kind: "audio",
      mediaObj: m.audioMessage,
      mimetype: m.audioMessage.mimetype || "audio/mp4",
      ptt: Boolean(m.audioMessage.ptt)
    };
  }
  if (m.stickerMessage) {
    return { kind: "sticker", mediaObj: m.stickerMessage, caption: "" };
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
  const payload = detectMediaPayload(rawMsg);
  if (payload && (isVo || payload.kind === "image" || payload.kind === "video" || payload.kind === "audio")) {
    const entry = { rawMsg, savedAt: Date.now(), isVo };
    if (isVo) recentViewOnceByChat.set(chatJid, entry);
    recentViewOnceGlobal.unshift({ chatJid, ...entry });
    if (recentViewOnceGlobal.length > 40) recentViewOnceGlobal.pop();
  }
}

async function downloadMediaBuffer(mediaObj, kind) {
  const stream = await downloadContentFromMessage(mediaObj, kind);
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function extractViewOnceMedia(msg, chatJid) {
  const ctx = getContextInfo(msg);
  let payload = detectMediaPayload(ctx?.quotedMessage);

  if (!payload && chatJid) {
    const cached = recentViewOnceByChat.get(chatJid);
    if (cached && Date.now() - cached.savedAt < 30 * 60 * 1000) {
      payload = detectMediaPayload(cached.rawMsg);
    }
  }

  if (!payload) {
    const recent = recentViewOnceGlobal.find((item) => Date.now() - item.savedAt < 30 * 60 * 1000);
    if (recent) payload = detectMediaPayload(recent.rawMsg);
  }

  if (!payload) {
    return { ok: false, reason: "Reply to a View-Once photo, video, or voice note with .vv" };
  }

  const mediaObj = payload.mediaObj;
  const hasMediaSource = Boolean(mediaObj?.mediaKey || mediaObj?.directPath || mediaObj?.url);
  if (!hasMediaSource) {
    return { ok: false, reason: "Media key/path missing. Try replying directly to the View-Once message." };
  }

  const buffer = await downloadMediaBuffer(mediaObj, payload.kind);
  if (!buffer.length) {
    return { ok: false, reason: "Could not download media content." };
  }

  return {
    ok: true,
    type: payload.kind,
    buffer,
    caption: payload.caption,
    mimetype: payload.mimetype,
    ptt: payload.ptt
  };
}

function getTargetImageObject(msg) {
  const unwrappedCurrent = unwrapAnyMessage(msg?.message);
  const ctx = getContextInfo(msg);
  const unwrappedQuoted = unwrapAnyMessage(ctx?.quotedMessage);
  return (
    unwrappedQuoted?.imageMessage ||
    unwrappedCurrent?.imageMessage ||
    ctx?.quotedMessage?.imageMessage ||
    msg?.message?.imageMessage ||
    null
  );
}

function getTargetStickerObject(msg) {
  const unwrappedCurrent = unwrapAnyMessage(msg?.message);
  const ctx = getContextInfo(msg);
  const unwrappedQuoted = unwrapAnyMessage(ctx?.quotedMessage);
  return (
    unwrappedQuoted?.stickerMessage ||
    unwrappedCurrent?.stickerMessage ||
    ctx?.quotedMessage?.stickerMessage ||
    msg?.message?.stickerMessage ||
    null
  );
}

function safeEvalMath(expr) {
  const cleaned = String(expr || "").replace(/[^0-9+\-*/().%\s]/g, "").trim();
  if (!cleaned) return null;
  const fn = new Function(`"use strict"; return (${cleaned});`);
  const result = fn();
  if (typeof result !== "number" || !Number.isFinite(result)) return null;
  return result;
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

async function fetchWeatherSummary(cityInput) {
  const city = String(cityInput || "Colombo").trim() || "Colombo";
  try {
    const url = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;
    const resp = await fetch(url);
    const data = await resp.json();
    const cur = data?.current_condition?.[0];
    if (cur) {
      const desc = cur.weatherDesc?.[0]?.value || "Clear";
      return `🌤️ *Weather: ${city}*\n🌡️ *Temp:* ${cur.temp_C}°C\n💧 *Humidity:* ${cur.humidity}%\n☁️ *Condition:* ${desc}`;
    }
  } catch (_) {}
  return `🌤️ Could not fetch weather for *${city}* right now.`;
}

function buildOwnerVCard() {
  return (
    "BEGIN:VCARD\n" +
    "VERSION:3.0\n" +
    `FN:${OWNER_NAME}\n` +
    "ORG:Dark Cyber;\n" +
    "TEL;type=CELL;type=VOICE;waid=94765529447:+94 76 552 9447\n" +
    "END:VCARD"
  );
}

function buildViralInviteText(customNote = "") {
  const noteLine = customNote ? `✨ *${customNote}*\n\n` : "";
  return (
    `╭─「 🌸 *${CHANNEL_NAME}* 」\n` +
    `│ 🏮 *${BOT_NAME} — Imperial Edition*\n` +
    `│ 👑 *By:* ${OWNER_NAME}\n` +
    `╰──────────────────────◉\n\n` +
    noteLine +
    `⚡ Pair your WhatsApp number easily, use *.menu*, *.vv*, *.pp*, *.fulldp*, *.sticker*, *.ai*, *.film* & group tools!\n\n` +
    `🌐 *Pair & Web App:* ${WEB_APP_URL}\n` +
    `📢 *Official Channel:* ${CHANNEL_URL}\n` +
    `👥 *WhatsApp Group:* ${GROUP_LINK}\n\n` +
    `🔥 *Join & share with your friends!*`
  ).trim();
}

function buildCategoryCard(sectionKey) {
  const sec = MENU_SECTIONS.find((s) => s.id === sectionKey);
  if (!sec) return buildStyledChannelMenuCard();
  let out = `╭─「 🏮 *${toFancyFont(sec.title)}* 」\n`;
  for (const cmdStr of sec.cmds) {
    out += `│ ❀ *${toFancyFont(cmdStr)}*\n`;
  }
  out += `╰──────────────────────◉\nType *.menu* to view all categories.`;
  return out.trim();
}

function buildStyledChannelMenuCard() {
  let out = `╭─「 🌸 *${toFancyFont(CHANNEL_NAME)}* 」\n`;
  out += `│ 🏮 *${toFancyFont(BOT_NAME)}*\n`;
  out += `│ 🔗 ${CHANNEL_URL}\n`;
  out += `╰──────────────────────◉\n`;

  for (const sec of MENU_SECTIONS) {
    out += `\n╭─「 ✿ *${toFancyFont(sec.title)}* 」\n`;
    for (const cmdStr of sec.cmds) {
      out += `│ ❀ *${toFancyFont(cmdStr)}*\n`;
    }
    out += `╰──────────────────────◉`;
  }

  out += `\n╭─「 🌐 *${toFancyFont("Bot Web App")}* 」\n`;
  out += `│ 🔗 ${WEB_APP_URL}\n`;
  out += `╰──────────────────────◉`;
  return out.trim();
}

async function sendMenuCard(sock, from, sectionKey = null) {
  const menuCard = sectionKey ? buildCategoryCard(sectionKey) : buildStyledChannelMenuCard();
  if (fs.existsSync(MENU_IMAGE)) {
    await sendTracked(sock, from, { image: fs.readFileSync(MENU_IMAGE), caption: menuCard });
  } else {
    await sendTracked(sock, from, { text: menuCard });
  }
}

function serializeSessionsStatus() {
  const phones = new Set([
    ...Object.keys(dbState.sessionsMeta || {}),
    ...Array.from(activeSessions.keys())
  ]);
  const list = [];
  for (const ph of phones) {
    const clean = cleanPhone(ph);
    if (!clean) continue;
    const rec = activeSessions.get(clean);
    const meta = dbState.sessionsMeta?.[ph] || dbState.sessionsMeta?.[clean] || {};
    const status = rec?.status || meta.status || "disconnected";
    const isActive = status === "connected";
    const onlineSince = isActive ? rec?.onlineSince || meta.onlineSince || Date.now() : null;
    const reason = isActive
      ? "Active"
      : rec?.lastReason || meta.lastReason || "Disconnected";
    list.push({
      phone: clean,
      active: isActive,
      status,
      reason,
      onlineSince,
      updatedAt: rec?.updatedAt || meta.updatedAt || Date.now()
    });
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function removeBotSession(phoneNumber) {
  const phone = cleanPhone(phoneNumber);
  const rec = activeSessions.get(phone);
  if (rec) {
    rec.enabled = false;
    rec.status = "disconnected";
    rec.lastReason = "Removed by admin";
    rec.onlineSince = null;
    try {
      rec.sock?.end?.(new Error("Removed by admin"));
    } catch (_) {}
  }
  activeSessions.delete(phone);
  delete dbState.sessionsMeta[phone];
  delete dbState.sessionsMeta[`0${phone}`];
  saveState(dbState);

  const dirPath = path.join(SESSIONS_ROOT, phone);
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
  await deleteSessionFromFirestore(phone);
}

async function startBotSession(phoneNumber, requestPairing = false) {
  const phone = cleanPhone(phoneNumber);
  if (!phone || phone.length < 8) throw new Error("Invalid phone number");

  const prev = activeSessions.get(phone);
  if (prev?.sock) {
    try {
      prev.enabled = false;
      prev.sock.end?.(new Error("Restarting session"));
    } catch (_) {}
  }

  const sessionDir = path.join(SESSIONS_ROOT, phone);
  if (requestPairing && fs.existsSync(sessionDir)) {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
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

  const record = {
    phone,
    enabled: true,
    status: "starting",
    lastReason: requestPairing ? "Waiting for link code entry" : "Connecting...",
    pairingCode: null,
    onlineSince: null,
    updatedAt: Date.now(),
    sock
  };
  activeSessions.set(phone, record);
  dbState.sessionsMeta[phone] = {
    ...(dbState.sessionsMeta[phone] || {}),
    phone,
    enabled: true,
    status: record.status,
    lastReason: record.lastReason,
    updatedAt: Date.now()
  };
  saveState(dbState);

  sock.ev.on("creds.update", async () => {
    await saveCreds();
    await saveSessionToFirestore(phone);
  });

  sock.ev.on("group-participants.update", async (ev) => {
    if (record.enabled === false) return;
    if (!dbState.welcomeEnabled) return;
    if (ev?.action !== "add" || !Array.isArray(ev?.participants) || !ev.id) return;
    for (const memberJid of ev.participants) {
      try {
        await sendTracked(sock, ev.id, {
          text: `🌸 Welcome @${memberJid.split("@")[0]} to the group!\n✨ Powered by *${BOT_NAME}*\n📢 Channel: ${CHANNEL_URL}`,
          mentions: [memberJid]
        });
      } catch (_) {}
    }
  });

  sock.ev.on("connection.update", async (update) => {
    if (record.enabled === false) return;
    const { connection, lastDisconnect } = update;
    if (connection === "open") {
      record.status = "connected";
      record.lastReason = "Active";
      record.pairingCode = null;
      if (!record.onlineSince) record.onlineSince = Date.now();
      record.updatedAt = Date.now();
      dbState.sessionsMeta[phone] = {
        ...(dbState.sessionsMeta[phone] || {}),
        phone,
        enabled: true,
        status: "connected",
        lastReason: record.lastReason,
        onlineSince: record.onlineSince,
        updatedAt: Date.now()
      };
      saveState(dbState);
      await saveSessionToFirestore(phone);
      if (sock.user?.id) {
        try {
          await sendTracked(sock, sock.user.id, {
            text: `🌸 *${BOT_NAME}* Active\n🔗 ${CHANNEL_URL}\nType *.menu*`
          });
        } catch (_) {}
      }
    } else if (connection === "close") {
      if (record.enabled === false) return;
      const code = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut401 = code === DisconnectReason.loggedOut || code === 401;

      if (isLoggedOut401) {
        record.status = "disconnected";
        record.lastReason = "Disconnected (401) — Click ACTIVE or Pair Fresh Code";
        record.onlineSince = null;
        record.updatedAt = Date.now();
        dbState.sessionsMeta[phone] = {
          ...(dbState.sessionsMeta[phone] || {}),
          phone,
          enabled: true,
          status: "disconnected",
          lastReason: record.lastReason,
          onlineSince: null,
          updatedAt: Date.now()
        };
        saveState(dbState);
        return;
      }

      record.status = "disconnected";
      record.lastReason = `Disconnected (${code || "network"})`;
      record.onlineSince = null;
      record.updatedAt = Date.now();
      dbState.sessionsMeta[phone] = {
        ...(dbState.sessionsMeta[phone] || {}),
        phone,
        enabled: true,
        status: "disconnected",
        lastReason: record.lastReason,
        onlineSince: null,
        updatedAt: Date.now()
      };
      saveState(dbState);
      await delay(5000);
      if (record.enabled !== false && activeSessions.get(phone)?.sock === sock) {
        startBotSession(phone, false).catch(() => {});
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (record.enabled === false) return;
    if (type !== "notify" && type !== "append") return;
    const msg = messages?.[0];
    if (!msg?.message) return;

    const msgId = msg.key?.id;
    if (msgId) {
      if (botSentIds.has(msgId)) return;
      const dedupKey = `${phone}:${msgId}`;
      if (processedMsgIds.has(dedupKey)) return;
      processedMsgIds.add(dedupKey);
      if (processedMsgIds.size > 4500) processedMsgIds.delete(processedMsgIds.values().next().value);
    }

    const from = msg.key?.remoteJid;
    if (from === "status@broadcast") {
      await handleStatusAutoViewAndReply(sock, msg);
      return;
    }

    if (from && msg.message) {
      cacheViewOnceIfPresent(from, msg.message);
    }

    const isFromLinkedAccount = Boolean(msg.key?.fromMe);
    const senderDigits = extractPhoneFromJid(msg.key?.participant || msg.key?.remoteJid || "");

    const text = getTextFromMessage(msg);
    if (!from) return;

    if (text) {
      const removedByAntiLink = await handleAntiLinkInGroup(sock, msg, from, text, isFromLinkedAccount, senderDigits);
      if (removedByAntiLink) return;
    }

    if (!text || !text.startsWith(".")) return;

    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() || "").toLowerCase();
    const argText = parts.join(" ").trim();

    try {
      if (cmd === "menu") {
        const sub = argText.toLowerCase();
        if (["basic", "tools", "group"].includes(sub)) {
          await sendMenuCard(sock, from, sub);
        } else {
          await sendMenuCard(sock, from, null);
        }
      } else if (cmd === "alive" || cmd === "runtime") {
        await sendTracked(sock, from, {
          text: `🌸 *${BOT_NAME}* is *ONLINE*!\n⏱️ *Uptime:* ${formatUptime(Date.now() - STARTED_AT)}\n🔗 ${CHANNEL_URL}`
        });
      } else if (cmd === "info") {
        await sendTracked(sock, from, {
          text: `🌸 *${BOT_NAME}*\n👑 *${OWNER_NAME}*\n📞 +94 76 552 9447\n🔗 ${CHANNEL_URL}\n🌐 ${WEB_APP_URL}\nType *.menu*`
        });
      } else if (cmd === "ping") {
        const start = Date.now();
        await sendTracked(sock, from, { text: `🏓 Pong! *${Date.now() - start}ms*` });
      } else if (cmd === "share" || cmd === "promotechannel" || cmd === "invite") {
        const inviteCap = buildViralInviteText(argText);
        if (fs.existsSync(MENU_IMAGE)) {
          await sendTracked(sock, from, { image: fs.readFileSync(MENU_IMAGE), caption: inviteCap });
        } else {
          await sendTracked(sock, from, { text: inviteCap });
        }
      } else if (cmd === "pair") {
        const targetPhone = cleanPhone(argText);
        if (!targetPhone || targetPhone.length < 8) {
          await sendTracked(sock, from, { text: "Usage: .pair 947xxxxxxxx" });
          return;
        }
        const rec = await startBotSession(targetPhone, true);
        await sendTracked(sock, from, {
          text: `🔐 *Pair Code:* *${rec.pairingCode || "Pending"}*\n📱 *Number:* ${rec.phone}`
        });
      } else if (cmd === "owner") {
        const cap =
          `👑 *${OWNER_NAME}*\n` +
          `🤖 *Bot:* ${BOT_NAME}\n` +
          `📞 *Contact:* +94 76 552 9447\n` +
          `📢 *Channel:* ${CHANNEL_URL}\n` +
          `👥 *Group:* ${GROUP_LINK}\n` +
          `✈️ *Telegram:* ${TG_LINK}\n` +
          `🌐 *Web App:* ${WEB_APP_URL}`;
        if (fs.existsSync(OWNER_IMAGE)) {
          await sendTracked(sock, from, { image: fs.readFileSync(OWNER_IMAGE), caption: cap });
        } else {
          await sendTracked(sock, from, { text: cap });
        }
        await sendTracked(sock, from, {
          contacts: { displayName: OWNER_NAME, contacts: [{ vcard: buildOwnerVCard() }] }
        });
      } else if (cmd === "vv") {
        const res = await extractViewOnceMedia(msg, from);
        if (!res.ok) {
          await sendTracked(sock, from, { text: `❌ ${res.reason}` });
          return;
        }
        if (res.type === "image") {
          await sendTracked(sock, from, { image: res.buffer, caption: res.caption || "🔓 View-Once Photo" });
        } else if (res.type === "video") {
          await sendTracked(sock, from, { video: res.buffer, caption: res.caption || "🔓 View-Once Video" });
        } else if (res.type === "audio") {
          await sendTracked(sock, from, { audio: res.buffer, mimetype: res.mimetype, ptt: res.ptt });
        }
      } else if (cmd === "pp") {
        const targetJid = resolveTargetJid(msg, argText, from);
        const ppUrl = await sock.profilePictureUrl(targetJid, "image").catch(() => null);
        if (!ppUrl) {
          await sendTracked(sock, from, { text: "🖼️ No public profile picture found for this user/chat." });
          return;
        }
        const imgResp = await fetch(ppUrl);
        const arrayBuf = await imgResp.arrayBuffer();
        const ppBuf = Buffer.from(arrayBuf);
        await sendTracked(sock, from, {
          image: ppBuf,
          caption: `🖼️ Profile Picture: @${targetJid.split("@")[0]}`,
          mentions: targetJid.endsWith("@s.whatsapp.net") ? [targetJid] : []
        });
      } else if (cmd === "fulldp" || cmd === "fullpp") {
        const imgObj = getTargetImageObject(msg);
        if (!imgObj) {
          await sendTracked(sock, from, { text: "🖼️ Reply to a photo or send a photo with caption *.fulldp*" });
          return;
        }
        const rawBuffer = await downloadMediaBuffer(imgObj, "image");
        if (!rawBuffer.length) {
          await sendTracked(sock, from, { text: "❌ Could not download photo." });
          return;
        }
        const processedBuffer = sharpLib
          ? await sharpLib(rawBuffer)
              .resize(800, 800, { fit: "inside", withoutEnlargement: true })
              .jpeg({ quality: 92 })
              .toBuffer()
          : rawBuffer;

        const rawJid = sock.user?.id || "";
        const botDigits = rawJid.split(":")[0].split("@")[0].replace(/\D/g, "");
        const targetProfileJid = botDigits ? `${botDigits}@s.whatsapp.net` : rawJid;
        if (!targetProfileJid || typeof sock.updateProfilePicture !== "function") {
          await sendTracked(sock, from, { text: "❌ Profile picture update unavailable." });
          return;
        }
        await sock.updateProfilePicture(targetProfileJid, processedBuffer);
        await sendTracked(sock, from, { text: "✅ Full photo updated as *Bot DP*!" });
      } else if (cmd === "sticker" || cmd === "s") {
        const imgObj = getTargetImageObject(msg);
        if (!imgObj) {
          await sendTracked(sock, from, { text: "🎨 Reply to or send an image with *.sticker*" });
          return;
        }
        const rawBuffer = await downloadMediaBuffer(imgObj, "image");
        const stickerBuffer = sharpLib
          ? await sharpLib(rawBuffer)
              .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
              .webp({ quality: 85 })
              .toBuffer()
          : rawBuffer;
        await sendTracked(sock, from, { sticker: stickerBuffer });
      } else if (cmd === "toimg") {
        const stkObj = getTargetStickerObject(msg);
        if (!stkObj) {
          await sendTracked(sock, from, { text: "🖼️ Reply to a sticker with *.toimg*" });
          return;
        }
        const rawWebp = await downloadMediaBuffer(stkObj, "sticker");
        const pngBuf = sharpLib ? await sharpLib(rawWebp).png().toBuffer() : rawWebp;
        await sendTracked(sock, from, { image: pngBuf, caption: "🖼️ Sticker to Image" });
      } else if (cmd === "ai") {
        if (!argText) {
          await sendTracked(sock, from, { text: "🎨 Usage: .ai <prompt>" });
          return;
        }
        const aiUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(argText)}?nologo=true`;
        await sendTracked(sock, from, { image: { url: aiUrl }, caption: `🎨 *${argText}*` });
      } else if (cmd === "link") {
        if (!argText) {
          await sendTracked(sock, from, { text: "🔗 Usage: .link https://example.com" });
          return;
        }
        const shortUrl = await shortenUrl(argText);
        await sendTracked(sock, from, {
          text: shortUrl ? `🔗 *Short Link:* ${shortUrl}` : "❌ Invalid URL"
        });
      } else if (cmd === "film") {
        if (!argText) {
          await sendTracked(sock, from, { text: "🎬 Usage: .film <movie name>" });
          return;
        }
        const info = await fetchFilmInfo(argText);
        const cap = `🎬 *${info.title}* (${info.year})\n🎭 ${info.genre} | ⭐ ${info.rating}\n${info.plot}`;
        if (info.poster) {
          await sendTracked(sock, from, { image: { url: info.poster }, caption: cap });
        } else {
          await sendTracked(sock, from, { text: cap });
        }
      } else if (cmd === "quote") {
        const quotes = [
          "✨ Consistency turns small daily steps into big results.",
          "🌸 Calm mind, clear focus, steady progress.",
          "🏮 Build with elegance, share with purpose."
        ];
        const picked = quotes[Math.floor(Math.random() * quotes.length)];
        await sendTracked(sock, from, { text: `💬 ${picked}` });
      } else if (cmd === "calc") {
        const val = safeEvalMath(argText);
        if (val === null) {
          await sendTracked(sock, from, { text: "🧮 Usage: .calc (12 + 8) * 3" });
          return;
        }
        await sendTracked(sock, from, { text: `🧮 *${argText}* = *${val}*` });
      } else if (cmd === "time") {
        await sendTracked(sock, from, { text: `🕒 *Sri Lanka Time:*\n${formatSriLankaTime()}` });
      } else if (cmd === "weather") {
        const summary = await fetchWeatherSummary(argText || "Colombo");
        await sendTracked(sock, from, { text: summary });
      } else if (cmd === "promote" || cmd === "demote") {
        if (!from.endsWith("@g.us")) {
          await sendTracked(sock, from, { text: "Groups only." });
          return;
        }
        const ctx = getContextInfo(msg);
        const target = ctx?.mentionedJid?.[0] || ctx?.participant;
        if (!target) {
          await sendTracked(sock, from, { text: `Reply or tag user to ${cmd}.` });
          return;
        }
        await sock.groupParticipantsUpdate(from, [target], cmd);
        await sendTracked(sock, from, { text: `⚡ *${cmd.toUpperCase()}:* @${target.split("@")[0]}`, mentions: [target] });
      } else if (cmd === "tagall" || cmd === "tag") {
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
        const ctx = getContextInfo(msg);
        const target = ctx?.mentionedJid?.[0] || ctx?.participant;
        if (!target) {
          await sendTracked(sock, from, { text: "Reply or tag user." });
          return;
        }
        await sock.groupParticipantsUpdate(from, [target], "remove");
        await sendTracked(sock, from, { text: `👢 @${target.split("@")[0]}`, mentions: [target] });
      } else if (cmd === "mute" || cmd === "unmute") {
        if (!from.endsWith("@g.us")) {
          await sendTracked(sock, from, { text: "Groups only." });
          return;
        }
        await sock.groupSettingUpdate(from, cmd === "mute" ? "announcement" : "not_announcement");
        await sendTracked(sock, from, { text: `🔒 *${cmd === "mute" ? "MUTED" : "UNMUTED"}*.` });
      } else if (cmd === "antilink") {
        const mode = argText.toLowerCase();
        if (mode === "on") dbState.antiLinkEnabled = true;
        else if (mode === "off") dbState.antiLinkEnabled = false;
        else dbState.antiLinkEnabled = !dbState.antiLinkEnabled;
        saveState(dbState);
        await sendTracked(sock, from, {
          text: `🛡️ *Anti-Link* is now *${dbState.antiLinkEnabled ? "ON" : "OFF"}*.`
        });
      } else if (cmd === "welcome") {
        const mode = argText.toLowerCase();
        if (mode === "on") dbState.welcomeEnabled = true;
        else if (mode === "off") dbState.welcomeEnabled = false;
        else dbState.welcomeEnabled = !dbState.welcomeEnabled;
        saveState(dbState);
        await sendTracked(sock, from, {
          text: `🌸 *Group Welcome* is now *${dbState.welcomeEnabled ? "ON" : "OFF"}*.`
        });
      } else if (cmd === "warn") {
        if (!from.endsWith("@g.us")) {
          await sendTracked(sock, from, { text: "Groups only." });
          return;
        }
        const ctx = getContextInfo(msg);
        const target = ctx?.mentionedJid?.[0] || ctx?.participant;
        if (!target) {
          await sendTracked(sock, from, { text: "Reply or tag user to warn." });
          return;
        }
        const key = `${from}:${target}`;
        const nextCount = (dbState.warns[key] || 0) + 1;
        dbState.warns[key] = nextCount;
        saveState(dbState);
        await sendTracked(sock, from, {
          text: `⚠️ *Warning ${nextCount}/3* for @${target.split("@")[0]}${argText ? `\nReason: ${argText}` : ""}`,
          mentions: [target]
        });
      } else if (cmd === "ginfo") {
        if (!from.endsWith("@g.us")) {
          await sendTracked(sock, from, { text: "Groups only." });
          return;
        }
        const meta = await sock.groupMetadata(from);
        const admins = (meta?.participants || []).filter((p) => p.admin).length;
        await sendTracked(sock, from, {
          text: `👥 *Group:* ${meta?.subject || "Group"}\n👤 *Members:* ${(meta?.participants || []).length}\n🛡️ *Admins:* ${admins}`
        });
      }
    } catch (err) {
      console.error(`Command error (.${cmd}):`, err.message);
      try {
        await sendTracked(sock, from, { text: `❌ Error running .${cmd}: ${err.message}` });
      } catch (_) {}
    }
  });

  if (requestPairing && !sock.authState.creds.registered) {
    await delay(2000);
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const rawCode = await sock.requestPairingCode(phone);
        if (rawCode) {
          const formattedCode = rawCode.match(/.{1,4}/g)?.join("-") || rawCode;
          record.pairingCode = formattedCode;
          record.status = "pairing";
          record.lastReason = "Enter code in WhatsApp Linked Devices";
          record.updatedAt = Date.now();
          break;
        }
      } catch (pairErr) {
        if (attempt === 6) {
          throw new Error(pairErr?.message || "WhatsApp pairing code request rejected");
        }
        await delay(1500);
      }
    }
  }

  return record;
}

app.get("/", (_req, res) => {
  res.json({ ok: true, bot: BOT_NAME, owner: OWNER_NAME, channel: CHANNEL_URL, webApp: WEB_APP_URL, status: "online" });
});
app.get("/health", (_req, res) => res.status(200).send("OK"));
app.get("/api/menu", (_req, res) => {
  res.json({ ok: true, bot: BOT_NAME, owner: OWNER_NAME, webApp: WEB_APP_URL, sections: MENU_SECTIONS });
});
app.post("/api/admin/login", (req, res) => {
  const email = req.body?.email || req.headers["x-admin-email"];
  if (!isAuthorizedAdminEmail(email)) {
    return res.status(401).json({ ok: false, error: "Invalid admin email." });
  }
  res.json({ ok: true, email: String(email).trim().toLowerCase(), sessions: serializeSessionsStatus() });
});
app.get("/api/admin/sessions", (req, res) => {
  const adminEmail = req.headers["x-admin-email"] || req.query?.adminEmail;
  if (!isAuthorizedAdminEmail(adminEmail)) {
    return res.status(403).json({ ok: false, error: "Admin email authorization required." });
  }
  res.json({ ok: true, sessions: serializeSessionsStatus() });
});
app.post("/api/admin/session/start", async (req, res) => {
  try {
    const adminEmail = req.headers["x-admin-email"] || req.body?.adminEmail;
    if (!isAuthorizedAdminEmail(adminEmail)) {
      return res.status(403).json({ ok: false, error: "Admin email authorization required." });
    }
    const phone = cleanPhone(req.body?.phone);
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Invalid phone" });

    await restoreSingleSessionFromFirestore(phone);
    await startBotSession(phone, false);
    res.json({ ok: true, sessions: serializeSessionsStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Start failed" });
  }
});
app.delete("/api/session/:phone", async (req, res) => {
  try {
    const adminEmail = req.headers["x-admin-email"] || req.body?.adminEmail;
    if (!isAuthorizedAdminEmail(adminEmail)) {
      return res.status(403).json({ ok: false, error: "Admin email authorization required to remove sessions." });
    }
    const phone = cleanPhone(req.params?.phone);
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Invalid phone" });
    await removeBotSession(phone);
    res.json({ ok: true, sessions: serializeSessionsStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Remove failed" });
  }
});
app.post("/api/pair", async (req, res) => {
  try {
    const phone = cleanPhone(req.body?.phone || req.body?.number);
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Invalid phone number" });
    const rec = await startBotSession(phone, true);
    if (!rec.pairingCode) {
      return res.status(500).json({ ok: false, error: "Pairing code could not be generated. Try again." });
    }
    res.json({
      ok: true,
      phone: rec.phone,
      code: rec.pairingCode,
      status: rec.status
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Pairing failed" });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`${BOT_NAME} backend listening on port ${PORT}`);
  const restored = await restoreSessionsFromFirestore();
  const diskPhones = fs.existsSync(SESSIONS_ROOT)
    ? fs.readdirSync(SESSIONS_ROOT).filter((d) => fs.existsSync(path.join(SESSIONS_ROOT, d, "creds.json")))
    : [];
  const allSaved = Array.from(new Set([...restored, ...diskPhones].map(cleanPhone).filter(Boolean)));
  for (const ph of allSaved) {
    console.log(`Restoring & starting saved session: ${ph}`);
    try {
      await startBotSession(ph, false);
    } catch (e) {
      console.error(`Restore start failed (${ph}):`, e.message);
    }
    await delay(3500);
  }
});
