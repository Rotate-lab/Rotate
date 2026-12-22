/* Rotate · voli per il commuting (Cloudflare Worker, formato "ES module")
 *
 * Dà all'app gli orari dei voli tra la base e l'aeroporto di casa e lo stato del suo ultimo volo
 * (in orario, in ritardo, cancellato). I dati li chiede il Worker al fornitore (AeroDataBox)
 * con la sua chiave: il fornitore vede solo il Worker, mai il telefono di chi usa l'app.
 * Il Worker non legge e non salva l'indirizzo IP né altro della richiesta.
 *
 * Tabellone della base (v1.2.91): il Worker tiene le partenze e gli arrivi di tutta la giornata della base
 * (la stessa copia per tutti) e a ogni app manda solo i voli della sua tratta. Il fornitore dà al massimo
 * 12 ore per richiesta, quindi una giornata sono 2 richieste: 00-12 e 12-24, ora della base (partenze e
 * arrivi insieme, direction=Both).
 *   - ogni notte (Cron Trigger, "0 2 * * *" UTC) scarica il giorno tra 6 giorni delle basi usate negli
 *     ultimi 14 giorni: così oggi e i 6 giorni dopo (7 giorni) sono sempre pronti. Se manca un pezzo
 *     (base nuova, notte saltata) lo prende la notte dopo o alla prima richiesta. Il Worker fa solo una
 *     chiamata (kick): il lavoro lo fa il Durable Object a passi, una sveglia (alarm) per passo.
 *   - dal 7° al 13° giorno dopo oggi: orari probabili, copiati dallo stesso giorno della settimana prima (p = 1);
 *     diventano veri quando il giorno entra nei 7. Più avanti di 13 giorni: errore "range".
 *   - il giorno stesso: alla prima richiesta la copia (di qualche giorno prima) si riscarica con ritardi e
 *     cancellazioni; poi la metà di giornata in corso (o quella che comincia entro un'ora) si riscarica
 *     al massimo ogni REFRESH minuti (60), solo se qualcuno guarda; una metà finita non si aggiorna più.
 *   - le copie durano al massimo 7 giorni (condizioni di AeroDataBox): poi si cancellano.
 *
 * Cosa resta salvato (Durable Object con SQLite):
 *   bh  metà giornata del tabellone: base, data, metà, ora della copia, numero di voli   al massimo 7 giorni
 *   bd  i voli di una metà, divisi per l'altro aeroporto (orari, numeri, stato)            al massimo 7 giorni
 *   bp, br  copia nuova in arrivo: la risposta del fornitore in pezzi ancora da leggere    via appena letta (al massimo un'ora)
 *       Sul piano gratuito ogni chiamata ha pochi millisecondi di calcolo: la risposta di un aeroporto grande (oltre
 *       1 MB) si taglia tra un volo e l'altro e si legge un pezzo per chiamata (digest), poi prende il posto della vecchia.
 *   nq  la lista della notte: metà da scaricare (base, data, metà, fuso)                   via appena scaricate
 *   b   basi usate: codice aeroporto, fuso, ultima richiesta                                via dopo 60 giorni
 *   c   copie delle richieste vecchie (/dep /arr /flight, app fino alla v1.2.90)           via un giorno dopo la scadenza
 *       (scadenza: 15 minuti per i voli di oggi e di domani, 6 ore per quelli dei giorni dopo)
 *   n   giorno + numero di richieste fatte al fornitore             ultimi 40 giorni, solo numeri
 *   m   quota del piano dall'ultima risposta del fornitore          intestazioni x-ratelimit-* di RapidAPI, solo numeri
 *
 * Configurazione (vedi LEGGIMI.md):
 *   - binding Durable Object con nome variabile FLY, classe Fly (migrazione "v1", new_sqlite_classes)
 *   - Cron Trigger "0 2 * * *" (ogni notte alle 2 UTC, le 3 in Italia d'inverno e le 4 d'estate)
 *   - variabile segreta FLY_KEY: la chiave AeroDataBox (RapidAPI)
 *   - (facoltativo) MAX_DAY: richieste al fornitore al giorno (predefinito 80: ogni richiesta vale 2 unità,
 *     80 al giorno stanno nelle 5.000 unità al mese del piano Pro); oltre, l'app
 *     riceve solo le copie già salvate, così la quota del piano non si supera mai
 *   - (facoltativo) MAX_MONTH: richieste al fornitore negli ultimi 31 giorni, oggi compreso (predefinito MAX_DAY × 31).
 *     Con un piano piccolo è meglio di un MAX_DAY basso: il totale resta nel piano qualunque sia il giorno
 *     in cui si rinnova (es. 400 unità al mese: MAX_MONTH 190, MAX_DAY 40)
 *   - (facoltativo) RESERVE: richieste dei 31 giorni tenute per la notte e per le prime copie (predefinito 30):
 *     gli aggiornamenti dei ritardi si fermano prima (anche 4 al giorno prima di MAX_DAY)
 *   - (facoltativo) REFRESH: minuti tra due aggiornamenti dei ritardi della stessa metà di giornata (predefinito 60)
 *   - (facoltativo) MAX_BASES: basi scaricate ogni notte, le più usate di recente (predefinito 3)
 *   - (facoltativo) FLY_HOST: host del fornitore (predefinito aerodatabox.p.rapidapi.com)
 *   - (facoltativo) ORIGINS: altre origini permesse, separate da virgola
 *
 * Interfaccia (solo GET e solo dall'app, cioè con un'origine permessa):
 *   GET /day?b=FCO&o=BRI&d=2026-12-24&tz=Europe/Rome[&h=0|1][&fn=AZ609&ff=JFK&ft=<ms>]
 *        i voli tra la base b e l'aeroporto o, nei due sensi, del giorno d (ora della base b); h = solo una metà
 *        (0 = 00-12, 1 = 12-24); fn/ff/ft = il tuo volo che atterra in b da ff (ft = atterraggio previsto)
 *        Risposta: {"f":[voli],"own":volo|null,"at":ms,"p":0|1,"stale":0|1,"src":"AeroDataBox","d":"…","h":[[lo,hi,at],…]}
 *        at = ora della copia più vecchia usata; p = 1 orari probabili (copiati dalla settimana prima)
 *   GET /dep, /arr, /flight   come prima (per le app fino alla v1.2.90)
 *   GET /health               {"ok":true,"ready":bool}
 *   volo = {fn,al,aln,from,to,dep:{ap,s,e,r,t,g},arr:{ap,s,e,r,t,g},st}  (cs = 1 se è un numero in codeshare)
 *   s = orario previsto, e = stimato o effettivo (block), r = decollo/atterraggio; tutti in ms UTC.
 *
 * Per la pagina privata delle statistiche (worker rotate-stats, binding di servizio con entrypoint "Usage"):
 *   usage()  richieste al fornitore per giorno (ultimi 31), limiti MAX_DAY/MAX_MONTH e quota del piano.
 *   È una chiamata tra worker (RPC): non ha un indirizzo e da internet non si raggiunge.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

const ORIGINS = ["https://rotate-lab.github.io"];
const TZ = "Europe/Rome", SRC = "AeroDataBox", MAX_DAY = 80, H = 36e5, DMS = 864e5;
/* tabellone: copie al massimo 7 giorni; la notte si scarica oggi + 6; fino a oggi + 13 orari probabili; base attiva per 14 giorni */
const KEEP = 7 * DMS, AHEAD = 6, LAST = 13, ACTIVE = 14 * DMS;
/* dopo un errore del fornitore, per un po' la stessa richiesta non lo richiama: un guasto non consuma la quota del giorno */
const BACK = { net: 2 * 6e4, provider: 2 * 6e4, key: 10 * 6e4, quota: 15 * 6e4, range: H };
const IATA = /^[A-Z]{3}$/, DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, FN = /^([A-Z0-9]{2})(\d{1,4}[A-Z]?)$/;
const OPT = "&withCancelled=true&withCodeshared=true&withCargo=false&withPrivate=false&withLocation=false";
const PIECE = 200000, ST = { quota: 503, range: 422 };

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
/* differenza tra ora locale e UTC in un istante; l'istante UTC di un'ora locale "AAAA-MM-GGTHH:MM" */
const offs = (t, tz) => { const m = Math.floor(t / 6e4) * 6e4; return naive(local(m, tz)) - m; };
function utcOf(l, tz) { const n = naive(l); let u = n - offs(n, tz); u = n - offs(u, tz); return u; }
const dayOf = (t, tz) => local(t, tz).slice(0, 10);
/* finestra del fornitore: da t0 (ora intera) per 12 ore locali; al cambio dell'ora legale 11, per non superare le 12 */
function win(t0, tz) {
  const a = local(t0, tz);
  let n = 12, b = local(t0 + n * H, tz);
  if (naive(b) - naive(a) > 12 * H) { n = 11; b = local(t0 + n * H, tz); }
  return [a, b, t0 + n * H];
}
const fmtDay = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
function romeDay(t = Date.now()) { const p = {}; for (const x of fmtDay.formatToParts(new Date(t))) p[x.type] = x.value; return p.year + "-" + p.month + "-" + p.day; }
const addDays = (d, n) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 12) + n * DMS).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / DMS);
/* metà giornata della base: h 0 = 00:00-12:00, 1 = 12:00-24:00 (ora della base); lo/hi in ms UTC, a/b per il fornitore */
function half(d, h, tz) { const a = d + (h ? "T12:00" : "T00:00"), b = h ? addDays(d, 1) + "T00:00" : d + "T12:00"; return { a, b, lo: utcOf(a, tz), hi: utcOf(b, tz) }; }
/* limiti: richieste al giorno e negli ultimi 31 giorni; per gli aggiornamenti dei ritardi ("fresh") un po' meno */
const int = (v, d, lo, hi) => { const n = Math.round(+v); return isFinite(n) && n >= lo ? Math.min(n, hi) : d; };
function limits(env) { const d = Math.max(1, Math.round(+env.MAX_DAY || MAX_DAY)); return { d, m: Math.max(1, Math.round(+env.MAX_MONTH || d * 31)) }; }
function room(env, cls) {
  const m = limits(env);
  if (cls !== "fresh") return m;
  return { d: m.d - Math.min(4, Math.floor(m.d / 4)), m: m.m - Math.min(int(env.RESERVE, 30, 0, 1e6), Math.floor(m.m / 3)) };
}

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
/* tabellone di una metà: partenze e arrivi della base divisi per l'altro aeroporto (l'app vuole una tratta sola); senza il tipo di aereo */
function board(j, ap) {
  const g = new Map(); let n = 0;
  for (const [L, kind] of [[j && j.departures, "dep"], [j && j.arrivals, "arr"]]) {
    if (!Array.isArray(L)) continue;
    for (const x of L) {
      if (n >= 5000) break;
      const o = norm(x, kind, ap);
      if (!o || (kind === "dep" ? o.from : o.to) !== ap) continue;
      const k = kind === "dep" ? o.to : o.from;
      if (k === ap || !o.dep.s || !o.arr.s) continue;
      delete o.ac;
      let G = g.get(k); if (!G) g.set(k, G = []);
      G.push(o); n++;
    }
  }
  return { g, n };
}
/* la risposta del fornitore (testo) in pezzi da leggere uno per chiamata: [tipo, voli separati da virgola]. Partenze e arrivi
   a parte; un elenco lungo si taglia prima di un volo, che comincia sempre con "departure" (withLeg=true). Solo ricerche
   nel testo, niente lettura carattere per carattere. null = risposta diversa da come la manda il fornitore */
function pieces(t, n) {
  const out = [], i = t.indexOf('"departures":'), j = t.indexOf('"arrivals":'), e = t.lastIndexOf("}");
  const take = (kind, s) => {
    s = s.trim();
    if (s[0] !== "[" || s[s.length - 1] !== "]") return false;
    s = s.slice(1, -1).trim();
    let a = 0;
    while (s.length - a > n) {
      const c = s.indexOf('},{"departure":', a + n);
      if (c < 0) break;
      out.push([kind, s.slice(a, c + 1)]); a = c + 2;
    }
    if (a < s.length) out.push([kind, s.slice(a)]);
    return true;
  };
  if (i < 0 && j < 0) return /"(departures|arrivals)"/.test(t) ? null : out;
  if (e < 0) return null;
  const at = (k, p) => p + (k === "dep" ? 13 : 11);
  if (i >= 0 && j >= 0) {
    const [k1, p1, k2, p2] = i < j ? ["dep", i, "arr", j] : ["arr", j, "dep", i];
    return take(k1, t.slice(at(k1, p1), t.lastIndexOf(",", p2))) && take(k2, t.slice(at(k2, p2), e)) ? out : null;
  }
  return (i >= 0 ? take("dep", t.slice(at("dep", i), e)) : take("arr", t.slice(at("arr", j), e))) ? out : null;
}
/* orari probabili: lo stesso volo 7 giorni dopo alla stessa ora locale della base; niente stato, ritardi né gate */
function week(x, tz, b) {
  const s = x.from === b ? x.dep.s : x.arr.s, k = 7 * DMS + offs(s, tz) - offs(s + 7 * DMS, tz);
  const mv = y => ({ ap: y.ap, s: y.s == null ? null : y.s + k, e: null, r: null, t: y.t || "", g: "" });
  const o = { fn: x.fn, al: x.al, aln: x.aln, from: x.from, to: x.to, dep: mv(x.dep), arr: mv(x.arr), st: "" };
  if (x.cs) o.cs = 1;
  return o;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    try {
      if (p === "/health") return J({ ok: true, ready: !!(env.FLY && env.FLY_KEY) });
      if (p === "/day" || p === "/dep" || p === "/arr" || p === "/flight") return await api(req, env, url, p.slice(1));
      return J({ error: "not found" }, 404);
    } catch (e) {
      return J({ error: "server" }, 500);
    }
  },
  /* ogni notte: il giorno tra 6 giorni (e i pezzi mancanti) delle basi usate di recente, una richiesta alla volta */
  /* la notte: una chiamata sola, il resto lo fa il Durable Object con le sue sveglie (vedi kick e alarm) */
  async scheduled(ev, env, ctx) {
    if (!env.FLY || !env.FLY_KEY) return;
    const s = env.FLY.get(env.FLY.idFromName("all")), r = await s.kick();
    if (!r || !r.L) return;
    /* senza sveglie: le metà una alla volta da qui */
    for (let i = 0; i < r.L.length; i++) {
      if (i) await new Promise(f => setTimeout(f, 1200));
      const z = await s.night(r.L[i]);
      if (z && z.pend) await eat(s, z.k);
      if (z && (z.err === "quota" || z.err === "key")) break;
    }
  },
};

/* una copia nuova del tabellone si legge un pezzo per chiamata al Durable Object: ogni chiamata ha il suo tempo di calcolo */
async function eat(s, k) { let z = { more: 1 }; for (let i = 0; i < 80 && z.more; i++) z = await s.digest(k); return z; }

async function api(req, env, url, kind) {
  const origin = req.headers.get("Origin") || "";
  const allowed = ORIGINS.concat(String(env.ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean));
  const ok = allowed.includes(origin);
  const cors = ok ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" } : { "Vary": "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { status: ok ? 204 : 403, headers: { ...SEC, ...cors } });
  if (req.method !== "GET") return J({ error: "method" }, 405, cors);
  if (!ok) return J({ error: "origin" }, 403, cors);
  if (!env.FLY || !env.FLY_KEY) return J({ error: "config" }, 503, cors);
  const q = url.searchParams, now = Date.now(), s = env.FLY.get(env.FLY.idFromName("all"));

  if (kind === "day") {
    const b = q.get("b") || "", o = q.get("o") || "", d = q.get("d") || "", tz = q.get("tz") || "";
    if (!IATA.test(b) || !IATA.test(o) || b === o || !DAY.test(d) || !tzOk(tz)) return J({ error: "params" }, 400, cors);
    const k = dayDiff(d, dayOf(now, tz));
    if (k < -1 || k > LAST) return J({ error: "range" }, 400, cors);
    const proj = k > AHEAD, sd = proj ? addDays(d, -7) : d, hq = q.get("h"), hs = hq === "0" ? [0] : hq === "1" ? [1] : [0, 1];
    /* il tuo volo: arriva in b da ff, atterraggio previsto ft nel giorno d; si cerca nella sua metà (solo per i giorni veri) */
    let own = null;
    const fm = String(q.get("fn") || "").toUpperCase().replace(/\s+/g, "").match(FN), ff = q.get("ff") || "", ft = Math.round(+q.get("ft"));
    if (!proj && fm && IATA.test(ff) && ff !== b && isFinite(ft) && ft > 0 && dayOf(ft, tz) === d) own = { fn: fm[1] + fm[2], ff, ft, h: ft >= half(d, 1, tz).lo ? 1 : 0 };
    if (own && !hs.includes(own.h)) hs.push(own.h);
    hs.sort();
    /* una metà alla volta: ognuna è una chiamata a sé del Durable Object (e al massimo una richiesta al fornitore) */
    const out = [];
    for (const h of hs) {
      const x = { b, d: sd, h, tz, o, own: own && own.h === h ? own : null, proj };
      let r = await s.half(x);
      if (r.pend) { const z = await eat(s, r.k); r = await s.half(Object.assign(x, { nofetch: 1, err: z.err || "" })); }
      out.push([h, r]);
    }
    let f = [], mine = null, at = 0, stale = 0, err = "", st = 0, n = 0;
    const hh = [];
    for (const [h, r] of out) {
      const R = half(d, h, tz);
      if (!r.at) { if (r.err) { err = err || r.err; st = st || r.status; } hh.push([R.lo, R.hi, 0]); continue; }
      n++; at = at ? Math.min(at, r.at) : r.at;
      if (r.stale) stale = 1;
      if (r.err) err = err || r.err;
      f = f.concat(proj ? r.f.map(x => week(x, tz, b)) : r.f);
      if (r.own && !mine) mine = r.own;
      hh.push([R.lo, R.hi, r.at]);
    }
    if (!n && err) return J({ error: err }, st || 502, cors);
    const seen = new Set();
    f = f.filter(x => { const k2 = x.fn + "|" + x.from + "|" + x.dep.s; if (seen.has(k2)) return false; seen.add(k2); return true; }).sort((x, y) => x.dep.s - y.dep.s);
    const res = { f, own: mine, at, p: proj ? 1 : 0, stale, src: SRC, d, h: hh };
    if (err) res.err = err;
    return J(res, 200, cors);
  }

  if (kind === "flight") {
    const m = String(q.get("fn") || "").toUpperCase().replace(/\s+/g, "").match(FN), d = q.get("d") || "";
    if (!m || !DAY.test(d)) return J({ error: "params" }, 400, cors);
    const dt = Date.parse(d + "T12:00:00Z");
    if (!(dt > now - 4 * 864e5 && dt < now + 370 * 864e5)) return J({ error: "range" }, 400, cors);
    const fn = m[1] + m[2], near = Math.abs(dt - now) < 2 * 864e5;
    const r = await s.load("f|" + fn + "|" + d, "/flights/number/" + fn + "/" + d + "?withAircraftImage=false&withLocation=false", near ? 15 * 6e4 : 6 * H, kind, "");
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
  const path = "/flights/airports/iata/" + ap + "/" + a + "/" + b + "?withLeg=true&direction=" + (dep ? "Departure" : "Arrival") + OPT;
  /* anche i numeri in codeshare (v1.2.83): un volo della propria compagnia operato da un'altra (es. AZ 1745 con Volotea) c'è
     solo così; quale numero mostrare lo decide l'app. "cs|" nella chiave: le copie salvate prima, senza codeshare, non valgono più */
  const r = await s.load(kind + "|cs|" + ap + "|" + a + "|" + b, path, ttl, kind, ap);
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
    this.q.exec("CREATE TABLE IF NOT EXISTS b (ap TEXT PRIMARY KEY, tz TEXT NOT NULL, seen INTEGER NOT NULL)");
    this.q.exec("CREATE TABLE IF NOT EXISTS bh (k TEXT PRIMARY KEY, b TEXT NOT NULL, d TEXT NOT NULL, h INTEGER NOT NULL, at INTEGER NOT NULL, n INTEGER NOT NULL)");
    this.q.exec("CREATE TABLE IF NOT EXISTS bd (k TEXT NOT NULL, o TEXT NOT NULL, g INTEGER NOT NULL, i INTEGER NOT NULL, v TEXT NOT NULL, PRIMARY KEY (k, o, g, i))");
    this.q.exec("CREATE TABLE IF NOT EXISTS bp (k TEXT PRIMARY KEY, b TEXT NOT NULL, d TEXT NOT NULL, h INTEGER NOT NULL, g INTEGER NOT NULL, n INTEGER NOT NULL)");
    this.q.exec("CREATE TABLE IF NOT EXISTS br (k TEXT NOT NULL, g INTEGER NOT NULL, i INTEGER NOT NULL, kind TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (k, g, i))");
    this.q.exec("CREATE TABLE IF NOT EXISTS nq (i INTEGER PRIMARY KEY, x TEXT NOT NULL)");
    this.w = new Map();
    this.f = new Map();
  }
  /* una richiesta al fornitore, se i limiti la permettono; cls "fresh" (aggiornamento dei ritardi) si ferma prima */
  async ask(path, cls, txt) {
    const now = Date.now(), d = romeDay(now), max = room(this.env, cls);
    /* limite del giorno e limite degli ultimi 31 giorni (oggi compreso): oltre l'uno o l'altro, solo le copie salvate */
    const used = (this.q.exec("SELECT n FROM n WHERE d = ?", d).toArray()[0] || {}).n || 0;
    const used31 = (this.q.exec("SELECT COALESCE(SUM(n), 0) AS s FROM n WHERE d >= ?", addDays(d, -30)).toArray()[0] || {}).s || 0;
    if (used >= max.d || used31 >= max.m) return { err: "quota", status: 503, mine: 1 };
    this.q.exec("INSERT INTO n (d, n) VALUES (?, 1) ON CONFLICT(d) DO UPDATE SET n = n + 1", d);
    this.q.exec("DELETE FROM n WHERE d < ?", addDays(d, -40));
    const env = this.env, host = String(env.FLY_HOST || "aerodatabox.p.rapidapi.com"), base = String(env.FLY_BASE || "https://" + host);
    let r;
    try { r = await fetch(base + path, { headers: { "x-rapidapi-key": String(env.FLY_KEY || ""), "x-rapidapi-host": host, "Accept": "application/json" } }); }
    catch (e) { return { err: "net", status: 502 }; }
    this.quota(r, now);
    if (r.status === 204 || r.status === 404) return txt ? { t: "" } : { j: null };
    if (r.status === 401 || r.status === 403) return { err: "key", status: 502 };
    if (r.status === 429) return { err: "quota", status: 503 };
    if (r.status === 400) return { err: "range", status: 422 };
    if (!r.ok) return { err: "provider", status: 502 };
    try { const t = await r.text(); return txt ? { t } : { j: JSON.parse(t) }; } catch (e) { return { err: "provider", status: 502 }; }
  }
  /* dopo un errore la stessa richiesta aspetta un po' (BACK); i limiti nostri si ricontrollano ogni volta */
  backoff(k, e) { const t = e.mine ? 0 : BACK[e.err] || 0; if (t) { if (this.f.size > 500) this.f.clear(); this.f.set(k, { u: Date.now() + t, e }); } return e; }
  /* una sola richiesta al fornitore per chiave anche se arrivano in tanti insieme */
  once(k, run) {
    const b = this.f.get(k);
    if (b && b.u > Date.now()) return Promise.resolve(b.e);
    if (this.w.has(k)) return this.w.get(k);
    const p = run().finally(() => this.w.delete(k));
    this.w.set(k, p);
    return p;
  }

  /* ----- richieste vecchie (/dep /arr /flight): copia salvata ancora valida, oppure il fornitore ----- */
  async load(k, path, ttl, kind, ap) {
    const row = this.q.exec("SELECT v, exp, at FROM c WHERE k = ?", k).toArray()[0];
    if (row && row.exp > Date.now()) return { v: row.v, at: row.at };
    const old = e => row ? { v: row.v, at: row.at, stale: 1 } : e;
    const b = this.f.get(k);
    if (b && b.u > Date.now()) return old(b.e);
    return this.once(k, () => this.pull(k, path, ttl, kind, ap).then(r => r.err ? old(r) : r));
  }
  async pull(k, path, ttl, kind, ap) {
    const now = Date.now(), a = await this.ask(path, "first");
    if (a.err) return this.backoff(k, a);
    const j = a.j, items = kind === "flight" ? (Array.isArray(j) ? j : []) : ((j && (kind === "dep" ? j.departures : j.arrivals)) || []);
    const list = (Array.isArray(items) ? items : []).map(x => norm(x, kind, ap)).filter(Boolean).slice(0, 3000);
    const v = JSON.stringify(list);
    this.f.delete(k);
    this.q.exec("INSERT INTO c (k, v, exp, at) VALUES (?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp, at = excluded.at", k, v, now + (list.length ? ttl : Math.min(ttl, 30 * 6e4)), now);
    this.q.exec("DELETE FROM c WHERE exp < ?", now - 864e5);
    return { v, at: now };
  }

  /* ----- tabellone della base ----- */
  meta(k) { return this.q.exec("SELECT at, n FROM bh WHERE k = ?", k).toArray()[0] || null; }
  /* i voli di una metà con l'aeroporto o (la copia completa g, a pezzi) */
  rows(k, o, g) {
    let L = [];
    for (const r of this.q.exec("SELECT v FROM bd WHERE k = ? AND o = ? AND g = ? ORDER BY i", k, o, g)) { try { L = L.concat(JSON.parse(r.v)); } catch (e) { } }
    return L;
  }
  pend(k) { return this.q.exec("SELECT b, d, h, g, n FROM bp WHERE k = ?", k).toArray()[0] || null; }
  /* una copia vale 7 giorni (una vuota solo 2 ore: il fornitore può non avere ancora i voli) */
  valid(row, now) { return !!row && row.at > now - KEEP && (row.n > 0 || row.at > now - 2 * H); }
  /* base usata: la notte si scaricano le sue giornate (il fuso è quello dell'ultima richiesta) */
  seen(b, tz, now) {
    const r = this.q.exec("SELECT tz, seen FROM b WHERE ap = ?", b).toArray()[0];
    if (!r) this.q.exec("INSERT INTO b (ap, tz, seen) VALUES (?, ?, ?)", b, tz, now);
    else if (now - r.seen > H || r.tz !== tz) this.q.exec("UPDATE b SET seen = ?, tz = ? WHERE ap = ?", now, tz, b);
  }
  /* via una copia nuova rimasta a metà */
  drop(k, g) { this.q.exec("DELETE FROM br WHERE k = ? AND g = ?", k, g); this.q.exec("DELETE FROM bd WHERE k = ? AND g = ?", k, g); this.q.exec("DELETE FROM bp WHERE k = ? AND g = ?", k, g); }
  /* via (al massimo max alla volta, per non pesare) le copie più vecchie di 7 giorni, i giorni passati e le copie nuove mai finite */
  expire(now, max) {
    for (const { k } of this.q.exec("SELECT k FROM bh WHERE at < ? OR d < ? LIMIT ?", now - KEEP, addDays(romeDay(now), -2), max).toArray()) { this.q.exec("DELETE FROM bd WHERE k = ?", k); this.q.exec("DELETE FROM bh WHERE k = ?", k); }
    for (const { k, g } of this.q.exec("SELECT k, g FROM bp WHERE g < ? LIMIT ?", now - H, max).toArray()) this.drop(k, g);
    this.q.exec("DELETE FROM b WHERE seen < ?", now - 60 * DMS);
  }
  /* chiede una metà al fornitore e la salva in pezzi da leggere (digest); la copia vecchia resta finché la nuova non è pronta */
  grab(k, x, R, cls) {
    return this.once(k, async () => {
      const a = await this.ask("/flights/airports/iata/" + x.b + "/" + R.a + "/" + R.b + "?withLeg=true&direction=Both" + OPT, cls, 1);
      if (a.err) return this.backoff(k, a);
      const P = pieces(a.t || "", PIECE);
      if (!P) return this.backoff(k, { err: "provider", status: 502 });
      const g = Date.now(), old = this.pend(k);
      this.f.delete(k);
      this.ctx.storage.transactionSync(() => {
        if (old) this.drop(k, old.g);
        this.q.exec("INSERT INTO bp (k, b, d, h, g, n) VALUES (?, ?, ?, ?, ?, 0)", k, x.b, x.d, x.h, g);
        P.forEach(([kind, v], i) => this.q.exec("INSERT INTO br (k, g, i, kind, v) VALUES (?, ?, ?, ?, ?)", k, g, i, kind, v));
      });
      return { pend: 1, k };
    });
  }
  /* legge un pezzo della copia nuova di k (una chiamata = un pezzo); finiti i pezzi, la copia nuova prende il posto della vecchia */
  digest(k) {
    const p = this.pend(k);
    if (!p) return { done: 1 };
    const r = this.q.exec("SELECT i, kind, v FROM br WHERE k = ? AND g = ? ORDER BY i LIMIT 1", k, p.g).toArray()[0];
    if (r) {
      let L = null;
      try { L = JSON.parse("[" + r.v + "]"); } catch (e) { }
      if (!Array.isArray(L)) { this.drop(k, p.g); this.backoff(k, { err: "provider", status: 502 }); return { err: "provider" }; }
      const { g, n } = board(r.kind === "dep" ? { departures: L } : { arrivals: L }, p.b);
      this.ctx.storage.transactionSync(() => {
        for (const [o, G] of g) this.q.exec("INSERT INTO bd (k, o, g, i, v) VALUES (?, ?, ?, ?, ?)", k, o, p.g, r.i, JSON.stringify(G));
        this.q.exec("DELETE FROM br WHERE k = ? AND g = ? AND i = ?", k, p.g, r.i);
        this.q.exec("UPDATE bp SET n = n + ? WHERE k = ?", n, k);
      });
      return { more: 1 };
    }
    this.ctx.storage.transactionSync(() => {
      this.q.exec("INSERT INTO bh (k, b, d, h, at, n) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, n = excluded.n", k, p.b, p.d, p.h, p.g, p.n);
      this.q.exec("DELETE FROM bd WHERE k = ? AND g <> ?", k, p.g);
      this.q.exec("DELETE FROM bp WHERE k = ?", k);
    });
    this.expire(Date.now(), 2);
    return { done: 1, at: p.g, n: p.n };
  }
  /* una metà per /day: x = {b, d, h, tz, o, own, proj, nofetch, err}. Regole (vedi in cima): copia valida, se no la chiede;
     il giorno stesso la richiede alla prima richiesta e poi ogni REFRESH
     minuti mentre è in corso; per gli orari probabili (proj) solo la copia, senza aggiornarla. Se arriva una copia nuova
     risponde {pend, k}: il Worker la fa leggere a pezzi (digest) e richiama con nofetch. Manda solo i voli con o */
  async half(x) {
    const now = Date.now(), k = x.b + "|" + x.d + "|" + x.h, R = half(x.d, x.h, x.tz);
    this.seen(x.b, x.tz, now);
    let row = this.meta(k), err = x.err || "";
    if (!x.nofetch) {
      const p = this.pend(k);
      if (p && now - p.g < 30 * 6e4) return { pend: 1, k };
      let r = null;
      if (!this.valid(row, now)) r = await this.grab(k, x, R, "first");
      else if (!x.proj) {
        const today = dayOf(now, x.tz), old = x.d === today && row.at < utcOf(today + "T00:00", x.tz) && R.hi > now;
        const live = R.lo - H <= now && now < R.hi && now - row.at >= int(this.env.REFRESH, 60, 10, 1440) * 6e4;
        if (old || live) r = await this.grab(k, x, R, "fresh");
      }
      if (r && r.pend) return r;
      if (r && r.err) err = r.err;
      row = this.meta(k);
    }
    if (!row || !(row.at > now - KEEP)) return err ? { at: 0, err, status: ST[err] || 502 } : { at: 0 };
    const L = this.rows(k, x.o, row.at), f = L.filter(y => { const s = y.from === x.b ? y.dep.s : y.arr.s; return s >= R.lo && s < R.hi; });
    let own = null;
    if (x.own) {
      let best = 12 * H;
      for (const y of x.own.ff === x.o ? L : this.rows(k, x.own.ff, row.at)) if (y.fn === x.own.fn && y.to === x.b && Math.abs(y.arr.s - x.own.ft) <= best) { best = Math.abs(y.arr.s - x.own.ft); own = y; }
    }
    const r = { at: row.at, f, own };
    if (err) { r.err = err; r.stale = 1; }
    return r;
  }
  /* la notte: cosa chiedere (prima il giorno tra 6 giorni di ogni base, poi i pezzi mancanti dei giorni prima), al massimo 16 */
  plan() {
    const now = Date.now(), env = this.env, out = [];
    this.expire(now, 40);
    const B = this.q.exec("SELECT ap, tz FROM b WHERE seen > ? ORDER BY seen DESC LIMIT ?", now - ACTIVE, int(env.MAX_BASES, 3, 1, 20)).toArray();
    for (const { ap, tz } of B) {
      if (!IATA.test(ap) || !tzOk(tz)) continue;
      /* un codice che ha dato solo copie vuote non ha voli: niente richieste di notte */
      const st = this.q.exec("SELECT COUNT(*) AS c, MAX(n) AS m FROM bh WHERE b = ?", ap).toArray()[0];
      if (st && st.c > 0 && !st.m) continue;
      const today = dayOf(now, tz);
      for (let i = 0; i <= AHEAD; i++) for (const h of [0, 1]) {
        const d = addDays(today, i), R = half(d, h, tz), row = this.meta(ap + "|" + d + "|" + h);
        if (R.hi <= now || (row && row.at + KEEP >= R.hi)) continue;
        out.push({ b: ap, d, h, tz, pr: i === AHEAD ? 0 : 1 + i });
      }
    }
    return out.sort((a, b) => a.pr - b.pr).slice(0, 16).map(({ pr, ...x }) => x);
  }
  /* la notte comincia: la lista delle metà da scaricare e la prima sveglia. Ogni sveglia è un passo con il suo
     tempo di calcolo: un pezzo da leggere (prima le copie nuove in arrivo) o una metà da chiedere (poi 1,2 s di pausa) */
  async kick() {
    const L = this.plan();
    this.ctx.storage.transactionSync(() => { this.q.exec("DELETE FROM nq"); L.forEach((x, i) => this.q.exec("INSERT INTO nq (i, x) VALUES (?, ?)", i, JSON.stringify(x))); });
    if (!L.length) return { n: 0 };
    try { await this.ctx.storage.setAlarm(Date.now() + 100); } catch (e) { this.q.exec("DELETE FROM nq"); return { n: L.length, L }; }
    return { n: L.length };
  }
  async alarm() {
    try {
      const p = this.q.exec("SELECT k FROM bp ORDER BY g LIMIT 1").toArray()[0];
      if (p) { this.digest(p.k); await this.ctx.storage.setAlarm(Date.now() + 10); return; }
      const r = this.q.exec("SELECT i, x FROM nq ORDER BY i LIMIT 1").toArray()[0];
      if (!r) return;
      this.q.exec("DELETE FROM nq WHERE i = ?", r.i);
      let x = null;
      try { x = JSON.parse(r.x); } catch (e) { }
      const z = await this.night(x);
      if (z && (z.err === "quota" || z.err === "key")) { this.q.exec("DELETE FROM nq"); return; }
      await this.ctx.storage.setAlarm(Date.now() + (z && (z.pend || !z.skip) ? 1200 : 10));
    } catch (e) { /* niente nuovi tentativi: quello che manca lo prende la notte dopo o la prima richiesta */ }
  }
  /* la notte, una metà: chiede la copia se manca ancora (una copia nuova lasciata a metà si finisce di leggere) */
  async night(x) {
    if (!x || !IATA.test(x.b) || !DAY.test(x.d) || !tzOk(x.tz) || (x.h !== 0 && x.h !== 1)) return { err: "params" };
    const now = Date.now(), k = x.b + "|" + x.d + "|" + x.h, R = half(x.d, x.h, x.tz), row = this.meta(k), p = this.pend(k);
    if (p && now - p.g < 30 * 6e4) return { pend: 1, k };
    if (row && row.at + KEEP >= R.hi) return { ok: 1, skip: 1 };
    const r = await this.grab(k, x, R, "cron");
    return r.err ? { err: r.err } : r;
  }

  /* quota del piano dichiarata da RapidAPI nelle intestazioni x-ratelimit-* (limite, rimaste, secondi al rinnovo): solo numeri */
  quota(r, now) {
    try {
      const h = {}; let n = 0;
      for (const [k, v] of r.headers) if (/^x-ratelimit-[a-z0-9-]{1,40}$/i.test(k) && n < 12) { h[k.toLowerCase()] = String(v).slice(0, 40); n++; }
      if (n) this.q.exec("INSERT INTO m (k, v, at) VALUES ('rl', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at", JSON.stringify(h), now);
    } catch (e) { }
  }
  /* per la pagina privata: richieste al fornitore degli ultimi 31 giorni (oggi compreso), l'ultima quota del piano,
     le basi usate e le metà di giornata salvate */
  usage() {
    const d = romeDay(), days = this.q.exec("SELECT d, n FROM n WHERE d >= ? ORDER BY d", addDays(d, -30)).toArray().map(x => [x.d, x.n]);
    const row = this.q.exec("SELECT v, at FROM m WHERE k = 'rl'").toArray()[0];
    let h = null; try { h = row ? JSON.parse(row.v) : null; } catch (e) { }
    const bases = this.q.exec("SELECT ap, seen, (SELECT COUNT(*) FROM bh WHERE bh.b = b.ap) AS halves, (SELECT MAX(at) FROM bh WHERE bh.b = b.ap) AS last FROM b ORDER BY seen DESC LIMIT 10").toArray().map(x => [x.ap, x.seen, x.halves, x.last || 0]);
    return { today: d, days, rl: h ? { h, at: row.at } : null, bases };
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
