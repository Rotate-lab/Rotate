// Rotate · service worker (offline)
// - pagina: prima la rete (così gli aggiornamenti arrivano subito), senza rete la copia salvata
// - librerie e caratteri: copia salvata, aggiornata in background
// - foto delle destinazioni, mappa della rotta, globo e video dei riposi: in una cache a parte che gli aggiornamenti non cancellano
// - meteo, Google Drive, portali: sempre e solo dalla rete (mai in cache)
const CACHE = "rotate-v1.2.37"; // keep equal to VER in index.html
const IMG = "rotate-img-1";     // immagini e dati di mappa: restano tra una versione e l'altra
const WARM = ["./img/map/terrain.webp?v=1", "./img/map/world.json?v=1", "./img/earth-night.webp?v=1"];
const CORE = ["./", "./manifest.json", "./icon-180.png", "./icon-192.png", "./icon-512.png"];
const LIBS = [
  "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap",
];
const STATIC_HOSTS = ["cdn.jsdelivr.net", "cdnjs.cloudflare.com", "fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE);
    // le librerie esterne non devono bloccare l'installazione se una CDN non risponde
    await Promise.allSettled(LIBS.map(u => c.add(new Request(u, { mode: "cors" }))));
    // mappa della rotta e globo pronti anche offline, scaricati una volta sola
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

// video (sfondo dei riposi in volo): il telefono chiede pezzi del file (Range); dalla cache rispondo con il pezzo giusto (206),
// la prima volta passa dalla rete e il file intero si salva in background, così poi gira anche offline
async function mediaRange(req, ev) {
  const c = await caches.open(IMG);
  const key = req.url;
  const hit = await c.match(key);
  if (!hit) {
    ev.waitUntil(fetch(key).then(r => (r && r.status === 200 ? c.put(key, r) : null)).catch(() => null));
    return fetch(req);
  }
  const range = req.headers.get("range");
  if (!range) return hit;
  const buf = await hit.arrayBuffer(), size = buf.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let a = 0, b = size - 1;
  if (m && m[1]) { a = +m[1]; if (m[2]) b = Math.min(+m[2], size - 1); }
  else if (m && m[2]) a = Math.max(0, size - +m[2]);
  if (!m || a >= size || a > b) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  return new Response(buf.slice(a, b + 1), { status: 206, statusText: "Partial Content", headers: {
    "Content-Type": hit.headers.get("Content-Type") || "video/mp4", "Content-Range": "bytes " + a + "-" + b + "/" + size,
    "Content-Length": String(b - a + 1), "Accept-Ranges": "bytes" } });
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (req.mode === "navigate" && url.origin === location.origin) return e.respondWith(networkFirst(req));
  if (url.origin === location.origin && /\.(mp4|webm)$/.test(url.pathname)) return e.respondWith(mediaRange(req, e));
  // foto delle destinazioni, mappa e globo (salvati alla prima visualizzazione, non si perdono con gli aggiornamenti)
  if (url.origin === location.origin && /\/img\//.test(url.pathname)) return e.respondWith(staleWhileRevalidate(req, e, IMG));
  // icone e manifest dell'app
  if (url.origin === location.origin && /\.(png|json|svg|ico|webp|jpg)$/.test(url.pathname)) return e.respondWith(staleWhileRevalidate(req, e));
  if (STATIC_HOSTS.includes(url.hostname)) return e.respondWith(staleWhileRevalidate(req, e));
  // tutto il resto (meteo, Google, portali) passa direttamente alla rete
});

// notifiche push: il Worker di Rotate avvisa quando duty plan ed equipaggio sono pronti (il contenuto non ha dati personali)
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { try { d = { body: e.data && e.data.text() }; } catch (__) {} }
  e.waitUntil(self.registration.showNotification(d.title || "Rotate", { body: d.body || "CrewLink ✓", tag: d.tag || "rotate", icon: "icon-192.png", badge: "icon-192.png", data: { url: "./" } }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) if ("focus" in c) return c.focus();
    return clients.openWindow((e.notification.data && e.notification.data.url) || "./");
  })());
});
