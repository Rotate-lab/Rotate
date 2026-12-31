// Rotate · service worker (offline)
// - pagina: prima la rete (così gli aggiornamenti arrivano subito), senza rete la copia salvata
// - librerie e caratteri (in lib/ e fonts/, serviti da Rotate stessa: nessuna CDN esterna): copia salvata, aggiornata in background
// - foto delle destinazioni, mappa della rotta, globo, cielo e sfondo del Commuting: in una cache a parte che gli aggiornamenti non cancellano
// - meteo, Google Drive, portali: sempre e solo dalla rete (mai in cache)
const CACHE = "rotate-v1.2.111"; // keep equal to VER in index.html
const IMG = "rotate-img-1";     // immagini e dati di mappa: restano tra una versione e l'altra
const WARM = ["./img/map/terrain.webp?v=1", "./img/map/world.json?v=1", "./img/earth-night.webp?v=1", "./img/sky/stars.bin?v=1", "./img/sky/b.webp?v=1", "./img/fco-model.webp?v=1"];
const CORE = ["./", "./manifest.json", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./badge-96.png"];
const LIBS = [
  "./lib/pdf-lib.min.js",
  "./lib/pdf.min.js",
  "./lib/pdf.worker.min.js",
  "./fonts/inter-latin.woff2",
  "./fonts/space-grotesk-latin.woff2",
];

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE);
    // librerie e caratteri: se uno non arriva, l'installazione va avanti lo stesso
    await Promise.allSettled(LIBS.map(u => c.add(u)));
    // mappa della rotta, globo, cielo (stelle e stile predefinito) e sfondo del Commuting pronti anche offline, scaricati una volta sola
    const im = await caches.open(IMG);
    await Promise.allSettled(WARM.map(async u => { if (!(await im.match(u))) await im.add(u); }));
    self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && k !== IMG) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function networkFirst(req) {
  const c = await caches.open(CACHE);
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000); // rete lenta: dopo 4 s usa la copia salvata
    const res = await fetch(req, { signal: ctl.signal, cache: "no-cache" }); // always asks the server; 304 when unchanged
    clearTimeout(t);
    const p = new URL(req.url).pathname;
    if (res.ok && /\/(index\.html)?$/.test(p)) c.put("./index.html", res.clone());
    return res;
  } catch (_) {
    return (await c.match("./index.html")) || (await c.match("./")) || Response.error();
  }
}

async function staleWhileRevalidate(req, ev, name = CACHE) {
  const c = await caches.open(name);
  const hit = await c.match(req);
  // solo risposte valide e leggibili: una risposta opaca potrebbe essere una pagina di errore della CDN
  const net = fetch(req).then(async res => { if (res && res.ok) { try { await c.put(req, res.clone()); } catch (_) {} } return res; }).catch(() => null);
  if (hit) { ev.waitUntil(net); return hit; }
  return (await net) || Response.error();
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (req.mode === "navigate" && url.origin === location.origin) return e.respondWith(networkFirst(req));
  // foto delle destinazioni, mappa, globo e cielo (salvati alla prima visualizzazione, non si perdono con gli aggiornamenti)
  if (url.origin === location.origin && /\/img\//.test(url.pathname)) return e.respondWith(staleWhileRevalidate(req, e, IMG));
  // icone e manifest dell'app
  if (url.origin === location.origin && /\.(png|json|svg|ico|webp|jpg)$/.test(url.pathname)) return e.respondWith(staleWhileRevalidate(req, e));
  // librerie PDF e caratteri
  if (url.origin === location.origin && /\/(lib|fonts)\//.test(url.pathname)) return e.respondWith(staleWhileRevalidate(req, e));
  // tutto il resto (meteo, Google, portali) passa direttamente alla rete
});

// Android mostra nella barra in alto solo la sagoma dell'icona piccola: serve quella bianca su fondo trasparente
const AND = /Android/i.test(self.navigator && navigator.userAgent || "");
// notifiche push: il Worker di Rotate avvisa quando duty plan ed equipaggio sono pronti (il contenuto non ha dati personali)
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { try { d = { body: e.data && e.data.text() }; } catch (__) {} }
  e.waitUntil(self.registration.showNotification(d.title || "Rotate", { body: d.body || "CrewLink ✓", tag: d.tag || "rotate", icon: "icon-192.png", badge: AND ? "badge-96.png" : "icon-192.png", data: { url: "./" } }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) if ("focus" in c) return c.focus();
    return clients.openWindow((e.notification.data && e.notification.data.url) || "./");
  })());
});
