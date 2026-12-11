const CACHE_NAME = "funsub-v9-transaction-logo-fixes";
const ASSETS = [
  "./login",
  "./provider-logos.js?v=20261211-transaction-logos-4",
  "./icons/funsub-logo.png",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./images/mtn.jpeg",
  "./images/airtel.png",
  "./images/glo.png",
  "./images/9mobile.png",
  "./images/providers/manual.svg",
  "./images/providers/wallet.svg",
  "./images/providers/airtime.svg",
  "./images/providers/data.svg",
  "./images/providers/electricity.svg",
  "./images/providers/cable.svg",
  "./images/providers/betting.svg",
  "./images/providers/transaction.svg",
  "./images/providers/history/flutterwave.png",
  "./images/providers/flutterwave.png",
  "./images/providers/history/dstv.png",
  "./images/providers/history/gotv.png",
  "./images/providers/history/startimes.png",
  "./images/providers/history/showmax.png",
  "./images/providers/history/1xbet.png",
  "./images/providers/history/bangbet.png",
  "./images/providers/history/bet9ja.png",
  "./images/providers/history/betking.png",
  "./images/providers/history/betway.png",
  "./images/providers/history/cloudbet.png",
  "./images/providers/history/livescorebet.png",
  "./images/providers/history/merrybet.png",
  "./images/providers/history/nairabet.png",
  "./images/providers/history/sportybet.png",
  "./images/providers/history/msport.png",
  "./images/providers/aba.svg",
  "./images/providers/history/aedc.png",
  "./images/providers/history/bedc.png",
  "./images/providers/history/eedc.png",
  "./images/providers/history/ekedc.png",
  "./images/providers/history/ibedc.png",
  "./images/providers/history/ikedc.png",
  "./images/providers/history/jedc.png",
  "./images/providers/history/kaedco.png",
  "./images/providers/history/kedco.png",
  "./images/providers/history/phedc.png",
  "./images/providers/history/yedc.png",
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
