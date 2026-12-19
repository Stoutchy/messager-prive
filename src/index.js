/**
 * MessagerPrive — Cloudflare Worker (un seul fichier HTML servi)
 * API /api/* pour register, login, conversations, messages
 */

const INDEX_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>MessagerPrive</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box;margin:0;padding:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
body{background:#0d1117;color:#e6edf3;min-height:100vh;display:flex;flex-direction:column}
header{background:#161b22;border-bottom:1px solid #30363d;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;position:sticky;top:0;z-index:10}
h1{font-size:1.1rem;font-weight:600;color:#58a6ff}
button{background:#238636;border:none;color:#fff;padding:8px 14px;border-radius:6px;cursor:pointer;font-weight:500}
button:disabled{opacity:.5;cursor:not-allowed}
button.secondary{background:#30363d}
input,textarea{background:#0d1117;border:1px solid #30363d;color:#e6edf3;padding:10px 12px;border-radius:6px;width:100%;outline:none}
input:focus,textarea:focus{border-color:#58a6ff}
main{flex:1;overflow:auto;padding:16px;display:grid;gap:16px;max-width:800px;margin:0 auto;width:100%}
.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px}
.card h2{font-size:.9rem;color:#8b949e;margin-bottom:12px;text-transform:uppercase;letter-spacing:.5px}
.auth-form{display:grid;gap:12px}
.auth-form label{font-size:.85rem;color:#8b949e}
.auth-form button{margin-top:4px}
.conversations{display:grid;gap:8px}
.convo{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px;display:flex;justify-content:space-between;align-items:center;cursor:pointer;transition:border .15s}
.convo:hover{border-color:#58a6ff}
.convo-info{display:flex;flex-direction:column;gap:2px}
.convo-title{font-weight:500}
.convo-meta{font-size:.75rem;color:#8b949e}
.chat-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid #30363d}
.messages{display:grid;gap:8px;max-height:400px;overflow:auto;padding-right:8px;margin-bottom:12px}
.msg{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 12px;max-width:85%}
.msg.own{margin-left:auto;background:#1f6feb;border-color:#1f6feb}
.msg-header{display:flex;gap:8px;font-size:.75rem;color:#8b949e;margin-bottom:4px}
.msg-content{word-wrap:break-word}
.msg-form{display:flex;gap:8px}
.msg-form textarea{flex:1;min-height:44px;max-height:120px;resize:vertical}
.hidden{display:none}
.toast{position:fixed;bottom:20px;right:20px;background:#238636;color:#fff;padding:12px 16px;border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,.3);opacity:0;transform:translateY(20px);transition:.2s;z-index:100}
.toast.show{opacity:1;transform:translateY(0)}
.toast.error{background:#da3633}
</style>
</head>
<body>
<header><h1>MessagerPrive</h1><button id="btnLogout" class="secondary hidden">Déconnexion</button></header>
<main id="app"></main>
<div id="toast" class="toast"></div>
<script>
const API = "/api";
let token = localStorage.getItem("mp_token") || "";
let user = JSON.parse(localStorage.getItem("mp_user") || "null");

function showToast(msg, error=false){
  const t=document.getElementById("toast");
  t.textContent=msg; t.className="toast"+(error?" error":""); t.classList.add("show");
  setTimeout(()=>t.classList.remove("show"),3000);
}
async function api(path, opts={}){
  const h={ "Content-Type":"application/json" };
  if(token) h["Authorization"]="Bearer "+token;
  const r=await fetch(API+path,{...opts,headers:h});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error||"Erreur "+r.status);
  return j;
}
function renderAuth(){
  document.getElementById("btnLogout").classList.add("hidden");
  const app=document.getElementById("app");
  app.innerHTML=\`
    <div class="card auth-form">
      <h2>Connexion</h2>
      <label>Email<input type="email" id="email" placeholder="toi@exemple.com" required></label>
      <label>Mot de passe<input type="password" id="pwd" placeholder="••••••••" required></label>
      <button id="btnLogin">Se connecter</button>
    </div>
    <div class="card auth-form">
      <h2>Inscription</h2>
      <label>Pseudo<input type="text" id="regPseudo" placeholder="MonPseudo" required></label>
      <label>Email<input type="email" id="regEmail" placeholder="toi@exemple.com" required></label>
      <label>Mot de passe<input type="password" id="regPwd" placeholder="••••••••" required></label>
      <button id="btnRegister">Créer mon compte</button>
    </div>\`;
  document.getElementById("btnLogin").onclick=async()=>{
    try{
      const res=await api("/login",{method:"POST",body:JSON.stringify({email:document.getElementById("email").value,password:document.getElementById("pwd").value})});
      token=res.token; user=res.user;
      localStorage.setItem("mp_token",token); localStorage.setItem("mp_user",JSON.stringify(user));
      showToast("Connecté !"); renderConversations();
    }catch(e){showToast(e.message,true)}
  };
  document.getElementById("btnRegister").onclick=async()=>{
    try{
      await api("/register",{method:"POST",body:JSON.stringify({pseudo:document.getElementById("regPseudo").value,email:document.getElementById("regEmail").value,password:document.getElementById("regPwd").value})});
      showToast("Compte créé ! Connecte-toi."); 
    }catch(e){showToast(e.message,true)}
  };
}
async function renderConversations(){
  document.getElementById("btnLogout").classList.remove("hidden");
  const app=document.getElementById("app");
  app.innerHTML=\`
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h2>Conversations</h2>
        <button id="btnNewConvo">+ Nouvelle</button>
      </div>
      <div id="convoList" class="conversations"></div>
    </div>\`;
  document.getElementById("btnLogout").onclick=()=>{token="";user=null;localStorage.clear();renderAuth();};
  document.getElementById("btnNewConvo").onclick=renderNewConvo;
  try{
    const {conversations}=await api("/conversations");
    const list=document.getElementById("convoList");
    if(!conversations.length){list.innerHTML='<p style="color:#8b949e;text-align:center;padding:20px">Aucune conversation. Crée-en une !</p>';return}
    list.innerHTML=conversations.map(c=>\`
      <div class="convo" data-id="\${c.id}">
        <div class="convo-info">
          <span class="convo-title">\${c.name||"Conversation \${c.id}"}</span>
          <span class="convo-meta">\${c.is_group?"Groupe":"Privé"} • \${new Date(c.updated_at).toLocaleString()}</span>
        </div>
      </div>\`).join("");
    document.querySelectorAll(".convo").forEach(el=>el.onclick=()=>renderChat(el.dataset.id));
  }catch(e){showToast(e.message,true)}
}
function renderNewConvo(){
  const app=document.getElementById("app");
  app.innerHTML=\`
    <div class="card auth-form">
      <h2>Nouvelle conversation</h2>
      <label>Nom (optionnel, pour groupe)<input type="text" id="convoName" placeholder="Groupe amis"></label>
      <label>IDs participants (séparés par des virgules)<input type="text" id="convoParticipants" placeholder="2,3,5"></label>
      <button id="btnCreateConvo">Créer</button>
      <button class="secondary" onclick="renderConversations()">Annuler</button>
    </div>\`;
  document.getElementById("btnCreateConvo").onclick=async()=>{
    try{
      const ids=document.getElementById("convoParticipants").value.split(",").map(s=>parseInt(s.trim())).filter(n=>!isNaN(n));
      await api("/conversations",{method:"POST",body:JSON.stringify({name:document.getElementById("convoName").value||null,participantIds:ids})});
      showToast("Conversation créée"); renderConversations();
    }catch(e){showToast(e.message,true)}
  };
}
async function renderChat(convoId){
  document.getElementById("btnLogout").classList.remove("hidden");
  const app=document.getElementById("app");
  app.innerHTML=\`
    <div class="card">
      <div class="chat-header"><h2 id="chatTitle">Chargement...</h2><button class="secondary" onclick="renderConversations()">← Retour</button></div>
      <div id="messages" class="messages"></div>
      <form class="msg-form" id="msgForm">
        <textarea id="msgInput" placeholder="Message..." rows="1"></textarea>
        <button type="submit">Envoyer</button>
      </form>
    </div>\`;
  async function load(){
    try{
      const {messages}=await api("/conversations/"+convoId+"/messages");
      document.getElementById("chatTitle").textContent="Conversation "+convoId;
      const me=user?.id;
      document.getElementById("messages").innerHTML=messages.map(m=>\`
        <div class="msg \${m.sender_id==me?"own":""}">
          <div class="msg-header"><span>\${m.pseudo}</span><span>\${new Date(m.created_at).toLocaleTimeString()}</span></div>
          <div class="msg-content">\${m.content}</div>
        </div>\`).join("");
      document.getElementById("messages").scrollTop=9e9;
    }catch(e){showToast(e.message,true)}
  }
  document.getElementById("msgForm").onsubmit=async e=>{
    e.preventDefault();
    const t=document.getElementById("msgInput");
    if(!t.value.trim())return;
    try{
      await api("/conversations/"+convoId+"/messages",{method:"POST",body:JSON.stringify({content:t.value})});
      t.value=""; load();
    }catch(err){showToast(err.message,true)}
  };
  load(); setInterval(load,5000);
}
document.getElementById("btnLogout").onclick=()=>{token="";user=null;localStorage.clear();renderAuth();};
if(token&&user) renderConversations(); else renderAuth();
</script>
</body>
</html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // API
    if (url.pathname.startsWith("/api/")) return handleApi(request, env);
    // HTML
    return new Response(INDEX_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  },
};

/* ---------- API handlers (même logique qu'avant, sans base pour l'instant) ---------- */

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  try {
    // Mock DB en mémoire pour démo (remplacer par env.DB plus tard)
    if (!globalThis.mockDB) {
      globalThis.mockDB = { users: [], conversations: [], participants: [], messages: [], nextId: 1 };
    }
    const db = globalThis.mockDB;

    const getToken = () => (request.headers.get("Authorization") || "").replace("Bearer ", "");
    const getUserId = () => {
      const t = getToken();
      const u = db.users.find(x => String(x.id) === t);
      return u?.id || null;
    };

    // ---- register ----
    if (path === "/api/register" && request.method === "POST") {
      const { pseudo, email, password } = await request.json();
      if (!pseudo || !email || !password) return json({ error: "pseudo, email, password requis" }, 400);
      if (db.users.find(u => u.email === email || u.pseudo === pseudo)) return json({ error: "Déjà utilisé" }, 409);
      const id = db.nextId++;
      const now = new Date().toISOString();
      db.users.push({ id, pseudo, email, password_hash: hash(password), created_at: now, updated_at: now });
      return json({ success: true, userId: id }, 201);
    }

    // ---- login ----
    if (path === "/api/login" && request.method === "POST") {
      const { email, password } = await request.json();
      const u = db.users.find(x => x.email === email && x.password_hash === hash(password));
      if (!u) return json({ error: "Identifiants incorrects" }, 401);
      return json({ success: true, token: String(u.id), user: { id: u.id, pseudo: u.pseudo } });
    }

    // ---- list conversations ----
    if (path === "/api/conversations" && request.method === "GET") {
      const uid = getUserId(); if (!uid) return json({ error: "Non authentifié" }, 401);
      const myConvos = db.participants.filter(p => p.user_id === uid).map(p => p.conversation_id);
      const convos = db.conversations.filter(c => myConvos.includes(c.id))
        .sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at));
      return json({ conversations: convos });
    }

    // ---- create conversation ----
    if (path === "/api/conversations" && request.method === "POST") {
      const uid = getUserId(); if (!uid) return json({ error: "Non authentifié" }, 401);
      const { name, participantIds = [] } = await request.json();
      const isGroup = participantIds.length > 1 ? 1 : 0;
      const now = new Date().toISOString();
      const cid = db.nextId++;
      db.conversations.push({ id: cid, name, is_group: isGroup, created_by: uid, created_at: now, updated_at: now });
      const all = [...new Set([uid, ...participantIds])];
      all.forEach(pid => db.participants.push({ id: db.nextId++, conversation_id: cid, user_id: pid, joined_at: now }));
      return json({ success: true, conversationId: cid }, 201);
    }

    // ---- get messages ----
    const m = path.match(/^\/api\/conversations\/(\d+)\/messages$/);
    if (m && request.method === "GET") {
      const uid = getUserId(); if (!uid) return json({ error: "Non authentifié" }, 401);
      const cid = parseInt(m[1], 10);
      if (!db.participants.some(p => p.conversation_id === cid && p.user_id === uid)) return json({ error: "Accès refusé" }, 403);
      const msgs = db.messages.filter(m => m.conversation_id === cid).sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));
      const enriched = msgs.map(m => ({ ...m, pseudo: db.users.find(u=>u.id===m.sender_id)?.pseudo || "?" }));
      return json({ messages: enriched });
    }

    // ---- send message ----
    if (m && request.method === "POST") {
      const uid = getUserId(); if (!uid) return json({ error: "Non authentifié" }, 401);
      const cid = parseInt(m[1], 10);
      if (!db.participants.some(p => p.conversation_id === cid && p.user_id === uid)) return json({ error: "Accès refusé" }, 403);
      const { content, type = "text" } = await request.json();
      if (!content) return json({ error: "content requis" }, 400);
      const now = new Date().toISOString();
      const mid = db.nextId++;
      db.messages.push({ id: mid, conversation_id: cid, sender_id: uid, content, type, created_at: now });
      const convo = db.conversations.find(c => c.id === cid); if (convo) convo.updated_at = now;
      return json({ success: true, messageId: mid }, 201);
    }

    return json({ error: "Route non trouvée" }, 404);
  } catch (e) {
    return json({ error: e.message || "Erreur serveur" }, 500);
  }
}

function json(data, status=200){ return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}}); }
function hash(s){ let h=0; for(let i=0;i<s.length;i++) h=((h<<5)-h)+s.charCodeAt(i)|0; return String(h); }
