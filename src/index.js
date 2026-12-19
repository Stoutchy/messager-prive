/**
 * MessagerPrive — Cloudflare Worker (GRATUIT : SSE + Mémoire + Turso)
 * - HTTP API /api/* : auth, conversations, groupes, clés E2E, push subscriptions
 * - SSE /api/conversations/:id/stream : temps réel VRAI via ReadableStream (mémoire Worker)
 * - Push Notifications VAPID via web-push
 * - Pas de Durable Objects, pas de KV pour le temps réel
 */

import { createClient } from "@libsql/client";
import webpush from "web-push";

// ============================================================
// STOCKAGE MÉMOIRE POUR SSE BROADCAST (in-memory, reset au restart)
// ============================================================

// Map<convoId, Set<ReadableStreamDefaultController>>
const sseConnections = new Map();

// Helpers SSE
function addSSEConnection(convoId, controller) {
  if (!sseConnections.has(convoId)) sseConnections.set(convoId, new Set());
  sseConnections.get(convoId).add(controller);
}

function removeSSEConnection(convoId, controller) {
  const set = sseConnections.get(convoId);
  if (set) { set.delete(controller); if (set.size === 0) sseConnections.delete(convoId); }
}

function broadcastSSE(convoId, data) {
  const set = sseConnections.get(convoId);
  if (!set) return;
  const message = `data: ${JSON.stringify(data)}\n\n`;
  for (const controller of set) {
    try { controller.enqueue(new TextEncoder().encode(message)); } catch { /* ignore */ }
  }
}

// ============================================================
// MANIFEST & ASSETS
// ============================================================

const MANIFEST_JSON = {
  name: "MessagerPrive",
  short_name: "MessagerPrive",
  description: "Messagerie privée chiffrée de bout en bout",
  start_url: "/",
  display: "standalone",
  background_color: "#0d0e1c",
  theme_color: "#0d0e1c",
  icons: [
    { src: "/favicon-96x96.png", sizes: "96x96", type: "image/png", purpose: "any maskable" },
    { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }
  ],
  categories: ["communication", "social"],
  shortcuts: [
    { name: "Nouvelle conversation", short_name: "Nouveau", url: "/?new=1", icons: [{ src: "/favicon-96x96.png", sizes: "96x96" }] }
  ]
};

// ============================================================
// WORKER ENTRY POINT
// ============================================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ---------- Static Assets ----------
    if (env.ASSETS) {
      const assetResp = await env.ASSETS.fetch(request);
      if (assetResp.status !== 404) return assetResp;
    }
    if (path === "/" || path === "/index.html") {
      const html = await readAsset(env, "src/index.html");
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": "default-src 'self'; script-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' wss:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
          "Referrer-Policy": "strict-origin-when-cross-origin",
          "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
        },
      });
    }
    if (path === "/src/client.js") {
      const js = await readAsset(env, "src/client.js");
      return new Response(js, { headers: { "Content-Type": "application/javascript; charset=utf-8" } });
    }
    if (path === "/sw.js") {
      const sw = await readAsset(env, "src/sw.js");
      return new Response(sw, { headers: { "Content-Type": "application/javascript; charset=utf-8", "Service-Worker-Allowed": "/" } });
    }
    if (path === "/manifest.json") {
      return new Response(JSON.stringify(MANIFEST_JSON), { headers: { "Content-Type": "application/manifest+json" } });
    }

    // ---------- SSE Endpoint (Temps réel) ----------
    if (path.startsWith("/api/conversations/") && path.endsWith("/stream")) {
      return handleSSE(request, env, path);
    }

    // ---------- API Routes ----------
    if (path.startsWith("/api/")) return handleApi(request, env, ctx);

    // 404
    return new Response("Not found", { status: 404 });
  },

  // Cron pour nettoyage périodique (optionnel)
  async scheduled(controller, env, ctx) {
    // Peut nettoyer push subscriptions expirées, etc.
  },
};

// ============================================================
// SSE HANDLING (Server-Sent Events)
// ============================================================

async function handleSSE(request, env, path) {
  const match = path.match(/^\/api\/conversations\/(\d+)\/stream$/);
  if (!match) return new Response("Invalid conversation ID", { status: 400 });
  const convoId = parseInt(match[1], 10);

  // Auth via query param ?token=xxx
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) return new Response("Missing token", { status: 401 });

  const user = await authUser(env, token);
  if (!user) return new Response("Invalid token", { status: 401 });

  // Check participation
  const isParticipant = await checkParticipant(env, convoId, user.id);
  if (!isParticipant) return new Response("Not a participant", { status: 403 });

  // Create ReadableStream for SSE
  let controllerRef = null;
  const stream = new ReadableStream({
    async start(controller) {
      controllerRef = controller;
      addSSEConnection(convoId, controller);
      // Send initial event
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "connected", convoId })}\n\n`));
      // Send current participants
      const participants = await getParticipants(env, convoId);
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "participants", list: participants })}\n\n`));
      // Send recent history (last 100)
      const history = await getRecentMessages(env, convoId, 100);
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "history", messages: history })}\n\n`));
      // Notify others: user joined
      broadcastSSE(convoId, { type: "presence", userId: user.id, pseudo: user.pseudo, online: true });
    },
    cancel() {
      if (controllerRef) {
        broadcastSSE(convoId, { type: "presence", userId: controllerRef._user?.id, pseudo: controllerRef._user?.pseudo, online: false });
        removeSSEConnection(convoId, controllerRef);
      }
    },
  });

  controllerRef._user = user;
  controllerRef._convoId = convoId;

  // Heartbeat: send comment every 30s to keep connection alive
  const heartbeat = setInterval(() => {
    try { controllerRef.enqueue(new TextEncoder().encode(": heartbeat\n\n")); } catch { clearInterval(heartbeat); }
  }, 30000);

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

// ============================================================
// API HANDLERS
// ============================================================

async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  try {
    const db = getDb(env);
    const getToken = () => (request.headers.get("Authorization") || "").replace("Bearer ", "");
    const now = () => new Date().toISOString();

    // Rate limiting (mémoire, gratuit)
    const rateLimits = new Map();
    function checkRateLimit(key, max, windowMs) {
      const nowMs = Date.now();
      const bucket = rateLimits.get(key) || { count: 0, resetAt: nowMs + windowMs };
      if (nowMs > bucket.resetAt) { bucket.count = 0; bucket.resetAt = nowMs + windowMs; }
      bucket.count++;
      rateLimits.set(key, bucket);
      return bucket.count <= max;
    }
    const ip = request.headers.get("cf-connecting-ip") || "unknown";

    // ---------- Auth helpers ----------
    const hash = async (pwd, salt) => {
      const material = new TextEncoder().encode(pwd + (salt || ""));
      const key = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveKey"]);
      const derived = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt ? new TextEncoder().encode(salt) : crypto.getRandomValues(new Uint8Array(16)), iterations: 100000 }, key, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
      const raw = await crypto.subtle.exportKey("raw", derived);
      return { hash: b64(new Uint8Array(raw)), salt: b64(salt ? salt : new Uint8Array(16)) };
    };
    const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

    const authUserLocal = async (token) => {
      if (!token) return null;
      // Token opaque : chercher par hash
      const tokenHash = await sha256hex(token);
      const { rows } = await db.execute({ sql: "SELECT u.id, u.pseudo, u.email, u.identity_pubkey FROM users u JOIN auth_tokens t ON t.user_id = u.id WHERE t.token_hash = ? AND t.expires_at > ?", args: [tokenHash, now()] });
      return rows[0] || null;
    };

    // ---------- Auth ----------
    if (path === "/api/register" && request.method === "POST") {
      if (!checkRateLimit(`register:${ip}`, 3, 60000)) return json({ error: "Trop de tentatives. Réessayez plus tard." }, 429);
      const { pseudo, email, password } = await request.json();
      if (!pseudo || !email || !password) return json({ error: "pseudo, email et password requis" }, 400);
      if (password.length < 6) return json({ error: "Mot de passe trop court (min 6 caractères)" }, 400);
      const exist = await db.execute({ sql: "SELECT 1 FROM users WHERE email = ? OR pseudo = ?", args: [email, pseudo] });
      if (exist.rows.length) return json({ error: "Pseudo ou email déjà utilisé" }, 409);
      const { hash: pwdHash, salt } = await hash(password);
      const { lastInsertRowid } = await db.execute({ sql: "INSERT INTO users (pseudo, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", args: [pseudo, email, salt + ":" + pwdHash, now(), now()] });
      return json({ success: true, userId: lastInsertRowid }, 201);
    }

    if (path === "/api/login" && request.method === "POST") {
      if (!checkRateLimit(`login:${ip}`, 5, 60000)) return json({ error: "Trop de tentatives. Réessayez plus tard." }, 429);
      const { id, password } = await request.json();
      if (!id || !password) return json({ error: "Identifiants requis" }, 400);
      const { rows } = await db.execute({ sql: "SELECT id, pseudo, email, password_hash FROM users WHERE email = ? OR pseudo = ?", args: [id, id] });
      if (!rows.length) return json({ error: "Identifiants incorrects" }, 401);
      const u = rows[0];
      const [storedSalt, storedHash] = u.password_hash.split(":");
      const { hash: computedHash } = await hash(password, ub64(storedSalt));
      if (computedHash !== storedHash) return json({ error: "Identifiants incorrects" }, 401);

      // Token opaque avec expiration
      const token = crypto.randomUUID() + crypto.randomUUID();
      const tokenHash = await sha256hex(token);
      const exp = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await db.execute({ sql: "INSERT INTO auth_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)", args: [tokenHash, u.id, exp, now()] });
      secLog("login_success", { userId: u.id }, request);
      return json({ success: true, token, user: { id: u.id, pseudo: u.pseudo, email: u.email } });
    }

    const token = getToken();
    const me = await authUserLocal(token);
    if (!me) return json({ error: "Non authentifié" }, 401);
    const uid = me.id;

    // ---------- USER PROFILE ----------
    if (path === "/api/user/me" && request.method === "GET") {
      return json({ user: { id: me.id, pseudo: me.pseudo, email: me.email, identity_pubkey: me.identity_pubkey } });
    }
    if (path === "/api/user/me" && request.method === "PATCH") {
      const { pseudo, email, password, public_key } = await request.json();
      const updates = []; const args = [];
      if (pseudo) { updates.push("pseudo = ?"); args.push(pseudo); }
      if (email) { updates.push("email = ?"); args.push(email); }
      if (password) {
        const { hash: pwdHash, salt } = await hash(password);
        updates.push("password_hash = ?"); args.push(salt + ":" + pwdHash);
      }
      if (public_key) { updates.push("identity_pubkey = ?"); args.push(public_key); }
      if (!updates.length) return json({ error: "Rien à modifier" }, 400);
      updates.push("updated_at = ?"); args.push(now());
      args.push(uid);
      await db.execute({ sql: "UPDATE users SET " + updates.join(", ") + " WHERE id = ?", args });
      secLog("profile_update", { userId: uid }, request);
      const { rows } = await db.execute({ sql: "SELECT id, pseudo, email, identity_pubkey FROM users WHERE id = ?", args: [uid] });
      return json({ user: rows[0] });
    }
    if (path === "/api/user/me" && request.method === "DELETE") {
      await db.execute({ sql: "DELETE FROM users WHERE id = ?", args: [uid] });
      secLog("account_delete", { userId: uid }, request);
      return json({ success: true });
    }

    // ---------- KEYS (E2E) ----------
    if (path === "/api/keys/identity" && request.method === "POST") {
      if (!checkRateLimit(`key:${ip}`, 10, 60000)) return json({ error: "Trop de requêtes" }, 429);
      const { public_key } = await request.json();
      if (!public_key) return json({ error: "public_key requis" }, 400);
      await db.execute({ sql: "UPDATE users SET identity_pubkey = ? WHERE id = ?", args: [public_key, uid] });
      return json({ success: true });
    }
    if (path.match(/^\/api\/keys\/identity\/(\d+)$/) && request.method === "GET") {
      if (!checkRateLimit(`key:${ip}`, 10, 60000)) return json({ error: "Trop de requêtes" }, 429);
      const targetId = parseInt(path.match(/(\d+)$/)[1], 10);
      const { rows } = await db.execute({ sql: "SELECT identity_pubkey FROM users WHERE id = ?", args: [targetId] });
      if (!rows.length || !rows[0].identity_pubkey) return json({ error: "Ressource non trouvée" }, 404);
      return json({ public_key: rows[0].identity_pubkey });
    }

    // ---------- CONVERSATIONS ----------
    if (path === "/api/conversations" && request.method === "GET") {
      const { rows } = await db.execute({ sql: `SELECT c.id, c.name, c.avatar_url, c.is_group, c.updated_at, (SELECT content_encrypted FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_enc, (SELECT pseudo FROM users u JOIN messages m ON u.id = m.sender_id WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_sender FROM conversations c JOIN conversation_participants cp ON cp.conversation_id = c.id WHERE cp.user_id = ? AND cp.left_at IS NULL ORDER BY c.updated_at DESC`, args: [uid] });
      return json({ conversations: rows.map(r => ({ id: r.id, name: r.name, avatar_url: r.avatar_url, is_group: r.is_group, updated_at: r.updated_at, last_message: r.last_msg_enc ? "[chiffré]" : "", last_sender: r.last_sender })) });
    }

    if (path === "/api/conversations" && request.method === "POST") {
      const { name, participantIds = [] } = await request.json();
      const isGroup = participantIds.length > 1 ? 1 : 0;
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      const { lastInsertRowid: cid } = await db.execute({ sql: "INSERT INTO conversations (name, avatar_url, salt, is_group, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", args: [name || null, null, salt, isGroup, uid, now(), now()] });
      await db.execute({ sql: "INSERT INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", args: [cid, uid, uid, now()] });
      const all = [...new Set([uid, ...participantIds])];
      for (const pid of all) {
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)", args: [cid, pid, pid === uid ? "admin" : "member", now()] });
      }
      secLog("convo_create", { convoId: cid, isGroup }, request);
      return json({ success: true, conversationId: cid }, 201);
    }

    const convoMatch = path.match(/^\/api\/conversations\/(\d+)(.*)$/);
    if (convoMatch) {
      const cid = parseInt(convoMatch[1], 10);
      const rest = convoMatch[2];

      const { rows: part } = await db.execute({ sql: "SELECT role FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", args: [cid, uid] });
      if (!part.length) return json({ error: "Ressource non trouvée" }, 403);
      const myRole = part[0].role;
      const isAdmin = myRole === "admin";

      if (rest === "" && request.method === "GET") {
        const { rows } = await db.execute({ sql: "SELECT id, name, avatar_url, is_group, created_by, created_at, updated_at FROM conversations WHERE id = ?", args: [cid] });
        if (!rows.length) return json({ error: "Ressource non trouvée" }, 404);
        return json({ conversation: rows[0] });
      }

      if (rest === "" && request.method === "PATCH") {
        if (!isAdmin) return json({ error: "Ressource non trouvée" }, 403);
        const { name, avatar_url } = await request.json();
        const updates = []; const args = [];
        if (name !== undefined) { updates.push("name = ?"); args.push(name); }
        if (avatar_url !== undefined) { updates.push("avatar_url = ?"); args.push(avatar_url); }
        if (!updates.length) return json({ error: "Rien à modifier" }, 400);
        updates.push("updated_at = ?"); args.push(now()); args.push(cid);
        await db.execute({ sql: "UPDATE conversations SET " + updates.join(", ") + " WHERE id = ?", args });
        secLog("convo_update", { convoId: cid }, request);
        return json({ success: true });
      }

      if (rest === "" && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Ressource non trouvée" }, 403);
        await db.execute({ sql: "DELETE FROM conversations WHERE id = ?", args: [cid] });
        secLog("convo_delete", { convoId: cid }, request);
        return json({ success: true });
      }

      if (rest === "/leave" && request.method === "POST") {
        await db.execute({ sql: "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", args: [now(), cid, uid] });
        return json({ success: true });
      }

      if (rest === "/my-key" && request.method === "GET") {
        const { rows } = await db.execute({ sql: "SELECT conversation_key_encrypted FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", args: [cid, uid] });
        if (!rows.length || !rows[0].conversation_key_encrypted) return json({ error: "Ressource non trouvée" }, 404);
        return json(JSON.parse(rows[0].conversation_key_encrypted));
      }

      if (rest === "/participants" && request.method === "GET") {
        const { rows } = await db.execute({ sql: `SELECT u.id, u.pseudo, u.avatar_url, cp.role, cp.joined_at, cp.left_at FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, args: [cid] });
        return json({ participants: rows });
      }

      if (rest === "/participants" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Ressource non trouvée" }, 403);
        const { user_id } = await request.json();
        if (!user_id) return json({ error: "Données invalides" }, 400);
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", args: [cid, user_id, now()] });
        return json({ success: true }, 201);
      }

      if (rest.match(/^\/participants\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Ressource non trouvée" }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        if (targetId === uid) return json({ error: "Utilisez la sortie de groupe pour partir" }, 400);
        await db.execute({ sql: "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", args: [now(), cid, targetId] });
        return json({ success: true });
      }

      if (rest === "/admins" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Ressource non trouvée" }, 403);
        const { user_id } = await request.json();
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", args: [cid, user_id, uid, now()] });
        await db.execute({ sql: "UPDATE conversation_participants SET role = 'admin' WHERE conversation_id = ? AND user_id = ?", args: [cid, user_id] });
        secLog("admin_promote", { convoId: cid, targetId: user_id }, request);
        return json({ success: true });
      }

      if (rest.match(/^\/admins\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Ressource non trouvée" }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        await db.execute({ sql: "DELETE FROM conversation_admins WHERE conversation_id = ? AND user_id = ?", args: [cid, targetId] });
        await db.execute({ sql: "UPDATE conversation_participants SET role = 'member' WHERE conversation_id = ? AND user_id = ?", args: [cid, targetId] });
        secLog("admin_demote", { convoId: cid, targetId }, request);
        return json({ success: true });
      }

      // SSE upgrade
      if (rest === "/stream") {
        return handleSSE(request, env, path);
      }
    }

    // ---------- PUSH SUBSCRIPTIONS ----------
    if (path === "/api/push/subscribe" && request.method === "POST") {
      const { endpoint, keys } = await request.json();
      if (!endpoint || !keys?.p256dh || !keys?.auth) return json({ error: "Données invalides" }, 400);
      await db.execute({ sql: "INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)", args: [uid, endpoint, keys.p256dh, keys.auth] });
      return json({ success: true });
    }
    if (path === "/api/push/unsubscribe" && request.method === "POST") {
      const { endpoint } = await request.json();
      await db.execute({ sql: "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", args: [uid, endpoint] });
      return json({ success: true });
    }

    // ---------- MESSAGES ----------
    if (path.match(/^\/api\/conversations\/(\d+)\/messages$/) && request.method === "GET") {
      const cid = parseInt(path.match(/(\d+)/)[1], 10);
      const limit = parseInt(url.searchParams.get("limit") || "50", 10);
      const before = url.searchParams.get("before");
      let sql = `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.nonce, m.type, m.created_at FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = ?`;
      const args = [cid];
      if (before) { sql += ` AND m.id < ?`; args.push(parseInt(before, 10)); }
      sql += ` ORDER BY m.created_at DESC LIMIT ?`; args.push(limit);
      const { rows } = await db.execute({ sql, args });
      return json({ messages: rows.reverse() });
    }

    if (path.match(/^\/api\/conversations\/(\d+)\/messages$/) && request.method === "POST") {
      const cid = parseInt(path.match(/(\d+)/)[1], 10);
      const { rows: part } = await db.execute({ sql: "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", args: [cid, uid] });
      if (!part.length) return json({ error: "Ressource non trouvée" }, 403);

      const { content_encrypted, nonce, type = "text" } = await request.json();
      if (!content_encrypted || !nonce) return json({ error: "Données invalides" }, 400);

      const { lastInsertRowid: mid } = await db.execute({
        sql: "INSERT INTO messages (conversation_id, sender_id, content_encrypted, nonce, type, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [cid, uid, content_encrypted, nonce, type, now()],
      });

      await db.execute({ sql: "UPDATE conversations SET updated_at = ? WHERE id = ?", args: [now(), cid] });

      // Broadcast SSE
      const broadcastMsg = {
        type: "message",
        id: mid,
        conversationId: cid,
        senderId: uid,
        senderPseudo: me.pseudo,
        content_encrypted,
        nonce,
        msgType: type,
        createdAt: now(),
      };
      broadcastSSE(cid, broadcastMsg);

      // Push notifications to offline users
      await sendPushNotifications(env, cid, uid, broadcastMsg);

      return json({ success: true, messageId: mid }, 201);
    }

    return json({ error: "Ressource non trouvée" }, 404);
  } catch (e) {
    return json({ error: "Erreur serveur" }, 500);
  }
}

// ============================================================
// HELPERS
// ============================================================

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function b64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }
function ub64(str) { return new Uint8Array(atob(str).split('').map(c => c.charCodeAt(0))); }

async function sha256hex(input) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return b64(new Uint8Array(buf));
}

function getDb(env) {
  if (!globalThis._db) {
    globalThis._db = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });
  }
  return globalThis._db;
}

async function authUser(env, token) {
  const db = getDb(env);
  const tokenHash = await sha256hex(token);
  const { rows } = await db.execute({ sql: "SELECT u.id, u.pseudo, u.email, u.identity_pubkey FROM users u JOIN auth_tokens t ON t.user_id = u.id WHERE t.token_hash = ? AND t.expires_at > ?", args: [tokenHash, new Date().toISOString()] });
  return rows[0] || null;
}

async function checkParticipant(env, convoId, userId) {
  const db = getDb(env);
  const { rows } = await db.execute({ sql: "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", args: [convoId, userId] });
  return rows.length > 0;
}

async function getParticipants(env, convoId) {
  const db = getDb(env);
  const { rows } = await db.execute({ sql: `SELECT u.id, u.pseudo, u.avatar_url, cp.last_read_message_id FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, args: [convoId] });
  return rows;
}

async function getRecentMessages(env, convoId, limit) {
  const db = getDb(env);
  const { rows } = await db.execute({ sql: `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.nonce, m.type, m.created_at FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = ? ORDER BY m.created_at DESC LIMIT ?`, args: [convoId, limit] });
  return rows.reverse();
}

function secLog(event, details, request) {
  console.log(JSON.stringify({
    ts: Date.now(),
    event,
    ...details,
    ip: request?.headers?.get("cf-connecting-ip"),
    ua: request?.headers?.get("user-agent"),
    rid: crypto.randomUUID(),
  }));
}

// ============================================================
// PUSH NOTIFICATIONS
// ============================================================

async function sendPushNotifications(env, convoId, senderId, message) {
  const db = getDb(env);
  const onlineIds = new Set();
  const set = sseConnections.get(convoId);
  if (set) {
    for (const controller of set) {
      if (controller._user) onlineIds.add(controller._user.id);
    }
  }

  const { rows: participants } = await db.execute({ sql: `SELECT cp.user_id, u.pseudo FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, args: [convoId] });
  const offline = participants.filter(p => !onlineIds.has(p.user_id));
  if (!offline.length) return;

  const { rows: subs } = await db.execute({ sql: `SELECT user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${offline.map(() => "?").join(",")})`, args: offline.map(p => p.user_id) });

  const vapidPublic = env.VAPID_PUBLIC_KEY;
  const vapidPrivate = env.VAPID_PRIVATE_KEY;
  if (!vapidPublic || !vapidPrivate) return;

  webpush.setVapidDetails("mailto:admin@bulle-privee.fr", vapidPublic, vapidPrivate);

  const payload = JSON.stringify({ title: `Message de ${message.senderPseudo}`, body: "Nouveau message chiffré", icon: "/favicon-96x96.png", data: { conversationId: convoId, messageId: message.id } });

  for (const sub of subs) {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
    } catch (e) {
      if (e.statusCode === 410 || e.statusCode === 404) {
        await db.execute({ sql: "DELETE FROM push_subscriptions WHERE endpoint = ?", args: [sub.endpoint] });
      }
    }
  }
}

// ============================================================
// ASSET READER
// ============================================================

async function readAsset(env, relativePath) {
  if (relativePath === "src/index.html") return `<!DOCTYPE html><html><body>Loading...</body></html>`;
  if (relativePath === "src/client.js") return `console.log("Client JS not bundled");`;
  if (relativePath === "src/sw.js") return `console.log("SW not bundled");`;
  return "";
}

