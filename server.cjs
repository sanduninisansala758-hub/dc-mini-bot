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

const app = express();
const PORT = process.env.PORT || 3000;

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
const DOWNLOAD_API_URL = process.env.DOWNLOAD_API_URL || "";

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
  } catch (e) {
    console.error(`Firestore save error (${phone}):`, e.message);
  }
}

async function deleteSessionFromFirestore(phone) {
  if (!firestoreDb || !phone) return;
  try {
    await firestoreDb.collection(SESSION_COLLECTION).doc(phone).delete();
  } catch (e) {
    console.error(`Firestore delete error (${phone}):`, e.message);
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
    title: "Basic Commands",
    cmds: [".info", ".help", ".ping", ".pair"]
  },
  {
    title: "Tool Commands",
    cmds: [".vv", ".pp", ".fulldp", ".sticker", ".ai", ".link"]
  },
  {
    title: "Group Commands",
    cmds: [".promote", ".demote", ".tagall", ".kick", ".mute", ".unmute"]
  },
  {
    title: "Download Commands",
    cmds: [".film", ".ytmp3", ".ytmp4", ".song", ".insta", ".tiktok"]
  },
  {
    title: "Channel Commands",
    cmds: [".follow", ".react", ".vote"]
  }
];

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      return {
        sessionsMeta: parsed.sessionsMeta || {},
        autoStatusView: true,
        autoStatusReact: true,
        autoBotReact: true,
        antiLinkEnabled: true,
        statusReactEmoji: parsed.statusReactEmoji || "❤️",
        botReactEmoji: parsed.botReactEmoji || "⚡"
      };
    }
  } catch (_) {}
  return {
    sessionsMeta: {},
    autoStatusView: true,
    autoStatusReact: true,
    autoBotReact: true,
    antiLinkEnabled: true,
    statusReactEmoji: "❤️",
    botReactEmoji: "⚡"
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
const recentViewOnceByChat = new Map();
const recentPollByChat = new Map();

const cleanPhone = (num) => {
  let d = String(num || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("094")) d = d.slice(1);
  else if (d.length === 10 && d.startsWith("0")) d = `94${d.slice(1)}`;
  return d;
};

function getConnectedSockets() {
  const list = [];
  for (const rec of activeSessions.values()) {
    if (rec?.sock && rec.enabled !== false && rec.status === "connected") list.push(rec.sock);
  }
  return list;
}

function containsLink(text) {
  if (!text) return false;
  return /(https?:\/\/|www\.|chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|t\.me\/|telegram\.me\/|discord\.gg\/)/i.test(text);
}

async function handleStatusAutoActions(sock, msg) {
  if (msg?.key?.remoteJid !== "status@broadcast") return;
  if (msg?.key?.fromMe) return;

  try {
    await sock.readMessages([msg.key]);
  } catch (_) {}

  if (msg?.key?.id) {
    const senderJid = msg.key.participant || msg.participant;
    if (senderJid) {
      try {
        await sock.sendMessage(
          "status@broadcast",
          {
            react: {
              text: dbState.statusReactEmoji || "❤️",
              key: {
                remoteJid: "status@broadcast",
                id: msg.key.id,
                participant: senderJid,
                fromMe: false
              }
            }
          },
          { statusJidList: [senderJid] }
        );
      } catch (_) {}
    }
  }
}

async function handleAntiLinkInGroup(sock, msg, chatJid, text, isFromLinkedAccount, senderDigits) {
  if (!dbState.antiLinkEnabled) return false;
  if (!chatJid?.endsWith("@g.us")) return false;
  if (isFromLinkedAccount) return false;
  if (OWNER_PHONE && senderDigits === OWNER_PHONE) return false;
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

function parseChannelTarget(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const urlMatch = raw.match(/whatsapp\.com\/channel\/([A-Za-z0-9@._-]+)(?:\/(\d+))?/i);
  if (urlMatch) {
    const idPart = urlMatch[1];
    return { jid: idPart.endsWith("@newsletter") ? idPart : `${idPart}@newsletter`, msgId: urlMatch[2] || null, raw };
  }
  if (raw.endsWith("@newsletter")) return { jid: raw, msgId: null, raw };
  return { jid: null, msgId: null, raw };
}

async function runChannelFollow(primarySock, targetInput) {
  const parsed = parseChannelTarget(targetInput || CHANNEL_URL);
  if (!parsed?.raw) return { ok: false, message: `Usage: .follow ${CHANNEL_URL}` };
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
  if (!resolvedJid) return { ok: false, message: "Could not resolve @newsletter JID from link." };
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
        lastErr = "newsletterFollow not supported";
      }
      await delay(650);
    } catch (e) {
      lastErr = e.message || "Follow failed";
    }
  }
  return successCount > 0
    ? { ok: true, message: `✅ Followed *${CHANNEL_NAME}* using *${successCount}* session(s).` }
    : { ok: false, message: `❌ Follow failed (${resolvedJid}): ${lastErr || "Rejected"}` };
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
  return reacted > 0
    ? { ok: true, message: `⚡ Sent *${emoji}* on post *${parsed.msgId}* from *${reacted}* session(s).` }
    : { ok: false, message: `❌ React failed: ${lastErr || "Not permitted"}` };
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
  if (!options.length) return { ok: false, message: "📊 Reply to a poll with *.vote 1*." };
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
  return voted > 0
    ? { ok: true, message: `🗳️ Voted *${chosen[0]}* from *${voted}* session(s).` }
    : { ok: false, message: `❌ Vote failed: ${lastErr || "Could not vote"}` };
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

function resolveTargetJid(msg, argText, defaultFrom) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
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

async function callDownloadApi(mode, query) {
  if (DOWNLOAD_API_URL) {
    try {
      const sep = DOWNLOAD_API_URL.includes("?") ? "&" : "?";
      const url = `${DOWNLOAD_API_URL}${sep}type=${encodeURIComponent(mode)}&q=${encodeURIComponent(query)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (data && typeof data === "object") return data;
    } catch (_) {}
  }

  if (mode === "song" || mode === "ytmp3") {
    try {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=1`;
      const resp = await fetch(url);
      const data = await resp.json();
      const item = data?.results?.[0];
      if (item) {
        return {
          title: item.trackName,
          artist: item.artistName,
          previewUrl: item.previewUrl || null
        };
      }
    } catch (_) {}
  }

  return null;
}

async function handleMediaDownloadCommand(sock, from, cmd, argText) {
  if (!argText) {
    await sendTracked(sock, from, { text: `📥 Usage: *.${cmd} <link or query>*` });
    return;
  }

  const apiRes = await callDownloadApi(cmd, argText);
  const directMediaUrl = apiRes?.videoUrl || apiRes?.audioUrl || apiRes?.url || apiRes?.downloadUrl || null;
  const title = apiRes?.title || argText;

  if ((cmd === "song" || cmd === "ytmp3") && (apiRes?.previewUrl || directMediaUrl)) {
    const audioLink = apiRes.previewUrl || directMediaUrl;
    await sendTracked(sock, from, {
      audio: { url: audioLink },
      mimetype: "audio/mpeg",
      fileName: `${title}.mp3`
    });
    return;
  }

  if (directMediaUrl && (cmd === "ytmp4" || cmd === "insta" || cmd === "tiktok")) {
    try {
      await sendTracked(sock, from, {
        video: { url: directMediaUrl },
        caption: `⬇️ *${cmd.toUpperCase()}*\n🎬 *${title}*`
      });
      return;
    } catch (_) {}
  }

  await sendTracked(sock, from, {
    text:
      `⬇️ *${cmd.toUpperCase()}*\n` +
      `• *Query:* ${argText}\n` +
      `• *Info:* Configure \`DOWNLOAD_API_URL\` on Railway for direct media streams.`
  });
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
  if (!hasMediaSource) return { ok: false, reason: "View-Once media source missing." };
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

function buildOwnerContactAndLinksText() {
  return (
    `👑 *${OWNER_NAME}*\n` +
    `📞 *Contact:* +94 76 552 9447\n` +
    `📢 *Channel:* ${CHANNEL_URL}\n` +
    `👥 *Group:* ${GROUP_LINK}`
  );
}

function buildStyledChannelMenuCard() {
  let out = `╭─「 🌸 *${toFancyFont(CHANNEL_NAME)}* 」\n`;
  out += `│ ✨ *${toFancyFont(BOT_NAME)}*\n`;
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

async function sendTracked(sock, jid, content) {
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    if (botSentIds.size > 1200) botSentIds.delete(botSentIds.values().next().value);
  }
  return sent;
}

async function sendFullMenuSequence(sock, from) {
  const ownerCap = buildOwnerContactAndLinksText();
  if (fs.existsSync(OWNER_IMAGE)) {
    await sendTracked(sock, from, { image: fs.readFileSync(OWNER_IMAGE), caption: ownerCap });
  } else {
    await sendTracked(sock, from, { text: ownerCap });
  }

  await sendTracked(sock, from, {
    contacts: { displayName: OWNER_NAME, contacts: [{ vcard: buildOwnerVCard() }] }
  });

  const menuCard = buildStyledChannelMenuCard();
  if (fs.existsSync(MENU_IMAGE)) {
    await sendTracked(sock, from, { image: fs.readFileSync(MENU_IMAGE), caption: menuCard });
  } else {
    await sendTracked(sock, from, { text: menuCard });
  }
}

async function autoReactToIncomingMsg(sock, chatJid, msg) {
  if (!dbState.autoBotReact || !msg?.key?.id || !chatJid) return;
  try {
    await sock.sendMessage(chatJid, {
      react: { text: dbState.botReactEmoji || "⚡", key: msg.key }
    });
  } catch (_) {}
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
    const enabled = rec ? rec.enabled !== false : meta.enabled !== false;
    const status = !enabled ? "off" : rec?.status || meta.status || "offline";
    const onlineSince =
      enabled && status === "connected" ? rec?.onlineSince || meta.onlineSince || Date.now() : null;
    const reason = !enabled
      ? "Turned OFF"
      : rec?.lastReason || meta.lastReason || (status === "connected" ? "Active session" : "Logged out (401) — re-pair needed");
    list.push({
      phone: clean,
      enabled,
      status,
      reason,
      onlineSince,
      updatedAt: rec?.updatedAt || meta.updatedAt || Date.now()
    });
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function stopBotSession(phoneNumber, reason = "Turned OFF") {
  const phone = cleanPhone(phoneNumber);
  const rec = activeSessions.get(phone);
  if (rec) {
    rec.enabled = false;
    rec.status = "off";
    rec.lastReason = reason;
    rec.onlineSince = null;
    rec.updatedAt = Date.now();
    try {
      rec.sock?.end?.(new Error(reason));
    } catch (_) {}
  }
  dbState.sessionsMeta[phone] = {
    ...(dbState.sessionsMeta[phone] || {}),
    phone,
    enabled: false,
    status: "off",
    lastReason: reason,
    onlineSince: null,
    updatedAt: Date.now()
  };
  saveState(dbState);
  return { phone, enabled: false, status: "off", reason, onlineSince: null };
}

async function removeBotSession(phoneNumber) {
  const phone = cleanPhone(phoneNumber);
  await stopBotSession(phone, "Removed by admin");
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
    enabled: true,
    status: existing.status === "connected" ? "connected" : "starting",
    lastReason: requestPairing ? "Waiting for link code entry" : "Connecting...",
    pairingCode: existing.pairingCode || null,
    onlineSince: existing.onlineSince || null,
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

  sock.ev.on("connection.update", async (update) => {
    if (record.enabled === false) return;
    const { connection, lastDisconnect } = update;
    if (connection === "open") {
      record.status = "connected";
      record.lastReason = "Connected & active";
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
      if (record.enabled === false) {
        record.status = "off";
        record.lastReason = "Turned OFF";
        record.onlineSince = null;
        return;
      }
      const code = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut401 = code === DisconnectReason.loggedOut || code === 401;

      if (isLoggedOut401) {
        record.status = "disconnected";
        record.lastReason = "Logged out (401) — Re-pair required";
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
      record.lastReason = `Closed (${code || "network"})`;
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
      await delay(3000);
      if (record.enabled !== false) {
        startBotSession(phone, false).catch(() => {});
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (record.enabled === false) return;
    if (type !== "notify") return;
    const msg = messages?.[0];
    if (!msg?.message) return;
    if (msg.key?.id && botSentIds.has(msg.key.id)) return;

    const from = msg.key.remoteJid;
    if (from === "status@broadcast") {
      await handleStatusAutoActions(sock, msg);
      return;
    }

    if (from && msg.message) {
      cacheViewOnceIfPresent(from, msg.message);
      cachePollIfPresent(from, msg.message);
    }

    const isFromLinkedAccount = Boolean(msg.key?.fromMe);
    const senderDigits = cleanPhone(msg.key?.participant || msg.key?.remoteJid || "");

    const text = getTextFromMessage(msg);
    if (!from || !text) return;

    const removedByAntiLink = await handleAntiLinkInGroup(sock, msg, from, text, isFromLinkedAccount, senderDigits);
    if (removedByAntiLink) return;

    if (!isFromLinkedAccount) {
      await autoReactToIncomingMsg(sock, from, msg);
      if (!text.startsWith(".")) return;
    }

    if (!text.startsWith(".")) return;

    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() || "").toLowerCase();
    const argText = parts.join(" ").trim();

    if (cmd === "menu") {
      await sendFullMenuSequence(sock, from);
    } else if (cmd === "info" || cmd === "help") {
      await sendTracked(sock, from, {
        text: `🌸 *${BOT_NAME}*\n👑 *${OWNER_NAME}*\n📞 +94 76 552 9447\n🔗 ${CHANNEL_URL}\n🌐 ${WEB_APP_URL}\nType *.menu*`
      });
    } else if (cmd === "ping") {
      const start = Date.now();
      await sendTracked(sock, from, { text: `🏓 *${Date.now() - start}ms*` });
    } else if (cmd === "pair" || cmd === "piar") {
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
      try {
        const res = await extractViewOnceMedia(msg, from);
        if (!res.ok) {
          await sendTracked(sock, from, { text: `❌ ${res.reason}` });
          return;
        }
        if (res.type === "image") {
          await sendTracked(sock, from, { image: res.buffer, caption: res.caption || "🔓 .vv" });
        } else if (res.type === "video") {
          await sendTracked(sock, from, { video: res.buffer, caption: res.caption || "🔓 .vv" });
        } else if (res.type === "audio") {
          await sendTracked(sock, from, { audio: res.buffer, mimetype: res.mimetype, ptt: res.ptt });
        }
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ ${e.message}` });
      }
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
    } else if (cmd === "fulldp") {
      try {
        const ctx = msg?.message?.extendedTextMessage?.contextInfo;
        const unwrappedQuoted = unwrapAnyMessage(ctx?.quotedMessage);
        const unwrappedCurrent = unwrapAnyMessage(msg?.message);
        const imgObj = unwrappedQuoted?.imageMessage || unwrappedCurrent?.imageMessage;
        if (!imgObj) {
          await sendTracked(sock, from, { text: "🖼️ Reply to any photo with *.fulldp* to set it as full DP." });
          return;
        }
        const stream = await downloadContentFromMessage(imgObj, "image");
        const chunks = [];
        for await (const c of stream) chunks.push(c);
        const imgBuffer = Buffer.concat(chunks);
        if (!imgBuffer.length) {
          await sendTracked(sock, from, { text: "❌ Could not read photo." });
          return;
        }
        const botJid = sock.user?.id ? `${sock.user.id.split(":")[0]}@s.whatsapp.net` : null;
        if (!botJid || typeof sock.updateProfilePicture !== "function") {
          await sendTracked(sock, from, { text: "❌ Profile picture update not supported on this socket." });
          return;
        }
        await sock.updateProfilePicture(botJid, imgBuffer);
        await sendTracked(sock, from, { text: "✅ Full photo set as *Bot DP*!" });
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ Full DP failed: ${e.message}` });
      }
    } else if (cmd === "sticker" || cmd === "stiker" || cmd === "s") {
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
      const imgObj = ctx?.quotedMessage?.imageMessage || msg?.message?.imageMessage;
      if (!imgObj) {
        await sendTracked(sock, from, { text: "🎨 Reply to or send an image with *.sticker*" });
        return;
      }
      const stream = await downloadContentFromMessage(imgObj, "image");
      const chunks = [];
      for await (const c of stream) chunks.push(c);
      await sendTracked(sock, from, { sticker: Buffer.concat(chunks) });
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
    } else if (cmd === "promote" || cmd === "demote") {
      if (!from.endsWith("@g.us")) {
        await sendTracked(sock, from, { text: "Groups only." });
        return;
      }
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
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
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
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
    } else if (cmd === "film") {
      if (!argText) {
        await sendTracked(sock, from, { text: "🎬 Usage: .film <name>" });
        return;
      }
      const info = await fetchFilmInfo(argText);
      const cap = `🎬 *${info.title}* (${info.year})\n🎭 ${info.genre} | ⭐ ${info.rating}\n${info.plot}`;
      if (info.poster) {
        await sendTracked(sock, from, { image: { url: info.poster }, caption: cap });
      } else {
        await sendTracked(sock, from, { text: cap });
      }
    } else if (["ytmp3", "ytmp4", "song", "insta", "tiktok"].includes(cmd)) {
      await handleMediaDownloadCommand(sock, from, cmd, argText);
    } else if (cmd === "follow") {
      const res = await runChannelFollow(sock, argText || CHANNEL_URL);
      await sendTracked(sock, from, { text: res.message });
    } else if (cmd === "react") {
      const res = await runChannelBulkReact(sock, argText);
      await sendTracked(sock, from, { text: res.message });
    } else if (cmd === "vote") {
      const res = await runBulkPollVote(sock, msg, from, argText);
      await sendTracked(sock, from, { text: res.message });
    }
  });

  if (requestPairing && !sock.authState.creds.registered) {
    await delay(2000);
    const rawCode = await sock.requestPairingCode(phone);
    const formattedCode = rawCode?.match(/.{1,4}/g)?.join("-") || rawCode;
    record.pairingCode = formattedCode;
    record.status = "pairing";
    record.lastReason = "Enter code in WhatsApp Linked Devices";
    record.updatedAt = Date.now();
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
app.get("/api/sessions", (_req, res) => {
  res.json({ ok: true, sessions: serializeSessionsStatus() });
});
app.post("/api/session/toggle", async (req, res) => {
  try {
    const phone = cleanPhone(req.body?.phone);
    const enabled = Boolean(req.body?.enabled);
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Invalid phone" });

    if (enabled) {
      await startBotSession(phone, false);
    } else {
      await stopBotSession(phone, "Turned OFF");
    }
    res.json({ ok: true, sessions: serializeSessionsStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Toggle failed" });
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
    if (!phone || phone.length < 8) return res.status(400).json({ ok: false, error: "Invalid phone" });
    const rec = await startBotSession(phone, true);
    res.json({
      ok: true,
      phone: rec.phone,
      code: rec.pairingCode,
      status: rec.status,
      sessions: serializeSessionsStatus()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Pairing failed" });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`${BOT_NAME} backend listening on port ${PORT}`);
  const restored = await restoreSessionsFromFirestore();
  for (const ph of restored) {
    const meta = dbState.sessionsMeta?.[ph];
    if (meta?.enabled === false || meta?.status === "disconnected") continue;
    console.log(`Restoring session from Firestore: ${ph}`);
    startBotSession(ph, false).catch((e) => console.error(`Restore start failed (${ph}):`, e.message));
  }
});
