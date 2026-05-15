/**
 * WA Gateway — Baileys Backend
 * Simple WhatsApp HTTP API using @whiskeysockets/baileys
 *
 * Endpoints:
 *   GET  /health
 *   POST /api/sessions                  { sessionId }   -> start a session, returns QR
 *   GET  /api/sessions/:id              -> { status, qr, phoneNumber }
 *   DELETE /api/sessions/:id            -> logout & remove
 *   POST /api/send-message              { sessionId, to, type, text, mediaUrl, caption }
 *
 * Auth: Bearer token in Authorization header. Set BACKEND_API_TOKEN env var.
 */

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const pino = require("pino");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require("@whiskeysockets/baileys");

const PORT = process.env.PORT || 3000;
const API_TOKEN = process.env.BACKEND_API_TOKEN || "change-me-please";
const AUTH_DIR = process.env.AUTH_DIR || "./auth_sessions";

if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

const app = express();
app.use(cors());
app.use(express.json({ limit: "10mb" }));

const logger = pino({ level: "warn" });

// In-memory session store: { [id]: { sock, status, qr, phoneNumber } }
const sessions = {};

// --- Auth middleware ---
function requireAuth(req, res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token || token !== API_TOKEN) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

// --- Start (or resume) a Baileys session ---
async function startSession(sessionId) {
  if (sessions[sessionId]?.sock) return sessions[sessionId];

  const sessionDir = path.join(AUTH_DIR, sessionId);
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger,
    browser: ["WA Gateway", "Chrome", "1.0.0"],
  });

  sessions[sessionId] = {
    sock,
    status: "connecting",
    qr: null,
    phoneNumber: null,
  };

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    const s = sessions[sessionId];
    if (!s) return;

    if (qr) {
      try {
        s.qr = await QRCode.toDataURL(qr);
        s.status = "qr";
      } catch (e) {
        console.error("QR encode failed", e);
      }
    }

    if (connection === "open") {
      s.status = "connected";
      s.qr = null;
      s.phoneNumber = sock.user?.id?.split(":")[0] || null;
      console.log(`[${sessionId}] connected as ${s.phoneNumber}`);
    }

    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      s.status = loggedOut ? "logged_out" : "disconnected";
      s.qr = null;
      console.log(`[${sessionId}] closed (loggedOut=${loggedOut})`);
      if (!loggedOut) {
        // auto-reconnect
        setTimeout(() => startSession(sessionId).catch(console.error), 2000);
      } else {
        delete sessions[sessionId];
        try {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        } catch {}
      }
    }
  });

  sock.ev.on("messages.upsert", (m) => {
    // Hook for incoming messages — forward to webhook here if you want.
    // Keep it lightweight to avoid blocking the socket.
  });

  return sessions[sessionId];
}

// --- Routes ---
app.get("/health", (_req, res) => {
  res.json({ ok: true, sessions: Object.keys(sessions).length });
});

app.post("/api/sessions", requireAuth, async (req, res) => {
  try {
    const { sessionId } = req.body || {};
    if (!sessionId) return res.status(400).json({ error: "sessionId required" });
    const s = await startSession(sessionId);
    res.json({ sessionId, status: s.status, qr: s.qr });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/sessions/:id", requireAuth, (req, res) => {
  const s = sessions[req.params.id];
  if (!s) return res.json({ status: "disconnected", qr: null });
  res.json({
    status: s.status,
    qr: s.qr,
    phoneNumber: s.phoneNumber,
  });
});

app.delete("/api/sessions/:id", requireAuth, async (req, res) => {
  const id = req.params.id;
  const s = sessions[id];
  if (s?.sock) {
    try { await s.sock.logout(); } catch {}
  }
  delete sessions[id];
  try {
    fs.rmSync(path.join(AUTH_DIR, id), { recursive: true, force: true });
  } catch {}
  res.json({ ok: true });
});

// Format phone -> WhatsApp JID
function toJid(num) {
  const clean = String(num).replace(/[^0-9]/g, "");
  return `${clean}@s.whatsapp.net`;
}

app.post("/api/send-message", requireAuth, async (req, res) => {
  try {
    const { sessionId, to, type = "text", text, mediaUrl, caption } = req.body || {};
    if (!sessionId || !to) {
      return res.status(400).json({ error: "sessionId and to are required" });
    }
    const s = sessions[sessionId];
    if (!s || s.status !== "connected") {
      return res.status(400).json({ error: "Session not connected" });
    }

    const jid = toJid(to);
    let result;

    if (type === "text") {
      result = await s.sock.sendMessage(jid, { text: text || "" });
    } else if (type === "image") {
      result = await s.sock.sendMessage(jid, {
        image: { url: mediaUrl },
        caption: caption || "",
      });
    } else if (type === "document") {
      result = await s.sock.sendMessage(jid, {
        document: { url: mediaUrl },
        fileName: caption || "file",
        mimetype: "application/pdf",
      });
    } else if (type === "video") {
      result = await s.sock.sendMessage(jid, {
        video: { url: mediaUrl },
        caption: caption || "",
      });
    } else {
      return res.status(400).json({ error: "Unsupported type" });
    }

    res.json({
      success: true,
      messageId: result?.key?.id || null,
      to,
      type,
    });
  } catch (e) {
    console.error("send-message error:", e);
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`✅ WA Gateway backend listening on :${PORT}`);
  console.log(`   API token: ${API_TOKEN === "change-me-please" ? "⚠️  default! set BACKEND_API_TOKEN" : "configured"}`);
});
