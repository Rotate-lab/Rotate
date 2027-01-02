/* Rotate · ponte CrewLink → Rotate (v7)
 * Questo codice sta tutto dentro il segnalibro "Rotate" (o in Userscripts) e gira nella pagina di CrewLink aperta dal pilota.
 * Come funziona:
 * - la richiesta di Rotate (periodo del duty plan e voli di cui serve l'equipaggio) arriva cifrata nell'indirizzo: #rotate-req=…
 * - duty plan e liste equipaggio si leggono da CrewLink, nella sessione del pilota (stessi passi dei pulsanti);
 * - il risultato, cifrato con la chiave del telefono, va alla cassetta postale di Rotate con un normale invio di modulo,
 *   che porta alla pagina "Fatto". Rotate lo ritira e lo importa da solo.
 * - con Userscripts c'è anche «Apri duty plan (PDF)» di Rotate: #rotate-pdf=01Dec26.31Dec26 nell'indirizzo. Il PDF del periodo
 *   si scarica sul telefono con un nome chiaro (anche dopo il login: la richiesta resta da parte); niente va a Rotate.
 */
(() => {
  "use strict";
  const C = window.__rotate || {}, H = "crewlink.ita-airways.com", AUTO = !!C.a, BV = 10;
  let IT = /^it/i.test(C.l || navigator.language || "");
  const T = (e, i) => (IT ? i : e);
  /* Android: il segnalibro si apre dalla barra degli indirizzi di Chrome */
  const AN = /Android/i.test(navigator.userAgent), BR = AN ? "Chrome" : "Safari", TAP = AN ? T("open", "apri") : T("tap", "tocca");
  if (window.__rotateRun) return;
  if (location.hostname !== H) { if (!AUTO) alert(T("Rotate: open CrewLink (" + H + "), log in, then " + TAP + " the bookmark again.", "Rotate: apri CrewLink (" + H + "), fai il login, poi " + TAP + " di nuovo il segnalibro.")); return; }
  if (!C.b || !C.i || !C.w || !C.k) { if (!AUTO) alert(T("Rotate: this bookmark is incomplete. Create it again in Rotate › Duty plan › CrewLink link.", "Rotate: segnalibro incompleto. Ricrealo in Rotate › Duty plan › Collegamento CrewLink.")); return; }
  window.__rotateRun = 1;

  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], MO = {};
  M.forEach((m, i) => (MO[m] = i + 1));
  const p2 = n => String(n).padStart(2, "0"), cl = d => p2(d.getDate()) + M[d.getMonth()] + String(d.getFullYear()).slice(2);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const u8b64 = u => { let s = ""; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
  const b64u8 = s => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
  const fnN = x => String(x || "").replace(/\s+/g, "").replace(/^([A-Z0-9]{2})0+/, "$1").toUpperCase();
  const BOX = C.b.replace(/\/+$/, "") + "/box/" + C.i, HOME = location.origin + "/crewlink/clApp?crewlinkService=crewlinkForCrew&crewlinkOperation=loadMainFrameSet";

  /* cifratura (AES-GCM 256, chiave del telefono) */
  let KEY = null;
  const key = async () => KEY || (KEY = await crypto.subtle.importKey("raw", b64u8(C.k), "AES-GCM", false, ["encrypt", "decrypt"]));
  const seal = async obj => { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(JSON.stringify(obj)))); return { iv: u8b64(iv), ct: u8b64(ct) }; };
  const unseal = async x => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64u8(x.iv) }, await key(), b64u8(x.ct))));

  /* pagine di CrewLink: frame annidati compresi */
  const docsOf = w0 => { const out = []; const walk = (w, d) => { if (d > 5) return; try { if (w.document) out.push(w.document); } catch (e) {} try { for (let i = 0; i < w.frames.length; i++) walk(w.frames[i], d + 1); } catch (e) {} }; walk(w0, 0); return out; };
  const loginPage = () => docsOf(window).some(d => { try { return !!d.querySelector("input[type=password]"); } catch (e) { return false; } });
  /* il riquadro e il modulo vanno nel frame visibile più grande (la pagina principale di CrewLink è un frameset) */
  const host = () => {
    if (document.body && document.body.tagName === "BODY") return document;
    let best = null, area = 0;
    const walk = w => { for (let i = 0; i < w.frames.length; i++) { const f = w.frames[i]; try { const d = f.document; if (d.body && d.body.tagName === "BODY") { const a = (f.innerWidth || 0) * (f.innerHeight || 0); if (a > area) { area = a; best = d; } } walk(f); } catch (e) {} } };
    walk(window);
    return best || document;
  };

  /* CrewLink, solo richieste verso CrewLink stesso */
  let step = "";
  const isPdf = b => b.byteLength > 4 && new TextDecoder().decode(new Uint8Array(b, 0, 5)) === "%PDF-";
  const tmo = (p, ms) => Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error("timeout")), ms))]);
  const get = u => tmo(fetch(u, { credentials: "include", cache: "no-store" }), 30000);
  const post = fl => tmo(fetch("/crewlink/clApp", { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fl) }), 30000);
  const html = async r => { const t = await r.text(); if (/type=["']?password/i.test(t)) throw new Error("login"); return new DOMParser().parseFromString(t, "text/html"); };
  async function pdfOf(r, b) {
    if (isPdf(b)) return b;
    const tx = new TextDecoder().decode(b), d = new DOMParser().parseFromString(tx, "text/html");
    const e = [...d.querySelectorAll("embed[src],iframe[src],frame[src],object[data],a[href*='.pdf'],a[href*='makeReport']")].find(x => !/(Result|Status|Clock|Header)\w*\.(html|jsp)/i.test(x.getAttribute("src") || x.getAttribute("data") || x.getAttribute("href") || ""));
    let s = e && (e.getAttribute("src") || e.getAttribute("data") || e.getAttribute("href"));
    if (!s) { const m = tx.match(/["'](\/crewlink\/[^"'\s]*(?:pdf|[Rr]eport|print|[Ff]ile|[Dd]ownload)[^"'\s]*|[^"'\s]+\.pdf[^"'\s]*)["']/); s = m && m[1]; }
    if (!s) throw new Error(d.querySelector("input[type=password]") || /log ?in|sign ?in|password/i.test(d.body ? d.body.textContent : "") ? "login" : "no PDF · " + (d.title || ""));
    const u = new URL(s, r.url);
    if (u.origin !== location.origin) throw new Error("no PDF");
    const r2 = await get(u.href), b2 = await r2.arrayBuffer();
    if (!isPdf(b2)) throw new Error("no PDF");
    return b2;
  }
  const dutyPlan = async p => { const r = await get("/crewlink/clApp?" + new URLSearchParams({ crewlinkService: "individualDutyPlan", crewlinkOperation: "makeReport", buddyName: "", beginDate: p.b, endDate: p.e })); if (!r.ok) throw new Error("HTTP " + r.status); return pdfOf(r, await r.arrayBuffer()); };

  /* lista equipaggio: righe col codice crew (IT405770); ruolo = colonna dopo, nome = "COGNOME, NOME".
     Una riga "AZ 641 24Nov26 SFO …" apre il volo a cui appartengono le righe seguenti. */
  const FT = /\b([A-Z0-9]{2})\s?(\d{1,4})\s+(\d{2})(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(\d{2})\s+([A-Z]{3})/;
  function crewOf(dd) {
    const items = [];
    const add = m => { const d = "20" + m[5] + "-" + p2(MO[m[4]]) + "-" + m[3], fn = m[1] + " " + m[2]; let x = items.find(y => y.d === d && y.fn === fn); if (!x) { x = { d, fn, crew: [] }; items.push(x); } return x; };
    dd.forEach(d => {
      const body = ((d.body && d.body.textContent) || "").replace(/\s+/g, " ");
      d.querySelectorAll("table").forEach(tb => {
        let cur = null;
        const ctx = () => { let el = tb, m = null; for (let i = 0; i < 10 && !m && el; i++) { el = el.previousElementSibling || el.parentElement; if (el) m = (el.textContent || "").replace(/\s+/g, " ").match(FT); } return m || body.match(FT); };
        [...tb.rows].forEach(tr => {
          const c = [...tr.cells].map(x => x.textContent.replace(/\s+/g, " ").trim()), k = c.findIndex(x => /^[A-Z]{2}\d{5,7}$/.test(x));
          if (k < 0) { const m = c.join(" ").match(FT); if (m) cur = add(m); return; }
          const rk = c[k + 1] || "", nm = c.slice(k + 1).find(x => /^[^\d,]{2,},\s*[^\d,]{2,}$/.test(x));
          if (!nm || !/^[A-Z0-9\/]{1,4}$/.test(rk)) return;
          if (!cur) { const m = ctx(); if (!m) return; cur = add(m); }
          if (!cur.crew.some(y => y.n === nm)) cur.crew.push({ r: rk, n: nm });
        });
      });
    });
    return items.filter(x => x.crew.length);
  }
  const isoOf = d => "20" + d.slice(5) + "-" + p2(MO[d.slice(2, 5)]) + "-" + d.slice(0, 2);
  const same = (x, f) => fnN(x.fn) === fnN(f.a + f.n);
  const pick = (items, f, d) => items.find(x => same(x, f) && x.d === isoOf(d)) || (items.length === 1 && same(items[0], f) ? items[0] : null);
  /* v10: me = nome del pilota in parole ordinate, mandato da Rotate: la lista del suo volo contiene il suo nome */
  const tok = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z]+/g, " ").trim().split(" ").filter(Boolean);
  const hasMe = (x, me) => { const W = tok(me); return W.length > 1 && x.crew.some(c => { const N = tok(c.n); return W.every(w => N.includes(w)) || (N.length > 1 && N.every(w => W.includes(w))); }); };
  const legForms = D => [...D.forms].filter(F => F.querySelector("[name=crewlinkOperation][value=exploreFlight]"));
  const fields = F => { const o = {}; [...F.elements].forEach(x => { if (x.name) o[x.name] = x.value; }); return o; };
  const clear = () => post({ crewlinkService: "showCrew", crewlinkOperation: "clearCrewList", crewlinkSourcePage: "spCrew" }).catch(() => {});
  /* liste equipaggio dei voli trovati cercando il numero di volo nel giorno d (ddMonyy) */
  async function legsOf(f, d) {
    await clear();
    let D = await html(await post({ depDatePeriodBegin: d, depDatePeriodEnd: d, fnAirline: f.a, fnNumber: f.n, depAp: f.ap || "", arrAp: "", crewlinkService: "showCrew", crewlinkOperation: "showCrew", crewlinkSourcePage: "spCrew" }));
    let fs = legForms(D);
    if (!fs.length) { D = await html(await get("/crewlink/clApp?crewlinkService=showCrew&crewlinkOperation=legList")); fs = legForms(D); }
    if (!fs.length) return [];
    let got = [];
    for (const F of fs.slice(0, 3)) got = got.concat(crewOf([await html(await post(fields(F)))]));
    if (!pick(got, f, d)) got = got.concat(crewOf([await html(await get("/crewlink/clApp?crewlinkService=showCrew&crewlinkOperation=crewOnFlight"))]));
    return got;
  }
  /* prima col giorno UTC della partenza, come sempre. Se la lista trovata non contiene il pilota e il giorno locale della partenza
     è diverso (ritorni della sera dalle Americhe, partenze del mattino dall'Asia) si cerca anche il giorno locale: vale solo una
     lista con il pilota dentro. k dice a Rotate a quale volo del roster risponde la lista */
  async function crewFor(f, me) {
    const L = await legsOf(f, f.d);
    let it = me ? L.find(x => same(x, f) && hasMe(x, me)) || null : null;
    const p = it || pick(L, f, f.d);
    if (!it && me && f.dl && f.dl !== f.d) it = (await legsOf(f, f.dl)).find(x => same(x, f) && hasMe(x, me)) || null;
    const r = it || p;
    return r ? Object.assign({}, r, { k: String(f.k || "") }) : null;
  }
  const retry = async (fn, n = 2) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (e.message === "login" || i >= n) throw e; await sleep(900); } } };

  /* tutta la pagina diventa scura con l'avanzamento: i frame di CrewLink si tolgono (non servono per scaricare) e alla fine
     si va comunque alla pagina "Finito". Misure in vw: CrewLink è una pagina da computer, rimpicciolita sull'iPhone. */
  let o = null;
  const ui = {
    page() {
      if (o && o.isConnected) return o;
      const D = document;
      if (D.body && D.body.tagName === "FRAMESET") D.documentElement.replaceChild(D.createElement("body"), D.body);
      if (!D.body) D.documentElement.appendChild(D.createElement("body"));
      try { if (!D.querySelector("meta[name=viewport]")) { const mv = D.createElement("meta"); mv.name = "viewport"; mv.content = "width=device-width,initial-scale=1"; (D.head || D.documentElement).appendChild(mv); } } catch (e) {}
      o = D.createElement("div");
      o.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483647;background:#0b0d10;color:#fff;display:flex;flex-direction:column;justify-content:center;padding:0 7vw;box-sizing:border-box;font-family:-apple-system,system-ui,sans-serif;-webkit-text-size-adjust:100%";
      D.body.appendChild(o);
      return o;
    },
    msg(t, s, p, bg, btn) {
      const b = this.page(), D = b.ownerDocument;
      b.textContent = "";
      b.style.background = bg || "#0b0d10";
      const el = (css, txt) => { const x = D.createElement("div"); x.style.cssText = css; if (txt != null) x.textContent = txt; b.appendChild(x); return x; };
      el("font-size:max(15px,3.6vw);font-weight:800;letter-spacing:.12em;opacity:.6;margin-bottom:4vw", "ROTATE · CREWLINK");
      el("font-size:max(28px,8.5vw);font-weight:800;line-height:1.1", t);
      if (p != null) {
        const tr = el("margin-top:6vw;height:max(12px,3vw);border-radius:2vw;background:rgba(255,255,255,.18);overflow:hidden");
        const fl = D.createElement("div");
        fl.style.cssText = "height:100%;border-radius:2vw;background:#fff;width:" + Math.round(Math.max(0.05, Math.min(1, p)) * 100) + "%";
        tr.appendChild(fl);
        el("margin-top:2.4vw;font-size:max(14px,3.6vw);opacity:.7;text-align:right", Math.round(Math.max(0, Math.min(1, p)) * 100) + "%");
      }
      (Array.isArray(s) ? s : [s]).filter(Boolean).forEach((x, i) => el("margin-top:" + (i ? "2.4vw" : "5vw") + ";font-size:max(16px," + (i ? "4.2vw" : "5.2vw") + ");line-height:1.35;opacity:" + (i ? ".75" : ".95"), x));
      (btn ? (Array.isArray(btn[0]) ? btn : [btn]) : []).forEach((x, i) => {
        const k = D.createElement("button"); k.type = "button"; k.textContent = x[0]; k.onclick = x[1];
        k.style.cssText = "display:block;width:100%;margin-top:" + (i ? "3vw" : "8vw") + ";font:inherit;font-size:max(17px,5vw);font-weight:800;padding:4vw 6vw;border-radius:3vw;"
          + (i ? "background:none;color:#fff;border:2px solid rgba(255,255,255,.55)" : "border:0;background:#fff;color:#111");
        b.appendChild(k);
      });
    },
    done(ok, t, s, btn) { this.msg(t, s, null, ok ? "#0a6b34" : "#8f1d14", btn || [T("Back to CrewLink", "Torna a CrewLink"), () => location.reload()]); },
  };

  /* invio di modulo verso la cassetta postale: porta alla pagina "Fatto" (o, senza richiesta, a recuperarla) */
  const submit = (path, fl) => {
    const D = o && o.isConnected ? document : host(), f = D.createElement("form");
    /* la politica di CrewLink sui referrer farebbe partire il modulo con "Origin: null": per questo invio si dichiara l'origine */
    try { const m = D.createElement("meta"); m.name = "referrer"; m.content = "origin"; (D.head || D.documentElement).appendChild(m); } catch (e) {}
    f.method = "POST"; f.action = BOX + path; f.target = "_top"; f.acceptCharset = "utf-8"; f.style.display = "none";
    Object.keys(fl).forEach(n => { const i = D.createElement("input"); i.type = "hidden"; i.name = n; i.value = fl[n]; f.appendChild(i); });
    (D.body || D.documentElement).appendChild(f);
    f.submit();
  };

  /* «Apri duty plan (PDF)» di Rotate: il PDF del periodo, scaricato con un nome chiaro (Safari chiede Scarica o Visualizza) */
  const MR = "(?:" + M.join("|") + ")", PR = new RegExp("^\\d{2}" + MR + "\\d{2}\\.\\d{2}" + MR + "\\d{2}$");
  const dOf = s => new Date(2000 + +s.slice(5, 7), MO[s.slice(2, 5)] - 1, +s.slice(0, 2));
  /* la richiesta messa da parte vale 20 minuti: il tempo di fare il login */
  const PK = "rotate-pdf", pkSet = pr => { try { sessionStorage.setItem(PK, pr + "|" + Date.now()); } catch (e) {} };
  const pkGet = () => { try { const [pr, at] = (sessionStorage.getItem(PK) || "").split("|"); if (PR.test(pr) && Date.now() - +at < 12e5) return pr; sessionStorage.removeItem(PK); } catch (e) {} return ""; };
  /* la pagina principale di CrewLink è un frameset: prima di guardare se chiede il login si aspetta che i frame siano caricati */
  const loaded = () => document.readyState === "complete" ? Promise.resolve() : new Promise(r => { addEventListener("load", r, { once: true }); setTimeout(r, 8000); });
  async function pdfRun(pr) {
    const [b, e] = pr.split("."), d0 = dOf(b), d1 = dOf(e);
    const whole = d0.getDate() === 1 && d1.getFullYear() === d0.getFullYear() && d1.getMonth() === d0.getMonth() && new Date(d1.getFullYear(), d1.getMonth() + 1, 0).getDate() === d1.getDate();
    let lbl = whole ? d0.toLocaleDateString(IT ? "it-IT" : "en-GB", { month: "long", year: "numeric" }) : b + " – " + e;
    lbl = lbl.charAt(0).toUpperCase() + lbl.slice(1);
    const name = "Duty plan " + (whole ? lbl : b + "-" + e) + ".pdf";
    const drop = () => { try { sessionStorage.removeItem(PK); } catch (x) {} try { if (/rotate-pdf=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search); } catch (x) {} };
    step = "duty plan";
    ui.msg(T("Downloading the duty plan", "Scarico il duty plan"), [lbl, T("Keep " + BR + " open until it is done", "Non chiudere " + BR + " finché non ha finito")], 0.4);
    let buf;
    try { buf = await retry(() => dutyPlan({ b, e })); }
    catch (x) {
      /* sessione scaduta: la richiesta resta, dopo il login il PDF riparte da solo */
      if (x && x.message === "login") { pkSet(pr); ui.done(0, T("Log in to CrewLink", "Fai il login a CrewLink"), [T("After the login the PDF downloads by itself.", "Dopo il login il PDF si scarica da solo.")], [[T("Go to the login", "Vai al login"), () => { location.href = HOME; }], [T("Cancel", "Annulla"), () => { drop(); location.href = HOME; }]]); return; }
      drop();
      ui.done(0, T("PDF not downloaded", "PDF non scaricato"), [lbl, (x && x.message) || String(x)], [[T("Try again", "Riprova"), () => { pkSet(pr); pdfRun(pr).catch(() => {}); }], [T("Back to CrewLink", "Torna a CrewLink"), () => { location.href = HOME; }]]);
      return;
    }
    drop();
    const url = URL.createObjectURL(new Blob([buf], { type: "application/pdf" }));
    const save = () => { const D = o && o.isConnected ? o.ownerDocument : document, a = D.createElement("a"); a.href = url; a.download = name; a.style.display = "none"; (D.body || D.documentElement).appendChild(a); a.click(); setTimeout(() => a.remove(), 1500); };
    ui.msg(T("Duty plan ready", "Duty plan pronto"), [lbl, T("If Safari asks, tap Download: it goes into Files › Downloads.", "Se Safari lo chiede, tocca Scarica: va in File › Download.")], null, "#0a6b34",
      [[T("Download the PDF", "Scarica il PDF"), save], [T("Open the PDF", "Apri il PDF"), () => { location.href = url; }], [T("Back to CrewLink", "Torna a CrewLink"), () => { location.href = HOME; }]]);
    save();
  }

  async function run() {
    /* 0. il PDF di «Apri duty plan (PDF)» (solo Userscripts): nell'indirizzo, o messo da parte prima del login */
    if (AUTO) {
      let pr = (location.hash.match(/rotate-pdf=([^&]+)/) || [])[1] || "";
      if (PR.test(pr)) pkSet(pr); else pr = pkGet();
      if (pr) { await loaded(); if (loginPage()) return; return pdfRun(pr); }
    }
    /* 1. la richiesta di Rotate: nell'indirizzo, o messa da parte prima del login (Userscripts) */
    let raw = (location.hash.match(/rotate-req=([^&]+)/) || [])[1] || "";
    if (raw) { try { sessionStorage.setItem("rotate-req", raw); } catch (e) {} }
    else { try { raw = sessionStorage.getItem("rotate-req") || ""; } catch (e) {} }
    if (AUTO) { if (!raw) return; try { if (sessionStorage.getItem("rotate-done") === raw) return; } catch (e) {} }
    if (loginPage()) { if (!AUTO) alert(T("Rotate: log in to CrewLink first, then " + TAP + " the bookmark again.", "Rotate: fai prima il login a CrewLink, poi " + TAP + " di nuovo il segnalibro.")); return; }
    if (!raw) {
      /* aperto senza passare da Rotate, o la richiesta si è persa con il login: si recupera dalla cassetta e si torna qui */
      alert(T("Rotate fetches its request now. When CrewLink reloads, " + TAP + " the Rotate bookmark again.", "Rotate recupera la sua richiesta. Quando CrewLink si ricarica, " + TAP + " di nuovo il segnalibro Rotate."));
      submit("/hop", { t: C.w, back: HOME });
      return;
    }
    let rq = null;
    if (raw !== "none") { const pp = raw.split("."); rq = await unseal({ iv: pp[1], ct: pp[2] }); }
    if (rq && rq.l) IT = rq.l === "it";
    if (!rq) { const t = new Date(); rq = { id: "", dp: [0, 1].map(i => ({ b: cl(new Date(t.getFullYear(), t.getMonth() + i, 1)), e: cl(new Date(t.getFullYear(), t.getMonth() + i + 1, 0)) })), fl: [] }; }
    const dps = Array.isArray(rq.dp) ? rq.dp.slice(0, 3) : [], fl = Array.isArray(rq.fl) ? rq.fl.slice(0, 80) : [], me = typeof rq.me === "string" ? rq.me.slice(0, 80) : "";
    const out = { v: 1, bv: BV, t: "bundle", rid: rq.id || "", at: Date.now(), dp: dps.map(p => ({ b: p.b, e: p.e })), asked: fl.map(f => f.k || ""), files: [], crew: { items: [] }, miss: [] };
    const keep = T("Keep " + BR + " open until it is done", "Non chiudere " + BR + " finché non ha finito"), tot = dps.length + fl.length + 1;

    /* 2. duty plan */
    for (const p of dps) {
      step = "duty plan"; ui.msg(T("Downloading the duty plan", "Scarico il duty plan"), [p.lbl || p.b + " – " + p.e, keep], (dps.indexOf(p) + 0.5) / tot);
      try { out.files.push({ n: p.b + "-" + p.e + ".pdf", b64: u8b64(new Uint8Array(await retry(() => dutyPlan(p)))) }); }
      catch (e) { if (e.message === "login") throw e; if (dps.length === 1 && !fl.length) throw e; }
    }
    /* 3. equipaggio, un volo alla volta */
    for (let i = 0; i < fl.length; i++) {
      const f = fl[i]; step = T("crew ", "equipaggio ") + f.a + f.n;
      ui.msg(T("Crew ", "Equipaggio ") + (i + 1) + T(" of ", " di ") + fl.length, [f.a + " " + f.n + " · " + f.d, keep], (dps.length + i + 0.5) / tot);
      try { const it = await retry(() => crewFor(f, me)); if (it) out.crew.items.push(it); else out.miss.push(f.k || f.a + f.n); }
      catch (e) { if (e.message === "login") throw e; out.miss.push(f.k || f.a + f.n); }
    }
    if (fl.length) await clear();
    if (!out.files.length && !out.crew.items.length) throw new Error(T("nothing found", "niente trovato"));
    step = T("sending", "invio");
    const nc = out.crew.items.length;
    const what = [out.files.length ? "duty plan" + (dps.length === 1 && dps[0].lbl ? " " + dps[0].lbl : "") : "", nc ? T("crew of " + nc + (nc > 1 ? " flights" : " flight"), "equipaggio di " + nc + (nc > 1 ? " voli" : " volo")) : ""].filter(Boolean).join(" · ");
    ui.msg(T("Sending to Rotate…", "Invio a Rotate…"), [what, keep], 0.97);

    /* 4. consegna cifrata con un invio di modulo */
    const s = await seal(out);
    try { sessionStorage.removeItem("rotate-req"); sessionStorage.setItem("rotate-done", raw); } catch (e) {}
    submit("/drop", { t: C.w, iv: s.iv, ct: s.ct, l: IT ? "it" : "en", back: HOME, miss: String(out.miss.length), w: what, note: T("Ready: ", "Pronti: ") + what + T(". Tap to open Rotate.", ". Tocca per aprire Rotate.") });
  }

  run().catch(e => {
    if (e && e.message === "login") { ui.done(0, T("Log in to CrewLink", "Fai il login a CrewLink"), [T("CrewLink logged you out. Go back, log in, then tap the Rotate bookmark again.", "CrewLink ti ha disconnesso. Torna indietro, fai il login, poi tocca di nuovo il segnalibro Rotate.")]); return; }
    ui.done(0, T("Something went wrong", "Qualcosa non ha funzionato"), [(step ? step + ": " : "") + ((e && e.message) || e), T("Go back to CrewLink and tap the Rotate bookmark again.", "Torna a CrewLink e tocca di nuovo il segnalibro Rotate.")]);
  }).finally(() => { window.__rotateRun = 0; });
})();
