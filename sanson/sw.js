/* ============================================================================
   SOLAR IX — service worker
   Two jobs: keep the app usable with no network at the booth, and receive the
   push messages the server sends when a run finishes.
   ========================================================================= */

const CACHE = "solarix-v3";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./i18n.js",
  "./data/project.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./assets/fonts/aime-400.woff2",
  "./assets/fonts/aime-300.woff2",
  "./assets/fonts/melange-grotesk-350.woff2",
  "./assets/fonts/melange-grotesk-400.woff2",
  "./assets/fonts/melange-grotesk-600.woff2"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/api/")) return; // always live

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("./index.html", copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match("./index.html").then((r) => r || caches.match("./")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => hit);
    })
  );
});

/* ---- push ---------------------------------------------------------------- */
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "SOLAR IX", body: event.data ? event.data.text() : "" };
  }

  const isCrack = payload.data && payload.data.kind === "crack";
  const title = payload.title || "SOLAR IX";
  const options = {
    body: payload.body || "",
    icon: payload.icon || "./icons/icon-192.png",
    badge: payload.badge || "./icons/badge-96.png",
    tag: payload.tag || "solarix",
    renotify: true,
    data: payload.data || {},
    lang: payload.lang || undefined,
    requireInteraction: payload.requireInteraction === true,
    vibrate: payload.vibrate || (isCrack ? [140, 60, 140, 60, 240] : [80, 40, 80]),
    silent: false,
    actions: [{ action: "open", title: "Open" }]
  };

  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options);
      // tell any open page to pull the new run in
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        client.postMessage({ type: "push-received", data: payload.data || {}, kind: payload.data && payload.data.kind });
      }
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "./index.html?app=1#/dashboard";
  const absolute = new URL(target, self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        if (client.url.startsWith(self.registration.scope)) {
          await client.focus();
          client.postMessage({ type: "notification-click", data: event.notification.data || {} });
          return;
        }
      }
      await self.clients.openWindow(absolute);
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "skip-waiting") self.skipWaiting();
});
