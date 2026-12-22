/**
 * MessagerPrive — Cloudflare Worker (version simplifiée, 100% gratuite)
 * Utilise fetch direct vers Turso HTTP API (pas de @libsql/client)
 * E2E Crypto: X25519 + HKDF + AES-GCM
 * Temps réel: SSE (Server-Sent Events) en mémoire
 * Push: Web Push VAPID
 */

// ============================================================
// CONSTANTES & CONFIG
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
  shortcuts: [{ name: "Nouvelle conversation", short_name: "Nouveau", url: "/?new=1", icons: [{ src: "/favicon-96x96.png", sizes: "96x96" }] }]
};

// Stockage mémoire SSE (réinitialisé au redémarrage du Worker)
const sseConnections = new Map(); // Map<convoId, Set<ReadableStreamDefaultController>>

// ============================================================
// HELPERS UTILITAIRES
// ============================================================

function b64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }
function ub64(str) { return new Uint8Array(atob(str).split('').map(c => c.charCodeAt(0))); }
function b64url(buf) { return b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

async function sha256(input) {
  const buf = await crypto.subtle.digest("SHA-256", input);
  return new Uint8Array(buf);
}
async function sha256hex(input) {
  const buf = await sha256(typeof input === "string" ? new TextEncoder().encode(input) : input);
  return b64(buf);
}

async function pbkdf2(password, salt, iterations = 100000, keylen = 32) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const derived = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: typeof salt === "string" ? new TextEncoder().encode(salt) : salt, iterations },
    key, { name: "AES-GCM", length: keylen * 8 }, true, ["encrypt", "decrypt"]
  );
  return await crypto.subtle.exportKey("raw", derived);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

// ============================================================
// HELPERS DB TURSO (fetch direct vers HTTP API)
// ============================================================

function getDbUrl(env) {
  return env.TURSO_DATABASE_URL.replace(/^libsql:\/\//, "https://") + "/v2/pipeline";
}

async function dbExec(env, sql, args = []) {
  const base = getDbUrl(env);
  const tursoArgs = args.map(v => {
    if (v === null || v === undefined) return { type: "null" };
    if (typeof v === "number") return Number.isInteger(v) ? { type: "integer", value: String(v) } : { type: "float", value: v };
    return { type: "text", value: String(v) };
  });
  const r = await fetch(base, {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.TURSO_AUTH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [{ type: "execute", stmt: { sql, args: tursoArgs } }, { type: "close" }] })
  });
  const data = await r.json();
  if (!r.ok) throw new Error("Turso: " + JSON.stringify(data));
  return data.results?.[0]?.response?.result ?? { cols: [], rows: [] };
}

function rowsToObj(res) {
  const cols = (res.cols || []).map(c => c.name);
  return (res.rows || []).map(row => {
    const o = {};
    row.forEach((cell, i) => {
      let v = cell.value;
      if (cell.type === "integer" || cell.type === "float") v = Number(v);
      o[cols[i]] = v;
    });
    return o;
  });
}

// ============================================================
// HELPERS CRYPTO E2E
// ============================================================

async function generateIdentityKey() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "X25519" }, true, ["deriveKey", "deriveBits"]);
  const pub = b64(await crypto.subtle.exportKey("raw", publicKey));
  const priv = b64(await crypto.subtle.exportKey("raw", privateKey));
  return { publicKey: pub, privateKey: priv, pubKeyObj: publicKey, privKeyObj: privateKey };
}

async function deriveConversationKey(sharedSecret, salt, info) {
  const baseKey = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(info) }, baseKey, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

async function encryptMessage(key, plaintext, associatedData) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(associatedData || "") }, key, new TextEncoder().encode(plaintext));
  return { ciphertext: b64(new Uint8Array(enc)), nonce: b64(iv) };
}

async function decryptMessage(key, ciphertext, nonce, associatedData) {
  try {
    const dec = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ub64(nonce), additionalData: new TextEncoder().encode(associatedData || "") }, key, ub64(ciphertext));
    return new TextDecoder().decode(dec);
  } catch { return null; }
}

async function loadIdentityKey(env, uid) {
  const db = await dbExec(env, "SELECT identity_pubkey, password_hash FROM users WHERE id = ?", [uid]);
  if (!db.rows[0]) return null;
  const { identity_pubkey } = db.rows[0];
  // Clé privée stockée en localStorage côté client, pas côté serveur
  // Ici on ne retourne que la publique pour échange
  return { publicKey: identity_pubkey };
}

async function getUserPublicKey(env, userId) {
  const { rows } = await dbExec(env, "SELECT identity_pubkey FROM users WHERE id = ?", [userId]);
  return rows[0]?.identity_pubkey || null;
}

async function deriveSharedKey(privKeyB64, theirPubKeyB64) {
  const priv = await crypto.subtle.importKey("raw", ub64(privKeyB64), { name: "ECDH", namedCurve: "X25519" }, true, ["deriveBits"]);
  const pub = await crypto.subtle.importKey("raw", ub64(theirPubKeyB64), { name: "ECDH", namedCurve: "X25519" }, false, []);
  return crypto.subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256);
}

// ============================================================
// HELPERS SSE
// ============================================================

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
  for (const c of set) {
    try { c.enqueue(new TextEncoder().encode(message)); } catch { /* ignore */ }
  }
}

// ============================================================
// HELPERS PUSH VAPID
// ============================================================

async function base64UrlDecode(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return ub64(str);
}
async function base64UrlEncode(buf) { return b64url(buf); }

async function deriveVapidSharedSecret(vapidPrivateKeyB64, clientPublicKeyB64) {
  const priv = await crypto.subtle.importKey("raw", ub64(vapidPrivateKeyB64), { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = await crypto.subtle.importKey("raw", ub64(clientPublicKeyB64), { name: "ECDH", namedCurve: "P-256" }, false, []);
  return crypto.subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256);
}

async function vapidDeriveKeys(sharedSecret) {
  const baseKey = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
  const encryptionKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(16), info: new TextEncoder().encode("Content-Encoding: aes-128-gcm") },
    baseKey, { name: "AES-GCM", length: 128 }, true, ["encrypt"]
  );
  const nonceKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(16), info: new TextEncoder().encode("Content-Encoding: nonce") },
    baseKey, { name: "AES-GCM", length: 128 }, true, ["encrypt"]
  );
  const [encRaw, nonceRaw] = await Promise.all([
    crypto.subtle.exportKey("raw", encryptionKey),
    crypto.subtle.exportKey("raw", nonceKey)
  ]);
  return { encryptionKey: new Uint8Array(encRaw), nonceKey: new Uint8Array(nonceRaw) };
}

async function vapidJWT(vapidPrivateKeyB64, audience) {
  const header = b64url(new TextEncoder().encode(JSON.stringify({ alg: "ES256", typ: "JWT" })));
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 86400, sub: "mailto:admin@bulle-privee.fr" })));
  const signingInput = new TextEncoder().encode(header + "." + payload);
  const key = await crypto.subtle.importKey("raw", ub64(vapidPrivateKeyB64), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signingInput);
  return header + "." + payload + "." + b64url(new Uint8Array(sig));
}

async function sendPushNotification(endpoint, p256dhB64, authB64, payloadStr, vapidPublicB64, vapidPrivateKeyB64) {
  const sharedSecret = await deriveVapidSharedSecret(vapidPrivateKeyB64, p256dhB64);
  const { encryptionKey, nonceKey } = await vapidDeriveKeys(sharedSecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, encryptionKey, new TextEncoder().encode(payloadStr));
  const ciphertext = b64url(new Uint8Array(enc));
  const payloadEncrypted = b64url(iv) + "." + b64url(ciphertext);

  const authSecret = await crypto.subtle.importKey("raw", ub64(authB64), { name: "HKDF", hash: "SHA-256" }, false, ["deriveKey"]);
  const authKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(16), info: new TextEncoder().encode("Content-Encoding: auth") },
    authSecret, { name: "AES-GCM", length: 128 }, true, ["encrypt"]
  );
  const authRaw = await crypto.subtle.exportKey("raw", authKey);
  const authSecretB64 = b64url(new Uint8Array(authRaw));

  const aud = new URL(endpoint).origin;
  const jwt = await vapidJWT(vapidPrivateKeyB64, aud);

  const r = await fetch(endpoint, {
    method: "POST",
    body: payloadEncrypted,
    headers: {
      "TTL": "86400",
      "Content-Encoding": "aes-128-gcm",
      "Encryption": "salt=" + b64url(crypto.getRandomValues(new Uint8Array(16))),
      "Crypto-Key": "p256cd=" + vapidPublicB64,
      "Authorization": "WebPush " + jwt
    }
  });
  return r;
}

// ============================================================
// HELPERS DB SPÉCIFIQUES
// ============================================================

async function authUser(env, token) {
  const tokenHash = await sha256hex(token);
  const { rows } = await dbExec(env, "SELECT u.id, u.pseudo, u.email, u.identity_pubkey FROM users u JOIN auth_tokens t ON t.user_id = u.id WHERE t.token_hash = ? AND t.expires_at > ?", [tokenHash, new Date().toISOString()]);
  return rows[0] || null;
}

async function checkParticipant(env, convoId, userId) {
  const { rows } = await dbExec(env, "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", [convoId, userId]);
  return rows.length > 0;
}

async function getParticipants(env, convoId) {
  const { rows } = await dbExec(env, `SELECT u.id, u.pseudo, u.avatar_url, cp.last_read_message_id FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, [convoId]);
  return rows;
}

async function getRecentMessages(env, convoId, limit) {
  const { rows } = await dbExec(env, `SELECT m.id, m.sender_id, u.pseudo, m.content_encrypted, m.nonce, m.type, m.created_at FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = ? ORDER BY m.created_at DESC LIMIT ?`, [convoId, limit]);
  return rows.reverse();
}

function secLog(event, details, request) {
  console.log(JSON.stringify({ ts: Date.now(), event, ...details, ip: request?.headers?.get("cf-connecting-ip"), rid: crypto.randomUUID() }));
}

// ============================================================
// PUSH NOTIFICATIONS
// ============================================================

async function sendPushNotifications(env, convoId, senderId, message) {
  const db = env;
  const onlineIds = new Set();
  const set = sseConnections.get(convoId);
  if (set) {
    for (const c of set) {
      if (c._user) onlineIds.add(c._user.id);
    }
  }

  const { rows: participants } = await dbExec(db, `SELECT cp.user_id, u.pseudo FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, [convoId]);
  const offline = participants.filter(p => !onlineIds.has(p.user_id));
  if (!offline.length) return;

  const { rows: subs } = await dbExec(db, `SELECT user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${offline.map(() => "?").join(",")})`, offline.map(p => p.user_id));

  const vapidPublic = env.VAPID_PUBLIC_KEY;
  const vapidPrivate = env.VAPID_PRIVATE_KEY;
  if (!vapidPublic || !vapidPrivate) return;

  const payload = JSON.stringify({ title: `Message de ${message.senderPseudo}`, body: "Nouveau message chiffré", icon: "/favicon-96x96.png", data: { conversationId: convoId, messageId: message.id } });

  for (const sub of subs) {
    try {
      await sendPushNotification(sub.endpoint, sub.p256dh, sub.auth, payload, vapidPublic, vapidPrivate);
    } catch (e) {
      if (e.status === 410 || e.status === 404) {
        await dbExec(db, "DELETE FROM push_subscriptions WHERE endpoint = ?", [sub.endpoint]);
      }
    }
  }
}

// ============================================================
// API HANDLERS
// ============================================================

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  try {
    // ---------- Debug ----------
    if (path === "/api/debug" && request.method === "GET") {
      return new Response(JSON.stringify({
        env: {
          APP_NAME: !!env.APP_NAME,
          TURSO_DATABASE_URL: !!env.TURSO_DATABASE_URL,
          TURSO_AUTH_TOKEN: !!env.TURSO_AUTH_TOKEN,
          VAPID_PUBLIC_KEY: !!env.VAPID_PUBLIC_KEY,
          VAPID_PRIVATE_KEY: !!env.VAPID_PRIVATE_KEY,
        },
        assets: !!env.ASSETS,
      }), { headers: { "Content-Type": "application/json" } });
    }

    const getToken = () => (request.headers.get("Authorization") || "").replace("Bearer ", "");
    const hash = async (pwd, salt) => {
      const material = new TextEncoder().encode(pwd + (salt || ""));
      const key = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveKey"]);
      const derived = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt ? new TextEncoder().encode(salt) : crypto.getRandomValues(new Uint8Array(16)), iterations: 100000 }, key, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
      const raw = await crypto.subtle.exportKey("raw", derived);
      return { hash: b64(raw), salt: b64(salt ? salt : new Uint8Array(16)) };
    };
    const now = () => new Date().toISOString();

    const authUserLocal = async (token) => {
      if (!token) return null;
      const tokenHash = await sha256hex(token);
      const { rows } = await dbExec(env, "SELECT u.id, u.pseudo, u.email, u.identity_pubkey FROM users u JOIN auth_tokens t ON t.user_id = u.id WHERE t.token_hash = ? AND t.expires_at > ?", [tokenHash, now()]);
      return rows[0] || null;
    };

    // Rate limiting (mémoire)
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

    // ---------- AUTH ----------
    if (path === "/api/register" && request.method === "POST") {
      if (!checkRateLimit(`register:${ip}`, 3, 60000)) return json({ error: "Trop de tentatives." }, 429);
      const { pseudo, email, password } = await request.json();
      if (!pseudo || !email || !password) return json({ error: "pseudo, email et password requis" }, 400);
      if (password.length < 6) return json({ error: "Mot de passe trop court." }, 400);
      const exist = await dbExec(env, "SELECT 1 FROM users WHERE email = ? OR pseudo = ?", [email, pseudo]);
      if (exist.rows.length) return json({ error: "Pseudo ou email déjà utilisé." }, 409);
      const { hash: pwdHash, salt } = await hash(password);
      const { lastInsertRowid } = await dbExec(env, "INSERT INTO users (pseudo, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [pseudo, email, salt + ":" + pwdHash, now(), now()]);
      return json({ success: true, userId: lastInsertRowid }, 201);
    }

    if (path === "/api/login" && request.method === "POST") {
      if (!checkRateLimit(`login:${ip}`, 5, 60000)) return json({ error: "Trop de tentatives." }, 429);
      const { id, password } = await request.json();
      if (!id || !password) return json({ error: "Identifiants requis." }, 400);
      const { rows } = await dbExec(env, "SELECT id, pseudo, email, password_hash FROM users WHERE email = ? OR pseudo = ?", [id, id]);
      if (!rows.length) return json({ error: "Identifiants incorrects." }, 401);
      const u = rows[0];
      const [storedSalt, storedHash] = u.password_hash.split(":");
      const { hash: computedHash } = await hash(password, ub64(storedSalt));
      if (computedHash !== storedHash) return json({ error: "Identifiants incorrects." }, 401);

      const token = crypto.randomUUID() + crypto.randomUUID();
      const tokenHash = await sha256hex(token);
      const exp = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await dbExec(env, "INSERT INTO auth_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)", [tokenHash, u.id, exp, now()]);
      secLog("login_success", { userId: u.id }, request);
      return json({ success: true, token, user: { id: u.id, pseudo: u.pseudo, email: u.email } });
    }

    const token = getToken();
    const me = await authUserLocal(token);
    if (!me) return json({ error: "Non authentifié." }, 401);
    const uid = me.id;

    // ---------- USER ----------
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
      if (!updates.length) return json({ error: "Rien à modifier." }, 400);
      updates.push("updated_at = ?"); args.push(now()); args.push(uid);
      await dbExec(env, "UPDATE users SET " + updates.join(", ") + " WHERE id = ?", args);
      secLog("profile_update", { userId: uid }, request);
      const { rows } = await dbExec(env, "SELECT id, pseudo, email, identity_pubkey FROM users WHERE id = ?", [uid]);
      return json({ user: rows[0] });
    }
    if (path === "/api/user/me" && request.method === "DELETE") {
      await dbExec(env, "DELETE FROM users WHERE id = ?", [uid]);
      secLog("account_delete", { userId: uid }, request);
      return json({ success: true });
    }

    // ---------- KEYS ----------
    if (path === "/api/keys/identity" && request.method === "POST") {
      const { public_key } = await request.json();
      if (!public_key) return json({ error: "public_key requis." }, 400);
      await dbExec(env, "UPDATE users SET identity_pubkey = ? WHERE id = ?", [public_key, uid]);
      return json({ success: true });
    }
    if (path.match(/^\/api\/keys\/identity\/(\d+)$/) && request.method === "GET") {
      const targetId = parseInt(path.match(/(\d+)$/)[1], 10);
      const { rows } = await dbExec(env, "SELECT identity_pubkey FROM users WHERE id = ?", [targetId]);
      if (!rows.length || !rows[0].identity_pubkey) return json({ error: "Ressource non trouvée." }, 404);
      return json({ public_key: rows[0].identity_pubkey });
    }

    // ---------- CONVERSATIONS ----------
    if (path === "/api/conversations" && request.method === "GET") {
      const { rows } = await dbExec(env, `SELECT c.id, c.name, c.avatar_url, c.is_group, c.updated_at, (SELECT content_encrypted FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_enc, (SELECT pseudo FROM users u JOIN messages m ON u.id = m.sender_id WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_sender FROM conversations c JOIN conversation_participants cp ON cp.conversation_id = c.id WHERE cp.user_id = ? AND cp.left_at IS NULL ORDER BY c.updated_at DESC`, [uid]);
      return json({ conversations: rows.map(r => ({ id: r.id, name: r.name, avatar_url: r.avatar_url, is_group: r.is_group, updated_at: r.updated_at, last_message: r.last_msg_enc ? "[chiffré]" : "", last_sender: r.last_sender })) });
    }

    if (path === "/api/conversations" && request.method === "POST") {
      const { name, participantIds = [] } = await request.json();
      const isGroup = participantIds.length > 1 ? 1 : 0;
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      const { lastInsertRowid: cid } = await dbExec(env, "INSERT INTO conversations (name, avatar_url, salt, is_group, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [name || null, null, salt, isGroup, uid, now(), now()]);
      await dbExec(env, "INSERT INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", [cid, uid, uid, now()]);
      const all = [...new Set([uid, ...participantIds])];
      for (const pid of all) {
        await dbExec(env, "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)", [cid, pid, pid === uid ? "admin" : "member", now()]);
      }
      secLog("convo_create", { convoId: cid, isGroup }, request);
      return json({ success: true, conversationId: cid }, 201);
    }

    const convoMatch = path.match(/^\/api\/conversations\/(\d+)(.*)$/);
    if (convoMatch) {
      const cid = parseInt(convoMatch[1], 10);
      const rest = convoMatch[2];

      const { rows: part } = await dbExec(env, "SELECT role FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", [cid, uid]);
      if (!part.length) return json({ error: "Ressource non trouvée." }, 403);
      const isAdmin = part[0].role === "admin";

      if (rest === "" && request.method === "GET") {
        const { rows } = await dbExec(env, "SELECT id, name, avatar_url, is_group, created_by, created_at, updated_at FROM conversations WHERE id = ?", [cid]);
        if (!rows.length) return json({ error: "Ressource non trouvée." }, 404);
        return json({ conversation: rows[0] });
      }
      if (rest === "" && request.method === "PATCH") {
        if (!isAdmin) return json({ error: "Ressource non trouvée." }, 403);
        const { name, avatar_url } = await request.json();
        const updates = []; const args = [];
        if (name !== undefined) { updates.push("name = ?"); args.push(name); }
        if (avatar_url !== undefined) { updates.push("avatar_url = ?"); args.push(avatar_url); }
        if (!updates.length) return json({ error: "Rien à modifier." }, 400);
        updates.push("updated_at = ?"); args.push(now()); args.push(cid);
        await dbExec(env, "UPDATE conversations SET " + updates.join(", ") + " WHERE id = ?", args);
        secLog("convo_update", { convoId: cid }, request);
        return json({ success: true });
      }
      if (rest === "" && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Ressource non trouvée." }, 403);
        await dbExec(env, "DELETE FROM conversations WHERE id = ?", [cid]);
        secLog("convo_delete", { convoId: cid }, request);
        return json({ success: true });
      }
      if (rest === "/leave" && request.method === "POST") {
        await dbExec(env, "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", [now(), cid, uid]);
        return json({ success: true });
      }
      if (rest === "/my-key" && request.method === "GET") {
        const { rows } = await dbExec(env, "SELECT conversation_key_encrypted FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", [cid, uid]);
        if (!rows.length || !rows[0].conversation_key_encrypted) return json({ error: "Ressource non trouvée." }, 404);
        return json(JSON.parse(rows[0].conversation_key_encrypted));
      }
      if (rest === "/participants" && request.method === "GET") {
        const { rows } = await dbExec(env, `SELECT u.id, u.pseudo, u.avatar_url, cp.role, cp.joined_at, cp.left_at FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, [cid]);
        return json({ participants: rows });
      }
      if (rest === "/participants" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Ressource non trouvée." }, 403);
        const { user_id } = await request.json();
        if (!user_id) return json({ error: "Données invalides." }, 400);
        await dbExec(env, "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", [cid, user_id, now()]);
        return json({ success: true }, 201);
      }
      if (rest.match(/^\/participants\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Ressource non trouvée." }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        if (targetId === uid) return json({ error: "Utilisez la sortie de groupe pour partir." }, 400);
        await dbExec(env, "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", [now(), cid, targetId]);
        return json({ success: true });
      }
      if (rest === "/admins" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Ressource non trouvée." }, 403);
        const { user_id } = await request.json();
        await dbExec(env, "INSERT OR IGNORE INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", [cid, user_id, uid, now()]);
        await dbExec(env, "UPDATE conversation_participants SET role = 'admin' WHERE conversation_id = ? AND user_id = ?", [cid, user_id]);
        secLog("admin_promote", { convoId: cid, targetId: user_id }, request);
        return json({ success: true });
      }
      if (rest.match(/^\/admins\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Ressource non trouvée." }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        await dbExec(env, "DELETE FROM conversation_admins WHERE conversation_id = ? AND user_id = ?", [cid, targetId]);
        await dbExec(env, "UPDATE conversation_participants SET role = 'member' WHERE conversation_id = ? AND user_id = ?", [cid, targetId]);
        return json({ success: true });
      }
      if (rest === "/stream") {
        // SSE upgrade - géré plus bas dans le fetch principal
        return handleSSE(request, env, cid, uid);
      }
    }

    // ---------- PUSH ----------
    if (path === "/api/push/subscribe" && request.method === "POST") {
      const { endpoint, keys } = await request.json();
      if (!endpoint || !keys?.p256dh || !keys?.auth) return json({ error: "Données invalides." }, 400);
      await dbExec(env, "INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)", [uid, endpoint, keys.p256dh, keys.auth]);
      return json({ success: true });
    }
    if (path === "/api/push/unsubscribe" && request.method === "POST") {
      const { endpoint } = await request.json();
      await dbExec(env, "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", [uid, endpoint]);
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
      const { rows } = await dbExec(env, sql, args);
      return json({ messages: rows.reverse() });
    }

    if (path.match(/^\/api\/conversations\/(\d+)\/messages$/) && request.method === "POST") {
      const cid = parseInt(path.match(/(\d+)/)[1], 10);
      const { rows: part } = await dbExec(env, "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", [cid, uid]);
      if (!part.length) return json({ error: "Ressource non trouvée." }, 403);
      const { content_encrypted, nonce, type = "text" } = await request.json();
      if (!content_encrypted || !nonce) return json({ error: "Données invalides." }, 400);
      const { lastInsertRowid: mid } = await dbExec(env, "INSERT INTO messages (conversation_id, sender_id, content_encrypted, nonce, type, created_at) VALUES (?, ?, ?, ?, ?, ?)", [cid, uid, content_encrypted, nonce, type, now()]);
      await dbExec(env, "UPDATE conversations SET updated_at = ? WHERE id = ?", [now(), cid]);
      const broadcastMsg = { type: "message", id: mid, conversationId: cid, senderId: uid, senderPseudo: me.pseudo, content_encrypted, nonce, msgType: type, createdAt: now() };
      broadcastSSE(cid, broadcastMsg);
      await sendPushNotifications(env, cid, uid, broadcastMsg);
      return json({ success: true, messageId: mid }, 201);
    }

    return json({ error: "Ressource non trouvée." }, 404);
  } catch (e) {
    return json({ error: String(e) || "Erreur serveur." }, 500);
  }
}

// ============================================================
// SSE HANDLER
// ============================================================

async function handleSSE(request, env, convoId, uid) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (!token) return new Response("Missing token", { status: 401 });
  const user = await authUser(env, token);
  if (!user) return new Response("Invalid token", { status: 401 });
  if (!(await checkParticipant(env, convoId, uid))) return new Response("Not a participant", { status: 403 });

  let controllerRef = null;
  const stream = new ReadableStream({
    async start(controller) {
      controllerRef = controller;
      addSSEConnection(convoId, controller);
      controllerRef._user = { id: uid };
      controllerRef._convoId = convoId;
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "connected", convoId })}\n\n`));
      const participants = await getParticipants(env, convoId);
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "participants", list: participants })}\n\n`));
      const history = await getRecentMessages(env, convoId, 100);
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "history", messages: history })}\n\n`));
      broadcastSSE(convoId, { type: "presence", userId: uid, pseudo: me ? me.pseudo : "user", online: true });
    },
    cancel() {
      if (controllerRef) {
        broadcastSSE(convoId, { type: "presence", userId: controllerRef._user?.id, pseudo: controllerRef._user?.pseudo, online: false });
        removeSSEConnection(convoId, controllerRef);
      }
    }
  });
  const heartbeat = setInterval(() => {
    try { controllerRef.enqueue(new TextEncoder().encode(": heartbeat\n\n")); } catch { clearInterval(heartbeat); }
  }, 30000);
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "Connection": "keep-alive", "Access-Control-Allow-Origin": "*" }
  });
}

// ============================================================
// WORKER ENTRY POINT
// ============================================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Assets statiques
    if (env.ASSETS) {
      const assetResp = await env.ASSETS.fetch(request);
      if (assetResp.status !== 404) return assetResp;
    }
    if (path === "/" || path === "/index.html") {
      const r = await env.ASSETS.fetch(new Request("https://fake/index.html"));
      const html = await r.text();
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
      const r = await env.ASSETS.fetch(new Request("https://fake/src/client.js"));
      return new Response(await r.text(), { headers: { "Content-Type": "application/javascript; charset=utf-8" } });
    }
    if (path === "/sw.js") {
      const r = await env.ASSETS.fetch(new Request("https://fake/sw.js"));
      return new Response(await r.text(), { headers: { "Content-Type": "application/javascript; charset=utf-8", "Service-Worker-Allowed": "/" } });
    }
    if (path === "/manifest.json") {
      return new Response(JSON.stringify(MANIFEST_JSON), { headers: { "Content-Type": "application/manifest+json" } });
    }

    // API
    if (path.startsWith("/api/")) return handleApi(request, env);

    return new Response("Not found", { status: 404 });
  },
};
