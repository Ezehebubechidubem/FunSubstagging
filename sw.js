const CACHE_NAME = "funsub-v8-electricity-pricing-logos"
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
  "./images/providers/sportybet.png",
  "./images/providers/ikedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/ekedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/aedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/kedco.png?v=20261212-electricity-pricing-1",
  "./images/providers/phedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/ibedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/kaedco.png?v=20261212-electricity-pricing-1",
  "./images/providers/jedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/eedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/bedc.png?v=20261212-electricity-pricing-1",
  "./images/providers/aba.png?v=20261212-electricity-pricing-1",
  "./images/providers/yedc.png?v=20261212-electricity-pricing-1"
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
