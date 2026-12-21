/* Rotate · voli per il commuting (Cloudflare Worker, formato "ES module")
 *
 * Dà all'app gli orari dei voli tra la base e l'aeroporto di casa e lo stato di un volo
 * (in orario, in ritardo, cancellato). I dati li chiede il Worker al fornitore (AeroDataBox)
 * con la sua chiave: il fornitore vede solo il Worker, mai il telefono di chi usa l'app.
 * Il Worker non legge e non salva l'indirizzo IP né altro della richiesta. Tiene solo una
 * copia temporanea delle risposte del fornitore (la stessa per tutti, non legata a chi la chiede),
 * così la stessa finestra di orari si chiede una volta sola.
 *
 * Cosa resta salvato (Durable Object con SQLite):
 *   c   richiesta al fornitore + voli già semplificati + scadenza   via un giorno dopo la scadenza
 *       (scadenza: 15 minuti per i voli di oggi e di domani, 6 ore per quelli dei giorni dopo)
 *   n   giorno + numero di richieste fatte al fornitore             ultimi 40 giorni, solo numeri
 *   m   quota del piano dall'ultima risposta del fornitore          intestazioni x-ratelimit-* di RapidAPI, solo numeri
 *
 * Configurazione (vedi LEGGIMI.md):
 *   - binding Durable Object con nome variabile FLY, classe Fly (migrazione "v1", new_sqlite_classes)
 *   - variabile segreta FLY_KEY: la chiave AeroDataBox (RapidAPI)
 *   - (facoltativo) MAX_DAY: richieste al fornitore al giorno (predefinito 80: ogni richiesta vale 2 unità,
 *     80 al giorno stanno nelle 5.000 unità al mese del piano Pro); oltre, l'app
 *     riceve solo le copie già salvate, così la quota del piano non si supera mai
 *   - (facoltativo) MAX_MONTH: richieste al fornitore negli ultimi 31 giorni, oggi compreso (predefinito MAX_DAY × 31).
 *     Con un piano piccolo è meglio di un MAX_DAY basso: nei giorni di commuting si aggiorna di più e il totale
 *     resta nel piano qualunque sia il giorno in cui si rinnova (es. 400 unità al mese: MAX_MONTH 190, MAX_DAY 40)
 *   - (facoltativo) FLY_HOST: host del fornitore (predefinito aerodatabox.p.rapidapi.com)
 *   - (facoltativo) ORIGINS: altre origini permesse, separate da virgola
 *
 * Interfaccia (solo GET e solo dall'app, cioè con un'origine permessa):
 *   GET /dep?ap=FCO&dst=BRI&t=<ms>&tz=Europe/Rome&h=12   partenze da ap verso dst dall'istante t per h ore (max 12)
 *   GET /arr?ap=FCO&org=BRI&t=<ms>&tz=Europe/Rome&h=12   arrivi in ap da org nelle h ore prima dell'istante t
 *   GET /flight?fn=AZ1607&d=2026-12-19[&from=FCO&to=BRI] stato di un volo (d = data locale di partenza)
 *   GET /health                                          {"ok":true,"ready":bool}
 *   Risposta: {"f":[voli],"at":ms,"src":"AeroDataBox","stale":0|1,"beg":ms,"end":ms}
 *   volo = {fn,al,aln,from,to,dep:{ap,s,e,r,t,g},arr:{ap,s,e,r,t,g},st,ac}
 *   s = orario previsto, e = stimato o effettivo (block), r = decollo/atterraggio; tutti in ms UTC.
 *   beg/end (solo /dep e /arr): la finestra coperta, per chiedere quella dopo (o prima).
 *
 * Per la pagina privata delle statistiche (worker rotate-stats, binding di servizio con entrypoint "Usage"):
 *   usage()  richieste al fornitore per giorno (ultimi 31), limiti MAX_DAY/MAX_MONTH e quota del piano.
 *   È una chiamata tra worker (RPC): non ha un indirizzo e da internet non si raggiunge.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

const ORIGINS = ["https://rotate-lab.github.io"];
const TZ = "Europe/Rome", SRC = "AeroDataBox", MAX_DAY = 80, H = 36e5;
/* dopo un errore del fornitore, per un po' la stessa richiesta non lo richiama: un guasto non consuma la quota del giorno */
const BACK = { net: 2 * 6e4, provider: 2 * 6e4, key: 10 * 6e4, quota: 15 * 6e4, range: H };
const IATA = /^[A-Z]{3}$/, DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, FN = /^([A-Z0-9]{2})(\d{1,4}[A-Z]?)$/;

const SEC = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" };
const J = (x, status = 200, h = {}) => new Response(JSON.stringify(x), { status, headers: { ...SEC, ...h, "Content-Type": "application/json" } });

/* ora locale "AAAA-MM-GGTHH:MM" di un istante in un fuso (il fornitore vuole l'ora locale dell'aeroporto) */
const FMT = new Map();
function local(t, tz) {
  let f = FMT.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); FMT.set(tz, f); }
  const p = {}; for (const x of f.formatToParts(new Date(t))) p[x.type] = x.value;
  return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
}
function tzOk(tz) { if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){1,2}$/.test(tz)) return false; try { local(0, tz); return true; } catch (e) { return false; } }
const naive = s => Date.parse(s + ":00Z");
/* finestra del fornitore: da t0 (ora intera) per 12 ore locali; al cambio dell'ora legale 11, per non superare le 12 */
function win(t0, tz) {
  const a = local(t0, tz);
  let n = 12, b = local(t0 + n * H, tz);
  if (naive(b) - naive(a) > 12 * H) { n = 11; b = local(t0 + n * H, tz); }
  return [a, b, t0 + n * H];
}
const fmtDay = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
function romeDay(t = Date.now()) { const p = {}; for (const x of fmtDay.formatToParts(new Date(t))) p[x.type] = x.value; return p.year + "-" + p.month + "-" + p.day; }
const addDays = (d, n) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 12) + n * 864e5).toISOString().slice(0, 10);
/* limiti: richieste al giorno e negli ultimi 31 giorni */
function limits(env) { const d = Math.max(1, Math.round(+env.MAX_DAY || MAX_DAY)); return { d, m: Math.max(1, Math.round(+env.MAX_MONTH || d * 31)) }; }

/* dal formato del fornitore a quello dell'app: solo quello che serve */
const ms = o => { if (!o) return null; const s = o.utc || o.local; if (!s) return null; const v = Date.parse(String(s).trim().replace(" ", "T")); return isFinite(v) ? v : null; };
const side = (x, ap) => ({ ap: String((x && x.airport && x.airport.iata) || ap || "").toUpperCase(), s: ms(x && x.scheduledTime), e: ms(x && x.revisedTime) || ms(x && x.predictedTime), r: ms(x && x.runwayTime), t: String((x && x.terminal) || "").slice(0, 8), g: String((x && x.gate) || "").slice(0, 8) });
function norm(x, kind, ap) {
  if (!x || typeof x !== "object" || x.isCargo) return null;
  let d = x.departure, a = x.arrival;
  /* senza withLeg il fornitore dà solo "movement": l'altro aeroporto e l'orario in quello chiesto */
  if (!d && !a && x.movement) { const m = x.movement; if (kind === "arr") { a = Object.assign({}, m, { airport: { iata: ap } }); d = { airport: m.airport }; } else { d = Object.assign({}, m, { airport: { iata: ap } }); a = { airport: m.airport }; } }
  const D = side(d, kind === "dep" ? ap : ""), A = side(a, kind === "arr" ? ap : "");
  if (!IATA.test(D.ap) || !IATA.test(A.ap)) return null;
  const al = x.airline || {}, fn = String(x.number || "").toUpperCase().replace(/\s+/g, "");
  if (!FN.test(fn)) return null;
  /* cs = numero in codeshare (lo stesso aereo venduto con il numero di un'altra compagnia, come AZ 1745 operato da Volotea):
     la compagnia è quella del numero; il nome solo se è proprio quella */
  const cs = x.codeshareStatus === "IsCodeshared", mk = fn.slice(0, 2), ai = String(al.iata || "").toUpperCase();
  const o = { fn, al: cs ? mk : String(ai || mk).slice(0, 3), aln: !cs || ai === mk ? String(al.name || "").slice(0, 60) : "", from: D.ap, to: A.ap, dep: D, arr: A, st: String(x.status || "").slice(0, 24), ac: String((x.aircraft && x.aircraft.model) || "").slice(0, 40) };
  if (cs) o.cs = 1;
  return o;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    try {
      if (p === "/health") return J({ ok: true, ready: !!(env.FLY && env.FLY_KEY) });
      if (p === "/dep" || p === "/arr" || p === "/flight") return await api(req, env, url, p.slice(1));
      return J({ error: "not found" }, 404);
    } catch (e) {
      return J({ error: "server" }, 500);
    }
  },
};

async function api(req, env, url, kind) {
  const origin = req.headers.get("Origin") || "";
  const allowed = ORIGINS.concat(String(env.ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean));
  const ok = allowed.includes(origin);
  const cors = ok ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" } : { "Vary": "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { status: ok ? 204 : 403, headers: { ...SEC, ...cors } });
  if (req.method !== "GET") return J({ error: "method" }, 405, cors);
  if (!ok) return J({ error: "origin" }, 403, cors);
  if (!env.FLY || !env.FLY_KEY) return J({ error: "config" }, 503, cors);
  const q = url.searchParams, now = Date.now(), s = env.FLY.get(env.FLY.idFromName("all")), max = limits(env);

  if (kind === "flight") {
    const m = String(q.get("fn") || "").toUpperCase().replace(/\s+/g, "").match(FN), d = q.get("d") || "";
    if (!m || !DAY.test(d)) return J({ error: "params" }, 400, cors);
    const dt = Date.parse(d + "T12:00:00Z");
    if (!(dt > now - 4 * 864e5 && dt < now + 370 * 864e5)) return J({ error: "range" }, 400, cors);
    const fn = m[1] + m[2], near = Math.abs(dt - now) < 2 * 864e5;
    const r = await s.load("f|" + fn + "|" + d, "/flights/number/" + fn + "/" + d + "?withAircraftImage=false&withLocation=false", near ? 15 * 6e4 : 6 * H, max, kind, "");
    if (r.err) return J({ error: r.err }, r.status, cors);
    let f = JSON.parse(r.v);
    const from = q.get("from") || "", to = q.get("to") || "";
    /* un numero può avere più tratte nello stesso giorno: se l'app dice quale, solo quella */
    if (IATA.test(from) || IATA.test(to)) { const g = f.filter(x => (!IATA.test(from) || x.from === from) && (!IATA.test(to) || x.to === to)); if (g.length) f = g; }
    return J({ f, at: r.at, src: SRC, stale: r.stale ? 1 : 0 }, 200, cors);
  }

  const dep = kind === "dep", ap = q.get("ap") || "", other = q.get(dep ? "dst" : "org") || "", tz = q.get("tz") || "", t = Math.round(+q.get("t"));
  if (!IATA.test(ap) || !IATA.test(other) || ap === other || !tzOk(tz) || !(t > now - 3 * 864e5 && t < now + 370 * 864e5)) return J({ error: "params" }, 400, cors);
  const h = Math.min(12, Math.max(1, Math.round(+q.get("h") || 12)));
  /* finestra allineata all'ora intera: la stessa per tutti (e per tutte le destinazioni), una sola richiesta al fornitore */
  let t0 = dep ? Math.floor(t / H) * H : Math.ceil(t / H) * H - 12 * H, [a, b, t1] = win(t0, tz);
  /* arrivi: se il cambio dell'ora accorcia la finestra a 11 ore, la sposto avanti di un'ora così arriva fino a t */
  if (!dep && t1 < t) { t0 += H; [a, b, t1] = win(t0, tz); }
  const live = t0 < now + 24 * H && t1 > now - 6 * H, ttl = live ? 15 * 6e4 : t0 > now ? 6 * H : H;
  const path = "/flights/airports/iata/" + ap + "/" + a + "/" + b + "?withLeg=true&direction=" + (dep ? "Departure" : "Arrival") + "&withCancelled=true&withCodeshared=true&withCargo=false&withPrivate=false&withLocation=false";
  /* anche i numeri in codeshare (v1.2.83): un volo della propria compagnia operato da un'altra (es. AZ 1745 con Volotea) c'è
     solo così; quale numero mostrare lo decide l'app. "cs|" nella chiave: le copie salvate prima, senza codeshare, non valgono più */
  const r = await s.load(kind + "|cs|" + ap + "|" + a + "|" + b, path, ttl, max, kind, ap);
  if (r.err) return J({ error: r.err }, r.status, cors);
  const lo = dep ? t : Math.max(t0, t - h * H), hi = dep ? Math.min(t1, t + h * H) : t;
  const f = JSON.parse(r.v).filter(x => dep ? x.to === other && x.dep.s >= lo && x.dep.s <= hi : x.from === other && x.arr.s >= lo && x.arr.s <= hi);
  f.sort((x, y) => dep ? x.dep.s - y.dep.s : x.arr.s - y.arr.s);
  return J({ f, at: r.at, src: SRC, stale: r.stale ? 1 : 0, beg: lo, end: hi }, 200, cors);
}

export class Fly extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.q = ctx.storage.sql;
    this.q.exec("CREATE TABLE IF NOT EXISTS c (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL, at INTEGER NOT NULL)");
    this.q.exec("CREATE TABLE IF NOT EXISTS n (d TEXT PRIMARY KEY, n INTEGER NOT NULL)");
    this.q.exec("CREATE TABLE IF NOT EXISTS m (k TEXT PRIMARY KEY, v TEXT NOT NULL, at INTEGER NOT NULL)");
    this.w = new Map();
    this.f = new Map();
  }
  /* copia salvata ancora valida, oppure una sola richiesta al fornitore anche se arrivano in tanti insieme */
  async load(k, path, ttl, max, kind, ap) {
    const row = this.q.exec("SELECT v, exp, at FROM c WHERE k = ?", k).toArray()[0];
    if (row && row.exp > Date.now()) return { v: row.v, at: row.at };
    const b = this.f.get(k);
    if (b && b.u > Date.now()) return row ? { v: row.v, at: row.at, stale: 1 } : b.e;
    if (this.w.has(k)) return this.w.get(k);
    const p = this.pull(k, path, ttl, max, kind, ap, row).finally(() => this.w.delete(k));
    this.w.set(k, p);
    return p;
  }
  async pull(k, path, ttl, max, kind, ap, row) {
    const now = Date.now(), d = romeDay(now), old = e => row ? { v: row.v, at: row.at, stale: 1 } : e;
    const fail = e => { const t = BACK[e.err] || 0; if (t) { if (this.f.size > 500) this.f.clear(); this.f.set(k, { u: Date.now() + t, e }); } return old(e); };
    /* limite del giorno e limite degli ultimi 31 giorni (oggi compreso): oltre l'uno o l'altro, solo le copie salvate */
    const used = (this.q.exec("SELECT n FROM n WHERE d = ?", d).toArray()[0] || {}).n || 0;
    const used31 = (this.q.exec("SELECT COALESCE(SUM(n), 0) AS s FROM n WHERE d >= ?", addDays(d, -30)).toArray()[0] || {}).s || 0;
    if (used >= max.d || used31 >= max.m) return old({ err: "quota", status: 503 });
    this.q.exec("INSERT INTO n (d, n) VALUES (?, 1) ON CONFLICT(d) DO UPDATE SET n = n + 1", d);
    const env = this.env, host = String(env.FLY_HOST || "aerodatabox.p.rapidapi.com"), base = String(env.FLY_BASE || "https://" + host);
    let r;
    try { r = await fetch(base + path, { headers: { "x-rapidapi-key": String(env.FLY_KEY || ""), "x-rapidapi-host": host, "Accept": "application/json" } }); }
    catch (e) { return fail({ err: "net", status: 502 }); }
    this.quota(r, now);
    let list;
    if (r.status === 204 || r.status === 404) list = [];
    else if (r.status === 401 || r.status === 403) return fail({ err: "key", status: 502 });
    else if (r.status === 429) return fail({ err: "quota", status: 503 });
    else if (r.status === 400) return fail({ err: "range", status: 422 });
    else if (!r.ok) return fail({ err: "provider", status: 502 });
    else {
      let j = null; try { j = JSON.parse(await r.text()); } catch (e) { return fail({ err: "provider", status: 502 }); }
      const items = kind === "flight" ? (Array.isArray(j) ? j : []) : ((j && (kind === "dep" ? j.departures : j.arrivals)) || []);
      list = (Array.isArray(items) ? items : []).map(x => norm(x, kind, ap)).filter(Boolean).slice(0, 3000);
    }
    const v = JSON.stringify(list);
    this.f.delete(k);
    this.q.exec("INSERT INTO c (k, v, exp, at) VALUES (?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp, at = excluded.at", k, v, now + (list.length ? ttl : Math.min(ttl, 30 * 6e4)), now);
    this.q.exec("DELETE FROM c WHERE exp < ?", now - 864e5);
    this.q.exec("DELETE FROM n WHERE d < ?", addDays(d, -40));
    return { v, at: now };
  }
  /* quota del piano dichiarata da RapidAPI nelle intestazioni x-ratelimit-* (limite, rimaste, secondi al rinnovo): solo numeri */
  quota(r, now) {
    try {
      const h = {}; let n = 0;
      for (const [k, v] of r.headers) if (/^x-ratelimit-[a-z0-9-]{1,40}$/i.test(k) && n < 12) { h[k.toLowerCase()] = String(v).slice(0, 40); n++; }
      if (n) this.q.exec("INSERT INTO m (k, v, at) VALUES ('rl', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at", JSON.stringify(h), now);
    } catch (e) { }
  }
  /* per la pagina privata: richieste al fornitore degli ultimi 31 giorni (oggi compreso) e l'ultima quota del piano */
  usage() {
    const d = romeDay(), days = this.q.exec("SELECT d, n FROM n WHERE d >= ? ORDER BY d", addDays(d, -30)).toArray().map(x => [x.d, x.n]);
    const row = this.q.exec("SELECT v, at FROM m WHERE k = 'rl'").toArray()[0];
    let h = null; try { h = row ? JSON.parse(row.v) : null; } catch (e) { }
    return { today: d, days, rl: h ? { h, at: row.at } : null };
  }
}

/* entrypoint "Usage": lo chiama solo rotate-stats con il suo binding di servizio (non ha un indirizzo internet) */
export class Usage extends WorkerEntrypoint {
  async usage() {
    const env = this.env;
    if (!env.FLY) return { err: "config" };
    const u = await env.FLY.get(env.FLY.idFromName("all")).usage();
    return Object.assign(u, { max: limits(env), key: !!env.FLY_KEY, at: Date.now() });
  }
}
