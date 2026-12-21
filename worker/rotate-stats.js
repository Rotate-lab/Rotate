/* Rotate · visitatori unici (Cloudflare Worker, formato "ES module")
 *
 * Conta quante persone usano Rotate, senza dati personali.
 * L'app, al massimo una volta al giorno (giorno italiano), manda un codice casuale creato sul
 * telefono (32 cifre esadecimali, non legato a nome, mail, turni o codici di condivisione) e se
 * è installata sulla schermata Home. Il Worker non legge e non salva l'indirizzo IP né altro
 * della richiesta: del codice salva solo un'impronta (HMAC-SHA-256 con la variabile segreta
 * PEPPER, accorciata), così chi vede i dati non può risalire al codice del telefono.
 *
 * Cosa resta salvato (Durable Object con SQLite, uno per l'app e uno di prova):
 *   v   giorno + impronta + app installata     cancellato dopo 35 giorni (visitatori unici a 7 e 30 giorni)
 *   vm  mese + impronta + app installata       cancellato dopo il mese successivo (visitatori unici del mese)
 *   f   impronta + primo e ultimo giorno       cancellato entro 13 mesi senza visite, 393 giorni (chi è nuovo)
 *   dd, mm  solo numeri per giorno e per mese  (visitatori, di cui con l'app installata, nuovi)
 *
 * Configurazione (vedi LEGGIMI.md):
 *   - binding Durable Object con nome variabile STATS, classe Stats (migrazione "v1", new_sqlite_classes)
 *   - variabili segrete STATS_KEY (chiave della pagina privata) e PEPPER (da non cambiare:
 *     le impronte cambierebbero e tutti risulterebbero visitatori nuovi)
 *   - (facoltativo) variabile ORIGINS: altre origini permesse, separate da virgola
 *   - (facoltativo) binding di servizio FLY verso il worker rotate-fly, entrypoint "Usage": nella pagina privata
 *     anche le richieste ad AeroDataBox del Commuting (per giorno, limiti, quota rimasta del piano)
 *
 * Interfaccia:
 *   POST /v        corpo {"id":"<32 esadecimali>","a":0|1} dall'app (origine permessa)  › 204
 *   POST /forget   corpo {"id":"<32 esadecimali>"}: chi spegne le statistiche nell'app; via le sue righe
 *                  e i suoi conteggi ancora salvati (giorni, mesi, nuovo)  › 204
 *   GET  /s        pagina privata dei numeri: la chiave va dopo # (…/s#k=CHIAVE), quindi non
 *                  arriva al server nell'indirizzo; la pagina la manda solo nell'intestazione
 *   GET  /s/data   Authorization: Bearer <STATS_KEY>  › numeri in JSON (con il binding FLY, anche "fly": richieste ad AeroDataBox)
 *   GET  /health   {"ok":true,"ready":true} (ready: archivio, PEPPER e STATS_KEY configurati)
 *   Con ?t=1, /v, /forget e /s/data usano un archivio di prova separato.
 */
import { DurableObject } from "cloudflare:workers";

const ORIGINS = ["https://rotate-lab.github.io"];
const TZ = "Europe/Rome";
const KEEP_V = 35, KEEP_F = 393, MAX_DAY = 5000, MAX_BODY = 256; // 393 giorni: mai più di 13 mesi
const HEX32 = /^[0-9a-f]{32}$/, DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const enc = new TextEncoder();

/* giorno italiano "AAAA-MM-GG" e conti sulle date (mezzogiorno UTC: niente salti per l'ora legale) */
const fmtDay = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
function romeDay(t = Date.now()) {
  const p = {}; for (const x of fmtDay.formatToParts(new Date(t))) p[x.type] = x.value;
  return p.year + "-" + p.month + "-" + p.day;
}
const addDays = (d, n) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 12) + n * 864e5).toISOString().slice(0, 10);
function addMonths(m, n) {
  const k = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + n;
  return Math.floor(k / 12) + "-" + String(k % 12 + 1).padStart(2, "0");
}

/* impronta del codice: HMAC-SHA-256 con PEPPER, primi 16 byte in esadecimale */
let hk = null, hkp = "";
async function mark(pepper, id) {
  if (!hk || hkp !== pepper) { hk = await crypto.subtle.importKey("raw", enc.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); hkp = pepper; }
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", hk, enc.encode(id)));
  return [...s.subarray(0, 16)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/* chiave della pagina privata, confrontata a tempo costante */
async function keyOk(env, req) {
  const k = String(env.STATS_KEY || ""), m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("Authorization") || "");
  if (k.length < 16 || !m) return false;
  const [a, b] = await Promise.all([k, m[1]].map(x => crypto.subtle.digest("SHA-256", enc.encode(x))));
  return crypto.subtle.timingSafeEqual(a, b);
}

/* corpo della richiesta, al massimo max byte (null se è più lungo) */
async function body(req, max) {
  if (!req.body) return "";
  const r = req.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const { done, value } = await r.read(); if (done) break;
    n += value.length; if (n > max) { try { await r.cancel(); } catch (e) {} return null; }
    parts.push(value);
  }
  const o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; }
  return new TextDecoder().decode(o);
}

const SEC = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" };
const J = (x, status = 200, h = {}) => new Response(JSON.stringify(x), { status, headers: { ...SEC, ...h, "Content-Type": "application/json" } });
const stub = (env, url) => env.STATS.get(env.STATS.idFromName(url.searchParams.get("t") === "1" ? "test" : "all"));
const testDay = (env, url) => { const d = url.searchParams.get("d"); return env.TEST === "1" && d && DAY.test(d) ? d : romeDay(); };

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    try {
      if (p === "/v" || p === "/forget") return await visit(req, env, url, p === "/forget");
      if (p === "/s/data") return await data(req, env, url);
      if (p === "/s" || p === "/s/") return req.method === "GET" || req.method === "HEAD" ? page() : J({ error: "method" }, 405);
      if (p === "/health") return J({ ok: true, ready: !!(env.STATS && env.PEPPER && String(env.STATS_KEY || "").length >= 16) });
      return J({ error: "not found" }, 404);
    } catch (e) {
      return J({ error: "server" }, 500);
    }
  },
};

/* POST /v: una visita dall'app · POST /forget: chi ha spento le statistiche */
async function visit(req, env, url, del) {
  const origin = req.headers.get("Origin") || "";
  const allowed = ORIGINS.concat(String(env.ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean));
  const ok = allowed.includes(origin);
  const cors = ok ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } : { "Vary": "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { status: ok ? 204 : 403, headers: { ...SEC, ...cors } });
  if (req.method !== "POST") return J({ error: "method" }, 405, cors);
  if (!ok) return J({ error: "origin" }, 403, cors);
  if (!env.PEPPER || !env.STATS) return J({ error: "config" }, 503, cors);
  const t = await body(req, MAX_BODY);
  if (t === null) return J({ error: "size" }, 413, cors);
  let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!j || typeof j.id !== "string" || !HEX32.test(j.id)) return J({ error: "id" }, 400, cors);
  const id = await mark(env.PEPPER, j.id), s = stub(env, url);
  if (del) await s.forget(id); else await s.hit(testDay(env, url), id, j.a ? 1 : 0);
  return new Response(null, { status: 204, headers: { ...SEC, ...cors } });
}

/* GET /s/data: i numeri per la pagina privata */
async function data(req, env, url) {
  if (req.method !== "GET") return J({ error: "method" }, 405);
  if (!env.STATS_KEY || !env.STATS) return J({ error: "config" }, 503);
  if (!(await keyOk(env, req))) return J({ error: "key" }, 401);
  const [r, fly] = await Promise.all([stub(env, url).stats(testDay(env, url)), flyUsage(env)]);
  r.t = url.searchParams.get("t") === "1" ? 1 : 0;
  r.at = Date.now();
  r.fly = fly;
  return J(r);
}

/* richieste ad AeroDataBox: le dà il worker rotate-fly (binding di servizio FLY, entrypoint "Usage"); senza binding, null */
async function flyUsage(env) {
  if (!env.FLY) return null;
  let t = 0;
  try { return await Promise.race([env.FLY.usage(), new Promise(ok => { t = setTimeout(() => ok({ err: "timeout" }), 5000); })]); }
  catch (e) { return { err: "fly" }; }
  finally { clearTimeout(t); }
}

export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.q = ctx.storage.sql;
    for (const s of [
      "CREATE TABLE IF NOT EXISTS v(d TEXT NOT NULL, id TEXT NOT NULL, a INTEGER NOT NULL, PRIMARY KEY(d, id)) WITHOUT ROWID",
      "CREATE TABLE IF NOT EXISTS vm(m TEXT NOT NULL, id TEXT NOT NULL, a INTEGER NOT NULL, PRIMARY KEY(m, id)) WITHOUT ROWID",
      "CREATE TABLE IF NOT EXISTS f(id TEXT PRIMARY KEY, d0 TEXT NOT NULL, d1 TEXT NOT NULL) WITHOUT ROWID",
      "CREATE TABLE IF NOT EXISTS dd(d TEXT PRIMARY KEY, u INTEGER NOT NULL, i INTEGER NOT NULL, nw INTEGER NOT NULL) WITHOUT ROWID",
      "CREATE TABLE IF NOT EXISTS mm(m TEXT PRIMARY KEY, u INTEGER NOT NULL, i INTEGER NOT NULL, nw INTEGER NOT NULL) WITHOUT ROWID",
      "CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID",
    ]) this.q.exec(s);
  }
  row(s, ...b) { return this.q.exec(s, ...b).toArray()[0]; }

  /* una volta al giorno: via i dati per visitatore che non servono più */
  prune(today) {
    if ((this.row("SELECT v FROM kv WHERE k = 'pr'") || {}).v === today) return;
    this.q.exec("DELETE FROM v WHERE d < ?", addDays(today, -KEEP_V));
    this.q.exec("DELETE FROM vm WHERE m < ?", addMonths(today.slice(0, 7), -1));
    this.q.exec("DELETE FROM f WHERE d1 < ?", addDays(today, -KEEP_F));
    this.q.exec("INSERT INTO kv(k, v) VALUES('pr', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", today);
  }

  hit(d, id, a) {
    a = a ? 1 : 0;
    this.prune(d);
    const q = this.q, m = d.slice(0, 7), r = this.row("SELECT a FROM v WHERE d = ? AND id = ?", d, id);
    if (r) {
      // già contato oggi: se ora arriva dall'app installata, passa tra le installate
      if (a && !r.a) { q.exec("UPDATE v SET a = 1 WHERE d = ? AND id = ?", d, id); q.exec("UPDATE dd SET i = i + 1 WHERE d = ?", d); this.month(m, id, 1, 0); }
      return "dup";
    }
    if (((this.row("SELECT u FROM dd WHERE d = ?", d) || {}).u || 0) >= MAX_DAY) return "max"; // limite di sicurezza contro gli invii in massa
    const f = this.row("SELECT d1 FROM f WHERE id = ?", id), nw = f ? 0 : 1;
    q.exec("INSERT INTO v(d, id, a) VALUES(?, ?, ?)", d, id, a);
    if (!f) q.exec("INSERT INTO f(id, d0, d1) VALUES(?, ?, ?)", id, d, d);
    else if (f.d1 < d) q.exec("UPDATE f SET d1 = ? WHERE id = ?", d, id);
    q.exec("INSERT INTO dd(d, u, i, nw) VALUES(?, 1, ?, ?) ON CONFLICT(d) DO UPDATE SET u = u + 1, i = i + excluded.i, nw = nw + excluded.nw", d, a, nw);
    this.month(m, id, a, nw);
    return "ok";
  }

  month(m, id, a, nw) {
    const q = this.q, r = this.row("SELECT a FROM vm WHERE m = ? AND id = ?", m, id);
    if (!r) {
      q.exec("INSERT INTO vm(m, id, a) VALUES(?, ?, ?)", m, id, a);
      q.exec("INSERT INTO mm(m, u, i, nw) VALUES(?, 1, ?, ?) ON CONFLICT(m) DO UPDATE SET u = u + 1, i = i + excluded.i, nw = nw + excluded.nw", m, a, nw);
    } else if (a && !r.a) {
      q.exec("UPDATE vm SET a = 1 WHERE m = ? AND id = ?", m, id);
      q.exec("UPDATE mm SET i = i + 1 WHERE m = ?", m);
    }
  }

  /* chi spegne le statistiche: via le sue righe e i conteggi che le contengono ancora (i totali più vecchi di 35 giorni restano) */
  forget(id) {
    const q = this.q, f = this.row("SELECT d0 FROM f WHERE id = ?", id);
    for (const r of q.exec("SELECT d, a FROM v WHERE id = ?", id).toArray()) q.exec("UPDATE dd SET u = MAX(u - 1, 0), i = MAX(i - ?, 0) WHERE d = ?", r.a, r.d);
    for (const r of q.exec("SELECT m, a FROM vm WHERE id = ?", id).toArray()) q.exec("UPDATE mm SET u = MAX(u - 1, 0), i = MAX(i - ?, 0) WHERE m = ?", r.a, r.m);
    if (f) { q.exec("UPDATE dd SET nw = MAX(nw - 1, 0) WHERE d = ?", f.d0); q.exec("UPDATE mm SET nw = MAX(nw - 1, 0) WHERE m = ?", f.d0.slice(0, 7)); }
    q.exec("DELETE FROM v WHERE id = ?", id);
    q.exec("DELETE FROM vm WHERE id = ?", id);
    q.exec("DELETE FROM f WHERE id = ?", id);
    return f ? "ok" : "none";
  }

  /* visitatori unici di un periodo: n persone, i di cui con l'app installata almeno una volta */
  uniq(from, to) {
    const r = this.row("SELECT COUNT(*) AS n, COALESCE(SUM(a), 0) AS i FROM (SELECT MAX(a) AS a FROM v WHERE d >= ? AND d <= ? GROUP BY id)", from, to);
    return { n: r.n, i: r.i };
  }

  stats(today) {
    this.prune(today);
    const d0 = addDays(today, -29), m0 = addMonths(today.slice(0, 7), -11);
    const dd = new Map(this.q.exec("SELECT d, u, i, nw FROM dd WHERE d >= ? AND d <= ?", d0, today).toArray().map(r => [r.d, r]));
    const mm = new Map(this.q.exec("SELECT m, u, i, nw FROM mm WHERE m >= ?", m0).toArray().map(r => [r.m, r]));
    const tot = this.row("SELECT COALESCE(SUM(nw), 0) AS n, MIN(d) AS d0 FROM dd");
    const days = [], months = [];
    for (let k = 0; k < 30; k++) { const d = addDays(d0, k), r = dd.get(d); days.push(r ? [d, r.u, r.i, r.nw] : [d, 0, 0, 0]); }
    for (let k = 0; k < 12; k++) { const m = addMonths(m0, k), r = mm.get(m); months.push(r ? [m, r.u, r.i, r.nw] : [m, 0, 0, 0]); }
    return { today, first: tot.d0 || null, tot: tot.n, u1: this.uniq(today, today), u7: this.uniq(addDays(today, -6), today), u30: this.uniq(d0, today), mon: months[11], days, months };
  }
}

/* pagina privata: niente dati dentro, li chiede a /s/data con la chiave scritta dopo # */
function page() {
  const n = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  return new Response(PAGE.replaceAll("__N__", n).replaceAll("__I__", ICON), {
    headers: {
      ...SEC,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + n + "'; style-src 'nonce-" + n + "'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

/* icona della pagina (schermata Home: Condividi › Aggiungi alla schermata Home), PNG 180×180 */
const ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAMAAAAKE/YAAAAAkFBMVEU2lPo1kfc1kfY1kfU1kPQ0jvE0je8zjO4zjO30ayXrZyTnZiTiZygzi+wzi+szi+ozh+PkZSTaYiRuOB8xheAnXJcaM1EaM1AaM08WM1IaLUUTHCgYFhoTFhwRFh4RFR0RFRsIFycSFBoRFBsRFBoRFBkQFBoaExEQEhYPEhgPDhAPDg8PDg4PDQ4JERkCDBS68a08AAACvElEQVR42u3b4W7aMBQF4IwCa5wV6oRCNgJkbshIWcP7v92iSlCS2I0rpc5hOue3hT5dgXSvr/GyG4xHNNFEE0000UQTTTTRRBNNNNFEE0000c0otalFKXy0ystTLWWh0NGqVFEjyclcbA/DHIV+I2FUZgoYrU6RL2Qjwo9KYLQqEylk0IiUZjUAelMVumWu1CLMYSut8k0oNOgqiaHUAOgiCYWObP5+EE000UQTTfRtolUjN4BWqijrqbEh0aosk8ZQUl5jENFVtxyFojaUyPC6fQNEV+awOZYEvrji4KFVXpnbU4kQ77XGQ5umEj8ERmdF6GunEnkpNRzaBkQ00R3oQOoioNGBrw8wOk8iQxJYdJbtT4YUaQaKTg/rJ30Wv15SXPTc+6bJyFv+3eGiF9O5LuP4+DXoj3cltujJw307s9Hqa9AduxJIdNeuBBHduSsBRHfvSvDQFrsSPLTFrgQObbMreUNLJLRtr6xLAI7W5wcuujr1xxB1/uLjoffb+Kc+68MzKPqtg7vTdHB33vIMQkRXHdysnasODhLdBSKaaHdoN1NJv2hHU0mvaFdTSZ9oZ1NJj2i7qaTr4tAt2m4qkdprQzFUpW1ecOUb48VhPgTa7gVX/tuQncqGQFv+yB4Xuszjlx0u+nE8nbQz/Vzb6bzS09lDO/PxChrdB4hoookmGgDtqoPrEy27Vr946Nx0cfj+ZgoO/cHq95BmoOi02BpWv0/rsxoPfVh/9/S5rH4R0Yt77ep3Eh+R0a5ARBNNNNFEE0000UQTTTTRRBNNNNFEE0000UQTTTTRlmibx9quztii59541M649j7J2Rm75ed+Gy9Xuiwvf0BwesZyY3t8PeryevU5Ls/YPZBNd/o8D3Smn5fqA4ZoookmmmiiiSaaaKKJJppoookmmmiiiSaaaKKJ/p/R/wDJTm0Lh87hHQAAAABJRU5ErkJggg==";

const PAGE = `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>Rotate · visitatori unici</title>
<link rel="icon" type="image/png" href="__I__">
<link rel="apple-touch-icon" href="__I__">
<meta name="apple-mobile-web-app-title" content="Visitatori">
<style nonce="__N__">
.viz-root{color-scheme:light;--page:#f9f9f9;--surface:#ffffff;--text:#191919;--text2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--border:rgba(11,11,11,.10);--wash:rgba(11,11,11,.05);--s1:#257de0;--s2:#f47230;--focus:#257de0}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--text:#efefef;--text2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);--wash:rgba(255,255,255,.06);--s1:#338ced;--s2:#e76624;--focus:#338ced}}
:root[data-theme="dark"] .viz-root{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--text:#efefef;--text2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);--wash:rgba(255,255,255,.06);--s1:#338ced;--s2:#e76624;--focus:#338ced}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;background:var(--page);color:var(--text);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:760px;margin:0 auto;padding:max(20px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(28px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
p{margin:0}
.top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px}
.eyebrow{color:var(--text2);font-size:13px;font-weight:600;letter-spacing:.02em}
h1{font-size:26px;line-height:1.15;margin:2px 0 0;font-weight:700;letter-spacing:-.01em}
.badge{flex:none;font-size:12px;font-weight:600;color:var(--text);border:1px solid var(--border);border-radius:99px;padding:3px 10px;margin-top:4px;background:var(--surface)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px}
.hero{padding:18px 18px 16px}
.lbl{color:var(--text2);font-size:14px}
.big{font-size:56px;line-height:1.05;font-weight:600;letter-spacing:-.02em;margin-top:4px}
.sub{color:var(--text2);font-size:13px;margin-top:4px;min-height:1.45em}
.seg1{display:flex;height:8px;border-radius:99px;overflow:hidden;margin-top:12px;gap:2px;background:var(--surface)}
.seg1 i{display:block;height:100%;border-radius:99px;min-width:0}
.tiles{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
@media (min-width:640px){.tiles{grid-template-columns:repeat(4,1fr)}}
.tile{padding:14px 14px 12px}
.val{font-size:28px;line-height:1.15;font-weight:600;margin-top:2px;letter-spacing:-.01em}
.filters{display:flex;align-items:center;gap:8px;margin:20px 0 10px}
.segc{display:inline-flex;background:var(--wash);border-radius:10px;padding:2px}
.segc button{font:inherit;font-size:14px;color:var(--text);background:none;border:0;border-radius:8px;padding:6px 14px;cursor:pointer}
.segc button[aria-pressed="true"]{background:var(--surface);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.12)}
button:focus-visible,svg:focus-visible,input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.plot svg:focus:not(:focus-visible){outline:none}
.chart{margin:0;padding:14px 14px 10px}
.chart figcaption{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.ttl{font-weight:600;font-size:16px}
.lnk{font:inherit;font-size:14px;color:var(--text);background:none;border:1px solid var(--border);border-radius:8px;padding:4px 10px;cursor:pointer}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;color:var(--text2);font-size:13px;margin:6px 0 4px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px}
.k1{background:var(--s1)}.k2{background:var(--s2)}
.b1{fill:var(--s1)}.b2{fill:var(--s2)}.gl{stroke:var(--grid)}.ax{stroke:var(--axis)}.hv{fill:var(--wash)}
.plot{position:relative;touch-action:pan-y;-webkit-user-select:none;user-select:none}
.plot svg{display:block;width:100%;height:auto;overflow:visible}
.plot text{font:11px system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;fill:var(--text2)}
.plot text.cap{fill:var(--text);font-weight:600}
.empty{position:absolute;left:0;right:0;top:38%;text-align:center;color:var(--text2);font-size:14px;padding:0 24px}
.tip{position:absolute;top:0;z-index:2;pointer-events:none;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.14);padding:8px 10px;font-size:13px;min-width:140px;white-space:nowrap}
.tip .tt{color:var(--text2);font-size:12px}
.tip .tv{font-size:20px;font-weight:600;line-height:1.2;margin:1px 0 4px}
.tip .tr{display:flex;align-items:center;gap:6px;line-height:1.5}
.tip .tr b{font-weight:600;min-width:2ch;text-align:right;font-variant-numeric:tabular-nums}
.tip .tr span{color:var(--text2)}
.lk{display:inline-block;width:12px;height:2px;border-radius:1px}
.tbl{overflow-x:auto;margin-top:6px}
table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
th,td{padding:7px 6px;border-bottom:1px solid var(--grid);text-align:right;white-space:nowrap}
thead th{white-space:normal;vertical-align:bottom}
tbody th{color:var(--text);font-weight:400}
@media (max-width:360px){th,td{padding:7px 3px}table{font-size:13px}thead th{font-size:12px}.wd{display:none}}
th:first-child,td:first-child{text-align:left}
th{color:var(--text2);font-weight:500;font-size:13px}
tr:last-child td{border-bottom:0}
.sec{font-size:18px;line-height:1.2;font-weight:700;letter-spacing:-.005em;margin:28px 0 10px}
@media (min-width:640px){.tiles.t2{grid-template-columns:1fr 1fr}}
.meter{height:8px;border-radius:99px;background:var(--wash);overflow:hidden;margin-top:12px}
.meter i{display:block;height:100%;border-radius:99px;background:var(--s1);min-width:2px}
.notes{margin-top:22px;color:var(--text2);font-size:13px}
.notes h2{color:var(--text);font-size:15px;margin:0 0 6px}
.notes ul{margin:0;padding-left:18px}
.notes li{margin:3px 0}
.foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:16px;color:var(--text2);font-size:13px}
.msg{margin-top:16px;padding:12px 14px;color:var(--text)}
.busy #app{opacity:.5;transition:opacity .2s}
form{padding:18px}
form label{display:block;font-weight:600;margin-bottom:8px}
.row{display:flex;gap:8px}
input{flex:1;min-width:0;font:inherit;font-size:16px;color:var(--text);background:var(--page);border:1px solid var(--border);border-radius:10px;padding:10px 12px}
.pri{font:inherit;font-weight:600;color:#fff;background:var(--s1);border:0;border-radius:10px;padding:10px 16px;cursor:pointer}
.err{color:var(--text);margin-top:8px;font-size:14px}
[hidden]{display:none!important}
</style>
</head>
<body class="viz-root">
<main>
<header class="top"><div><p class="eyebrow">Rotate</p><h1>Visitatori unici</h1></div><span class="badge" id="tst" hidden>Archivio di prova</span></header>
<form class="card" id="kf" hidden><label for="ki">Chiave della pagina</label><div class="row"><input id="ki" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="pri" type="submit">Apri</button></div><p class="err" id="ke" role="alert" hidden>⚠︎ Chiave non valida. Controlla il link ricevuto.</p></form>
<div id="app" hidden>
<section class="card hero" aria-labelledby="hl"><p class="lbl" id="hl">Ultimi 30 giorni</p><p class="big" id="h30">0</p><p class="sub" id="h30s"></p><div class="seg1" id="h30b" role="img"></div></section>
<section class="tiles">
<div class="card tile"><p class="lbl">Oggi</p><p class="val" id="v1">0</p><p class="sub" id="s1"></p></div>
<div class="card tile"><p class="lbl">Ultimi 7 giorni</p><p class="val" id="v7">0</p><p class="sub" id="s7"></p></div>
<div class="card tile"><p class="lbl">Questo mese</p><p class="val" id="vm">0</p><p class="sub" id="sm"></p></div>
<div class="card tile"><p class="lbl">Dall'inizio</p><p class="val" id="vt">0</p><p class="sub" id="st"></p></div>
</section>
<div class="filters"><div class="segc" role="group" aria-label="Periodo del grafico"><button type="button" data-r="d" aria-pressed="true">30 giorni</button><button type="button" data-r="m" aria-pressed="false">12 mesi</button></div></div>
<figure class="card chart">
<figcaption><span class="ttl" id="ct">Visitatori unici al giorno</span><button type="button" class="lnk" id="tv" aria-pressed="false">Tabella</button></figcaption>
<div id="gv"><div class="legend"><span><i class="sw k1"></i>App installata</span><span><i class="sw k2"></i>Browser</span></div>
<div class="plot" id="pl"><svg id="sv" tabindex="0" role="img"></svg><p class="empty" id="em" hidden>Ancora nessuna visita. I numeri compaiono quando qualcuno apre la nuova versione di Rotate.</p><div class="tip" id="tp" role="status" aria-live="polite" hidden></div></div></div>
<div class="tbl" id="tw" hidden><table><thead><tr><th scope="col" id="th0">Giorno</th><th scope="col">Totale</th><th scope="col">App installata</th><th scope="col">Browser</th><th scope="col">Nuovi</th></tr></thead><tbody id="tbd"></tbody></table></div>
</figure>
<section id="fly" aria-labelledby="flh" hidden>
<h2 class="sec" id="flh">Commuting · AeroDataBox</h2>
<div class="card hero"><p class="lbl" id="fl0">Richieste rimaste nel piano</p><p class="big" id="f0">0</p><p class="sub" id="f0s"></p><div class="meter" id="f0b" role="img"><i id="f0i"></i></div></div>
<div class="tiles t2">
<div class="card tile"><p class="lbl">Oggi</p><p class="val" id="fa">0</p><p class="sub" id="fas"></p></div>
<div class="card tile"><p class="lbl">Ultimi 31 giorni</p><p class="val" id="fb">0</p><p class="sub" id="fbs"></p></div>
</div>
</section>
<section class="notes"><h2>Come si conta</h2><ul>
<li>Ogni telefono o browser che apre Rotate conta una volta al giorno, con un codice casuale che non identifica la persona. Rotate non salva indirizzi IP.</li>
<li>Su iPhone l'app sulla schermata Home e Safari hanno memorie separate: chi apre Rotate in tutti e due conta due volte. Lo stesso per chi usa più dispositivi o cancella i dati dell'app.</li>
<li>Non conta chi aveva spento le Statistiche anonime prima della v1.2.81, quando c'era ancora l'interruttore.</li>
<li>I giorni seguono l'ora italiana. "Browser" sono le visite da Safari o da un altro browser, senza l'app installata.</li>
<li id="fln" hidden>Commuting: le richieste rimaste nel piano sono il numero che AeroDataBox manda con ogni risposta, quindi valgono dall'ultima richiesta fatta da Rotate. Ogni richiesta vale 2 unità.</li>
</ul></section>
<div class="foot"><span id="up"></span><button type="button" class="lnk" id="rf">Aggiorna</button></div>
</div>
<p class="card msg" id="msg" role="alert" hidden></p>
</main>
<script nonce="__N__">
(function () {
  "use strict";
  var $ = function (i) { return document.getElementById(i); };
  var MO = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
  var MOL = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
  var WD = ["dom", "lun", "mar", "mer", "gio", "ven", "sab"];
  var nf = new Intl.NumberFormat("it-IT");
  var SVGNS = "http://www.w3.org/2000/svg";
  var D = null, R = "d", act = -1, geo = null;
  function hashArgs() { var o = {}; location.hash.replace(/^#/, "").split("&").forEach(function (p) { var i = p.indexOf("="); if (i > 0) o[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1)); }); return o; }
  function sget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function sset(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  var H = hashArgs(), test = H.t === "1", key = H.k || sget("rs_k") || "";
  function num(n) { return nf.format(n); }
  function pct(a, b) { return b ? Math.round(a / b * 100) + "%" : "0%"; }
  function dpart(d) { return { y: +d.slice(0, 4), m: +d.slice(5, 7) - 1, d: +d.slice(8, 10) }; }
  function dshort(d) { var p = dpart(d); return p.d + " " + MO[p.m]; }
  function dmid(d) { var p = dpart(d), w = new Date(Date.UTC(p.y, p.m, p.d, 12)).getUTCDay(); return WD[w] + " " + p.d + " " + MO[p.m]; }
  function dlong(d) { var p = dpart(d), w = new Date(Date.UTC(p.y, p.m, p.d, 12)).getUTCDay(); return WD[w] + " " + p.d + " " + MO[p.m] + " " + p.y; }
  function mlong(m) { return MOL[+m.slice(5, 7) - 1] + " " + m.slice(0, 4); }
  function mshort(m) { return MO[+m.slice(5, 7) - 1]; }
  function el(n, a, p) { var e = document.createElementNS(SVGNS, n); for (var k in a) e.setAttribute(k, a[k]); if (p) p.appendChild(e); return e; }
  function txt(n, a, s, p) { var e = el(n, a, p); e.textContent = s; return e; }
  function showKey(bad) { $("app").hidden = true; $("msg").hidden = true; $("kf").hidden = false; $("ke").hidden = !bad; $("ki").value = ""; }
  function msg(s) { $("msg").textContent = s; $("msg").hidden = false; }

  function load() {
    $("tst").hidden = !test;
    if (!key) { showKey(false); return; }
    document.body.classList.add("busy");
    fetch("/s/data" + (test ? "?t=1" : ""), { headers: { Authorization: "Bearer " + key }, cache: "no-store" })
      .then(function (r) {
        if (r.status === 401) { sset("rs_k", null); key = ""; showKey(true); return null; }
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (j) { if (!j) return; sset("rs_k", key); D = j; $("msg").hidden = true; $("kf").hidden = true; $("app").hidden = false; render(); })
      .catch(function () { msg(D ? "Non riesco ad aggiornare i numeri: controlla la connessione e tocca Aggiorna." : "Non riesco a caricare i numeri: controlla la connessione e ricarica la pagina."); })
      .then(function () { document.body.classList.remove("busy"); });
  }

  function render() {
    var u30 = D.u30, h = u30.n;
    $("h30").textContent = num(h);
    $("h30s").textContent = h ? num(u30.i) + " con l'app installata (" + pct(u30.i, h) + "), " + num(h - u30.i) + " solo dal browser" : "Ancora nessuna visita negli ultimi 30 giorni";
    var b = $("h30b"); while (b.firstChild) b.removeChild(b.firstChild);
    b.hidden = !h;
    if (h) {
      b.setAttribute("aria-label", "Ultimi 30 giorni: " + num(u30.i) + " con l'app installata, " + num(h - u30.i) + " solo dal browser");
      [[u30.i, "k1"], [h - u30.i, "k2"]].forEach(function (s) { if (!s[0]) return; var i = document.createElement("i"); i.className = s[1]; i.style.flex = s[0] + " 1 0"; b.appendChild(i); });
    }
    $("v1").textContent = num(D.u1.n); $("s1").textContent = D.u1.n ? num(D.u1.i) + " con l'app" : "";
    $("v7").textContent = num(D.u7.n); $("s7").textContent = D.u7.n ? num(D.u7.i) + " con l'app" : "";
    $("vm").textContent = num(D.mon[1]); $("sm").textContent = MOL[+D.mon[0].slice(5, 7) - 1];
    $("vt").textContent = num(D.tot); $("st").textContent = D.first ? "dal " + dshort(D.first) + " " + D.first.slice(0, 4) : "";
    var at = new Date(D.at);
    $("up").textContent = "Aggiornato alle " + at.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" }) + " (ora italiana)";
    fly(D.fly);
    draw(); table();
  }

  /* Commuting: richieste ad AeroDataBox (dal worker rotate-fly) */
  function hm(t) { return new Date(t).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" }); }
  function dm(t) { return new Date(t).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" }).replace(".", ""); }
  function plan(rl) {
    if (!rl || !rl.h) return null;
    var g = {};
    Object.keys(rl.h).forEach(function (k) { var m = /^x-ratelimit-(.+)-(limit|remaining|reset)$/.exec(k), v = +rl.h[k]; if (m && isFinite(v)) (g[m[1]] = g[m[1]] || {})[m[2]] = v; });
    var ns = Object.keys(g).filter(function (n) { return g[n].limit > 0 && g[n].remaining >= 0; });
    if (!ns.length) return null;
    var n = ns.filter(function (x) { return /unit/.test(x); })[0] || (ns.indexOf("requests") >= 0 ? "requests" : ns[0]);
    return { n: n, limit: g[n].limit, left: Math.min(g[n].remaining, g[n].limit), reset: g[n].reset };
  }
  function meter(f, lbl) { var b = $("f0b"); b.hidden = !(f >= 0); if (b.hidden) return; $("f0i").style.width = (Math.max(0, Math.min(1, f)) * 100).toFixed(1) + "%"; b.setAttribute("aria-label", lbl); }
  function fly(F) {
    $("fly").hidden = !F; $("fln").hidden = !F;
    if (!F) return;
    if (F.err || !F.max) {
      $("fl0").textContent = "Richieste ad AeroDataBox"; $("f0").textContent = "—"; meter(-1);
      $("f0s").textContent = "Non riesco a leggere i numeri del server dei voli: tocca Aggiorna tra poco.";
      $("fa").textContent = $("fb").textContent = "—"; $("fas").textContent = $("fbs").textContent = ""; return;
    }
    var n31 = 0, n1 = 0;
    (F.days || []).forEach(function (r) { n31 += r[1]; if (r[0] === F.today) n1 = r[1]; });
    var capLeft = Math.max(0, F.max.m - n31), P = plan(F.rl), t;
    if (P) {
      var per = /unit/.test(P.n) ? 2 : 1, left = Math.floor(P.left / per);
      $("fl0").textContent = "Richieste rimaste nel piano"; $("f0").textContent = num(left);
      t = per === 2 ? num(P.left) + " unità su " + num(P.limit) : num(P.left) + " su " + num(P.limit);
      if (P.reset >= 0) t += " · si rinnova il " + dm(F.rl.at + P.reset * 1000);
      t += " · dato " + (dm(F.rl.at) === dm(D.at) ? "delle " + hm(F.rl.at) : "del " + dm(F.rl.at) + " alle " + hm(F.rl.at));
      $("f0s").textContent = t; meter(P.left / P.limit, num(left) + " richieste rimaste nel piano, " + num(P.left) + " unità su " + num(P.limit));
    } else {
      $("fl0").textContent = "Richieste rimaste (limite di Rotate)"; $("f0").textContent = num(capLeft);
      $("f0s").textContent = F.key ? "su " + num(F.max.m) + " in 31 giorni · il dato del piano arriva con la prossima richiesta ad AeroDataBox" : "Chiave AeroDataBox non impostata nel worker rotate-fly";
      meter(capLeft / F.max.m, num(capLeft) + " richieste rimaste su " + num(F.max.m) + " in 31 giorni");
    }
    $("fa").textContent = num(n1); $("fas").textContent = "su " + num(F.max.d) + " al giorno";
    $("fb").textContent = num(n31); $("fbs").textContent = "su " + num(F.max.m) + " · ne restano " + num(capLeft);
  }

  function rows() { return R === "d" ? D.days : D.months; }

  function niceStep(max) {
    if (max <= 4) return 1;
    var raw = max / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }

  function draw() {
    var sv = $("sv"), rs = rows(), n = rs.length;
    while (sv.firstChild) sv.removeChild(sv.firstChild);
    var W = Math.max(280, $("pl").clientWidth), Ht = 236, pt = 22, pb = 26;
    var max = 0; rs.forEach(function (r) { if (r[1] > max) max = r[1]; });
    var step = niceStep(max), top = step * Math.ceil(max / step);
    if (step === 1) top = Math.max(top, 4);
    var pl = 10 + 7 * String(num(top)).length, pr = 4, ph = Ht - pt - pb, base = pt + ph;
    var band = (W - pl - pr) / n, bw = Math.min(24, Math.max(3, band * (R === "d" ? .62 : .5))), GAP = 2;
    var y = function (v) { return base - ph * v / top; };
    sv.setAttribute("viewBox", "0 0 " + W + " " + Ht);
    sv.setAttribute("width", W); sv.setAttribute("height", Ht);
    sv.setAttribute("aria-label", (R === "d" ? "Grafico a colonne dei visitatori unici al giorno, ultimi 30 giorni" : "Grafico a colonne dei visitatori unici al mese, ultimi 12 mesi") + ". Tutti i valori sono nella Tabella; con le frecce scorri le colonne.");
    var hv = el("rect", { x: 0, y: pt - 6, width: band, height: ph + 6, rx: 4, class: "hv", visibility: "hidden" }, sv);
    for (var v = step; v <= top + 1e-9; v += step) {
      el("line", { x1: pl, x2: W - pr, y1: y(v), y2: y(v), class: "gl", "stroke-width": 1, "shape-rendering": "crispEdges" }, sv);
      txt("text", { x: pl - 6, y: y(v) + 4, "text-anchor": "end" }, num(v), sv);
    }
    txt("text", { x: pl - 6, y: base + 4, "text-anchor": "end" }, "0", sv);
    var pk = -1, pv = 0;
    rs.forEach(function (r, k) {
      if (r[1] >= pv && r[1] > 0) { pv = r[1]; pk = k; }
      var x = pl + k * band + (band - bw) / 2, a = r[2], bwz = r[1] - r[2];
      var segs = [];
      if (a > 0) segs.push([0, a, "b1"]);
      if (bwz > 0) segs.push([a, r[1], "b2"]);
      segs.forEach(function (s, i) {
        var y0 = y(s[0]) - (i > 0 ? GAP : 0), y1 = y(s[1]);
        if (y0 - y1 < 1.5) y1 = y0 - 1.5;
        var last = i === segs.length - 1, rr = last ? Math.min(4, bw / 2, y0 - y1) : 0;
        var d = "M" + x + "," + y0 + "V" + (y1 + rr) + (rr ? "A" + rr + "," + rr + " 0 0 1 " + (x + rr) + "," + y1 : "") + "H" + (x + bw - rr) + (rr ? "A" + rr + "," + rr + " 0 0 1 " + (x + bw) + "," + (y1 + rr) : "") + "V" + y0 + "Z";
        el("path", { d: d, class: s[2] }, sv);
      });
    });
    el("line", { x1: pl, x2: W - pr, y1: base + .5, y2: base + .5, class: "ax", "stroke-width": 1, "shape-rendering": "crispEdges" }, sv);
    // valori sopra le colonne: l'ultima e la più alta
    var caps = [];
    if (rs[n - 1][1] > 0) caps.push(n - 1);
    if (pk >= 0 && pk < n - 3) caps.push(pk);
    caps.forEach(function (k) { txt("text", { x: pl + (k + .5) * band, y: y(rs[k][1]) - 6, "text-anchor": "middle", class: "cap" }, num(rs[k][1]), sv); });
    // etichette dei giorni (ogni 7, contando da oggi) o dei mesi
    for (var k = n - 1; k >= 0; k -= (R === "d" ? 7 : band < 22 ? 2 : 1)) {
      var cx = pl + (k + .5) * band, s = R === "d" ? (k === n - 1 ? "oggi" : dshort(rs[k][0])) : mshort(rs[k][0]), an = "middle";
      if (R === "d" && k === n - 1) an = "end", cx = Math.min(cx + 6, W - 1);
      txt("text", { x: cx, y: base + 18, "text-anchor": an }, s, sv);
    }
    $("em").hidden = max > 0;
    geo = { pl: pl, band: band, n: n, W: W, hv: hv };
    if (act >= n) act = n - 1;
    showTip(act);
  }

  function showTip(k) {
    act = k;
    var tp = $("tp");
    if (!geo || k < 0 || !D) { tp.hidden = true; if (geo) geo.hv.setAttribute("visibility", "hidden"); return; }
    var r = rows()[k];
    geo.hv.setAttribute("x", geo.pl + k * geo.band); geo.hv.setAttribute("width", geo.band); geo.hv.setAttribute("visibility", "visible");
    while (tp.firstChild) tp.removeChild(tp.firstChild);
    var t = document.createElement("div"); t.className = "tt"; t.textContent = R === "d" ? dlong(r[0]) : mlong(r[0]); tp.appendChild(t);
    var v = document.createElement("div"); v.className = "tv"; v.textContent = num(r[1]) + (r[1] === 1 ? " visitatore" : " visitatori"); tp.appendChild(v);
    [[r[2], "App installata", "k1"], [r[1] - r[2], "Browser", "k2"], [r[3], r[3] === 1 ? "nuovo" : "nuovi", ""]].forEach(function (s) {
      var row = document.createElement("div"); row.className = "tr";
      var i = document.createElement("i"); i.className = "lk " + s[2]; row.appendChild(i);
      var b = document.createElement("b"); b.textContent = num(s[0]); row.appendChild(b);
      var sp = document.createElement("span"); sp.textContent = s[1]; row.appendChild(sp);
      tp.appendChild(row);
    });
    tp.hidden = false;
    var pw = $("pl").clientWidth, sc = pw / geo.W, cx = (geo.pl + (k + .5) * geo.band) * sc, w = tp.offsetWidth;
    var left = cx < pw / 2 ? cx + 14 : cx - 14 - w;
    tp.style.left = Math.max(0, Math.min(pw - w, left)) + "px";
  }

  function table() {
    var rs = rows().slice().reverse(), tb = $("tbd");
    $("th0").textContent = R === "d" ? "Giorno" : "Mese";
    while (tb.firstChild) tb.removeChild(tb.firstChild);
    rs.forEach(function (r) {
      var tr = document.createElement("tr");
      [R === "d" ? dmid(r[0]) : mlong(r[0]), num(r[1]), num(r[2]), num(r[1] - r[2]), num(r[3])].forEach(function (s, i) {
        var c = document.createElement(i ? "td" : "th");
        if (!i && R === "d") { c.setAttribute("scope", "row"); var w = document.createElement("span"); w.className = "wd"; w.textContent = s.slice(0, 4); c.appendChild(w); c.appendChild(document.createTextNode(s.slice(4))); }
        else { if (!i) c.setAttribute("scope", "row"); c.textContent = s; }
        tr.appendChild(c);
      });
      tb.appendChild(tr);
    });
  }

  function kAt(ev) {
    var b = $("sv").getBoundingClientRect(), x = (ev.clientX - b.left) * geo.W / b.width;
    return Math.max(0, Math.min(geo.n - 1, Math.floor((x - geo.pl) / geo.band)));
  }
  var sv = $("sv");
  sv.addEventListener("pointerdown", function (e) { if (geo) showTip(kAt(e)); });
  sv.addEventListener("pointermove", function (e) { if (geo && (e.pointerType === "mouse" || e.buttons)) showTip(kAt(e)); });
  sv.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") showTip(-1); });
  document.addEventListener("pointerdown", function (e) { if (!sv.contains(e.target)) showTip(-1); });
  sv.addEventListener("focus", function () { if (act < 0 && geo) showTip(geo.n - 1); });
  sv.addEventListener("blur", function () { showTip(-1); });
  sv.addEventListener("keydown", function (e) {
    if (!geo) return;
    var k = act < 0 ? geo.n - 1 : act;
    if (e.key === "ArrowLeft") k = Math.max(0, k - 1);
    else if (e.key === "ArrowRight") k = Math.min(geo.n - 1, k + 1);
    else if (e.key === "Home") k = 0;
    else if (e.key === "End") k = geo.n - 1;
    else if (e.key === "Escape") k = -1;
    else return;
    e.preventDefault(); showTip(k);
  });
  Array.prototype.forEach.call(document.querySelectorAll("[data-r]"), function (b) {
    b.addEventListener("click", function () {
      R = b.getAttribute("data-r");
      Array.prototype.forEach.call(document.querySelectorAll("[data-r]"), function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      $("ct").textContent = R === "d" ? "Visitatori unici al giorno" : "Visitatori unici al mese";
      act = -1; if (D) { draw(); table(); }
    });
  });
  $("tv").addEventListener("click", function () {
    var on = $("tw").hidden;
    $("tw").hidden = !on; $("gv").hidden = on;
    this.setAttribute("aria-pressed", String(on)); this.textContent = on ? "Grafico" : "Tabella";
    if (!on && D) draw();
  });
  $("rf").addEventListener("click", load);
  $("kf").addEventListener("submit", function (e) {
    e.preventDefault();
    key = $("ki").value.trim(); if (!key) return;
    history.replaceState(null, "", "#k=" + encodeURIComponent(key) + (test ? "&t=1" : ""));
    load();
  });
  var rt = 0;
  window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { if (D && !$("gv").hidden) draw(); }, 120); });
  window.addEventListener("hashchange", function () { H = hashArgs(); test = H.t === "1"; if (H.k) key = H.k; load(); });
  load();
})();
</script>
</body>
</html>`;
