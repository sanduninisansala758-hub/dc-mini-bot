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
  delay,
  downloadContentFromMessage
} = require("@whiskeysockets/baileys");

const app = express();
const PORT = process.env.PORT || 3000;

const SESSIONS_ROOT = path.join(__dirname, "sessions");
const STATE_FILE = path.join(__dirname, "bot-state.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MENU_IMAGE = path.join(PUBLIC_DIR, "menu.png");
const APK_FILE = path.join(PUBLIC_DIR, "dc-mini-bot.apk");
const GROUP_LINK = "https://chat.whatsapp.com/Jk1R7GckPptJ0gbcjx6NPf?s=cl&p=a&iam=2";
const OWNER_PHONE = String(process.env.OWNER_PHONE || "94765529447").replace(/\D/g, "");
const CRICKET_API_KEY = process.env.CRICKET_API_KEY || "";
const DOWNLOAD_API_URL = process.env.DOWNLOAD_API_URL || "";

app.use(cors());
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

if (!fs.existsSync(SESSIONS_ROOT)) {
  fs.mkdirSync(SESSIONS_ROOT, { recursive: true });
}

const COMMAND_CATEGORIES = [
  {
    category: "Main & Info",
    items: [
      { cmd: "menu", desc: "Show full menu card with menu.png" },
      { cmd: "alive", desc: "Check DC MINI BOT 0.0 live status" },
      { cmd: "ping", desc: "Check bot response speed" },
      { cmd: "owner", desc: "Owner DC DILA & developer contact" },
      { cmd: "group", desc: "Official WhatsApp community group" },
      { cmd: "pair", desc: "Activate bot with number (.pair 947xxxxxxxx)" }
    ]
  },
  {
    category: "Sports & Fun Events",
    items: [
      { cmd: "score", desc: "Live cricket scores (.score or .score SL)" },
      { cmd: "ship", desc: "Fun love compatibility (.ship @user1 @user2)" }
    ]
  },
  {
    category: "Profile & View-Once Tools",
    items: [
      { cmd: "pp", desc: "Download WhatsApp DP (reply / @user / number)" },
      { cmd: "vv", desc: "Unlock one-time photo/video/audio" }
    ]
  },
  {
    category: "Download & Media APIs",
    items: [
      { cmd: "film", desc: "Film & movie info (.film Inception)" },
      { cmd: "ytmp4", desc: "Download video via API (.ytmp4 <url or query>)" },
      { cmd: "song", desc: "Download audio/song via API (.song <title or url>)" }
    ]
  },
  {
    category: "Group Management",
    items: [
      { cmd: "tagall", desc: "Tag all group members (.tagall [message])" },
      { cmd: "kick", desc: "Remove replied or tagged member (Admin)" }
    ]
  }
];

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    }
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

const cleanPhone = (num) => String(num || "").replace(/\D/g, "");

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
  for (let i = 0; i < pair.length; i++) {
    hash = (hash * 31 + pair.charCodeAt(i)) % 100000;
  }
  return (hash % 89) + 12;
}

function buildLoveBar(pct) {
  const filled = Math.max(1, Math.min(10, Math.round(pct / 10)));
  return "🌸".repeat(filled) + "🤍".repeat(10 - filled);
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
        ? matches.filter((m) =>
            `${m.name || ""} ${m.t1 || ""} ${m.t2 || ""} ${m.status || ""}`.toLowerCase().includes(q)
          )
        : matches;
      const list = (filtered.length ? filtered : matches).slice(0, 5);
      if (list.length) {
        let out = "🏏 *LIVE CRICKET SCORE — DC MINI BOT 0.0*\n\n";
        for (const m of list) {
          out +=
            `┏━━━━━━━━━━━━━━━━━━━━\n` +
            `┃ 🏏 *${m.name || `${m.t1 || "Team 1"} vs ${m.t2 || "Team 2"}`}*\n` +
            `┃ 📊 ${m.t1s || "-"} | ${m.t2s || "-"}\n` +
            `┃ 📌 ${m.status || "Live"}\n` +
            `┗━━━━━━━━━━━━━━━━━━━━\n\n`;
        }
        return out.trim();
      }
    } catch (_) {}
  }

  return (
    "┏━━━━━━━━━━━━━━━━━━━━\n" +
    "┃ 🏏 *LIVE CRICKET SCORE (.score)*\n" +
    (q ? `┃ 🔍 *Filter:* ${query}\n` : "") +
    "┃ ⚡ Set `CRICKET_API_KEY` in Railway\n" +
    "┃    for live match scorecards.\n" +
    "┗━━━━━━━━━━━━━━━━━━━━"
  );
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

async function extractQuotedViewOnce(msg) {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
  const quoted = ctx?.quotedMessage;
  if (!quoted) return null;

  const unwrapped =
    quoted.viewOnceMessage?.message ||
    quoted.viewOnceMessageV2?.message ||
    quoted.viewOnceMessageV2Extension?.message ||
    quoted;

  if (unwrapped?.imageMessage) {
    const stream = await downloadContentFromMessage(unwrapped.imageMessage, "image");
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return {
      type: "image",
      buffer: Buffer.concat(chunks),
      caption: unwrapped.imageMessage.caption || "Unlocked View-Once Photo (.vv)"
    };
  }
  if (unwrapped?.videoMessage) {
    const stream = await downloadContentFromMessage(unwrapped.videoMessage, "video");
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return {
      type: "video",
      buffer: Buffer.concat(chunks),
      caption: unwrapped.videoMessage.caption || "Unlocked View-Once Video (.vv)"
    };
  }
  if (unwrapped?.audioMessage) {
    const stream = await downloadContentFromMessage(unwrapped.audioMessage, "audio");
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return {
      type: "audio",
      buffer: Buffer.concat(chunks),
      mimetype: unwrapped.audioMessage.mimetype || "audio/mp4",
      ptt: Boolean(unwrapped.audioMessage.ptt)
    };
  }
  return null;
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
        rated: data.Rated || "N/A",
        runtime: data.Runtime || "N/A",
        genre: data.Genre || "N/A",
        imdbRating: data.imdbRating || "N/A",
        plot: data.Plot || "No description available.",
        poster: data.Poster && data.Poster !== "N/A" ? data.Poster : null
      };
    }
  } catch (_) {}

  try {
    const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=movie&limit=1`;
    const resp = await fetch(searchUrl);
    const data = await resp.json();
    const item = data?.results?.[0];
    if (item) {
      return {
        title: item.trackName || q,
        year: item.releaseDate ? item.releaseDate.slice(0, 4) : "N/A",
        rated: item.contentAdvisoryRating || "N/A",
        runtime: item.trackTimeMillis ? `${Math.round(item.trackTimeMillis / 60000)} min` : "N/A",
        genre: item.primaryGenreName || "Movie",
        imdbRating: "N/A",
        plot: item.longDescription || item.shortDescription || "Movie info found.",
        poster: item.artworkUrl100 ? item.artworkUrl100.replace("100x100", "600x600") : null
      };
    }
  } catch (_) {}

  return {
    title: q,
    year: "N/A",
    rated: "N/A",
    runtime: "N/A",
    genre: "Film Query",
    imdbRating: "N/A",
    plot: `Requested film: *${q}*.`,
    poster: null
  };
}

function buildMenuCardText() {
  let out =
    "┏━━━━━━━━━━━━━━━━━━━━━━┓\n" +
    "┃  🌸 *DC MINI BOT 0.0* 🌸  ┃\n" +
    "┗━━━━━━━━━━━━━━━━━━━━━━┛\n" +
    "👑 *Owner:* DC DILA\n" +
    "🛠 *Dev:* +94 76 552 9447\n" +
    `👥 *Group:* ${GROUP_LINK}\n\n`;

  for (const cat of COMMAND_CATEGORIES) {
    out += `╭─❖ *${cat.category}*\n`;
    for (const item of cat.items) {
      out += `│ ▸ *.${item.cmd}* — ${item.desc}\n`;
    }
    out += `╰───────────────────────\n\n`;
  }
  return out.trim();
}

async function sendTracked(sock, jid, content) {
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    if (botSentIds.size > 1200) {
      const first = botSentIds.values().next().value;
      botSentIds.delete(first);
    }
  }
  return sent;
}

async function startBotSession(phoneNumber, requestPairing = false) {
  const phone = cleanPhone(phoneNumber);
  if (!phone || phone.length < 8) {
    throw new Error("Invalid phone number format");
  }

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

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === "open") {
      record.status = "connected";
      record.pairingCode = null;
      record.updatedAt = Date.now();
      if (sock.user?.id) {
        try {
          await sendTracked(sock, sock.user.id, {
            text:
              "┏━━━━━━━━━━━━━━━━━━━━━━┓\n" +
              "┃  ⚡ *BOT ACTIVATED* ⚡   ┃\n" +
              "┗━━━━━━━━━━━━━━━━━━━━━━┛\n" +
              "🤖 *Bot:* DC MINI BOT 0.0\n" +
              "👑 *Owner:* DC DILA\n" +
              "🛠 *Dev:* +94 76 552 9447\n" +
              `👥 *Group:* ${GROUP_LINK}\n\n` +
              "All commands work from your own WhatsApp too! Send *.menu*."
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

    const isFromLinkedAccount = Boolean(msg.key?.fromMe);
    const senderDigits = cleanPhone(msg.key?.participant || msg.key?.remoteJid || "");
    const isOwnerOrLinked = isFromLinkedAccount || (OWNER_PHONE && senderDigits === OWNER_PHONE);

    const from = msg.key.remoteJid;
    const text = getTextFromMessage(msg);
    if (!from || !text) return;

    if (!isFromLinkedAccount && !text.startsWith(".")) {
      if (text.toLowerCase() === "hi" || text.toLowerCase() === "hello") {
        await sendTracked(sock, from, {
          text:
            "┏━━━━━━━━━━━━━━━━━━━━━━┓\n" +
            "┃  🌸 *DC MINI BOT 0.0* 🌸  ┃\n" +
            "┗━━━━━━━━━━━━━━━━━━━━━━┛\n" +
            "👋 Welcome! Type *.menu* for commands.\n" +
            `👥 *Group:* ${GROUP_LINK}`
        });
      }
      return;
    }

    if (!text.startsWith(".")) return;

    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() || "").toLowerCase();
    const argText = parts.join(" ").trim();

    if (cmd === "menu" || cmd === "help") {
      const caption = buildMenuCardText();
      if (fs.existsSync(MENU_IMAGE)) {
        await sendTracked(sock, from, {
          image: fs.readFileSync(MENU_IMAGE),
          caption
        });
      } else {
        await sendTracked(sock, from, { text: caption });
      }
    } else if (cmd === "pair" || cmd === "activate") {
      const targetPhone = cleanPhone(argText || (isOwnerOrLinked ? phone : ""));
      if (!targetPhone || targetPhone.length < 8) {
        await sendTracked(sock, from, {
          text: "📲 Usage: *.pair 947xxxxxxxx*\nEnter full WhatsApp number with country code."
        });
        return;
      }
      await sendTracked(sock, from, {
        text: `⏳ Generating pairing code for *${targetPhone}*...`
      });
      const rec = await startBotSession(targetPhone, true);
      await sendTracked(sock, from, {
        text:
          "┏━━━━━━━━━━━━━━━━━━━━━━┓\n" +
          "┃   🔐 *PAIRING CODE*    ┃\n" +
          "┗━━━━━━━━━━━━━━━━━━━━━━┛\n" +
          `📱 *Number:* ${rec.phone}\n` +
          `🔢 *Code:* *${rec.pairingCode || "Pending"}*\n\n` +
          "Open WhatsApp → *Linked Devices* → *Link with phone number*."
      });
    } else if (cmd === "alive") {
      await sendTracked(sock, from, {
        text:
          "┏━━━━━━━━━━━━━━━━━━━━━━┓\n" +
          "┃   ⚡ *BOT IS ALIVE*     ┃\n" +
          "┗━━━━━━━━━━━━━━━━━━━━━━┛\n" +
          "🤖 *Bot:* DC MINI BOT 0.0\n" +
          "👑 *Owner:* DC DILA\n" +
          "🛠 *Dev:* +94 76 552 9447\n" +
          `👥 *Group:* ${GROUP_LINK}`
      });
    } else if (cmd === "ping") {
      const start = Date.now();
      await sendTracked(sock, from, {
        text: `🏓 *Pong!* DC MINI BOT 0.0 latency: *${Date.now() - start}ms*`
      });
    } else if (cmd === "owner") {
      await sendTracked(sock, from, {
        text:
          "👑 *Owner:* DC DILA\n" +
          "🛠 *Developer:* +94 76 552 9447\n" +
          "🤖 *Bot:* DC MINI BOT 0.0\n" +
          `👥 *Group:* ${GROUP_LINK}`
      });
    } else if (cmd === "group") {
      await sendTracked(sock, from, {
        text: `👥 *DC MINI BOT 0.0 Community Group:*\n${GROUP_LINK}`
      });
    } else if (cmd === "score") {
      const scoreOut = await fetchCricketScoreText(argText);
      await sendTracked(sock, from, { text: scoreOut });
    } else if (cmd === "ship") {
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
      const mentioned = ctx?.mentionedJid || [];
      const senderJid = msg.key?.participant || sock.user?.id || from;
      const jid1 = mentioned[0] || senderJid;
      const jid2 = mentioned[1] || ctx?.participant || (mentioned[0] ? senderJid : null);

      if (!jid2 || jid1 === jid2) {
        await sendTracked(sock, from, {
          text: "🌸 Tag two members to ship!\nExample: *.ship @user1 @user2*"
        });
        return;
      }

      const pct = computeShipPercent(jid1, jid2);
      const u1 = `@${jid1.split("@")[0]}`;
      const u2 = `@${jid2.split("@")[0]}`;
      await sendTracked(sock, from, {
        text:
          "┏━━━━━━━━━━━━━━━━━━━━━━┓\n" +
          "┃    🌸 *SHIP METER*     ┃\n" +
          "┗━━━━━━━━━━━━━━━━━━━━━━┛\n" +
          `💞 ${u1}  ✖️  ${u2}\n` +
          `📊 *Match:* *${pct}%*\n` +
          `${buildLoveBar(pct)}\n` +
          `✨ *DC MINI BOT 0.0*`,
        mentions: [jid1, jid2]
      });
    } else if (cmd === "pp") {
      try {
        const targetJid = resolveTargetJid(msg, argText, from);
        let ppUrl = null;
        try {
          ppUrl = await sock.profilePictureUrl(targetJid, "image");
        } catch (_) {}

        if (!ppUrl) {
          await sendTracked(sock, from, {
            text: `🖼️ Profile photo not available or private for *${targetJid.split("@")[0]}*.`
          });
          return;
        }
        await sendTracked(sock, from, {
          image: { url: ppUrl },
          caption: `🖼️ *Profile Photo (.pp)* — @${targetJid.split("@")[0]}`,
          mentions: targetJid.endsWith("@s.whatsapp.net") ? [targetJid] : []
        });
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ Error fetching DP: ${e.message}` });
      }
    } else if (cmd === "vv") {
      try {
        const media = await extractQuotedViewOnce(msg);
        if (!media) {
          await sendTracked(sock, from, {
            text: "⚠️ Reply to a *View-Once* photo, video, or audio with *.vv*"
          });
          return;
        }
        if (media.type === "image") {
          await sendTracked(sock, from, { image: media.buffer, caption: `🔓 *Unlocked (.vv)*\n${media.caption}` });
        } else if (media.type === "video") {
          await sendTracked(sock, from, { video: media.buffer, caption: `🔓 *Unlocked (.vv)*\n${media.caption}` });
        } else if (media.type === "audio") {
          await sendTracked(sock, from, { audio: media.buffer, mimetype: media.mimetype, ptt: media.ptt });
        }
      } catch (e) {
        await sendTracked(sock, from, { text: `❌ Unlock failed: ${e.message}` });
      }
    } else if (cmd === "film") {
      if (!argText) {
        await sendTracked(sock, from, { text: "🎬 Usage: *.film <movie title>*" });
        return;
      }
      const info = await fetchFilmInfo(argText);
      const caption =
        `🎬 *${info.title}* (${info.year})\n` +
        `🎭 *Genre:* ${info.genre} | ⏱ *Runtime:* ${info.runtime}\n` +
        `⭐ *Rating:* ${info.imdbRating} | 🔞 *Rated:* ${info.rated}\n\n` +
        `📝 *Plot:* ${info.plot}`;
      if (info.poster) {
        await sendTracked(sock, from, { image: { url: info.poster }, caption });
      } else {
        await sendTracked(sock, from, { text: caption });
      }
    } else if (cmd === "ytmp4" || cmd === "song") {
      if (!argText) {
        await sendTracked(sock, from, { text: `📥 Usage: *.${cmd} <title or link>*` });
        return;
      }
      const apiRes = await callDownloadApi(cmd, argText);
      if (apiRes?.previewUrl && cmd === "song") {
        await sendTracked(sock, from, {
          audio: { url: apiRes.previewUrl },
          mimetype: "audio/mpeg"
        });
        await sendTracked(sock, from, {
          text: `🎵 *${apiRes.title || argText}* — ${apiRes.artist || "DC MINI BOT 0.0"}`
        });
      } else if (apiRes?.url || apiRes?.downloadUrl) {
        const mediaUrl = apiRes.url || apiRes.downloadUrl;
        if (cmd === "ytmp4") {
          await sendTracked(sock, from, { video: { url: mediaUrl }, caption: `🎥 *${apiRes.title || argText}*` });
        } else {
          await sendTracked(sock, from, { audio: { url: mediaUrl }, mimetype: "audio/mpeg" });
        }
      } else {
        await sendTracked(sock, from, {
          text:
            `📥 *${cmd.toUpperCase()} Download API*\n` +
            `🔎 *Query:* ${argText}\n` +
            `ℹ️ Set \`DOWNLOAD_API_URL\` in Railway env vars for direct media links.`
        });
      }
    } else if (cmd === "tagall") {
      if (!from.endsWith("@g.us")) {
        await sendTracked(sock, from, { text: "⚠️ *.tagall* works only inside groups." });
        return;
      }
      const meta = await sock.groupMetadata(from);
      const mentions = (meta?.participants || []).map((p) => p.id);
      const body =
        `📣 *TAG ALL — DC MINI BOT 0.0*\n` +
        (argText ? `💬 ${argText}\n\n` : "\n") +
        mentions.map((jid) => `• @${jid.split("@")[0]}`).join("\n");
      await sendTracked(sock, from, { text: body, mentions });
    } else if (cmd === "kick") {
      if (!from.endsWith("@g.us")) {
        await sendTracked(sock, from, { text: "⚠️ *.kick* works only inside groups." });
        return;
      }
      const ctx = msg?.message?.extendedTextMessage?.contextInfo;
      const target = ctx?.mentionedJid?.[0] || ctx?.participant;
      if (!target) {
        await sendTracked(sock, from, { text: "⚠️ Reply or tag a member to kick." });
        return;
      }
      await sock.groupParticipantsUpdate(from, [target], "remove");
      await sendTracked(sock, from, { text: `👢 Removed @${target.split("@")[0]}`, mentions: [target] });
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
  res.json({
    ok: true,
    bot: "DC MINI BOT 0.0",
    owner: "DC DILA",
    developer: "94765529447",
    groupLink: GROUP_LINK,
    apkAvailable: fs.existsSync(APK_FILE),
    status: "online"
  });
});

app.get("/health", (_req, res) => res.status(200).send("OK"));

app.get("/api/menu", (_req, res) => {
  res.json({
    ok: true,
    bot: "DC MINI BOT 0.0",
    owner: "DC DILA",
    developer: "+94 76 552 9447",
    groupLink: GROUP_LINK,
    apkAvailable: fs.existsSync(APK_FILE),
    categories: COMMAND_CATEGORIES
  });
});

app.post("/api/pair", async (req, res) => {
  try {
    const phone = cleanPhone(req.body?.phone || req.body?.number);
    if (!phone || phone.length < 8) {
      return res.status(400).json({ ok: false, error: "Valid phone number required" });
    }
    const rec = await startBotSession(phone, true);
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

app.listen(PORT, "0.0.0.0", () => {
  console.log(`DC MINI BOT 0.0 backend listening on port ${PORT}`);
});
