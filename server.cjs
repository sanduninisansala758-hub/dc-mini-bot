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
  downloadContentFromMessage,
  generateWAMessageFromContent,
  proto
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

const COMMAND_CATEGORIES = [
  {
    code: "cat1",
    category: "CORE & CARDS",
    items: [
      { cmd: "menu", desc: "Carousel menu" },
      { cmd: "winner", desc: "Winner card" },
      { cmd: "alive", desc: "Bot status" },
      { cmd: "ping", desc: "Ping speed" },
      { cmd: "owner", desc: "Dev info" },
      { cmd: "pair", desc: "Pair number" }
    ]
  },
  {
    code: "cat2",
    category: "DOWNLOAD & MEDIA",
    items: [
      { cmd: "ytmp4", desc: "YT video" },
      { cmd: "song", desc: "Audio DL" },
      { cmd: "ytmp3", desc: "YT audio" },
      { cmd: "fb", desc: "FB video" },
      { cmd: "ig", desc: "IG media" },
      { cmd: "tt", desc: "TikTok DL" },
      { cmd: "tw", desc: "X/Twitter" },
      { cmd: "pin", desc: "Pinterest" },
      { cmd: "mediafire", desc: "MediaFire" },
      { cmd: "gdrive", desc: "GDrive DL" },
      { cmd: "apk", desc: "APK DL" }
    ]
  },
  {
    code: "cat3",
    category: "FUN & GAMES",
    items: [
      { cmd: "score", desc: "Cricket score" },
      { cmd: "ship", desc: "Love %" },
      { cmd: "joke", desc: "Joke" },
      { cmd: "fact", desc: "Fact" },
      { cmd: "quote", desc: "Quote" },
      { cmd: "roast", desc: "Roast" },
      { cmd: "truth", desc: "Truth" },
      { cmd: "dare", desc: "Dare" },
      { cmd: "roll", desc: "Dice" },
      { cmd: "coin", desc: "Coin" }
    ]
  },
  {
    code: "cat4",
    category: "CHANNEL & POLL",
    items: [
      { cmd: "follow", desc: "Follow ch" },
      { cmd: "react", desc: "Bulk react" },
      { cmd: "vote", desc: "Poll vote" }
    ]
  },
  {
    code: "cat5",
    category: "TOOLS & AI",
    items: [
      { cmd: "pp", desc: "Get DP" },
      { cmd: "vv", desc: "View-once" },
      { cmd: "pdf", desc: "Img to PDF" },
      { cmd: "link", desc: "Short URL" },
      { cmd: "ai", desc: "AI photo" },
      { cmd: "sticker", desc: "Sticker" },
      { cmd: "qr", desc: "QR code" },
      { cmd: "calc", desc: "Math" }
    ]
  },
  {
    code: "cat6",
    category: "GROUP & FILM",
    items: [
      { cmd: "film", desc: "Film info" },
      { cmd: "tagall", desc: "Tag all" },
      { cmd: "kick", desc: "Kick user" },
      { cmd: "promote", desc: "Promote" },
      { cmd: "demote", desc: "Demote" },
      { cmd: "mute", desc: "Mute chat" },
      { cmd: "unmute", desc: "Unmute" }
    ]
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

const cleanPhone = (num) => String(num || "").replace(/\D/g, "");

function getConnectedSockets() {
  const list = [];
  for (const rec of activeSessions.values()) {
    if (rec?.sock && rec.status === "connected") list.push(rec.sock);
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

const FUN_BANK = {
  jokes: [
    "Why did the programmer quit his job? Because he didn't get arrays!",
    "Why do Wi-Fi routers never get invited to parties? Because they keep dropping the connection!",
    "Why did the phone go to sleep? Because its battery was completely drained!"
  ],
  facts: [
    "Octopuses have three hearts and blue blood.",
    "Honey never spoils—archaeologists found 3,000-year-old honey in Egyptian tombs still edible.",
    "Bananas are berries, while strawberries are not."
  ],
  quotes: [
    "Build quietly, ship boldly, and let your work speak louder than noise.",
    "Consistency beats intensity when building something meant to last.",
    "Every bug is just a clue showing you how the system really thinks."
  ],
  roasts: [
    "Your Wi-Fi signal is stronger than your excuses, and that's saying something.",
    "Even autocorrect gave up trying to save your last message.",
    "You bring 'brb' energy to a 5-minute task."
  ],
  truths: [
    "What is the most embarrassing search in your browser history?",
    "Who was the last person you texted and immediately regretted it?",
    "What is a secret skill you have that almost nobody knows?"
  ],
  dares: [
    "Send a voice note saying 'DC MINI BOT is ruling!' in your best dramatic voice.",
    "Change your WhatsApp bio to a motivational quote for the next 2 hours.",
    "Send your favorite emoji combo to the chat right now."
  ]
};

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function safeEvalMath(expr) {
  const clean = String(expr || "").replace(/[^0-9+\-*/().%\s]/g, "").trim();
  if (!clean) return null;
  const val = Function(`"use strict"; return (${clean});`)();
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return val;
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
  const imgObj = ctx?.quotedMessage?.imageMessage || msg?.message?.imageMessage;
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

  if (mode === "gdrive") {
    const m = String(query || "").match(/\/d\/([a-zA-Z0-9_-]+)/) || String(query || "").match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (m?.[1]) {
      return {
        title: "Google Drive File",
        directUrl: `https://drive.google.com/uc?export=download&id=${m[1]}`
      };
    }
  }

  return null;
}

async function handleMediaDownloadCommand(sock, from, cmd, argText) {
  if (!argText) {
    await sendTracked(sock, from, { text: `📥 Usage: *.${cmd} <link or search query>*` });
    return;
  }

  const apiRes = await callDownloadApi(cmd, argText);
  const directMediaUrl = apiRes?.videoUrl || apiRes?.audioUrl || apiRes?.url || apiRes?.downloadUrl || apiRes?.directUrl || null;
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

  if (directMediaUrl) {
    if (cmd === "fb" || cmd === "ig" || cmd === "tt" || cmd === "tw" || cmd === "ytmp4") {
      try {
        await sendTracked(sock, from, {
          video: { url: directMediaUrl },
          caption: `⬇️ *${cmd.toUpperCase()} DOWNLOAD*\n🎬 *Title:* ${title}`
        });
        return;
      } catch (_) {}
    }
    await sendTracked(sock, from, {
      document: { url: directMediaUrl },
      mimetype: "application/octet-stream",
      fileName: `${title.replace(/[^a-zA-Z0-9._-]/g, "_")}`,
      caption: `⬇️ *${cmd.toUpperCase()} READY*\n🔗 ${directMediaUrl}`
    });
    return;
  }

  await sendTracked(sock, from, {
    text:
      `⬇️ *${cmd.toUpperCase()} DOWNLOADER*\n` +
      `• *Target:* ${argText}\n` +
      `• *Status:* Configure \`DOWNLOAD_API_URL\` on Railway for direct media streams.`
  });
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

function buildTopBotAndDevHeader() {
  return (
    `🤖 *BOT NAME:* *${BOT_NAME}*\n` +
    `👑 *DEVELOPER:* *${OWNER_NAME}*\n` +
    `📞 *CONTACT:* +94 76 552 9447\n` +
    `🔗 *CHANNEL:* ${CHANNEL_URL}`
  );
}

function buildSingleStyledCardText(catObj, index, total) {
  const preview = catObj.items.slice(0, 7);
  const extra = Math.max(0, catObj.items.length - preview.length);
  let out = `╭─「 📦 *${catObj.category}* 」\n`;
  out += `│ 👑 *${BOT_NAME}* | *${OWNER_NAME}*\n`;
  out += `│ 🔗 ${CHANNEL_URL}\n`;
  out += `│ 📦 *COMMANDS :* ${catObj.items.length}\n`;
  out += `│ 🏷️ *CARD :* ${index + 1}/${total}\n`;
  out += `╰─────────────────◉\n\n`;
  out += `╭─「 ✨ *COMMANDS* 」\n`;
  for (const row of preview) {
    out += `│ ❀ \`.${row.cmd}\` — _${row.desc}_\n`;
  }
  if (extra > 0) {
    out += `│ ➕ *${extra} MORE* ➔ \`.${catObj.code}\`\n`;
  }
  out += `╰─────────────────◉\n`;
  out += `👑 *${CHANNEL_NAME}* • SWIPE ➔\n`;
  out += `↩️ *OPEN CATEGORY:* \`.${catObj.code}\`\n`;
  out += `↩️ *ALL COMMANDS:* \`.allcmds\``;
  return out.trim();
}

function buildCategoryDetailCard(catObj) {
  let out = `╭━━ *${CHANNEL_NAME}* ━━╮\n`;
  out += `│ 📦 *${catObj.category}* (\`.${catObj.code}\`)\n`;
  out += `│ 🔗 ${CHANNEL_URL}\n`;
  out += `├──────────────────────\n`;
  for (const row of catObj.items) {
    out += `│ ❀ \`.${row.cmd}\` — _${row.desc}_\n`;
  }
  out += `╰━━ *${OWNER_NAME}* ━━╯`;
  return out.trim();
}

function buildAllCommandsCard() {
  let out = `╭━━ *${CHANNEL_NAME}* ━━╮\n`;
  out += `│ 📜 *${BOT_NAME} — ALL COMMANDS*\n`;
  out += `│ 🔗 ${CHANNEL_URL}\n`;
  out += `├──────────────────────\n`;
  for (const cat of COMMAND_CATEGORIES) {
    out += `│ *${cat.category}*\n`;
    for (const row of cat.items) {
      out += `│ ❀ \`.${row.cmd}\` _(${row.desc})_\n`;
    }
    out += `├──────────────────────\n`;
  }
  out += `╰━━ *${OWNER_NAME}* ━━╯`;
  return out.trim();
}

function buildWinnerChannelCard(winnerDetails) {
  const cleanDetails = String(winnerDetails || "Winner announcement").trim();
  return (
    `╭━━ *${CHANNEL_NAME}* ━━╮\n` +
    `│ 🏆 *WINNER DETAILS*\n` +
    `│ 🔗 ${CHANNEL_URL}\n` +
    `├──────────────────────\n` +
    `│ ${cleanDetails.replace(/\n/g, "\n│ ")}\n` +
    `╰━━ *${OWNER_NAME}* ━━╯`
  );
}

async function sendTracked(sock, jid, content) {
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    if (botSentIds.size > 1200) botSentIds.delete(botSentIds.values().next().value);
  }
  return sent;
}

async function sendCarouselMenu(sock, from) {
  await sendTracked(sock, from, { text: buildTopBotAndDevHeader() });
  await sendTracked(sock, from, {
    contacts: { displayName: OWNER_NAME, contacts: [{ vcard: buildOwnerVCard() }] }
  });

  const hasMenuImg = fs.existsSync(MENU_IMAGE);
  const imgBuf = hasMenuImg ? fs.readFileSync(MENU_IMAGE) : null;

  try {
    if (imgBuf && typeof generateWAMessageFromContent === "function" && proto?.Message) {
      const cards = [];
      for (let i = 0; i < COMMAND_CATEGORIES.length; i++) {
        const cat = COMMAND_CATEGORIES[i];
        const preview = cat.items.slice(0, 7);
        const extra = Math.max(0, cat.items.length - preview.length);
        let bodyLines = `📦 COMMANDS : ${cat.items.length}\n🏷️ CARD : ${i + 1}/${COMMAND_CATEGORIES.length}\n🔗 ${CHANNEL_URL}\n\n`;
        for (const row of preview) bodyLines += `❀ .${row.cmd}\n`;
        if (extra > 0) bodyLines += `➕ ${extra} MORE ➔ .${cat.code}\n`;

        cards.push({
          header: proto.Message.InteractiveMessage.Header.create({
            hasMediaAttachment: true,
            imageMessage: (await sock.sendMessage(from, { image: imgBuf })).message.imageMessage
          }),
          body: proto.Message.InteractiveMessage.Body.create({ text: bodyLines.trim() }),
          footer: proto.Message.InteractiveMessage.Footer.create({ text: `${CHANNEL_NAME} • SWIPE ➔` }),
          nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: [
              {
                name: "quick_reply",
                buttonParamsJson: JSON.stringify({
                  display_text: "📂 OPEN CATEGORY",
                  id: `.${cat.code}`
                })
              },
              {
                name: "quick_reply",
                buttonParamsJson: JSON.stringify({
                  display_text: "📜 ALL COMMANDS",
                  id: ".allcmds"
                })
              }
            ]
          })
        });
      }

      const carouselMsg = generateWAMessageFromContent(
        from,
        {
          viewOnceMessage: {
            message: {
              messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
              interactiveMessage: proto.Message.InteractiveMessage.create({
                body: proto.Message.InteractiveMessage.Body.create({
                  text: `╭─「 📦 *${BOT_NAME}* 」\n│ 👑 *${OWNER_NAME}*\n│ 🔗 ${CHANNEL_URL}\n╰─────────────────◉`
                }),
                footer: proto.Message.InteractiveMessage.Footer.create({ text: CHANNEL_NAME }),
                carouselMessage: proto.Message.InteractiveMessage.CarouselMessage.create({ cards })
              })
            }
          }
        },
        {}
      );
      await sock.relayMessage(from, carouselMsg.message, { messageId: carouselMsg.key.id });
      return;
    }
  } catch (_) {}

  for (let i = 0; i < COMMAND_CATEGORIES.length; i++) {
    const textCard = buildSingleStyledCardText(COMMAND_CATEGORIES[i], i, COMMAND_CATEGORIES.length);
    if (imgBuf) {
      await sendTracked(sock, from, { image: imgBuf, caption: textCard });
    } else {
      await sendTracked(sock, from, { text: textCard });
    }
    await delay(250);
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
            text:
              `╭━━ *${CHANNEL_NAME}* ━━╮\n` +
              `│ ⚡ *${BOT_NAME}* Active\n` +
              `│ 🔗 ${CHANNEL_URL}\n` +
              `│ Type *.menu*\n` +
              `╰━━ *${OWNER_NAME}* ━━╯`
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
    const isOwnerOrLinked = isFromLinkedAccount || (OWNER_PHONE && senderDigits === OWNER_PHONE);

    const text = getTextFromMessage(msg);
    if (!from || !text) return;

    const removedByAntiLink = await handleAntiLinkInGroup(sock, msg, from, text, isFromLinkedAccount, senderDigits);
    if (removedByAntiLink) return;

    if (!isFromLinkedAccount) {
      await autoReactToIncomingMsg(sock, from, msg);
      if (!text.startsWith(".")) {
        if (text.toLowerCase() === "hi" || text.toLowerCase() === "hello") {
          await sendTracked(sock, from, { text: `🌸 *${BOT_NAME}* Online! Type *.menu*\n🔗 ${CHANNEL_URL}` });
        }
        return;
      }
    }

    if (!text.startsWith(".")) return;

    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() || "").toLowerCase();
    const argText = parts.join(" ").trim();

    const matchedCat = COMMAND_CATEGORIES.find((c) => c.code === cmd);
    if (matchedCat) {
      await sendTracked(sock, from, { text: buildCategoryDetailCard(matchedCat) });
    } else if (cmd === "allcmds") {
      await sendTracked(sock, from, { text: buildAllCommandsCard() });
    } else if (cmd === "menu" || cmd === "help") {
      await sendCarouselMenu(sock, from);
    } else if (cmd === "winner") {
      await sendTracked(sock, from, {
        text: buildWinnerChannelCard(argText || "Winner announcement")
      });
    } else if (
      ["ytmp4", "song", "ytmp3", "fb", "ig", "tt", "tw", "pin", "mediafire", "gdrive", "apk"].includes(cmd)
    ) {
      await handleMediaDownloadCommand(sock, from, cmd, argText);
    } else if (cmd === "joke") {
      await sendTracked(sock, from, { text: `😂 *JOKE*\n${pickRandom(FUN_BANK.jokes)}` });
    } else if (cmd === "fact") {
      await sendTracked(sock, from, { text: `🧠 *FACT*\n${pickRandom(FUN_BANK.facts)}` });
    } else if (cmd === "quote") {
      await sendTracked(sock, from, { text: `✨ *QUOTE*\n_${pickRandom(FUN_BANK.quotes)}_` });
    } else if (cmd === "roast") {
      const target = resolveTargetJid(msg, argText, "");
      const prefix = target ? `@${target.split("@")[0]} ` : "";
      await sendTracked(sock, from, {
        text: `🔥 *ROAST*\n${prefix}${pickRandom(FUN_BANK.roasts)}`,
        mentions: target ? [target] : []
      });
    } else if (cmd === "truth") {
      await sendTracked(sock, from, { text: `🎭 *TRUTH*\n${pickRandom(FUN_BANK.truths)}` });
    } else if (cmd === "dare") {
      await sendTracked(sock, from, { text: `⚡ *DARE*\n${pickRandom(FUN_BANK.dares)}` });
    } else if (cmd === "roll") {
      const n = Math.floor(Math.random() * 6) + 1;
      await sendTracked(sock, from, { text: `🎲 *DICE ROLL:* *${n}*` });
    } else if (cmd === "coin") {
      const side = Math.random() < 0.5 ? "HEADS" : "TAILS";
      await sendTracked(sock, from, { text: `🪙 *COIN FLIP:* *${side}*` });
    } else if (cmd === "follow") {
      const res = await runChannelFollow(sock, argText || CHANNEL_URL);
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
      await sendTracked(sock, from, { text: `⚡ *${BOT_NAME}* Live | _${OWNER_NAME}_\n🔗 ${CHANNEL_URL}` });
    } else if (cmd === "ping") {
      const start = Date.now();
      await sendTracked(sock, from, { text: `🏓 *${Date.now() - start}ms*` });
    } else if (cmd === "owner") {
      const caption =
        `👑 *OWNER & DEVELOPER*\n` +
        `• *Bot:* ${BOT_NAME}\n` +
        `• *Name:* ${OWNER_NAME}\n` +
        `• *Channel:* ${CHANNEL_NAME}\n` +
        `• *Channel Link:* ${CHANNEL_URL}\n` +
        `• *WhatsApp:* +94 76 552 9447\n` +
        `• *Telegram:* ${TG_LINK}\n` +
        `• *Group:* ${GROUP_LINK}`;
      if (fs.existsSync(OWNER_IMAGE)) {
        await sendTracked(sock, from, { image: fs.readFileSync(OWNER_IMAGE), caption });
      } else {
        await sendTracked(sock, from, { text: caption });
      }
      await sendTracked(sock, from, {
        contacts: { displayName: OWNER_NAME, contacts: [{ vcard: buildOwnerVCard() }] }
      });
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
    } else if (cmd === "sticker" || cmd === "s") {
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
    } else if (cmd === "qr") {
      if (!argText) {
        await sendTracked(sock, from, { text: "🔳 Usage: *.qr <text or url>*" });
        return;
      }
      const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(argText)}`;
      await sendTracked(sock, from, { image: { url: qrUrl }, caption: `🔳 *QR:* ${argText}` });
    } else if (cmd === "calc") {
      const res = safeEvalMath(argText);
      await sendTracked(sock, from, {
        text: res !== null ? `🧮 *${argText}* = *${res}*` : "🧮 Usage: *.calc 25 * 4 + 10*"
      });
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
    } else if (cmd === "mute" || cmd === "unmute") {
      if (!from.endsWith("@g.us")) {
        await sendTracked(sock, from, { text: "Groups only." });
        return;
      }
      await sock.groupSettingUpdate(from, cmd === "mute" ? "announcement" : "not_announcement");
      await sendTracked(sock, from, { text: `🔒 Group chat *${cmd === "mute" ? "MUTED" : "UNMUTED"}*.` });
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
  res.json({ ok: true, bot: BOT_NAME, owner: OWNER_NAME, channel: CHANNEL_URL, status: "online" });
});
app.get("/health", (_req, res) => res.status(200).send("OK"));
app.get("/api/menu", (_req, res) => {
  res.json({ ok: true, bot: BOT_NAME, owner: OWNER_NAME, categories: COMMAND_CATEGORIES });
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
  console.log(`${BOT_NAME} backend listening on port ${PORT}`);
  const restored = await restoreSessionsFromFirestore();
  for (const ph of restored) {
    console.log(`Restoring session from Firestore: ${ph}`);
    startBotSession(ph, false).catch((e) => console.error(`Restore start failed (${ph}):`, e.message));
  }
});
