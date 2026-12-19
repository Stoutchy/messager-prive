/**
 * Service Worker — MessagerPrive
 * Cache: index.html, manifest, assets
 * Push: Web Push notifications
 * Background sync: messages offline
 */

const CACHE_NAME = "messager-prive-v1";
const STATIC_ASSETS = [
  "/",
  "/manifest.json",
  // Les assets externes (fonts Google) ne sont pas cachés ici
];

// Install
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

// Activate
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Fetch - Network first for API, Cache first for static
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // API calls - network only (pas de cache)
  if (url.pathname.startsWith("/api/") || url.pathname.includes("/ws")) {
    event.respondWith(networkOnly(event.request));
    return;
  }

  // Static assets - cache first
  event.respondWith(cacheFirst(event.request));
});

async function networkOnly(request) {
  try {
    const response = await fetch(request);
    return response;
  } catch (e) {
    return new Response(JSON.stringify({ error: "Offline" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch (e) {
    // Fallback to index.html for SPA navigation
    if (request.mode === "navigate") {
      return caches.match("/");
    }
    return new Response("Offline", { status: 503 });
  }
}

// Push Notifications
self.addEventListener("push", (event) => {
  if (!event.data) return;
  const data = event.data.json();
  const options = {
    body: data.body,
    icon: data.icon || "/favicon-96x96.png",
    badge: "/favicon-96x96.png",
    vibrate: [100, 50, 100],
    data: data.data,
    actions: [
      { action: "open", title: "Ouvrir" },
      { action: "dismiss", title: "Ignorer" },
    ],
    requireInteraction: true,
    tag: `msg-${data.data?.conversationId}-${data.data?.messageId}`,
    renotify: true,
  };
  event.waitUntil(self.registration.showNotification(data.title, options));
});

// Notification click
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "dismiss") return;
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      // Focus existing window
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && "focus" in client) {
          return client.focus();
        }
      }
      // Open new window
      return clients.openWindow("/");
    })
  );
});

// Background Sync (pour messages envoyés hors-ligne)
self.addEventListener("sync", (event) => {
  if (event.tag === "send-messages") {
    event.waitUntil(syncMessages());
  }
});

async function syncMessages() {
  // Récupérer les messages en attente depuis IndexedDB
  // et les envoyer via fetch /api/conversations/:id/messages
  // Nécessite IndexedDB côté client pour stocker la queue
  console.log("Background sync: send-messages");
}

// Message from client (pour skipWaiting, etc.)
self.addEventListener("message", (event) => {
  if (event.data === "skipWaiting") self.skipWaiting();
});
