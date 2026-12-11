const CACHE_NAME = "funsub-v11-direct-provider-assets-3";
const ASSETS = [
  "./login",
  "./provider-logos.js?v=20261211-direct-provider-assets-3",
  "./icons/funsub-logo.png",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./images/mtn.jpeg",
  "./images/airtel.png",
  "./images/glo.png",
  "./images/9mobile.png",
  "./images/providers/flutterwave.png",
  "./images/providers/dstv.png",
  "./images/providers/gotv.png",
  "./images/providers/startimes.png",
  "./images/providers/showmax.png",
  "./images/providers/livescorebet.png",
  "./images/providers/msport.png",
  "./images/providers/1xbet.png",
  "./images/providers/bangbet.png",
  "./images/providers/bet9ja.png",
  "./images/providers/betking.png",
  "./images/providers/betway.png",
  "./images/providers/cloudbet.png",
  "./images/providers/merrybet.png",
  "./images/providers/nairabet.png",
  "./images/providers/sportybet.png",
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
  "./images/providers/yedc.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Cache logos independently so one unavailable optional file does not
    // prevent the rest of the new image set from being installed.
    await Promise.all(ASSETS.map(async (asset) => {
      try { await cache.add(asset); }
      catch (error) { console.warn("FunSub cache skipped:", asset, error); }
    }));
  })());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((key) => key.startsWith("funsub-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const isProviderAsset = /\/images\/(?:providers|mtn|airtel|glo|9mobile)/i.test(url.pathname);
  if (isProviderAsset) {
    // Network-first for provider images avoids keeping a stale 404/logo after
    // an upload. Successful responses are refreshed into the current cache.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(event.request);
        if (response.ok) await cache.put(event.request, response.clone());
        return response;
      } catch (error) {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        throw error;
      }
    })());
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
