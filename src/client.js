/**
 * MessagerPrive — Client JS (ES Module)
 * E2E Crypto, WebSocket (Durable Object), UI, PWA
 */

const API = "/api";
let token = localStorage.getItem("mp_token") || "";
let user = JSON.parse(localStorage.getItem("mp_user") || "null");
let currentConvoId = null;
let ws = null;
let wsReconnectTimer = null;
let sidebarOpen = false;
let cryptoKeys = { identity: null };
const convoKeyCache = new Map(); // convoId -> CryptoKey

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

// Charge/clé identity depuis localStorage ou génère
async function loadIdentityKey() {
  if (cryptoKeys.identity) return cryptoKeys.identity;
  const stored = localStorage.getItem("mp_identity_key");
  if (stored) {
    const { publicKey, privateKey } = JSON.parse(stored);
    const pubKeyObj = await crypto.subtle.importKey("raw", ub64(publicKey), { name: "ECDH", namedCurve: "X25519" }, false, []);
    const privKeyObj = await crypto.subtle.importKey("raw", ub64(privateKey), { name: "ECDH", namedCurve: "X25519" }, true, ["deriveKey", "deriveBits"]);
    cryptoKeys.identity = { publicKey, privateKey, pubKeyObj, privKeyObj };
    return cryptoKeys.identity;
  }
  const keys = await generateIdentityKey();
  localStorage.setItem("mp_identity_key", JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }));
  cryptoKeys.identity = keys;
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

/* ---------- Conversation Key Management ---------- */
async function getConversationKey(convoId) {
  if (convoKeyCache.has(convoId)) return convoKeyCache.get(convoId);
  const res = await api("/conversations/" + convoId + "/my-key");
  if (!res.encrypted_key) return null;
  const myIdentity = await loadIdentityKey();
  const senderPubKey = await getUserPublicKey(res.sender_id);
  const shared = await deriveSharedKey(myIdentity.privKeyObj, senderPubKey);
  const key = await deriveConversationKey(shared, ub64(res.nonce), "convo:" + convoId);
  convoKeyCache.set(convoId, key);
  return key;
}

/* ---------- WebSocket (Durable Object) ---------- */
function connectWS(convoId) {
  if (ws && ws.readyState === 1) { ws.close(); }
  if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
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

function updateConvoPresence(userId, online) { /* indicateur présence */ }
function showTyping(userId, pseudo, typing) { /* "X écrit..." */ }
function updateReadReceipt(userId, messageId) { /* double check */ }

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
  await loadIdentityKey();
  await registerPush();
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

  const convoKey = await getConversationKey(currentConvoId);
  if (!convoKey) { showToast("Clé de conversation manquante", "err"); $("sendBtn").disabled = false; return; }
  const tempId = "temp-" + Date.now();
  const enc = await encryptMessage(convoKey, content, "msg:" + tempId);
  sendWS({ type: "message", content_encrypted: enc.ciphertext, nonce: enc.nonce, type: "text", tempId });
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
// REMPLACE PAR TA CLÉ VAPID PUBLIQUE (base64 URL-safe)
const VA_PUBLIC_KEY = "BLasiFdHgwr7GKJ-NmGuj8VBxGofU0-er8roMQd3vRMPxNIrZnG9aSHTFCWl3NhyighD7snNCO-u7bTmEMfZdEo";
function urlB64ToUint8Array(base64String) { const padding = "=".repeat((4 - base64String.length % 4) % 4); const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/"); const raw = atob(base64); return new Uint8Array([...raw].map(c => c.charCodeAt(0))); }

/* ---------- Service Worker Registration ---------- */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

/* ---------- Init ---------- */
bindAuth();
if (token && user) { initApp(); } else { $("authScreen").style.display = "flex"; }

// Export pour debug console
window.MessagerPrive = { api, showToast, loadIdentityKey, getConversationKey, encryptMessage, decryptMessage };
