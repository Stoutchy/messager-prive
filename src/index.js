/**
 * MessagerPrive — Cloudflare Worker (Entry Point)
 * - Sert index.html, manifest.json, sw.js (PWA)
 * - REST API /api/* : auth, conversations, groupes, clés E2E, push subscriptions
 * - Upgrade WebSocket vers Durable Object ChatDO (temps réel)
 * - Crypto E2E : X25519 (key agreement) + HKDF-SHA256 + AES-GCM
 */

import { ChatDO } from "./ChatDO.js";

// ============================================================
// STATIC ASSETS (inline)
// ============================================================

const INDEX_HTML = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<title>MessagerPrive</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0d0e1c">
<meta name="description" content="Messagerie privée chiffrée de bout en bout">
<link rel="manifest" href="/manifest.json">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&family=Share+Tech+Mono&display=swap" rel="stylesheet">
<style>
/* ============================================================
   DESIGN SYSTEM REALCLOUD (identique à avant)
   ============================================================ */
:root{
  --bg:#0d0e1c; --violet:#7c5cff; --cyan:#22d3ee; --gold:#f5b301;
  --card:rgba(255,255,255,.045); --border:rgba(255,255,255,.09);
  --text:#eef0ff; --muted:#8b8fb0; --red:#ff4d6d; --green:#22c55e;
}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
@keyframes float{0%,100%{transform:translate(0,0) scale(1)}50%{transform:translate(5vw,4vw) scale(1.1)}}
@keyframes pop{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes slideUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
html,body{height:100%}
body{font-family:'Rajdhani',system-ui,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;overflow-x:hidden;-webkit-font-smoothing:antialiased}
.halos{position:fixed;inset:0;z-index:-1;overflow:hidden;pointer-events:none}
.halos::before,.halos::after{content:'';position:absolute;width:70vw;height:70vw;border-radius:50%;filter:blur(100px);opacity:.35;animation:float 18s ease-in-out infinite}
.halos::before{background:radial-gradient(circle,var(--violet),transparent 70%);top:-25vw;left:-20vw}
.halos::after{background:radial-gradient(circle,var(--cyan),transparent 70%);bottom:-30vw;right:-20vw;animation-delay:-9s}
::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-track{background:transparent}::-webkit-scrollbar-thumb{background:rgba(124,92,255,.35);border-radius:4px;border:2px solid var(--bg)}::-webkit-scrollbar-thumb:hover{background:var(--violet)}
::selection{background:rgba(124,92,255,.35);color:var(--text)}:focus-visible{outline:2px solid var(--violet);outline-offset:2px;border-radius:4px}
input,button,textarea,select{font-family:inherit}
input[type=text],input[type=password],input[type=email],textarea,select{width:100%;padding:14px 16px;border-radius:14px;border:1px solid var(--border);background:rgba(0,0,0,.25);color:var(--text);font-size:1rem;font-weight:500;transition:.2s}
input:focus,textarea:focus,select:focus{border-color:var(--violet);box-shadow:0 0 0 3px rgba(124,92,255,.18)}
button{font-weight:700;letter-spacing:.03em;cursor:pointer;border:none;border-radius:14px;font-size:1rem;transition:.2s}
.primary-btn{width:100%;padding:16px;color:#fff;background:linear-gradient(100deg,var(--violet),var(--cyan));box-shadow:0 8px 26px rgba(124,92,255,.4)}
.primary-btn:hover:not(:disabled){transform:translateY(-2px)}.primary-btn:disabled{opacity:.5;cursor:not-allowed}
.ghost-btn{padding:10px 16px;background:transparent;border:1px solid var(--border);color:var(--muted);font-size:.9rem;border-radius:12px}
.ghost-btn:hover{color:var(--text);border-color:var(--violet);background:rgba(124,92,255,.1)}
.danger-btn{background:rgba(255,77,109,.15);color:var(--red);border:1px solid rgba(255,77,109,.35);padding:10px 16px;border-radius:12px;font-size:.9rem}
.danger-btn:hover{background:rgba(255,77,109,.25)}
.icon-btn{width:36px;height:36px;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid var(--border);color:var(--text);display:flex;align-items:center;justify-content:center;font-size:.95rem;cursor:pointer;position:relative}
.icon-btn:hover{background:rgba(124,92,255,.15);border-color:var(--violet)}
.icon-btn .badge{position:absolute;top:-4px;right:-4px;background:var(--red);color:#fff;font-size:.6rem;font-weight:700;min-width:16px;height:16px;border-radius:8px;display:flex;align-items:center;justify-content:center;padding:0 4px;border:2px solid var(--bg)}
.card{background:var(--card);border:1px solid var(--border);border-radius:16px;backdrop-filter:blur(18px);box-shadow:0 20px 60px rgba(0,0,0,.4)}
.toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,140%);background:rgba(20,22,40,.95);border:1px solid var(--border);padding:14px 22px;border-radius:14px;font-weight:600;font-size:.95rem;backdrop-filter:blur(14px);box-shadow:0 12px 40px rgba(0,0,0,.5);opacity:0;transition:transform .35s cubic-bezier(.2,1.2,.4,1),opacity .3s;pointer-events:none;z-index:2000;max-width:88vw;text-align:center}
.toast.show{opacity:1;transform:translate(-50%,0)}.toast.ok{border-color:rgba(34,211,238,.5);color:var(--cyan)}.toast.err{border-color:rgba(255,77,109,.5);color:#ff7d9a}.toast.gold{border-color:rgba(245,179,1,.5);color:var(--gold)}
header{position:sticky;top:0;z-index:50;background:rgba(13,14,28,.92);backdrop-filter:blur(18px);border-bottom:1px solid var(--border);padding:10px 16px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.header-logo{font-size:1.15rem;font-weight:700;letter-spacing:.08em;background:linear-gradient(100deg,var(--cyan),var(--violet));-webkit-background-clip:text;background-clip:text;color:transparent;cursor:pointer}
.search-bar{flex:1;max-width:400px;padding:9px 14px;border-radius:12px;background:rgba(0,0,0,.3);border:1px solid var(--border);color:var(--text);font-size:.88rem}
.header-actions{display:flex;gap:6px;align-items:center}
.avatar-round{width:36px;height:36px;border-radius:50%;object-fit:cover;border:2px solid var(--violet);background:#07080f;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:1rem;cursor:pointer;flex-shrink:0;overflow:hidden}
.app-body{display:flex;min-height:calc(100vh - 57px)}
.sidebar{width:280px;padding:14px;border-right:1px solid var(--border);background:rgba(0,0,0,.15);flex-shrink:0;overflow-y:auto}
.sidebar h4{font-size:.68rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:14px 8px 6px;font-weight:700}
.convo-item{padding:12px;border-radius:12px;cursor:pointer;display:flex;gap:10px;transition:.15s;margin-bottom:4px;background:transparent;border:1px solid transparent;animation:pop .3s cubic-bezier(.2,.9,.3,1.2) both}
.convo-item:hover{background:rgba(124,92,255,.08);border-color:rgba(124,92,255,.25)}
.convo-item.active{background:rgba(124,92,255,.15);border-color:rgba(124,92,255,.35)}
.convo-avatar{width:44px;height:44px;border-radius:50%;flex-shrink:0;background:linear-gradient(135deg,rgba(124,92,255,.3),rgba(34,211,238,.2));border:1px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:1.1rem;color:var(--cyan)}
.convo-avatar img{width:100%;height:100%;border-radius:50%;object-fit:cover}
.convo-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.convo-title{font-weight:600;font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.convo-meta{font-size:.75rem;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.convo-preview{font-size:.8rem;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chat-area{flex:1;display:flex;flex-direction:column;min-width:0;background:rgba(0,0,0,.1)}
.chat-header{padding:12px 16px;border-bottom:1px solid var(--border);background:rgba(13,14,28,.92);backdrop-filter:blur(18px);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.chat-title{font-weight:700;font-size:1rem}.chat-meta{font-size:.75rem;color:var(--muted)}
.messages{flex:1;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:10px}
.msg{max-width:75%;padding:10px 14px;border-radius:14px;background:var(--card);border:1px solid var(--border);animation:pop .25s ease both;position:relative}
.msg.own{margin-left:auto;background:rgba(124,92,255,.18);border-color:rgba(124,92,255,.35)}
.msg-header{display:flex;gap:8px;font-size:.7rem;color:var(--muted);margin-bottom:4px;font-family:'Share Tech Mono',monospace}
.msg-content{word-wrap:break-word;line-height:1.5;font-size:.9rem}.msg-time{opacity:.7}
.msg-form{padding:12px 16px;border-top:1px solid var(--border);background:rgba(13,14,28,.92);backdrop-filter:blur(18px);display:flex;gap:10px;align-items:flex-end}
.msg-form textarea{flex:1;min-height:44px;max-height:140px;resize:vertical;padding:12px 14px;border-radius:12px;border:1px solid var(--border);background:rgba(0,0,0,.25);color:var(--text);font-size:.95rem;line-height:1.4}
.msg-form textarea:focus{border-color:var(--violet);box-shadow:0 0 0 3px rgba(124,92,255,.18)}
.msg-form .send-btn{width:44px;height:44px;border-radius:12px;flex-shrink:0;background:linear-gradient(100deg,var(--violet),var(--cyan));color:#fff;display:flex;align-items:center;justify-content:center;font-size:1.1rem;box-shadow:0 4px 16px rgba(124,92,255,.35);transition:.15s}
.msg-form .send-btn:hover{transform:scale(1.05)}.msg-form .send-btn:disabled{opacity:.5;cursor:not-allowed;transform:none}
.auth-screen{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.auth-card{background:var(--card);border:1px solid var(--border);border-radius:24px;padding:32px 24px;backdrop-filter:blur(18px);box-shadow:0 20px 60px rgba(0,0,0,.5);width:100%;max-width:440px;animation:slideUp .4s cubic-bezier(.2,1.2,.4,1) both}
.auth-logo{font-size:clamp(1.8rem,8vw,2.6rem);font-weight:700;letter-spacing:.12em;text-align:center;line-height:1;background:linear-gradient(100deg,var(--cyan),var(--violet) 55%,var(--gold));-webkit-background-clip:text;background-clip:text;color:transparent;margin-bottom:6px}
.auth-tag{text-align:center;color:var(--muted);font-size:.85rem;margin-bottom:20px}
.auth-tabs{display:flex;background:rgba(0,0,0,.3);border-radius:14px;padding:4px;margin-bottom:18px;border:1px solid var(--border)}
.auth-tabs button{flex:1;padding:11px;background:transparent;border:none;color:var(--muted);font-weight:700;border-radius:10px}
.auth-tabs button.active{background:rgba(124,92,255,.2);color:var(--text)}
.auth-form{display:flex;flex-direction:column;gap:12px}
.auth-form label{font-size:.85rem;color:var(--muted)}
.err-msg{color:var(--red);font-size:.85rem;text-align:center;min-height:1.2em}
.modal{position:fixed;inset:0;background:rgba(0,0,0,.85);backdrop-filter:blur(8px);z-index:1000;display:none;align-items:center;justify-content:center;padding:20px}
.modal.show{display:flex}
.modal-card{background:var(--bg);border:1px solid var(--border);border-radius:18px;padding:22px;max-width:560px;width:100%;max-height:90vh;overflow-y:auto}
.modal-card h3{margin-bottom:14px;font-size:1.1rem;color:var(--cyan)}
.modal-actions{display:flex;gap:8px;margin-top:14px}
.modal-actions button{flex:1}
.empty-state{text-align:center;padding:60px 20px;color:var(--muted)}
.empty-state .big{font-size:3.5rem;margin-bottom:12px;opacity:.6}
.empty-state .title{font-size:1.1rem;font-weight:700;color:var(--text);margin-bottom:6px}
@media (max-width:768px){
  .sidebar{position:fixed;top:57px;left:0;bottom:0;width:85vw;max-width:300px;z-index:60;transform:translateX(-100%);transition:transform .25s;box-shadow:0 0 40px rgba(0,0,0,.5)}
  .sidebar.open{transform:translateX(0)}
  .chat-area{width:100%}.msg{max-width:85%}
  .search-bar{order:3;width:100%;max-width:none;margin-top:8px}
  .header-actions .icon-btn:not(:last-child){display:none}
}
.sidebar-toggle{display:none}@media (max-width:768px){.sidebar-toggle{display:flex}}
/* Group modal */
.group-modal .member{display:flex;align-items:center;gap:10px;padding:8px;border-radius:10px;background:rgba(255,255,255,.03);margin-bottom:6px}
.group-modal .member .role{font-size:.7rem;padding:2px 8px;border-radius:99px;background:rgba(124,92,255,.2);color:var(--cyan);font-weight:700}
.group-modal .member.pending .role{background:rgba(245,179,1,.2);color:var(--gold)}
</style>
</head>
<body>
<div class="halos"></div>

<!-- AUTH -->
<section id="authScreen" class="auth-screen">
  <div class="auth-card">
    <div class="auth-logo">MESSAGERPRIVE</div>
    <p class="auth-tag">🔒 Chiffrement de bout en bout • Temps réel • Open Source</p>
    <div class="auth-tabs"><button id="tabLogin" class="active">Connexion</button><button id="tabRegister">Inscription</button></div>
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
      <button class="icon-btn" id="btnSettings" aria-label="Paramètres">⚙️</button>
      <button class="icon-btn" id="btnLogout" aria-label="Déconnexion">⏻</button>
    </div>
    <input type="search" class="search-bar" id="searchConvo" placeholder="Rechercher…" style="display:none">
  </header>
  <div class="app-body">
    <aside class="sidebar" id="sidebar">
      <h4>Conversations</h4>
      <div id="convoList"></div>
      <div id="emptyConvo" class="empty-state" style="display:none"><div class="big">💬</div><div class="title">Aucune conversation</div><div>Clique ➕ pour commencer</div></div>
    </aside>
    <main class="chat-area" id="chatArea">
      <div id="chatWelcome" style="flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;color:var(--muted);padding:40px"><div style="font-size:4rem;opacity:.3">🔒</div><div class="title">Sélectionne une conversation</div><div style="font-size:.85rem">Ou crée-en une avec ➕</div></div>
      <div id="chatActive" style="display:none;flex-direction:column;height:100%">
        <div class="chat-header"><div><div class="chat-title" id="chatTitle">Conversation</div><div class="chat-meta" id="chatMeta">E2E chiffré • Temps réel</div></div><button class="icon-btn" id="btnBackConvo" style="display:none" aria-label="Retour">←</button><button class="icon-btn" id="btnGroupInfo" style="display:none" aria-label="Info groupe">ℹ️</button></div>
        <div class="messages" id="messages"></div>
        <form class="msg-form" id="msgForm"><textarea id="msgInput" placeholder="Message…" rows="1" aria-label="Message"></textarea><button type="submit" class="send-btn" id="sendBtn" aria-label="Envoyer">➤</button></form>
      </div>
    </main>
  </div>
</section>

<!-- MODAL NEW CONVO -->
<div class="modal" id="modalNewConvo" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
  <div class="modal-card"><h3 id="modalTitle">Nouvelle conversation</h3>
  <div class="auth-form" style="margin-top:8px"><label>Nom (optionnel, groupe)<input type="text" id="convoName" placeholder="Groupe potes"></label><label>IDs participants (virgules)<input type="text" id="convoParticipants" placeholder="2, 5, 12"></label></div>
  <div class="modal-actions"><button class="ghost-btn" id="modalCancel">Annuler</button><button class="primary-btn" id="modalCreate">Créer</button></div></div>
</div>

<!-- MODAL GROUP INFO -->
<div class="modal group-modal" id="modalGroupInfo" role="dialog" aria-modal="true" aria-labelledby="groupInfoTitle">
  <div class="modal-card"><h3 id="groupInfoTitle">Info du groupe</h3>
  <div class="auth-form" style="margin-top:8px"><label>Nom du groupe<input type="text" id="groupName"></label><label>Photo (URL)<input type="text" id="groupAvatar" placeholder="https://..."></label></div>
  <h4 style="margin:16px 0 8px;color:var(--muted);font-size:.8rem;text-transform:uppercase">Membres</h4>
  <div id="groupMembers" style="max-height:300px;overflow:auto"></div>
  <div class="auth-form"><label>Ajouter membre (ID)<input type="text" id="addMemberId" placeholder="12"></label></div>
  <div class="modal-actions"><button class="ghost-btn" id="groupClose">Fermer</button><button class="danger-btn" id="groupLeave">Quitter</button><button class="primary-btn" id="groupSave">Sauvegarder</button></div></div>
</div>

<!-- MODAL SETTINGS -->
<div class="modal" id="modalSettings" role="dialog" aria-modal="true">
  <div class="modal-card"><h3>Paramètres</h3>
  <div class="auth-form" style="margin-top:8px">
    <label>Pseudo<input type="text" id="setPseudo"></label>
    <label>Email<input type="email" id="setEmail"></label>
    <label>Nouveau mot de passe (laisser vide pour ne pas changer)<input type="password" id="setNewPwd" placeholder="Min 6 caractères"></label>
    <label>Clé publique E2E (base64, auto-générée si vide)<input type="text" id="setPubkey" placeholder="Générée automatiquement"></label>
  </div>
  <div class="modal-actions"><button class="ghost-btn" id="settingsClose">Fermer</button><button class="primary-btn" id="settingsSave">Sauvegarder</button>
  <button class="danger-btn" id="settingsDelete">Supprimer mon compte</button></div></div>
</div>

<!-- TOAST -->
<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script>
/* ============================================================
   CLIENT APP — MESSAGERPRIVE (E2E + WebSocket + PWA)
   ============================================================ */
const API = "/api";
let token = localStorage.getItem("mp_token") || "";
let user = JSON.parse(localStorage.getItem("mp_user") || "null");
let currentConvoId = null;
let ws = null;
let wsReconnectTimer = null;
let sidebarOpen = false;
let cryptoKeys = { identity: null, signing: null }; // stocké en mémoire

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const ub64 = (str) => new Uint8Array(atob(str).split('').map(c=>c.charCodeAt(0)));
const fmtTime = (iso) => { if(!iso) return ""; const d=new Date(iso.replace(" ","T")+"Z"); return isNaN(d)?"":d.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}); };
const fmtDate = (iso) => { if(!iso) return ""; const d=new Date(iso.replace(" ","T")+"Z"); if(isNaN(d)) return ""; const t=new Date(); if(d.toDateString()===t.toDateString()) return "Aujourd'hui"; const y=new Date(t); y.setDate(y.getDate()-1); if(d.toDateString()===y.toDateString()) return "Hier"; return d.toLocaleDateString("fr-FR",{day:"numeric",month:"short"}); };

/* ---------- Toast ---------- */
let toastTimer;
function showToast(msg, type="ok"){ const t=$("toast"); t.textContent=msg; t.className="toast show "+(type==="err"?"err":type==="gold"?"gold":"ok"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.className="toast",3000); }

/* ---------- API Helper ---------- */
async function api(path, opts={}){ const h={"Content-Type":"application/json"}; if(token) h["Authorization"]="Bearer "+token; const r=await fetch(API+path,{...opts,headers:h}); const j=await r.json().catch(()=>({})); if(!r.ok) throw new Error(j.error||"Erreur "+r.status); return j; }

/* ---------- Crypto E2E (Web Crypto API) ---------- */
// Génère paire de clés X25519 (key agreement)
async function generateIdentityKey() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "X25519" }, true, ["deriveKey", "deriveBits"]);
  const pub = b64(await crypto.subtle.exportKey("raw", publicKey));
  const priv = b64(await crypto.subtle.exportKey("raw", privateKey));
  return { publicKey: pub, privateKey: priv, pubKeyObj: publicKey, privKeyObj: privateKey };
}

// Dérive clé de conversation (HKDF-SHA256) depuis shared secret
async function deriveConversationKey(sharedSecret, salt, info) {
  const baseKey = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(info) }, baseKey, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

// Chiffre message (AES-GCM)
async function encryptMessage(key, plaintext, associatedData) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(associatedData || "") }, key, new TextEncoder().encode(plaintext));
  return { ciphertext: b64(new Uint8Array(enc)), nonce: b64(iv) };
}

// Déchiffre message
async function decryptMessage(key, ciphertext, nonce, associatedData) {
  try {
    const dec = await crypto.subtle.decrypt({ name: "AES-GCM", iv: ub64(nonce), additionalData: new TextEncoder().encode(associatedData || "") }, key, ub64(ciphertext));
    return new TextDecoder().decode(dec);
  } catch { return null; }
}

// Charge/clé identity depuis serveur ou localStorage
async function loadIdentityKey() {
  if (cryptoKeys.identity) return cryptoKeys.identity;
  // Essaie localStorage d'abord
  const stored = localStorage.getItem("mp_identity_key");
  if (stored) {
    const { publicKey, privateKey } = JSON.parse(stored);
    const pubKeyObj = await crypto.subtle.importKey("raw", ub64(publicKey), { name: "ECDH", namedCurve: "X25519" }, false, []);
    const privKeyObj = await crypto.subtle.importKey("raw", ub64(privateKey), { name: "ECDH", namedCurve: "X25519" }, true, ["deriveKey", "deriveBits"]);
    cryptoKeys.identity = { publicKey, privateKey, pubKeyObj, privKeyObj };
    return cryptoKeys.identity;
  }
  // Sinon récupère du serveur (public key seulement, private générée côté client)
  // Pour simplifier : on génère si absent
  const keys = await generateIdentityKey();
  localStorage.setItem("mp_identity_key", JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }));
  cryptoKeys.identity = keys;
  // Envoie la clé publique au serveur
  await api("/keys/identity", { method: "POST", body: JSON.stringify({ public_key: keys.publicKey }) });
  return keys;
}

// Récupère clé publique d'un user
async function getUserPublicKey(userId) {
  const res = await api("/keys/identity/" + userId);
  return res.public_key;
}

// Dérive clé partagée avec un autre user (ECDH)
async function deriveSharedKey(myPrivKeyObj, theirPubKeyB64) {
  const theirPubKey = await crypto.subtle.importKey("raw", ub64(theirPubKeyB64), { name: "ECDH", namedCurve: "X25519" }, false, []);
  return crypto.subtle.deriveBits({ name: "ECDH", public: theirPubKey }, myPrivKeyObj, 256);
}

/* ---------- WebSocket (Durable Object) ---------- */
function connectWS(convoId) {
  if (ws && ws.readyState === 1) { ws.close(); }
  const url = new URL("/api/conversations/" + convoId + "/ws?token=" + token, location.origin);
  url.protocol = url.protocol.replace("http", "ws");
  ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";

  ws.onopen = () => { console.log("WS connected"); };
  ws.onmessage = (event) => handleWSMessage(JSON.parse(event.data));
  ws.onclose = () => {
    console.log("WS closed, reconnect in 3s");
    wsReconnectTimer = setTimeout(() => connectWS(convoId), 3000);
  };
  ws.onerror = (e) => { console.error("WS error", e); };
}

function sendWS(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

function handleWSMessage(msg) {
  switch (msg.type) {
    case "message": onWSMessage(msg); break;
    case "history": onWSHistory(msg.messages); break;
    case "participants": onWSParticipants(msg.list); break;
    case "presence": onWSPresence(msg); break;
    case "typing": onWSTyping(msg); break;
    case "read": onWSRead(msg); break;
    case "pong": break;
  }
}

async function onWSMessage(msg) {
  // msg: { id, tempId, senderId, senderPseudo, content_encrypted, msgType, createdAt }
  // Déchiffrer si pas système
  let content = msg.content_encrypted;
  if (msg.msgType !== "system") {
    const convoKey = await getConversationKey(msg.conversationId);
    if (convoKey) {
      const dec = await decryptMessage(convoKey, msg.content_encrypted, msg.nonce || "", "msg:" + msg.id);
      if (dec) content = dec;
    }
  }
  appendMessage({ ...msg, content, decrypted: msg.msgType !== "system" });
}

function onWSHistory(messages) {
  const container = $("messages");
  container.innerHTML = "";
  for (const m of messages) {
    // Déchiffrement asynchrone - on affiche d'abord chiffré puis met à jour
    appendMessage({ ...m, content: m.content_encrypted, decrypted: false, pendingDecrypt: true });
    decryptAndUpdate(m);
  }
}

async function decryptAndUpdate(msg) {
  if (msg.msgType === "system") return;
  const convoKey = await getConversationKey(msg.conversationId);
  if (!convoKey) return;
  const dec = await decryptMessage(convoKey, msg.content_encrypted, msg.nonce || "", "msg:" + msg.id);
  if (dec) {
    const el = document.querySelector(".msg[data-id='" + msg.id + "'] .msg-content");
    if (el) el.textContent = dec;
  }
}

function onWSParticipants(list) { /* pour info */ }
function onWSPresence(msg) { updateConvoPresence(msg.userId, msg.online); }
function onWSTyping(msg) { showTyping(msg.userId, msg.pseudo, msg.typing); }
function onWSRead(msg) { updateReadReceipt(msg.userId, msg.messageId); }

/* ---------- Conversation Key Management ---------- */
// Clés de conversation stockées en mémoire (dérivées à la demande)
const convoKeyCache = new Map(); // convoId -> CryptoKey

async function getConversationKey(convoId) {
  if (convoKeyCache.has(convoId)) return convoKeyCache.get(convoId);
  // Récupère la clé chiffrée pour cet utilisateur depuis l'API
  const res = await api("/conversations/" + convoId + "/my-key");
  if (!res.encrypted_key) return null;
  // Déchiffre avec notre clé privée d'identité
  const myIdentity = await loadIdentityKey();
  const senderPubKey = await getUserPublicKey(res.sender_id); // celui qui a chiffré
  const shared = await deriveSharedKey(myIdentity.privKeyObj, senderPubKey);
  const key = await deriveConversationKey(shared, ub64(res.nonce), "convo:" + convoId);
  convoKeyCache.set(convoId, key);
  return key;
}

/* ---------- UI Helpers ---------- */
function appendMessage(msg) {
  const container = $("messages");
  const me = user?.id;
  const isOwn = msg.senderId === me;
  const el = document.createElement("div");
  el.className = "msg " + (isOwn ? "own" : "");
  el.dataset.id = msg.id;
  el.innerHTML = '<div class="msg-header"><span>' + esc(msg.senderPseudo || "?") + '</span><span>' + fmtTime(msg.createdAt) + '</span></div><div class="msg-content">' + esc(msg.content) + '</div>';
  container.appendChild(el);
  container.scrollTop = container.scrollHeight;
}

function updateConvoPresence(userId, online) {
  const el = document.querySelector(".convo-item[data-id='" + currentConvoId + "']");
  if (el) { /* mise à jour indicateur */ }
}

function showTyping(userId, pseudo, typing) {
  // Afficher "X est en train d'écrire..." dans le chat
}

function updateReadReceipt(userId, messageId) {
  // Double check bleu etc.
}

/* ---------- Auth UI ---------- */
function bindAuth() {
  $("tabLogin").onclick = () => { $("tabLogin").classList.add("active"); $("tabRegister").classList.remove("active"); $("loginForm").style.display=""; $("registerForm").style.display="none"; };
  $("tabRegister").onclick = () => { $("tabRegister").classList.add("active"); $("tabLogin").classList.remove("active"); $("registerForm").style.display=""; $("loginForm").style.display="none"; };
  $("loginBtn").onclick = async () => {
    try {
      const res = await api("/login", { method: "POST", body: JSON.stringify({ id: $("loginId").value, password: $("loginPwd").value }) });
      token = res.token; user = res.user;
      localStorage.setItem("mp_token", token); localStorage.setItem("mp_user", JSON.stringify(user));
      showToast("Connecté !"); await initApp();
    } catch (e) { showToast(e.message, "err"); }
  };
  $("registerBtn").onclick = async () => {
    try {
      await api("/register", { method: "POST", body: JSON.stringify({ pseudo: $("regPseudo").value, email: $("regEmail").value, password: $("regPwd").value }) });
      showToast("Compte créé ! Connecte-toi.", "gold");
      $("tabLogin").click();
    } catch (e) { showToast(e.message, "err"); }
  };
}

/* ---------- Main App Init ---------- */
async function initApp() {
  $("authScreen").style.display = "none";
  $("mainApp").style.display = "";
  await loadIdentityKey(); // assure clé identité
  await registerPush(); // notifications
  renderConversations();
  bindMainEvents();
}

function bindMainEvents() {
  $("btnLogout").onclick = () => { token = ""; user = null; localStorage.clear(); location.reload(); };
  $("btnNewConvo").onclick = openNewConvoModal;
  $("sidebarToggle").onclick = () => { sidebarOpen = !sidebarOpen; $("sidebar").classList.toggle("open", sidebarOpen); };
  $("btnBackConvo").onclick = renderConversations;
  $("btnGroupInfo").onclick = openGroupInfo;
  $("btnSettings").onclick = openSettings;
  $("modalCancel").onclick = closeNewConvoModal;
  $("modalCreate").onclick = createConvo;
  $("groupClose").onclick = closeGroupInfo;
  $("groupLeave").onclick = leaveGroup;
  $("groupSave").onclick = saveGroup;
  $("settingsClose").onclick = closeSettings;
  $("settingsSave").onclick = saveSettings;
  $("settingsDelete").onclick = deleteAccount;
  $("msgForm").onsubmit = sendMessage;
  $("searchConvo").addEventListener("input", filterConvos);
}

/* ---------- Conversations ---------- */
let allConvos = [];
async function renderConversations() {
  if (ws) { ws.close(); ws = null; }
  if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
  currentConvoId = null;
  convoKeyCache.clear();
  $("chatWelcome").style.display = "flex";
  $("chatActive").style.display = "none";
  $("btnBackConvo").style.display = "none";
  $("btnGroupInfo").style.display = "none";
  try {
    const { conversations } = await api("/conversations");
    allConvos = conversations;
    const list = $("convoList");
    const empty = $("emptyConvo");
    if (!conversations.length) { list.innerHTML = ""; empty.style.display = "block"; return; }
    empty.style.display = "none";
    list.innerHTML = conversations.map(c => `
      <div class="convo-item${c.unread ? " unread" : ""}" data-id="${c.id}" tabindex="0" role="button" aria-label="${esc(c.name || "Conversation " + c.id)}">
        <div class="convo-avatar">${esc((c.name || "C")[0].toUpperCase())}</div>
        <div class="convo-info">
          <div class="convo-title">${esc(c.name || "Conversation " + c.id)}</div>
          <div class="convo-meta">${c.is_group ? "👥 Groupe" : "👤 Privé"} • ${fmtDate(c.updated_at)}</div>
          <div class="convo-preview">${esc(c.last_message || "")}</div>
        </div>
      </div>
    `).join("");
    list.querySelectorAll(".convo-item").forEach(el => {
      el.onclick = () => openChat(el.dataset.id);
      el.onkeydown = e => { if (e.key === "Enter" || e.key === " ") openChat(el.dataset.id); };
    });
  } catch (e) { showToast(e.message, "err"); }
}

function filterConvos(e) {
  const q = e.target.value.toLowerCase();
  document.querySelectorAll(".convo-item").forEach(el => {
    const title = el.querySelector(".convo-title").textContent.toLowerCase();
    const preview = el.querySelector(".convo-preview").textContent.toLowerCase();
    el.style.display = title.includes(q) || preview.includes(q) ? "" : "none";
  });
}

async function openChat(convoId) {
  currentConvoId = convoId;
  const convo = allConvos.find(c => c.id == convoId);
  $("chatWelcome").style.display = "none";
  $("chatActive").style.display = "flex";
  $("btnBackConvo").style.display = window.innerWidth <= 768 ? "flex" : "none";
  $("btnGroupInfo").style.display = convo?.is_group ? "flex" : "none";
  $("chatTitle").textContent = convo?.name || "Conversation " + convoId;
  $("chatMeta").textContent = (convo?.is_group ? "👥 Groupe" : "👤 Privé") + " • E2E chiffré";
  sidebarOpen = false; $("sidebar").classList.remove("open");
  connectWS(convoId);
}

async function sendMessage(e) {
  e.preventDefault();
  const input = $("msgInput");
  const content = input.value.trim();
  if (!content || !currentConvoId) return;
  input.value = ""; input.style.height = "auto";
  $("sendBtn").disabled = true;

  // Chiffrement local avant envoi
  const convoKey = await getConversationKey(currentConvoId);
  if (!convoKey) { showToast("Clé de conversation manquante", "err"); $("sendBtn").disabled = false; return; }
  const tempId = "temp-" + Date.now();
  const enc = await encryptMessage(convoKey, content, "msg:" + tempId);
  sendWS({ type: "message", content_encrypted: enc.ciphertext, nonce: enc.nonce, type: "text", tempId });
  // Optimistic UI
  appendMessage({ id: tempId, tempId, senderId: user.id, senderPseudo: user.pseudo, content, msgType: "text", createdAt: new Date().toISOString(), own: true });
  $("sendBtn").disabled = false;
}

/* ---------- New Convo Modal ---------- */
function openNewConvoModal() { $("modalNewConvo").classList.add("show"); $("convoName").focus(); }
function closeNewConvoModal() { $("modalNewConvo").classList.remove("show"); $("convoName").value = ""; $("convoParticipants").value = ""; }
async function createConvo() {
  try {
    const ids = $("convoParticipants").value.split(",").map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    const res = await api("/conversations", { method: "POST", body: JSON.stringify({ name: $("convoName").value || null, participantIds: ids }) });
    showToast("Conversation créée", "ok"); closeNewConvoModal(); renderConversations();
    // Ouvrir direct
    setTimeout(() => openChat(res.conversationId), 100);
  } catch (e) { showToast(e.message, "err"); }
}

/* ---------- Group Info Modal ---------- */
let currentGroupConvo = null;
async function openGroupInfo() {
  if (!currentConvoId) return;
  currentGroupConvo = currentConvoId;
  const convo = allConvos.find(c => c.id == currentConvoId);
  $("groupName").value = convo?.name || "";
  $("groupAvatar").value = convo?.avatar_url || "";
  await loadGroupMembers();
  $("modalGroupInfo").classList.add("show");
}
function closeGroupInfo() { $("modalGroupInfo").classList.remove("show"); currentGroupConvo = null; }
async function loadGroupMembers() {
  const res = await api("/conversations/" + currentGroupConvo + "/participants");
  $("groupMembers").innerHTML = res.participants.map(p => `
    <div class="member ${p.pending ? "pending" : ""}" data-id="${p.user_id}">
      <div class="convo-avatar" style="width:36px;height:36px;font-size:.9rem">${esc((p.pseudo || "U")[0].toUpperCase())}</div>
      <div style="flex:1">${esc(p.pseudo)} ${p.user_id === user.id ? "(toi)" : ""}</div>
      <span class="role">${p.role === "admin" ? "Admin" : "Membre"}</span>
      ${p.user_id !== user.id && p.role !== "admin" ? '<button class="ghost-btn" style="padding:4px 8px;font-size:.75rem" onclick="promoteMember(' + p.user_id + ')">Admin</button>' : ''}
      ${p.user_id !== user.id ? '<button class="danger-btn" style="padding:4px 8px;font-size:.75rem" onclick="removeMember(' + p.user_id + ')">Retirer</button>' : ''}
    </div>
  `).join("");
}
window.promoteMember = async (uid) => { await api("/conversations/" + currentGroupConvo + "/admins", { method: "POST", body: JSON.stringify({ user_id: uid }) }); showToast("Promu admin", "ok"); loadGroupMembers(); };
window.removeMember = async (uid) => { await api("/conversations/" + currentGroupConvo + "/participants/" + uid, { method: "DELETE" }); showToast("Membre retiré", "ok"); loadGroupMembers(); };
async function leaveGroup() { try { await api("/conversations/" + currentGroupConvo + "/leave", { method: "POST" }); showToast("Groupe quitté", "ok"); closeGroupInfo(); renderConversations(); } catch (e) { showToast(e.message, "err"); } }
async function saveGroup() { try { await api("/conversations/" + currentGroupConvo, { method: "PATCH", body: JSON.stringify({ name: $("groupName").value, avatar_url: $("groupAvatar").value }) }); showToast("Groupe mis à jour", "ok"); closeGroupInfo(); renderConversations(); } catch (e) { showToast(e.message, "err"); } }

/* ---------- Settings Modal ---------- */
function openSettings() {
  $("setPseudo").value = user?.pseudo || "";
  $("setEmail").value = user?.email || "";
  $("setNewPwd").value = "";
  $("setPubkey").value = (await loadIdentityKey()).publicKey;
  $("modalSettings").classList.add("show");
}
function closeSettings() { $("modalSettings").classList.remove("show"); }
async function saveSettings() {
  try {
    const body = { pseudo: $("setPseudo").value, email: $("setEmail").value };
    if ($("setNewPwd").value) body.password = $("setNewPwd").value;
    if ($("setPubkey").value) body.public_key = $("setPubkey").value;
    await api("/user/me", { method: "PATCH", body: JSON.stringify(body) });
    showToast("Profil mis à jour", "ok");
    // Recharge user
    const res = await api("/user/me");
    user = res.user; localStorage.setItem("mp_user", JSON.stringify(user));
    closeSettings();
  } catch (e) { showToast(e.message, "err"); }
}
async function deleteAccount() {
  if (!confirm("Supprimer définitivement ton compte ? Cette action est irréversible.")) return;
  try { await api("/user/me", { method: "DELETE" }); showToast("Compte supprimé"); token = ""; user = null; localStorage.clear(); location.reload(); } catch (e) { showToast(e.message, "err"); }
}

/* ---------- Push Notifications ---------- */
async function registerPush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(VA_PUBLIC_KEY) });
    await api("/push/subscribe", { method: "POST", body: JSON.stringify({ endpoint: sub.endpoint, keys: sub.toJSON().keys }) });
  } catch (e) { console.warn("Push registration failed", e); }
}
const VA_PUBLIC_KEY = "YOUR_VAPID_PUBLIC_KEY_BASE64"; // remplacé au build ou via env
function urlB64ToUint8Array(base64String) { const padding = "=".repeat((4 - base64String.length % 4) % 4); const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/"); const raw = atob(base64); return new Uint8Array([...raw].map(c => c.charCodeAt(0))); }

/* ---------- SW Registration ---------- */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

/* ---------- Init ---------- */
bindAuth();
if (token && user) { initApp(); } else { $("authScreen").style.display = "flex"; }
</script>
</body>
</html>`;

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
  screenshots: [],
  shortcuts: [
    { name: "Nouvelle conversation", short_name: "Nouveau", url: "/?new=1", icons: [{ src: "/favicon-96x96.png", sizes: "96x96" }] }
  ]
};

const SW_JS = `/* Service Worker - voir src/sw.js */`;

// ============================================================
// WORKER ENTRY POINT
// ============================================================

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Static assets
    if (path === "/" || path === "/index.html") {
      return new Response(INDEX_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (path === "/manifest.json") {
      return new Response(JSON.stringify(MANIFEST_JSON), { headers: { "Content-Type": "application/manifest+json" } });
    }
    if (path === "/sw.js") {
      // Servir le SW depuis le fichier (ou inline)
      const swResp = await env.ASSETS?.fetch?.(new Request("https://fake/sw.js")) || new Response(SW_JS);
      return new Response(await swResp.text(), { headers: { "Content-Type": "application/javascript", "Service-Worker-Allowed": "/" } });
    }

    // API routes
    if (path.startsWith("/api/")) return handleApi(request, env, ctx);

    // 404
    return new Response("Not found", { status: 404 });
  },
};

// Durable Object export
export { ChatDO };

// ============================================================
// API HANDLERS
// ============================================================

async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  try {
    // DB client
    const { createClient } = await import("@libsql/client");
    const db = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });

    const getToken = () => (request.headers.get("Authorization") || "").replace("Bearer ", "");
    const hash = async (pwd) => { const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pwd)); return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join(""); };
    const now = () => new Date().toISOString();

    // Auth guard helper
    const authUser = async (token) => {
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

    // Token required for following
    const token = getToken();
    const me = await authUser(token);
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
      const { rows } = await db.execute({ sql: `SELECT c.id, c.name, c.avatar_url, c.is_group, c.updated_at,
        (SELECT content_encrypted FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_enc,
        (SELECT pseudo FROM users u JOIN messages m ON u.id = m.sender_id WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_sender
        FROM conversations c JOIN conversation_participants cp ON cp.conversation_id = c.id WHERE cp.user_id = ? AND cp.left_at IS NULL ORDER BY c.updated_at DESC`, args: [uid] });
      return json({ conversations: rows.map(r => ({ id: r.id, name: r.name, avatar_url: r.avatar_url, is_group: r.is_group, updated_at: r.updated_at, last_message: r.last_msg_enc ? "[chiffré]" : "", last_sender: r.last_sender })) });
    }

    if (path === "/api/conversations" && request.method === "POST") {
      const { name, participantIds = [] } = await request.json();
      const isGroup = participantIds.length > 1 ? 1 : 0;
      const { lastInsertRowid: cid } = await db.execute({ sql: "INSERT INTO conversations (name, avatar_url, is_group, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", args: [name || null, null, isGroup, uid, now(), now()] });
      // Créateur = admin
      await db.execute({ sql: "INSERT INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", args: [cid, uid, uid, now()] });
      const all = [...new Set([uid, ...participantIds])];
      for (const pid of all) {
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)", args: [cid, pid, pid === uid ? "admin" : "member", now()] });
        // TODO: générer clé de conversation et chiffrer pour chaque participant
      }
      return json({ success: true, conversationId: cid }, 201);
    }

    // Conversation ID param
    const convoMatch = path.match(/^\/api\/conversations\/(\d+)(.*)$/);
    if (convoMatch) {
      const cid = parseInt(convoMatch[1], 10);
      const rest = convoMatch[2];

      // Check participation
      const { rows: part } = await db.execute({ sql: "SELECT role FROM conversation_participants WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL", args: [cid, uid] });
      if (!part.length) return json({ error: "Accès refusé" }, 403);
      const myRole = part[0].role;
      const isAdmin = myRole === "admin";

      // GET conversation details
      if (rest === "" && request.method === "GET") {
        const { rows } = await db.execute({ sql: "SELECT id, name, avatar_url, is_group, created_by, created_at, updated_at FROM conversations WHERE id = ?", args: [cid] });
        if (!rows.length) return json({ error: "Non trouvé" }, 404);
        return json({ conversation: rows[0] });
      }

      // PATCH conversation (rename, avatar) - admin only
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

      // DELETE conversation (admin only) - soft delete or hard
      if (rest === "" && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        await db.execute({ sql: "DELETE FROM conversations WHERE id = ?", args: [cid] });
        return json({ success: true });
      }

      // LEAVE conversation
      if (rest === "/leave" && request.method === "POST") {
        await db.execute({ sql: "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", args: [now(), cid, uid] });
        // Notify DO
        const doStub = env.CHAT_DO.idFromName(String(cid));
        const doObj = env.CHAT_DO.get(doStub);
        await doObj.fetch(new Request("https://fake/api/conversations/" + cid + "/broadcast", { method: "POST", body: JSON.stringify({ message: { type: "system", content: "A quitté le groupe" } }) }));
        return json({ success: true });
      }

      // MY KEY for conversation (E2E)
      if (rest === "/my-key" && request.method === "GET") {
        const { rows } = await db.execute({ sql: "SELECT conversation_key_encrypted FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", args: [cid, uid] });
        if (!rows.length || !rows[0].conversation_key_encrypted) return json({ error: "Clé non disponible" }, 404 );
        return json(JSON.parse(rows[0].conversation_key_encrypted));
      }

      // PARTICIPANTS
      if (rest === "/participants" && request.method === "GET") {
        const { rows } = await db.execute({ sql: `SELECT u.id, u.pseudo, u.avatar_url, cp.role, cp.joined_at, cp.left_at FROM conversation_participants cp JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id = ? AND cp.left_at IS NULL`, args: [cid] });
        return json({ participants: rows });
      }

      // ADD participant (admin)
      if (rest === "/participants" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const { user_id } = await request.json();
        if (!user_id) return json({ error: "user_id requis" }, 400);
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_participants (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", args: [cid, user_id, now()] });
        // TODO: chiffrer clé de conversation pour ce user
        return json({ success: true }, 201);
      }

      // REMOVE participant (admin)
      if (rest.match(/^\/participants\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        if (targetId === uid) return json({ error: "Utilise /leave pour partir" }, 400);
        await db.execute({ sql: "UPDATE conversation_participants SET left_at = ? WHERE conversation_id = ? AND user_id = ?", args: [now(), cid, targetId] });
        return json({ success: true });
      }

      // PROMOTE to admin
      if (rest === "/admins" && request.method === "POST") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const { user_id } = await request.json();
        await db.execute({ sql: "INSERT OR IGNORE INTO conversation_admins (conversation_id, user_id, promoted_by, promoted_at) VALUES (?, ?, ?, ?)", args: [cid, user_id, uid, now()] });
        await db.execute({ sql: "UPDATE conversation_participants SET role = 'admin' WHERE conversation_id = ? AND user_id = ?", args: [cid, user_id] });
        return json({ success: true });
      }

      // DEMOTE from admin
      if (rest.match(/^\/admins\/(\d+)$/) && request.method === "DELETE") {
        if (!isAdmin) return json({ error: "Admin requis" }, 403);
        const targetId = parseInt(rest.match(/(\d+)$/)[1], 10);
        await db.execute({ sql: "DELETE FROM conversation_admins WHERE conversation_id = ? AND user_id = ?", args: [cid, targetId] });
        await db.execute({ sql: "UPDATE conversation_participants SET role = 'member' WHERE conversation_id = ? AND user_id = ?", args: [cid, targetId] });
        return json({ success: true });
      }

      // WEBSOCKET UPGRADE
      if (rest === "/ws") {
        const doStub = env.CHAT_DO.idFromName(String(cid));
        const doObj = env.CHAT_DO.get(doStub);
        return doObj.fetch(request);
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

    // ============ MESSAGES (REST fallback / history) ============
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

    return json({ error: "Route non trouvée" }, 404);
  } catch (e) {
    return json({ error: e.message || "Erreur serveur" }, 500);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
