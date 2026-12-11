const CACHE_NAME = "funsub-v7"
const ASSETS = [
  "./login",
  "./provider-logos.js?v=20261211-1",
  "./icons/funsub-logo.png",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./images/providers/aedc.png",
  "./images/providers/bedc.png",
  "./images/providers/eedc.png",
  "./images/providers/ekedc.png",
  "./images/providers/ibedc.png",
  "./images/providers/ikedc.png",
  "./images/providers/jedc.png",
  "./images/providers/kaedco.png",
  "./images/providers/kedco.png",
  "./images/providers/phedc.png",
  "./images/providers/yedc.png"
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
