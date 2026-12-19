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
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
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
      if (controllerRef) removeSSEConnection(convoId, controllerRef);
      // Notify others: user left (presence false)
      // Note: on n'a plus user ici, mais on peut le stocker dans controllerRef
    },
  });

  // Store user info on controller for cleanup
  controllerRef._user = user;
  controllerRef._convoId = convoId;

  // Heartbeat: send comment every 30s to keep connection alive
  const heartbeat = setInterval(() => {
    try { controllerRef.enqueue(new TextEncoder().encode(": heartbeat\n\n")); } catch { clearInterval(heartbeat); }
  }, 30000);

  // Cleanup on close
  const originalCancel = stream.cancel.bind(stream);
  stream.cancel = (reason) => {
    clearInterval(heartbeat);
    if (controllerRef) {
      broadcastSSE(convoId, { type: "presence", userId: controllerRef._user.id, pseudo: controllerRef._user.pseudo, online: false });
      removeSSEConnection(convoId, controllerRef);
    }
    return originalCancel(reason);
  };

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
    const hash = async (pwd) => { const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pwd)); return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join(""); };
    const now = () => new Date().toISOString();

    const authUserLocal = async (token) => {
      if (!token) return null;
      const { rows } = await db.execute({ sql: "SELECT id, pseudo, email, identity_pubkey FROM users WHERE id = ?", args: [parseInt(token, 10)] });
      return rows[0] || null;
    };

    // ============ AUTH ============
    if (path === "/api/register" && request.method === "POST") {
      const { pseudo, email, password } = await request.json();
      if (!pseudo || !email || !password) return json({ error: "pseudo, email, password requis" }, 400);
      const exist = await db.execute({ sql: "SELECT 1 FROM users WHERE email = ? OR pseudo = ?", args: [email, pseudo] });
      if (exist.rows.length) return json({ error: "Déjà utilisé" }, 409);
      const pwdHash = await hash(password);
      const { lastInsertRowid } = await db.execute({ sql: "INSERT INTO users (pseudo, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", args: [pseudo, email, pwdHash, now(), now()] });
      return json({ success: true, userId: lastInsertRowid }, 201);
    }

    if (path === "/api/login" && request.method === "POST") {
      const { id, password } = await request.json();
      if (!id || !password) return json({ error: "id et password requis" }, 400);
      const pwdHash = await hash(password);
      const { rows } = await db.execute({ sql: "SELECT id, pseudo, email FROM users WHERE (email = ? OR pseudo = ?) AND password_hash = ?", args: [id, id, pwdHash] });
      if (!rows.length) return json({ error: "Identifiants incorrects" }, 401);
      const u = rows[0];
      return json({ success: true, token: String(u.id), user: { id: u.id, pseudo: u.pseudo, email: u.email } });
    }

    const token = getToken();
    const me = await authUserLocal(token);
    if (!me) return json({ error: "Non authentifié" }, 401 );
    const uid = me.id;

    // ============ USER PROFILE ============
    if (path === "/api/user/me" && request.method === "GET") {
      return json({ user: { id: me.id, pseudo: me.pseudo, email: me.email, identity_pubkey: me.identity_pubkey } });
    }
    if (path === "/api/user/me" && request.method === "PATCH") {
      const { pseudo, email, password, public_key } = await request.json();
      const updates = []; const args = [];
      if (pseudo) { updates.push("pseudo = ?"); args.push(pseudo); }
      if (email) { updates.push("email = ?"); args.push(email); }
      if (password) { updates.push("password_hash = ?"); args.push(await hash(password)); }
      if (public_key) { updates.push("identity_pubkey = ?"); args.push(public_key); }
      if (!updates.length) return json({ error: "Rien à modifier" }, 400);
      updates.push("updated_at = ?"); args.push(now());
      args.push(uid);
      await db.execute({ sql: "UPDATE users SET " + updates.join(", ") + " WHERE id = ?", args });
      const { rows } = await db.execute({ sql: "SELECT id, pseudo, email, identity_pubkey FROM users WHERE id = ?", args: [uid] });
      return json({ user: rows[0] });
    }
    if (path === "/api/user/me" && request.method === "DELETE") {
      await db.execute({ sql: "DELETE FROM users WHERE id = ?", args: [uid] });
      return json({ success: true });
    }

    // ============ KEYS (E2E) ============
    if (path === "/api/keys/identity" && request.method === "POST") {
      const { public_key } = await request.json();
      if (!public_key) return json({ error: "public_key requis" }, 400);
      await db.execute({ sql: "UPDATE users SET identity_pubkey = ? WHERE id = ?", args: [public_key, uid] });
      return json({ success: true });
    }
    if (path.match(/^\/api\/keys\/identity\/(\d+)$/) && request.method === "GET") {
      const targetId = parseInt(path.match(/(\d+)$/)[1], 10);
      const { rows } = await db.execute({ sql: "SELECT identity_pubkey FROM users WHERE id = ?", args: [targetId] });
      if (!rows.length || !rows[0].identity_pubkey) return json({ error: "Clé non trouvée" }, 404);
      return json({ public_key: rows[0].identity_pubkey });
    }

    // ============ CONVERSATIONS ============
    if (path === "/api/conversations" && request.method === "GET") {
      const { rows } = await db.execute({ sql: `SELECT c.id, c.name, c.avatar_url, c.is_group, c.updated_at, (SELECT content_encrypted FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_enc, (SELECT pseudo FROM users u JOIN messages m ON u.id = m.sender_id WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_sender FROM conversations c JOIN conversation_participants cp ON cp.conversation_id = c.id WHERE cp.user_id = ? AND cp.left_at IS NULL ORDER BY c.updated_at DESC`, args: [uid] });
      return json({ conversations: rows.map(r => ({ id: r.id, name: r.name, avatar_url: r.avatar_url, is_group: r.is_group, updated_at: r.updated_at, last_message: r.last_msg_enc ? "[chiffré]" : "", last_sender: r.last_sender })) });
    }

    if (path === "/api/conversations" && request.method === "POST") {
      const { name, participantIds = [] } = await request.json();
      const isGroup = participantIds.length > 1 ? 1 : 0;
      const { lastInsertRowid: cid } = await db.execute({ sql: "INSERT INTO conversations (name, avatar_url, is_group, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", args: [name || null, null, isGroup, uid, now(), now()] });
      await db.execute({ sql: "INSERT INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", args: [cid, uid, uid, now()] });
      const all = [...new Set([uid, ...participantIds])];
      for (const pid of all) {
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)", args: [cid, pid, pid === uid ? "admin" : "member", now()] });
      }
      return json({ success: true, conversationId: cid }, 201);
    }

    const convoMatch = path.match(/^\/api\/conversations\/(\d+)(.*)$/);
    if (convoMatch) {
      const cid = parseInt(convoMatch[1], 10);
      const rest = convoMatch[2];

      const { rows: part } = await db.execute({ sql: "SELECT role FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", args: [cid, uid] });
      if (!part.length) return json({ error: "Accès refusé" }, 403);
      const myRole = part[0].role;
      const isAdmin = myRole === "admin";

      if (rest === "" && request.method === "GET") {
        const { rows } = await db.execute({ sql: "SELECT id, name, avatar_url, is_group, created_by, created_at, updated_at FROM conversations WHERE id = ?", args: [cid] });
        if (!rows.length) return json({ error: "Non trouvé" }, 404);
        return json({ conversation: rows[0] });
      }

      if (rest === "" && request.method === "PATCH") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const { name, avatar_url } = await request.json();
        const updates = []; const args = [];
        if (name !== undefined) { updates.push("name = ?"); args.push(name); }
        if (avatar_url !== undefined) { updates.push("avatar_url = ?"); args.push(avatar_url); }
        if (!updates.length) return json({ error: "Rien à modifier" }, 400);
        updates.push("updated_at = ?"); args.push(now()); args.push(cid);
        await db.execute({ sql: "UPDATE conversations SET " + updates.join(", ") + " WHERE id = ?", args });
        return json({ success: true });
      }

      if (rest === "" && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        await db.execute({ sql: "DELETE FROM conversations WHERE id = ?", args: [cid] });
        return json({ success: true });
      }

      if (rest === "/leave" && request.method === "POST") {
        await db.execute({ sql: "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", args: [now(), cid, uid] });
        return json({ success: true });
      }

      if (rest === "/my-key" && request.method === "GET") {
        const { rows } = await db.execute({ sql: "SELECT conversation_key_encrypted FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", args: [cid, uid] });
        if (!rows.length || !rows[0].conversation_key_encrypted) return json({ error: "Clé non disponible" }, 404 );
        return json(JSON.parse(rows[0].conversation_key_encrypted));
      }

      if (rest === "/participants" && request.method === "GET") {
        const { rows } = await db.execute({ sql: `SELECT u.id, u.pseudo, u.avatar_url, cp.role, cp.joined_at, cp.left_at FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, args: [cid] });
        return json({ participants: rows });
      }

      if (rest === "/participants" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const { user_id } = await request.json();
        if (!user_id) return json({ error: "user_id requis" }, 400);
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", args: [cid, user_id, now()] });
        return json({ success: true }, 201);
      }

      if (rest.match(/^\/participants\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        if (targetId === uid) return json({ error: "Utilise /leave pour partir" }, 400);
        await db.execute({ sql: "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", args: [now(), cid, targetId] });
        return json({ success: true });
      }

      if (rest === "/admins" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const { user_id } = await request.json();
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", args: [cid, user_id, uid, now()] });
        await db.execute({ sql: "UPDATE conversation_participants SET role = 'admin' WHERE conversation_id = ? AND user_id = ?", args: [cid, user_id] });
        return json({ success: true });
      }

      if (rest.match(/^\/admins\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        await db.execute({ sql: "DELETE FROM conversation_admins WHERE conversation_id = ? AND user_id = ?", args: [cid, targetId] });
        await db.execute({ sql: "UPDATE conversation_participants SET role = 'member' WHERE conversation_id = ? AND user_id = ?", args: [cid, targetId] });
        return json({ success: true });
      }
    }

    // ============ PUSH SUBSCRIPTIONS ============
    if (path === "/api/push/subscribe" && request.method === "POST") {
      const { endpoint, keys } = await request.json();
      if (!endpoint || !keys?.p256dh || !keys?.auth) return json({ error: "endpoint, keys.p256dh, keys.auth requis" }, 400);
      await db.execute({ sql: "INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)", args: [uid, endpoint, keys.p256dh, keys.auth] });
      return json({ success: true });
    }
    if (path === "/api/push/unsubscribe" && request.method === "POST") {
      const { endpoint } = await request.json();
      await db.execute({ sql: "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", args: [uid, endpoint] });
      return json({ success: true });
    }

    // ============ MESSAGES ============
    if (path.match(/^\/api\/conversations\/(\d+)\/messages$/) && request.method === "GET") {
      const cid = parseInt(path.match(/(\d+)/)[1], 10);
      const limit = parseInt(url.searchParams.get("limit") || "50", 10);
      const before = url.searchParams.get("before");
      let sql = `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.type, m.created_at FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = ?`;
      const args = [cid];
      if (before) { sql += ` AND m.id < ?`; args.push(parseInt(before, 10)); }
      sql += ` ORDER BY m.created_at DESC LIMIT ?`; args.push(limit);
      const { rows } = await db.execute({ sql, args });
      return json({ messages: rows.reverse() });
    }

    if (path.match(/^\/api\/conversations\/(\d+)\/messages$/) && request.method === "POST") {
      const cid = parseInt(path.match(/(\d+)/)[1], 10);
      // Check participation
      const { rows: part } = await db.execute({ sql: "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", args: [cid, uid] });
      if (!part.length) return json({ error: "Accès refusé" }, 403);

      const { content_encrypted, nonce, type = "text" } = await request.json();
      if (!content_encrypted) return json({ error: "content_encrypted requis" }, 400);

      const { lastInsertRowid: mid } = await db.execute({
        sql: "INSERT INTO messages (conversation_id, sender_id, content_encrypted, type, created_at) VALUES (?, ?, ?, ?, ?)",
        args: [cid, uid, content_encrypted, type, now()],
      });

      await db.execute({ sql: "UPDATE conversations SET updated_at = ? WHERE id = ?", args: [now(), cid] });

      // Broadcast SSE to all connected clients in this conversation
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

    return json({ error: "Route non trouvée" }, 404);
  } catch (e) {
    return json({ error: e.message || "Erreur serveur" }, 500 );
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

// ============================================================
// DB HELPERS
// ============================================================

function getDb(env) {
  if (!globalThis._db) {
    globalThis._db = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });
  }
  return globalThis._db;
}

async function authUser(env, token) {
  const db = getDb(env);
  const { rows } = await db.execute({ sql: "SELECT id, pseudo, email FROM users WHERE id = ?", args: [parseInt(token, 10)] });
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
  const { rows } = await db.execute({ sql: `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.type, m.created_at FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = ? ORDER BY m.created_at DESC LIMIT ?`, args: [convoId, limit] });
  return rows.reverse();
}

// ============================================================
// SSE BROADCAST (in-memory)
// ============================================================

function broadcastSSE(convoId, data) {
  const set = sseConnections.get(convoId);
  if (!set) return;
  const message = `data: ${JSON.stringify(data)}\n\n`;
  for (const controller of set) {
    try { controller.enqueue(new TextEncoder().encode(message)); } catch { /* ignore */ }
  }
}

// Map<convoId, Set<ReadableStreamDefaultController>>
const sseConnections = new Map();

function addSSEConnection(convoId, controller) {
  if (!sseConnections.has(convoId)) sseConnections.set(convoId, new Set());
  sseConnections.get(convoId).add(controller);
}

function removeSSEConnection(convoId, controller) {
  const set = sseConnections.get(convoId);
  if (set) { set.delete(controller); if (set.size === 0) sseConnections.delete(convoId); }
}

// ============================================================
// PUSH NOTIFICATIONS
// ============================================================

async function sendPushNotifications(env, convoId, senderId, message) {
  const db = getDb(env);
  // Get online users from SSE connections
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

  const { rows: subs } = await db.execute({ sql: `SELECT user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${offline.map(()=>"?").join(",")})`, args: offline.map(p => p.user_id) });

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
