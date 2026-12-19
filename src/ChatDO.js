/**
 * ChatDO — Durable Object pour MessagerPrive
 * Un DO par conversation (id = conversation_id)
 * Gère : WebSocket connections, broadcast, présence, typing, read receipts, persistance Turso
 */

import { createClient } from "@libsql/client";

export class ChatDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map(); // ws -> { userId, pseudo, connectedAt }
    this.typingUsers = new Map(); // userId -> timeoutId
    this.conversationId = parseInt(state.id.toString(), 10);

    // Client Turso partagé (créé au premier besoin)
    this.db = null;
  }

  async _getDb() {
    if (!this.db) {
      this.db = createClient({
        url: this.env.TURSO_DATABASE_URL,
        authToken: this.env.TURSO_AUTH_TOKEN,
      });
    }
    return this.db;
  }

  // ---- WebSocket handling ----

  async fetch(request) {
    const url = new URL(request.url);
    // Upgrade WebSocket
    if (url.pathname === "/ws") {
      const upgradeHeader = request.headers.get("Upgrade");
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket", { status: 400 });
      }

      // Auth via query param ?token=xxx
      const token = url.searchParams.get("token");
      if (!token) return new Response("Missing token", { status: 401 });

      const user = await this._authUser(token);
      if (!user) return new Response("Invalid token", { status: 401 });

      // Check participation
      const isParticipant = await this._checkParticipant(user.id);
      if (!isParticipant) return new Response("Not a participant", { status: 403 });

      const [client, server] = Object.values(new WebSocketPair());
      await this._handleSession(server, user);
      return new Response(null, { status: 101, webSocket: client });
    }

    // REST endpoints pour le Worker principal
    if (url.pathname === "/broadcast") {
      return this._handleBroadcast(request);
    }
    if (url.pathname === "/history") {
      return this._handleHistory(request);
    }
    if (url.pathname === "/participants") {
      return this._handleParticipants(request);
    }

    return new Response("Not found", { status: 404 });
  }

  async _authUser(token) {
    const db = await this._getDb();
    const { rows } = await db.execute({
      sql: "SELECT id, pseudo FROM users WHERE id = ?",
      args: [parseInt(token, 10)],
    });
    return rows[0] || null;
  }

  async _checkParticipant(userId) {
    const db = await this._getDb();
    const { rows } = await db.execute({
      sql: "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL",
      args: [this.conversationId, userId],
    });
    return rows.length > 0;
  }

  async _handleSession(ws, user) {
    ws.accept();
    this.sessions.set(ws, { userId: user.id, pseudo: user.pseudo, connectedAt: Date.now() });

    // Persist presence
    await this._setPresence(user.id, true);

    // Notify others: user joined
    this._broadcast({ type: "presence", userId: user.id, pseudo: user.pseudo, online: true }, ws);

    // Send current participants to new user
    const participants = await this._getParticipants();
    ws.send(JSON.stringify({ type: "participants", list: participants }));

    // Send recent history (last 100)
    const history = await this._getRecentMessages(100);
    ws.send(JSON.stringify({ type: "history", messages: history }));

    ws.addEventListener("message", async (event) => {
      try {
        const msg = JSON.parse(event.data);
        await this._handleMessage(ws, user, msg);
      } catch (e) {
        ws.send(JSON.stringify({ type: "error", message: "Invalid message format" }));
      }
    });

    ws.addEventListener("close", async () => {
      this.sessions.delete(ws);
      // Clear typing
      if (this.typingUsers.has(user.id)) {
        clearTimeout(this.typingUsers.get(user.id));
        this.typingUsers.delete(user.id);
        this._broadcast({ type: "typing", userId: user.id, pseudo: user.pseudo, typing: false });
      }
      await this._setPresence(user.id, false);
      this._broadcast({ type: "presence", userId: user.id, pseudo: user.pseudo, online: false });
    });

    ws.addEventListener("error", () => {
      // handled by close
    });
  }

  async _handleMessage(ws, user, msg) {
    switch (msg.type) {
      case "message": {
        // msg = { type: "message", content_encrypted, type: "text"|"system", tempId }
        if (!msg.content_encrypted) return;
        await this._persistAndBroadcast(user, msg);
        break;
      }
      case "typing": {
        // msg = { type: "typing", typing: true|false }
        this._handleTyping(user, msg.typing);
        break;
      }
      case "read": {
        // msg = { type: "read", messageId }
        await this._handleRead(user, msg.messageId);
        break;
      }
      case "ping": {
        ws.send(JSON.stringify({ type: "pong", timestamp: Date.now() }));
        break;
      }
    }
  }

  async _persistAndBroadcast(sender, msg) {
    const db = await this._getDb();
    const now = new Date().toISOString();

    // Persist message in Turso
    const { lastInsertRowid: mid } = await db.execute({
      sql: `INSERT INTO messages (conversation_id, sender_id, content_encrypted, type, created_at)
            VALUES (?, ?, ?, ?, ?)`,
      args: [this.conversationId, sender.id, msg.content_encrypted, msg.type || "text", now],
    });

    // Update conversation updated_at
    await db.execute({
      sql: "UPDATE conversations SET updated_at = ? WHERE id = ?",
      args: [now, this.conversationId],
    });

    // Broadcast to all (including sender for confirmation)
    const broadcastMsg = {
      type: "message",
      id: mid,
      tempId: msg.tempId, // for client-side deduplication
      conversationId: this.conversationId,
      senderId: sender.id,
      senderPseudo: sender.pseudo,
      content_encrypted: msg.content_encrypted,
      msgType: msg.type || "text",
      createdAt: now,
    };
    this._broadcast(broadcastMsg);

    // Send push notifications to offline participants
    await this._sendPushNotifications(sender.id, broadcastMsg);
  }

  _handleTyping(user, typing) {
    if (typing) {
      // Clear existing timeout
      if (this.typingUsers.has(user.id)) clearTimeout(this.typingUsers.get(user.id));
      // Broadcast typing start
      this._broadcast({ type: "typing", userId: user.id, pseudo: user.pseudo, typing: true }, null);
      // Auto-stop after 3s
      const timeout = setTimeout(() => {
        this.typingUsers.delete(user.id);
        this._broadcast({ type: "typing", userId: user.id, pseudo: user.pseudo, typing: false });
      }, 3000);
      this.typingUsers.set(user.id, timeout);
    } else {
      if (this.typingUsers.has(user.id)) {
        clearTimeout(this.typingUsers.get(user.id));
        this.typingUsers.delete(user.id);
        this._broadcast({ type: "typing", userId: user.id, pseudo: user.pseudo, typing: false });
      }
    }
  }

  async _handleRead(user, messageId) {
    const db = await this._getDb();
    await db.execute({
      sql: `UPDATE conversation_participants SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?`,
      args: [messageId, this.conversationId, user.id],
    });
    // Broadcast read receipt
    this._broadcast({ type: "read", userId: user.id, messageId });
  }

  async _setPresence(userId, online) {
    // Could persist to DB if needed, for now in-memory
    // Optional: store in Turso for cross-DO persistence
  }

  async _getParticipants() {
    const db = await this._getDb();
    const { rows } = await db.execute({
      sql: `SELECT u.id, u.pseudo, u.avatar_url, cp.last_read_message_id
            FROM conversation_participants cp
            JOIN users u ON u.id = cp.user_id
            WHERE cp.conversation_id = ? AND cp.left_at IS NULL`,
      args: [this.conversationId],
    });
    // Add online status from memory
    const onlineIds = new Set();
    for (const [, sess] of this.sessions) onlineIds.add(sess.userId);
    return rows.map(r => ({ ...r, online: onlineIds.has(r.id) }));
  }

  async _getRecentMessages(limit) {
    const db = await this._getDb();
    const { rows } = await db.execute({
      sql: `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.type, m.created_at
            FROM messages m
            JOIN users u ON u.id = m.sender_id
            WHERE m.conversation_id = ?
            ORDER BY m.created_at DESC
            LIMIT ?`,
      args: [this.conversationId, limit],
    });
    return rows.reverse(); // oldest first
  }

  _broadcast(msg, excludeWs = null) {
    const data = JSON.stringify(msg);
    for (const [ws, sess] of this.sessions) {
      if (ws !== excludeWs && ws.readyState === 1) { // OPEN
        try { ws.send(data); } catch (e) { /* ignore */ }
      }
    }
  }

  // ---- REST endpoints for Worker ----

  async _handleBroadcast(request) {
    // Used by Worker to send system messages (e.g., participant added/removed)
    const { message } = await request.json();
    this._broadcast(message);
    return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
  }

  async _handleHistory(request) {
    const url = new URL(request.url);
    const limit = parseInt(url.searchParams.get("limit") || "50", 10);
    const before = url.searchParams.get("before"); // messageId
    const db = await this._getDb();
    let sql = `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.type, m.created_at
               FROM messages m JOIN users u ON u.id = m.sender_id
               WHERE m.conversation_id = ?`;
    const args = [this.conversationId];
    if (before) {
      sql += ` AND m.id < ?`;
      args.push(parseInt(before, 10));
    }
    sql += ` ORDER BY m.created_at DESC LIMIT ?`;
    args.push(limit);
    const { rows } = await db.execute({ sql, args });
    return new Response(JSON.stringify({ messages: rows.reverse() }), { headers: { "Content-Type": "application/json" } });
  }

  async _handleParticipants(request) {
    const participants = await this._getParticipants();
    return new Response(JSON.stringify({ participants }), { headers: { "Content-Type": "application/json" } });
  }

  // ---- Push Notifications ----

  async _sendPushNotifications(senderId, message) {
    const db = await this._getDb();
    // Get offline participants with push subscriptions
    const onlineIds = new Set();
    for (const [, sess] of this.sessions) onlineIds.add(sess.userId);

    const { rows: participants } = await db.execute({
      sql: `SELECT cp.user_id, u.pseudo
            FROM conversation_participants cp
            JOIN users u ON u.id = cp.user_id
            WHERE cp.conversation_id = ? AND cp.left_at IS NULL`,
      args: [this.conversationId],
    });

    const offline = participants.filter(p => !onlineIds.has(p.user_id));
    if (!offline.length) return;

    const { rows: subs } = await db.execute({
      sql: `SELECT user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${offline.map(()=>"?").join(",")})`,
      args: offline.map(p => p.user_id),
    });

    // VAPID keys from env
    const vapidPublic = this.env.VAPID_PUBLIC_KEY;
    const vapidPrivate = this.env.VAPID_PRIVATE_KEY;
    if (!vapidPublic || !vapidPrivate) return;

    const payload = JSON.stringify({
      title: `Message de ${message.senderPseudo}`,
      body: "Nouveau message chiffré", // Ne pas déchiffrer côté serveur
      icon: "/favicon-96x96.png",
      data: { conversationId: this.conversationId, messageId: message.id },
    });

    for (const sub of subs) {
      try {
        await this._webPush(sub.endpoint, sub.p256dh, sub.auth, payload, vapidPublic, vapidPrivate);
      } catch (e) {
        // If 410/404, delete subscription
        if (e.status === 410 || e.status === 404) {
          await db.execute({ sql: "DELETE FROM push_subscriptions WHERE endpoint = ?", args: [sub.endpoint] });
        }
      }
    }
  }

  async _webPush(endpoint, p256dh, auth, payload, vapidPublic, vapidPrivate) {
    // Simplified Web Push (RFC 8030) - en production utiliser web-push lib
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw", encoder.encode(vapidPrivate), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]
    );
    // ... implementation complète nécessaire (VAPID JWT, encryption)
    // Pour l'instant, placeholder - à compléter avec web-push library
    console.log("Push would be sent to", endpoint);
  }
}
