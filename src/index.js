/**
 * MessagerPrive — Cloudflare Workers
 * Messagerie privée (type WhatsApp / Signal / Telegram)
 * Base de données : Turso (LibSQL) liée via la binding `DB`
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS basique
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      // ---------- Utilisateurs ----------
      if (path === "/api/register" && request.method === "POST") {
        return handleRegister(request, env);
      }
      if (path === "/api/login" && request.method === "POST") {
        return handleLogin(request, env);
      }

      // ---------- Conversations ----------
      if (path === "/api/conversations" && request.method === "GET") {
        return handleListConversations(request, env);
      }
      if (path === "/api/conversations" && request.method === "POST") {
        return handleCreateConversation(request, env);
      }

      // ---------- Messages ----------
      const msgMatch = path.match(/^\/api\/conversations\/(\d+)\/messages$/);
      if (msgMatch && request.method === "GET") {
        return handleGetMessages(request, env, msgMatch[1]);
      }
      if (msgMatch && request.method === "POST") {
        return handleSendMessage(request, env, msgMatch[1]);
      }

      return json({ error: "Route non trouvée" }, 404, corsHeaders);
    } catch (err) {
      return json({ error: err.message || "Erreur serveur" }, 500, corsHeaders);
    }
  },
};

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extra },
  });
}

function getBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7);
  return null;
}

async function getUserIdFromToken(env, token) {
  if (!token) return null;
  const { results } = await env.DB.prepare(
    "SELECT id FROM users WHERE id = ?1"
  ).bind(parseInt(token, 10)).all();
  return results.length > 0 ? results[0].id : null;
}

/* ------------------------------------------------------------------ */
/* Routes utilisateurs                                                */
/* ------------------------------------------------------------------ */

async function handleRegister(request, env) {
  const { pseudo, email, password } = await request.json();
  if (!pseudo || !email || !password) {
    return json({ error: "pseudo, email et password requis" }, 400);
  }

  // Hash simplifié (à remplacer par bcrypt/argon2 en prod)
  const passwordHash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(password)
  );
  const hashHex = Array.from(new Uint8Array(passwordHash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const now = new Date().toISOString();
  try {
    const { meta } = await env.DB.prepare(
      "INSERT INTO users (pseudo, email, password_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)"
    )
      .bind(pseudo, email, hashHex, now, now)
      .run();

    return json({ success: true, userId: meta.last_row_id }, 201);
  } catch (err) {
    return json({ error: "Pseudo ou email déjà utilisé" }, 409);
  }
}

async function handleLogin(request, env) {
  const { email, password } = await request.json();
  if (!email || !password) {
    return json({ error: "email et password requis" }, 400);
  }

  const passwordHash = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password))
    )
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const { results } = await env.DB.prepare(
    "SELECT id, pseudo FROM users WHERE email = ?1 AND password_hash = ?2"
  )
    .bind(email, passwordHash)
    .all();

  if (results.length === 0) {
    return json({ error: "Identifiants incorrects" }, 401);
  }

  // Le token est ici l'id utilisateur (exemple simplifié)
  return json({ success: true, token: String(results[0].id), user: results[0] });
}

/* ------------------------------------------------------------------ */
/* Routes conversations                                               */
/* ------------------------------------------------------------------ */

async function handleListConversations(request, env) {
  const userId = await getUserIdFromToken(env, getBearerToken(request));
  if (!userId) return json({ error: "Non authentifié" }, 401);

  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.is_group, c.updated_at
     FROM conversations c
     JOIN conversation_participants cp ON cp.conversation_id = c.id
     WHERE cp.user_id = ?1
     ORDER BY c.updated_at DESC`
  ).bind(userId).all();

  return json({ conversations: results });
}

async function handleCreateConversation(request, env) {
  const { name, participantIds } = await request.json();
  const userId = await getUserIdFromToken(env, getBearerToken(request));
  if (!userId) return json({ error: "Non authentifié" }, 401);

  const isGroup = participantIds && participantIds.length > 1 ? 1 : 0;
  const now = new Date().toISOString();

  const { meta } = await env.DB.prepare(
    "INSERT INTO conversations (name, is_group, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)"
  ).bind(name || null, isGroup, userId, now, now).run();

  const conversationId = meta.last_row_id;

  // Ajouter le créateur et les participants
  const allParticipants = [...new Set([userId, ...(participantIds || [])])];
  for (const pid of allParticipants) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id) VALUES (?1, ?2)"
    ).bind(conversationId, pid).run();
  }

  return json({ success: true, conversationId }, 201);
}

/* ------------------------------------------------------------------ */
/* Routes messages                                                    */
/* ------------------------------------------------------------------ */

async function handleGetMessages(request, env, conversationId) {
  const userId = await getUserIdFromToken(env, getBearerToken(request));
  if (!userId) return json({ error: "Non authentifié" }, 401);

  // Vérifier que l'utilisateur participe à cette conversation
  const { results: participants } = await env.DB.prepare(
    "SELECT 1 FROM conversation_participants WHERE conversation_id = ?1 AND user_id = ?2"
  ).bind(conversationId, userId).all();
  if (participants.length === 0) {
    return json({ error: "Accès refusé à cette conversation" }, 403);
  }

  const { results } = await env.DB.prepare(
    `SELECT m.id, m.sender_id, u.pseudo, m.content, m.type, m.created_at, m.read_at
     FROM messages m
     JOIN users u ON u.id = m.sender_id
     WHERE m.conversation_id = ?1
     ORDER BY m.created_at ASC`
  ).bind(conversationId).all();

  return json({ messages: results });
}

async function handleSendMessage(request, env, conversationId) {
  const { content, type = "text" } = await request.json();
  const userId = await getUserIdFromToken(env, getBearerToken(request));
  if (!userId) return json({ error: "Non authentifié" }, 401);

  if (!content) {
    return json({ error: "content requis" }, 400);
  }

  // Vérifier participation
  const { results: participants } = await env.DB.prepare(
    "SELECT 1 FROM conversation_participants WHERE conversation_id = ?1 AND user_id = ?2"
  ).bind(conversationId, userId).all();
  if (participants.length === 0) {
    return json({ error: "Accès refusé à cette conversation" }, 403);
  }

  const now = new Date().toISOString();

  await env.DB.prepare(
    "BEGIN"
  ).run();

  const { meta } = await env.DB.prepare(
    "INSERT INTO messages (conversation_id, sender_id, content, type, created_at) VALUES (?1, ?2, ?3, ?4, ?5)"
  ).bind(conversationId, userId, content, type, now).run();

  await env.DB.prepare(
    "UPDATE conversations SET updated_at = ?1 WHERE id = ?2"
  ).bind(now, conversationId).run();

  await env.DB.prepare("COMMIT").run();

  return json({ success: true, messageId: meta.last_row_id }, 201);
}
