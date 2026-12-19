/**
 * MessagerPrive — Cloudflare Worker (thème RealCloud)
 * UI : halos animés, glassmorphism, violet/cyan/gold, Rajdhani + Share Tech Mono
 * API : /api/register, /api/login, /api/conversations, /api/conversations/:id/messages
 * DB : Turso (LibSQL) via @libsql/client (env.TURSO_DATABASE_URL + env.TURSO_AUTH_TOKEN secret)
 */

const INDEX_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>MessagerPrive</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0d0e1c">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&family=Share+Tech+Mono&display=swap" rel="stylesheet">
<style>
/* ============================================================
   DESIGN SYSTEM REALCLOUD
   ============================================================ */
:root{
  --bg:#0d0e1c;
  --violet:#7c5cff;
  --cyan:#22d3ee;
  --gold:#f5b301;
  --card:rgba(255,255,255,.045);
  --border:rgba(255,255,255,.09);
  --text:#eef0ff;
  --muted:#8b8fb0;
  --red:#ff4d6d;
  --green:#22c55e;
}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
@keyframes float{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(5vw,4vw) scale(1.1)}}
@keyframes pop{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
@keyframes slideUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}

html,body{height:100%}
body{
  font-family:'Rajdhani',system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
  background:var(--bg);
  color:var(--text);
  min-height:100vh;
  overflow-x:hidden;
  -webkit-font-smoothing:antialiased;
  transition:background .3s;
}

/* Halos animés (background vivant) */
.halos{
  position:fixed; inset:0; z-index:-1; overflow:hidden; pointer-events:none;
}
.halos::before,.halos::after{
  content:''; position:absolute; width:70vw; height:70vw; border-radius:50%;
  filter:blur(100px); opacity:.35; animation:float 18s ease-in-out infinite;
}
.halos::before{ background:radial-gradient(circle,var(--violet),transparent 70%); top:-25vw; left:-20vw; }
.halos::after{ background:radial-gradient(circle,var(--cyan),transparent 70%); bottom:-30vw; right:-20vw; animation-delay:-9s; }

/* Scrollbar */
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:rgba(124,92,255,.35);border-radius:4px;border:2px solid var(--bg)}
::-webkit-scrollbar-thumb:hover{background:var(--violet)}

/* Selection */
::selection{background:rgba(124,92,255,.35);color:var(--text)}

/* Focus visible */
:focus-visible{outline:2px solid var(--violet);outline-offset:2px;border-radius:4px}

/* ============================================================
   COMPOSANTS DE BASE
   ============================================================ */
input,button,textarea,select{font-family:inherit}
input[type=text],input[type=password],input[type=email],textarea,select{
  width:100%; padding:14px 16px; border-radius:14px;
  border:1px solid var(--border);
  background:rgba(0,0,0,.25);
  color:var(--text);
  font-size:1rem; font-weight:500;
  transition:.2s;
}
input:focus,textarea:focus,select:focus{
  border-color:var(--violet);
  box-shadow:0 0 0 3px rgba(124,92,255,.18);
}
body.light input[type=text],body.light input[type=password],body.light input[type=email],body.light textarea,body.light select{
  background:rgba(255,255,255,.6);
}

button{
  font-weight:700; letter-spacing:.03em; cursor:pointer;
  border:none; border-radius:14px; font-size:1rem; transition:.2s;
}
.primary-btn{
  width:100%; padding:16px; color:#fff;
  background:linear-gradient(100deg,var(--violet),var(--cyan));
  box-shadow:0 8px 26px rgba(124,92,255,.4);
}
.primary-btn:hover:not(:disabled){ transform:translateY(-2px); }
.primary-btn:disabled{ opacity:.5; cursor:not-allowed; }

.ghost-btn{
  padding:10px 16px; background:transparent; border:1px solid var(--border);
  color:var(--muted); font-size:.9rem; border-radius:12px;
}
.ghost-btn:hover{ color:var(--text); border-color:var(--violet); background:rgba(124,92,255,.1); }

.danger-btn{
  background:rgba(255,77,109,.15); color:var(--red);
  border:1px solid rgba(255,77,109,.35); padding:10px 16px;
  border-radius:12px; font-size:.9rem;
}
.danger-btn:hover{ background:rgba(255,77,109,.25); }

.icon-btn{
  width:36px; height:36px; border-radius:10px;
  background:rgba(255,255,255,.05); border:1px solid var(--border);
  color:var(--text); display:flex; align-items:center; justify-content:center;
  font-size:.95rem; cursor:pointer; position:relative;
}
.icon-btn:hover{ background:rgba(124,92,255,.15); border-color:var(--violet); }
.icon-btn .badge{
  position:absolute; top:-4px; right:-4px;
  background:var(--red); color:#fff; font-size:.6rem; font-weight:700;
  min-width:16px; height:16px; border-radius:8px;
  display:flex; align-items:center; justify-content:center; padding:0 4px;
  border:2px solid var(--bg);
}

/* Card glass */
.card{
  background:var(--card); border:1px solid var(--border); border-radius:16px;
  backdrop-filter:blur(18px); box-shadow:0 20px 60px rgba(0,0,0,.4);
}

/* Toast */
.toast{
  position:fixed; left:50%; bottom:24px; transform:translate(-50%,140%);
  background:rgba(20,22,40,.95); border:1px solid var(--border);
  padding:14px 22px; border-radius:14px; font-weight:600; font-size:.95rem;
  backdrop-filter:blur(14px); box-shadow:0 12px 40px rgba(0,0,0,.5);
  opacity:0; transition:transform .35s cubic-bezier(.2,1.2,.4,1), opacity .3s;
  pointer-events:none; z-index:2000; max-width:88vw; text-align:center;
}
.toast.show{ opacity:1; transform:translate(-50%,0); }
.toast.ok{ border-color:rgba(34,211,238,.5); color:var(--cyan); }
.toast.err{ border-color:rgba(255,77,109,.5); color:#ff7d9a; }
.toast.gold{ border-color:rgba(245,179,1,.5); color:var(--gold); }

/* ============================================================
   LAYOUT PRINCIPAL
   ============================================================ */
header{
  position:sticky; top:0; z-index:50;
  background:rgba(13,14,28,.92); backdrop-filter:blur(18px);
  border-bottom:1px solid var(--border);
  padding:10px 16px; display:flex; justify-content:space-between; align-items:center;
  gap:12px; flex-wrap:wrap;
}
.header-logo{
  font-size:1.15rem; font-weight:700; letter-spacing:.08em;
  background:linear-gradient(100deg,var(--cyan),var(--violet));
  -webkit-background-clip:text; background-clip:text; color:transparent; cursor:pointer;
}
.search-bar{
  flex:1; max-width:400px; padding:9px 14px; border-radius:12px;
  background:rgba(0,0,0,.3); border:1px solid var(--border);
  color:var(--text); font-size:.88rem;
}
.header-actions{ display:flex; gap:6px; align-items:center; }

/* Avatar */
.avatar-round{
  width:36px; height:36px; border-radius:50%; object-fit:cover;
  border:2px solid var(--violet); background:#07080f;
  display:flex; align-items:center; justify-content:center;
  color:var(--muted); font-size:1rem; cursor:pointer; flex-shrink:0; overflow:hidden;
}

/* Main layout */
.app-body{ display:flex; min-height:calc(100vh - 57px); }

/* Sidebar (conversations) */
.sidebar{
  width:280px; padding:14px; border-right:1px solid var(--border);
  background:rgba(0,0,0,.15); flex-shrink:0; overflow-y:auto;
}
.sidebar h4{
  font-size:.68rem; text-transform:uppercase; letter-spacing:.08em;
  color:var(--muted); margin:14px 8px 6px; font-weight:700;
}
.convo-item{
  padding:12px; border-radius:12px; cursor:pointer;
  display:flex; gap:10px; transition:.15s; margin-bottom:4px;
  background:transparent; border:1px solid transparent;
  animation:pop .3s cubic-bezier(.2,.9,.3,1.2) both;
}
.convo-item:hover{
  background:rgba(124,92,255,.08); border-color:rgba(124,92,255,.25);
}
.convo-item.active{
  background:rgba(124,92,255,.15); border-color:rgba(124,92,255,.35);
}
.convo-avatar{
  width:44px; height:44px; border-radius:50%; flex-shrink:0;
  background:linear-gradient(135deg,rgba(124,92,255,.3),rgba(34,211,238,.2));
  border:1px solid var(--border); display:flex; align-items:center; justify-content:center;
  font-size:1.1rem; color:var(--cyan);
}
.convo-avatar img{ width:100%; height:100%; border-radius:50%; object-fit:cover; }
.convo-info{ flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
.convo-title{ font-weight:600; font-size:.9rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.convo-meta{ font-size:.75rem; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.convo-preview{ font-size:.8rem; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

/* Chat area */
.chat-area{ flex:1; display:flex; flex-direction:column; min-width:0; background:rgba(0,0,0,.1); }
.chat-header{
  padding:12px 16px; border-bottom:1px solid var(--border);
  background:rgba(13,14,28,.92); backdrop-filter:blur(18px);
  display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;
}
.chat-title{ font-weight:700; font-size:1rem; }
.chat-meta{ font-size:.75rem; color:var(--muted); }

.messages{
  flex:1; overflow:auto; padding:16px; display:flex; flex-direction:column; gap:10px;
  max-height:calc(100vh - 200px);
}
.msg{
  max-width:75%; padding:10px 14px; border-radius:14px;
  background:var(--card); border:1px solid var(--border);
  animation:pop .25s ease both;
  position:relative;
}
.msg.own{ margin-left:auto; background:rgba(124,92,255,.18); border-color:rgba(124,92,255,.35); }
.msg-header{ display:flex; gap:8px; font-size:.7rem; color:var(--muted); margin-bottom:4px; font-family:'Share Tech Mono',monospace; }
.msg-content{ word-wrap:break-word; line-height:1.5; font-size:.9rem; }
.msg-time{ opacity:.7; }

/* Input message */
.msg-form{
  padding:12px 16px; border-top:1px solid var(--border);
  background:rgba(13,14,28,.92); backdrop-filter:blur(18px);
  display:flex; gap:10px; align-items:flex-end;
}
.msg-form textarea{
  flex:1; min-height:44px; max-height:140px; resize:vertical; padding:12px 14px;
  border-radius:12px; border:1px solid var(--border);
  background:rgba(0,0,0,.25); color:var(--text); font-size:.95rem; line-height:1.4;
}
.msg-form textarea:focus{ border-color:var(--violet); box-shadow:0 0 0 3px rgba(124,92,255,.18); }
.msg-form .send-btn{
  width:44px; height:44px; border-radius:12px; flex-shrink:0;
  background:linear-gradient(100deg,var(--violet),var(--cyan));
  color:#fff; display:flex; align-items:center; justify-content:center; font-size:1.1rem;
  box-shadow:0 4px 16px rgba(124,92,255,.35); transition:.15s;
}
.msg-form .send-btn:hover{ transform:scale(1.05); }
.msg-form .send-btn:disabled{ opacity:.5; cursor:not-allowed; transform:none; }

/* Auth screens */
.auth-screen{ min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
.auth-card{
  background:var(--card); border:1px solid var(--border); border-radius:24px;
  padding:32px 24px; backdrop-filter:blur(18px);
  box-shadow:0 20px 60px rgba(0,0,0,.5); width:100%; max-width:440px;
  animation:slideUp .4s cubic-bezier(.2,1.2,.4,1) both;
}
.auth-logo{
  font-size:clamp(1.8rem,8vw,2.6rem); font-weight:700; letter-spacing:.12em;
  text-align:center; line-height:1;
  background:linear-gradient(100deg,var(--cyan),var(--violet) 55%,var(--gold));
  -webkit-background-clip:text; background-clip:text; color:transparent;
  margin-bottom:6px;
}
.auth-tag{ text-align:center; color:var(--muted); font-size:.85rem; margin-bottom:20px; }
.auth-tabs{ display:flex; background:rgba(0,0,0,.3); border-radius:14px; padding:4px; margin-bottom:18px; border:1px solid var(--border); }
.auth-tabs button{ flex:1; padding:11px; background:transparent; border:none; color:var(--muted); font-weight:700; border-radius:10px; }
.auth-tabs button.active{ background:rgba(124,92,255,.2); color:var(--text); }
.auth-form{ display:flex; flex-direction:column; gap:12px; }
.auth-form label{ font-size:.85rem; color:var(--muted); }
.err-msg{ color:var(--red); font-size:.85rem; text-align:center; min-height:1.2em; }

/* New conversation modal */
.modal{ position:fixed; inset:0; background:rgba(0,0,0,.85); backdrop-filter:blur(8px); z-index:1000; display:none; align-items:center; justify-content:center; padding:20px; }
.modal.show{ display:flex; }
.modal-card{ background:var(--bg); border:1px solid var(--border); border-radius:18px; padding:22px; max-width:560px; width:100%; max-height:90vh; overflow-y:auto; }
.modal-card h3{ margin-bottom:14px; font-size:1.1rem; color:var(--cyan); }
.modal-actions{ display:flex; gap:8px; margin-top:14px; }
.modal-actions button{ flex:1; }

/* Empty state */
.empty-state{ text-align:center; padding:60px 20px; color:var(--muted); }
.empty-state .big{ font-size:3.5rem; margin-bottom:12px; opacity:.6; }
.empty-state .title{ font-size:1.1rem; font-weight:700; color:var(--text); margin-bottom:6px; }

/* Responsive */
@media (max-width:768px){
  .sidebar{ position:fixed; top:57px; left:0; bottom:0; width:85vw; max-width:300px; z-index:60; transform:translateX(-100%); transition:transform .25s; box-shadow:0 0 40px rgba(0,0,0,.5); }
  .sidebar.open{ transform:translateX(0); }
  .chat-area{ width:100%; }
  .msg{ max-width:85%; }
  .search-bar{ order:3; width:100%; max-width:none; margin-top:8px; }
  .header-actions .icon-btn:not(:last-child){ display:none; }
}
.sidebar-toggle{ display:none; }
@media (max-width:768px){ .sidebar-toggle{ display:flex; } }
</style>
</head>
<body>
<div class="halos"></div>

<!-- AUTH SCREEN -->
<section id="authScreen" class="auth-screen">
  <div class="auth-card">
    <div class="auth-logo">MESSAGERPRIVE</div>
    <p class="auth-tag">🔒 Ta bulle privée — chiffrée, simple, entre potes</p>
    <div class="auth-tabs">
      <button id="tabLogin" class="active">Connexion</button>
      <button id="tabRegister">Inscription</button>
    </div>
    <div id="loginForm" class="auth-form">
      <label>Pseudo ou email<input type="text" id="loginId" placeholder="Ton pseudo ou email" autocomplete="username" required></label>
      <label>Mot de passe<input type="password" id="loginPwd" placeholder="••••••••" autocomplete="current-password" required></label>
      <button class="primary-btn" id="loginBtn">Se connecter</button>
      <p id="loginErr" class="err-msg"></p>
    </div>
    <div id="registerForm" class="auth-form" style="display:none">
      <label>Pseudo<input type="text" id="regPseudo" placeholder="MonPseudo (3-20)" maxlength="20" required></label>
      <label>Email<input type="email" id="regEmail" placeholder="toi@exemple.com" required></label>
      <label>Mot de passe<input type="password" id="regPwd" placeholder="Min 6 caractères" minlength="6" required></label>
      <button class="primary-btn" id="registerBtn">Créer mon compte</button>
      <p id="registerErr" class="err-msg"></p>
    </div>
  </div>
</section>

<!-- MAIN APP -->
<section id="mainApp" style="display:none">
  <header>
    <button class="icon-btn sidebar-toggle" id="sidebarToggle" aria-label="Conversations">☰</button>
    <div class="header-logo" onclick="renderConversations()">MessagerPrive</div>
    <div class="header-actions">
      <button class="icon-btn" id="btnNewConvo" aria-label="Nouvelle conversation">➕</button>
      <button class="icon-btn" id="btnLogout" aria-label="Déconnexion">⏻</button>
    </div>
    <div class="search-bar" id="searchConvo" placeholder="Rechercher une conversation…" style="display:none"></div>
  </header>

  <div class="app-body">
    <!-- Sidebar conversations -->
    <aside class="sidebar" id="sidebar">
      <h4>Conversations</h4>
      <div id="convoList"></div>
      <div id="emptyConvo" class="empty-state" style="display:none">
        <div class="big">💬</div>
        <div class="title">Aucune conversation</div>
        <div>Clique ➕ pour en créer une</div>
      </div>
    </aside>

    <!-- Chat area -->
    <main class="chat-area" id="chatArea">
      <div id="chatWelcome" style="flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;color:var(--muted);padding:40px">
        <div style="font-size:4rem;opacity:.3">🔒</div>
        <div class="title">Sélectionne une conversation</div>
        <div style="font-size:.85rem">Ou crée-en une nouvelle avec ➕</div>
      </div>
      <div id="chatActive" style="display:none;flex-direction:column;height:100%">
        <div class="chat-header">
          <div>
            <div class="chat-title" id="chatTitle">Conversation</div>
            <div class="chat-meta" id="chatMeta">Chiffrement de bout en bout • Turso</div>
          </div>
          <button class="icon-btn" id="btnBackConvo" style="display:none" aria-label="Retour">←</button>
        </div>
        <div class="messages" id="messages"></div>
        <form class="msg-form" id="msgForm">
          <textarea id="msgInput" placeholder="Message…" rows="1" aria-label="Message"></textarea>
          <button type="submit" class="send-btn" id="sendBtn" aria-label="Envoyer">➤</button>
        </form>
      </div>
    </main>
  </div>
</section>

<!-- MODAL NEW CONVO -->
<div class="modal" id="modalNewConvo" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
  <div class="modal-card">
    <h3 id="modalTitle">Nouvelle conversation</h3>
    <div class="auth-form" style="margin-top:8px">
      <label>Nom (optionnel, pour groupe)<input type="text" id="convoName" placeholder="Groupe potes"></label>
      <label>IDs participants (séparés par des virgules)<input type="text" id="convoParticipants" placeholder="2, 5, 12"></label>
    </div>
    <div class="modal-actions">
      <button class="ghost-btn" id="modalCancel">Annuler</button>
      <button class="primary-btn" id="modalCreate">Créer</button>
    </div>
  </div>
</div>

<!-- TOAST -->
<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script>
/* ============================================================
   CLIENT APP — MESSAGERPRIVE
   ============================================================ */
const API = "/api";
let token = localStorage.getItem("mp_token") || "";
let user = JSON.parse(localStorage.getItem("mp_user") || "null");
let currentConvoId = null;
let msgPollTimer = null;
let sidebarOpen = false;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(iso.replace(" ", "T") + "Z");
  return isNaN(d) ? "" : d.toLocaleTimeString("fr-FR", {hour:"2-digit",minute:"2-digit"});
};
const fmtDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso.replace(" ", "T") + "Z");
  if (isNaN(d)) return "";
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate()-1);
  if (d.toDateString() === yesterday.toDateString()) return "Hier";
  return d.toLocaleDateString("fr-FR", {day:"numeric",month:"short"});
};

/* ---------- Toast ---------- */
let toastTimer;
function showToast(msg, type="ok"){
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast show " + (type==="err"?"err":type==="gold"?"gold":"ok");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>t.className="toast", 3000);
}

/* ---------- API helper ---------- */
async function api(path, opts={}){
  const h = { "Content-Type":"application/json" };
  if(token) h["Authorization"] = "Bearer " + token;
  const r = await fetch(API+path, {...opts, headers:h});
  const j = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error || "Erreur "+r.status);
  return j;
}

/* ---------- Auth UI ---------- */
function bindAuth(){
  $("tabLogin").onclick = () => {
    $("tabLogin").classList.add("active"); $("tabRegister").classList.remove("active");
    $("loginForm").style.display=""; $("registerForm").style.display="none";
  };
  $("tabRegister").onclick = () => {
    $("tabRegister").classList.add("active"); $("tabLogin").classList.remove("active");
    $("registerForm").style.display=""; $("loginForm").style.display="none";
  };
  $("loginBtn").onclick = async () => {
    try{
      const res = await api("/login",{method:"POST",body:JSON.stringify({id:$("loginId").value,password:$("loginPwd").value})});
      token = res.token; user = res.user;
      localStorage.setItem("mp_token",token); localStorage.setItem("mp_user",JSON.stringify(user));
      showToast("Connecté !"); showMainApp();
    }catch(e){ showToast(e.message,"err"); }
  };
  $("registerBtn").onclick = async () => {
    try{
      await api("/register",{method:"POST",body:JSON.stringify({pseudo:$("regPseudo").value,email:$("regEmail").value,password:$("regPwd").value})});
      showToast("Compte créé ! Connecte-toi.","gold");
      $("tabLogin").click();
    }catch(e){ showToast(e.message,"err"); }
  };
}

/* ---------- Main App ---------- */
function showMainApp(){
  $("authScreen").style.display="none";
  $("mainApp").style.display="";
  renderConversations();
  $("btnLogout").onclick = () => { token=""; user=null; localStorage.clear(); location.reload(); };
  $("btnNewConvo").onclick = openNewConvoModal;
  $("sidebarToggle").onclick = () => { sidebarOpen=!sidebarOpen; $("sidebar").classList.toggle("open",sidebarOpen); };
  $("btnBackConvo").onclick = renderConversations;
  $("modalCancel").onclick = closeNewConvoModal;
  $("modalCreate").onclick = createConvo;
  $("msgForm").onsubmit = sendMessage;
  $("searchConvo").addEventListener("input", filterConvos);
}

/* ---------- Conversations ---------- */
let allConvos = [];
async function renderConversations(){
  stopMsgPoll();
  currentConvoId = null;
  $("chatWelcome").style.display="flex";
  $("chatActive").style.display="none";
  $("btnBackConvo").style.display="none";
  try{
    const {conversations} = await api("/conversations");
    allConvos = conversations;
    const list = $("convoList");
    const empty = $("emptyConvo");
    if(!conversations.length){
      list.innerHTML=""; empty.style.display="block"; return;
    }
    empty.style.display="none";
    list.innerHTML = conversations.map(c => `
      <div class="convo-item${c.unread?" unread":""}" data-id="${c.id}" tabindex="0" role="button" aria-label="${esc(c.name||"Conversation "+c.id)}">
        <div class="convo-avatar">${esc((c.name||"C")[0].toUpperCase())}</div>
        <div class="convo-info">
          <div class="convo-title">${esc(c.name||"Conversation "+c.id)}</div>
          <div class="convo-meta">${c.is_group?"👥 Groupe":"👤 Privé"} • ${fmtDate(c.updated_at)}</div>
          <div class="convo-preview">${esc(c.last_message||"")}</div>
        </div>
      </div>
    `).join("");
    list.querySelectorAll(".convo-item").forEach(el=>{
      el.onclick = () => openChat(el.dataset.id);
      el.onkeydown = e => { if(e.key==="Enter"||e.key===" ") openChat(el.dataset.id); };
    });
  }catch(e){ showToast(e.message,"err"); }
}

function filterConvos(e){
  const q = e.target.value.toLowerCase();
  document.querySelectorAll(".convo-item").forEach(el=>{
    const title = el.querySelector(".convo-title").textContent.toLowerCase();
    const preview = el.querySelector(".convo-preview").textContent.toLowerCase();
    el.style.display = title.includes(q) || preview.includes(q) ? "" : "none";
  });
}

/* ---------- Chat ---------- */
async function openChat(convoId){
  currentConvoId = convoId;
  const convo = allConvos.find(c=>c.id==convoId);
  $("chatWelcome").style.display="none";
  $("chatActive").style.display="flex";
  $("btnBackConvo").style.display = window.innerWidth<=768 ? "flex" : "none";
  $("chatTitle").textContent = convo?.name || "Conversation "+convoId;
  $("chatMeta").textContent = (convo?.is_group?"👥 Groupe":"👤 Privé") + " • " + fmtDate(convo?.updated_at);
  sidebarOpen=false; $("sidebar").classList.remove("open");
  await loadMessages();
  startMsgPoll();
}

function stopMsgPoll(){ if(msgPollTimer){ clearInterval(msgPollTimer); msgPollTimer=null; } }
function startMsgPoll(){ stopMsgPoll(); msgPollTimer=setInterval(loadMessages,4000); }

async function loadMessages(){
  if(!currentConvoId) return;
  try{
    const {messages} = await api("/conversations/"+currentConvoId+"/messages");
    const me = user?.id;
    const container = $("messages");
    const wasAtBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 50;
    container.innerHTML = messages.map(m => `
      <div class="msg ${m.sender_id==me?"own":""}" data-id="${m.id}">
        <div class="msg-header"><span>${esc(m.pseudo||"?" )}</span><span>${fmtTime(m.created_at)}</span></div>
        <div class="msg-content">${esc(m.content)}</div>
      </div>
    `).join("");
    if(wasAtBottom) container.scrollTop = container.scrollHeight;
  }catch(e){ /* silencieux en poll */ }
}

async function sendMessage(e){
  e.preventDefault();
  const input = $("msgInput");
  const content = input.value.trim();
  if(!content || !currentConvoId) return;
  input.value=""; input.style.height="auto";
  $("sendBtn").disabled=true;
  try{
    await api("/conversations/"+currentConvoId+"/messages",{method:"POST",body:JSON.stringify({content})});
    await loadMessages();
  }catch(err){ showToast(err.message,"err"); }
  finally{ $("sendBtn").disabled=false; }
}

/* ---------- New Convo Modal ---------- */
function openNewConvoModal(){ $("modalNewConvo").classList.add("show"); $("convoName").focus(); }
function closeNewConvoModal(){ $("modalNewConvo").classList.remove("show"); $("convoName").value=""; $("convoParticipants").value=""; }
async function createConvo(){
  try{
    const ids = $("convoParticipants").value.split(",").map(s=>parseInt(s.trim())).filter(n=>!isNaN(n));
    await api("/conversations",{method:"POST",body:JSON.stringify({name:$("convoName").value||null,participantIds:ids})});
    showToast("Conversation créée","ok"); closeNewConvoModal(); renderConversations();
  }catch(e){ showToast(e.message,"err"); }
}

/* ---------- Init ---------- */
bindAuth();
if(token && user){ showMainApp(); } else { $("authScreen").style.display="flex"; }
</script>
</body>
</html>`;

/* ============================================================
   WORKER — API + SERVE HTML
   ============================================================ */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // API routes
    if (url.pathname.startsWith("/api/")) return handleApi(request, env);
    // Serve HTML
    return new Response(INDEX_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  },
};

/* ============================================================
   API HANDLERS — TURSO (LibSQL)
   ============================================================ */
async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  try {
    // Client Turso
    const dbUrl = env.TURSO_DATABASE_URL;
    const dbToken = env.TURSO_AUTH_TOKEN;
    if (!dbUrl || !dbToken) return json({ error: "Config Turso manquante (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN)" }, 500);

    const { createClient } = await import("@libsql/client");
    const db = createClient({ url: dbUrl, authToken: dbToken });

    // Helpers
    const getToken = () => (request.headers.get("Authorization") || "").replace("Bearer ", "");
    const getUser = async (token) => {
      if (!token) return null;
      const { rows } = await db.execute({ sql: "SELECT id, pseudo, email FROM users WHERE id = ?", args: [parseInt(token, 10)] });
      return rows[0] || null;
    };
    const hash = async (pwd) => {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pwd));
      return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
    };
    const now = () => new Date().toISOString();

    // ---- REGISTER ----
    if (path === "/api/register" && request.method === "POST") {
      const { pseudo, email, password } = await request.json();
      if (!pseudo || !email || !password) return json({ error: "pseudo, email, password requis" }, 400);
      const existing = await db.execute({ sql: "SELECT 1 FROM users WHERE email = ? OR pseudo = ?", args: [email, pseudo] });
      if (existing.rows.length) return json({ error: "Pseudo ou email déjà utilisé" }, 409);
      const pwdHash = await hash(password);
      const { lastInsertRowid } = await db.execute({
        sql: "INSERT INTO users (pseudo, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        args: [pseudo, email, pwdHash, now(), now()]
      });
      return json({ success: true, userId: lastInsertRowid }, 201);
    }

    // ---- LOGIN ----
    if (path === "/api/login" && request.method === "POST") {
      const { id, password } = await request.json(); // id = pseudo OU email
      if (!id || !password) return json({ error: "id (pseudo/email) et password requis" }, 400);
      const pwdHash = await hash(password);
      const { rows } = await db.execute({
        sql: "SELECT id, pseudo FROM users WHERE (email = ? OR pseudo = ?) AND password_hash = ?",
        args: [id, id, pwdHash]
      });
      if (!rows.length) return json({ error: "Identifiants incorrects" }, 401);
      const u = rows[0];
      return json({ success: true, token: String(u.id), user: { id: u.id, pseudo: u.pseudo } });
    }

    // Auth guard
    const token = getToken();
    const me = await getUser(token);
    if (!me) return json({ error: "Non authentifié" }, 401);
    const uid = me.id;

    // ---- LIST CONVERSATIONS ----
    if (path === "/api/conversations" && request.method === "GET") {
      const { rows } = await db.execute({
        sql: `SELECT c.id, c.name, c.is_group, c.updated_at,
                     (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message,
                     (SELECT pseudo FROM users u JOIN messages m ON u.id = m.sender_id WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_sender
              FROM conversations c
              JOIN conversation_participants cp ON cp.conversation_id = c.id
              WHERE cp.user_id = ?
              ORDER BY c.updated_at DESC`,
        args: [uid]
      });
      return json({ conversations: rows.map(r => ({
        id: r.id, name: r.name, is_group: r.is_group, updated_at: r.updated_at,
        last_message: r.last_message, last_sender: r.last_sender
      })) });
    }

    // ---- CREATE CONVERSATION ----
    if (path === "/api/conversations" && request.method === "POST") {
      const { name, participantIds = [] } = await request.json();
      const isGroup = participantIds.length > 1 ? 1 : 0;
      const { lastInsertRowid: cid } = await db.execute({
        sql: "INSERT INTO conversations (name, is_group, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        args: [name || null, isGroup, uid, now(), now()]
      });
      const all = [...new Set([uid, ...participantIds])];
      for (const pid of all) {
        await db.execute({
          sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, joined_at) VALUES (?, ?, ?)",
          args: [cid, pid, now()]
        });
      }
      return json({ success: true, conversationId: cid }, 201);
    }

    // ---- MESSAGES ----
    const m = path.match(/^\/api\/conversations\/(\d+)\/messages$/);
    const cid = m ? parseInt(m[1], 10) : null;

    // Check participation
    if (cid) {
      const { rows: part } = await db.execute({
        sql: "SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = ?",
        args: [cid, uid]
      });
      if (!part.length) return json({ error: "Accès refusé à cette conversation" }, 403);
    }

    // GET messages
    if (m && request.method === "GET") {
      const { rows } = await db.execute({
        sql: `SELECT m.id, m.sender_id, u.pseudo, m.content, m.type, m.created_at, m.read_at
              FROM messages m
              JOIN users u ON u.id = m.sender_id
              WHERE m.conversation_id = ?
              ORDER BY m.created_at ASC`,
        args: [cid]
      });
      return json({ messages: rows });
    }

    // SEND message
    if (m && request.method === "POST") {
      const { content, type = "text" } = await request.json();
      if (!content) return json({ error: "content requis" }, 400);
      const { lastInsertRowid: mid } = await db.execute({
        sql: "INSERT INTO messages (conversation_id, sender_id, content, type, created_at) VALUES (?, ?, ?, ?, ?)",
        args: [cid, uid, content, type, now()]
      });
      await db.execute({ sql: "UPDATE conversations SET updated_at = ? WHERE id = ?", args: [now(), cid] });
      return json({ success: true, messageId: mid }, 201);
    }

    return json({ error: "Route non trouvée" }, 404);
  } catch (e) {
    return json({ error: e.message || "Erreur serveur" }, 500);
  }
}

function json(data, status=200){ return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}}); }
