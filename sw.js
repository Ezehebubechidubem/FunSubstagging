const CACHE_NAME = "funsub-v7-betting-logos"
const ASSETS = [
  "./login",
  "./provider-logos.js?v=20261211-betting-logos-1",
  "./icons/funsub-logo.png",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./images/providers/1xbet.png",
  "./images/providers/bangbet.png",
  "./images/providers/bet9ja.png",
  "./images/providers/betking.png",
  "./images/providers/betway.png",
  "./images/providers/cloudbet.png",
  "./images/providers/merrybet.png",
  "./images/providers/nairabet.png",
  "./images/providers/sportybet.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).catch((error) => {
      console.warn("FunSub offline cache setup skipped:", error);
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("funsub-") && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
