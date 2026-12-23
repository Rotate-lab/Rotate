# Rotate · cassetta postale CrewLink (Cloudflare Worker)

Il Worker `rotate-box` permette a duty plan ed equipaggio di arrivare in Rotate **da soli**, senza Incolla:

1. Rotate apre CrewLink con la richiesta cifrata nell'indirizzo (periodo del duty plan e voli di cui serve l'equipaggio) e ne lascia una copia sul Worker.
2. Su CrewLink il segnalibro **Rotate** (o Userscripts) scarica duty plan e liste equipaggio nella sessione del pilota, li cifra e li consegna al Worker con un invio di modulo, che porta alla pagina "✓ Fatto".
3. Rotate li ritira e li importa appena torna in primo piano. Se le notifiche sono attive, arriva anche un avviso sull'iPhone.

Il segnalibro contiene tutto il suo codice e consegna i dati cifrati con un normale invio di modulo.

La chiave per decifrare resta solo sul telefono (app e segnalibro): il Worker e Cloudflare vedono solo dati illeggibili, cancellati dopo l'import o al massimo dopo 24 ore. La password di CrewLink non passa mai da qui.

È un Worker **separato** da quello del meteo (`rotate-wx`), che non va toccato.

## Configurazione (una volta, circa 10 minuti)

1. **Crea il Worker**
   - Apri [dash.cloudflare.com](https://dash.cloudflare.com) › **Workers & Pages** › **Create** › **Create Worker**.
   - Nome: `rotate-box` › **Deploy** (va bene il codice di esempio, lo sostituiamo subito).
2. **Incolla il codice**
   - Nel Worker appena creato: **Edit code**.
   - Cancella tutto e incolla il contenuto di [`worker/rotate-box.js`](rotate-box.js) (su GitHub: apri il file › *Raw* › seleziona tutto › copia).
   - **Deploy**.
3. **Crea lo spazio dati (KV)**
   - **Storage & Databases** › **KV** › **Create namespace** › nome `rotate-box` › **Add**.
4. **Collega lo spazio dati al Worker**
   - Torna al Worker `rotate-box` › **Settings** › **Bindings** › **Add binding** › **KV namespace**.
   - *Variable name*: `BOX` (maiuscolo) · *KV namespace*: `rotate-box` › **Save** / **Deploy**.
5. **Verifica**
   - Apri `https://rotate-box.locaoneshot.workers.dev/health`: deve comparire `{"ok":true}`.
   - Se il Worker ha un indirizzo diverso, in Rotate scrivilo nel campo *Server* prima di collegare.

## Backup automatico su Google Drive (una volta, circa 5 minuti)

Alle app web Google dà un permesso di un'ora. Per il backup automatico il Worker rinnova il permesso con il **segreto del client Google** di Rotate: il segreto resta nel Worker, il permesso che si rinnova resta sul telefono e il backup va dal telefono direttamente a Google Drive. Il Worker non salva niente.

1. **Prendi il segreto in Google Cloud**
   - Apri [console.cloud.google.com](https://console.cloud.google.com) con l'account del progetto di Rotate › **Google Auth Platform** › **Client** (oppure *API e servizi › Credenziali*).
   - Apri il client *Applicazione web* di Rotate (l'ID inizia con `757897370743-fan10mr5`).
   - In **Client secret**: se il segreto si vede, copialo; altrimenti **Aggiungi secret** (*Add secret*) e copia quello nuovo, perché Google lo mostra una volta sola.
   - In **Google Auth Platform › Pubblico** (*Audience*) lo stato deve essere **In produzione**: in *Test* Google ritira il permesso dopo 7 giorni.
2. **Mettilo nel Worker**
   - [dash.cloudflare.com](https://dash.cloudflare.com) › **Workers & Pages** › `rotate-box` › **Settings** › **Variables and Secrets** › **Add**.
   - *Type*: **Secret** · *Variable name*: `GD_SECRET` (maiuscolo) · *Value*: il segreto › **Deploy**.
3. **Verifica**: `https://rotate-box.locaoneshot.workers.dev/gd/ok` deve mostrare `{"ok":true}`.

Senza `GD_SECRET` Rotate usa il permesso di un'ora come prima: non si rompe niente. Chi è già collegato a Drive vede la finestra di Google un'ultima volta, al primo tocco su *Backup ora* o sull'avviso del backup in sospeso.

## Aggiornare il codice del Worker

Quando questo file cambia: Worker `rotate-box` › **Edit code** › cancella tutto › incolla il nuovo [`rotate-box.js`](rotate-box.js) › **Deploy**. Spazio dati e collegamento restano.

## In Rotate

1. **Impostazioni › CrewLink › Collega**.
2. **Copia segnalibro**: in Safari aggiungi un segnalibro a una pagina qualsiasi, poi modificalo con nome `Rotate` e come indirizzo il testo copiato. Il segnalibro contiene tutto il codice: quando Rotate avvisa che è vecchio, ricopialo. I vecchi segnalibri *Rotate Roster* e *Rotate Crew* si possono cancellare.
3. **Attiva le notifiche** (Rotate deve essere installato sulla schermata Home, iOS 16.4 o successivo).
4. Facoltativo: **Userscripts** (app gratuita dall'App Store) per non toccare nemmeno il segnalibro: *Salva script* nella cartella di Userscripts (al posto del segnalibro).

Finché manca un passo (notifiche, collegamento, segnalibro o script), la rotella, *Scarica e importa* e *Mostra equipaggio* portano in **Impostazioni › CrewLink**: in cima c'è l'elenco di cosa manca e il passo da fare è evidenziato. Quando è tutto pronto, **Continua** fa partire il download chiesto. Le notifiche non bloccano se le hai rifiutate, se il telefono non le supporta o se l'attivazione non è riuscita: si riprovano dallo stesso pulsante.

## Uso

- **Roster › rotella**: duty plan del mese visualizzato + equipaggio dei suoi voli.
- **Duty plan › Individuale › Scarica e importa**: periodo scelto + equipaggio dei suoi voli.
- **Roster › giorno › Mostra equipaggio**: equipaggio di quel volo.
- **Duty plan › Apri duty plan (PDF)**, solo con Userscripts: lo script scarica sul telefono il PDF del periodo scelto (`#rotate-pdf=…`), anche dopo il login di CrewLink. Il PDF non passa dal Worker.

Rotate apre CrewLink: tocca il segnalibro **Rotate** e aspetta (al centro dello schermo compare l'avanzamento). Mentre lavora la pagina di CrewLink diventa scura con l'avanzamento. Sulla pagina verde **Finito** apri la notifica, oppure riapri Rotate dalla schermata Home: i dati sono già importati.
Se il server non riconosce più il segnalibro (per esempio dopo aver ricreato lo spazio dati), compare una pagina arancione: in Rotate tocca **Impostazioni › CrewLink › Ricollega** e ricopia il segnalibro.
Se CrewLink chiede il login, l'indirizzo con la richiesta si perde: dopo il login tocca il segnalibro, Rotate recupera la richiesta dal Worker e ricarica CrewLink; poi tocca di nuovo il segnalibro.
Se il duty plan contiene voli nuovi, Rotate lascia pronta la richiesta del loro equipaggio per il giro successivo (con Userscripts parte da sola alla prossima apertura di CrewLink).

## Turni dei colleghi

Lo stesso Worker conserva anche i turni condivisi in **Roster › Colleghi** (indirizzi `/cg/...`). Non serve configurare altro: basta il codice aggiornato del Worker, con lo stesso spazio dati `BOX`.

- Chi attiva la condivisione riceve un codice personale `RT-XXXX-…`. Dal codice il telefono ricava l'indirizzo sul server e la chiave: il turno parte già cifrato e il Worker vede solo dati illeggibili.
- Chi ha il codice legge; solo il telefono che ha creato il codice può aggiornare o cancellare (ha un secondo codice, di scrittura, che non lascia mai il telefono).
- Ogni aggiornamento sostituisce il precedente. Senza aggiornamenti i dati spariscono dopo 60 giorni; con *Smetti di condividere*, *Nuovo codice* o *Cancella tutti i dati* spariscono subito e il vecchio codice non funziona più.

## Costi e limiti

Il piano gratuito di Cloudflare (KV: circa 1.000 scritture e 100.000 letture al giorno) basta per qualche centinaio di aggiornamenti al giorno. Ogni aggiornamento usa 2–3 scritture. Per i turni dei colleghi ogni pubblicazione usa 1 scrittura (solo quando il turno cambia, al massimo una volta ogni 5 giorni se resta uguale) e ogni apertura della pagina Colleghi 1 lettura per collega, al massimo ogni 2 minuti. Oltre, il piano Workers a pagamento costa 5 $ al mese.

## Interfaccia (per sviluppatori)

| Metodo e percorso | Codice | Uso |
|---|---|---|
| `POST /box` | — | crea la cassetta `{id, rt, wt}` (il Worker salva solo l'impronta SHA-256 dei codici) |
| `PUT /box/:id/req` · `POST` con `{t, iv, ct}` | `rt` | richiesta cifrata dell'app (il `POST` serve a `navigator.sendBeacon`) |
| `GET` / `DELETE /box/:id/req` | `rt` o `wt` | lettura e cancellazione della richiesta (API) |
| `POST /box/:id/hop` (modulo) | `wt` | richiesta persa con il login: pagina che torna su CrewLink con `#rotate-req=…` |
| `POST /box/:id/drop` (modulo o JSON) | `wt` | consegna cifrata `{iv, ct, note}`; manda la notifica; dal modulo risponde con la pagina "Fatto" |
| `GET` / `DELETE /box/:id/drop?n=` | `rt` | l'app ritira e cancella le consegne |
| `PUT` / `POST` / `DELETE /box/:id/push` | `rt` | iscrizione alle notifiche, notifica di prova |
| `DELETE /box/:id` | `rt` | scollega e cancella tutto |
| `POST /cg/get` con `{ids}` | — | turni cifrati dei colleghi `{id: {iv, ct, t}}`, fino a 60 per richiesta (`id` = impronta del codice personale) |
| `GET /cg/:id` | — | turni cifrati di un collega |
| `PUT /cg/:id` con `{iv, ct}` | scrittura | pubblica o aggiorna i propri turni; il primo `PUT` lega l'indirizzo all'impronta del codice di scrittura |
| `DELETE /cg/:id` | scrittura | ritira i propri turni; l'indirizzo resta occupato, senza dati, per 60 giorni |
| `GET /vapid` | — | chiave pubblica per le notifiche (creata la prima volta) |
| `GET /gd/ok` | — | `{ok:true}` se `GD_SECRET` è configurato |
| `POST /gd/code` con `{code}` | — | codice della finestra di Google › permesso di un'ora + permesso che si rinnova |
| `POST /gd/token` con `{rt}` | — | permesso nuovo di un'ora dal permesso che si rinnova |
| `POST /gd/revoke` con `{rt}` | — | scollega: Google ritira il permesso |

Origini permesse: `https://rotate-lab.github.io` e `https://crewlink.ita-airways.com` (altre con la variabile `ORIGINS`). Gli indirizzi `/gd` (tranne `/gd/ok`) rispondono solo all'app.

---

# Visitatori unici (Worker `rotate-stats`)

Un altro Worker, **separato** da `rotate-box` e da `rotate-wx`, conta quante persone usano Rotate. Il codice è in [`worker/rotate-stats.js`](rotate-stats.js).

- L'app, al massimo una volta al giorno (giorno italiano), manda un codice casuale creato sul telefono e se Rotate è installata sulla schermata Home. Succede solo da `rotate-lab.github.io`, dopo le Note importanti e se l'utente non ha spento *Statistiche anonime* (Impostazioni › Rotate App › Privacy). Chi le spegne, o usa *Cancella tutti i dati*, fa cancellare dal Worker le righe del suo codice.
- Il Worker non salva l'indirizzo IP né il codice, ma solo un'impronta (HMAC con la variabile segreta `PEPPER`). Le righe per visitatore si cancellano da sole: quelle dei giorni dopo 35 giorni, quelle dei mesi alla fine del mese successivo, prima e ultima visita entro 13 mesi dall'ultima. Restano solo i totali per giorno e per mese. I dettagli per gli utenti sono nell'informativa privacy, alla voce *Statistiche anonime*.
- I dati stanno in un Durable Object con SQLite, incluso nel piano gratuito. Ci sono due archivi: quello dell'app e uno di prova (`?t=1`).

## Configurazione (una volta)

1. **Crea il Worker**: [dash.cloudflare.com](https://dash.cloudflare.com) › **Workers & Pages** › **Create** › **Create Worker** › nome `rotate-stats` › **Deploy** (va bene il codice di esempio).
2. **Carica il codice con lo spazio dati.** Il Durable Object nasce insieme al codice (migrazione `v1` con `new_sqlite_classes`), quindi serve wrangler o l'API, non l'editor del dashboard.
   - Con wrangler, da un computer, nella cartella `worker`, un file `wrangler.toml` così, poi `npx wrangler deploy`:
     ```toml
     name = "rotate-stats"
     main = "rotate-stats.js"
     compatibility_date = "2025-09-01"
     workers_dev = true

     [[durable_objects.bindings]]
     name = "STATS"
     class_name = "Stats"

     [[migrations]]
     tag = "v1"
     new_sqlite_classes = ["Stats"]

     [observability]
     enabled = false
     ```
   - Con l'API: `PUT /accounts/{account}/workers/scripts/rotate-stats` (modulo ES), con lo stesso binding `STATS` › `Stats` e la stessa migrazione. Il token deve avere il permesso *Workers Scripts: Edit* anche su `rotate-stats`. Ai caricamenti successivi si aggiunge `keep_bindings: ["secret_text"]`, così le variabili segrete restano.
3. **Variabili segrete** (Worker › **Settings** › **Variables and Secrets** › **Add** › tipo *Secret*, oppure `npx wrangler secret put …`):
   - `STATS_KEY`: chiave della pagina privata dei numeri, almeno 16 caratteri casuali.
   - `PEPPER`: almeno 32 caratteri casuali. **Non cambiarla mai**: le impronte cambierebbero e tutti risulterebbero visitatori nuovi. Nessuno ha bisogno di leggerla.
4. **Verifica**: `https://rotate-stats.locaoneshot.workers.dev/health` deve mostrare `{"ok":true,"ready":true}`. Con `"ready":false` manca una variabile segreta o lo spazio dati.
5. **Richieste AeroDataBox** (facoltativo, dopo aver caricato `rotate-fly`): binding di servizio `FLY` › servizio `rotate-fly`, entrypoint `Usage` (Worker › **Settings** › **Bindings** › **Add** › *Service binding*; in `wrangler.toml`: `[[services]]` con `binding = "FLY"`, `service = "rotate-fly"`, `entrypoint = "Usage"`; con l'API: `{"type":"service","name":"FLY","service":"rotate-fly","entrypoint":"Usage"}`). Senza, la pagina non mostra la parte *Commuting*.

Se il Worker ha un indirizzo diverso, va cambiato `VIS_URL` in `index.html`.

## Vedere i numeri

Apri `https://rotate-stats.locaoneshot.workers.dev/s#k=` seguito dalla `STATS_KEY`. La chiave dopo `#` non viaggia nell'indirizzo: la pagina la manda solo nell'intestazione della richiesta e la ricorda su quel telefono. Mostra i visitatori unici di oggi, degli ultimi 7 e 30 giorni, del mese e dall'inizio, quanti con l'app installata e quanti nuovi, con il grafico di 30 giorni o 12 mesi e la tabella. Con `…/s?t=1#k=…` si vede l'archivio di prova.

Più in basso, *Commuting · AeroDataBox* (con il binding `FLY`): le richieste rimaste nel piano AeroDataBox, con unità, giorno del rinnovo e ora del dato, e quante richieste ha fatto `rotate-fly` oggi e negli ultimi 31 giorni rispetto a `MAX_DAY` e `MAX_MONTH`. Le richieste rimaste nel piano sono quelle che RapidAPI dichiara nella risposta all'ultima richiesta (intestazioni `x-ratelimit-*`), quindi compaiono dopo la prima richiesta e si aggiornano a ogni richiesta nuova; prima si vede il limite di Rotate (`MAX_MONTH` meno le richieste degli ultimi 31 giorni).

Su iPhone: apri il link in Safari › **Condividi** › **Aggiungi alla schermata Home**. Compare l'icona *Visitatori* e da lì la pagina si apre già con la chiave. Chi non ha la chiave vede solo il campo per scriverla. Se il link finisce in mano ad altri, basta cambiare `STATS_KEY` (i dati restano); `PEPPER` invece non va mai cambiata.

## Costi e limiti

Il piano gratuito basta per migliaia di visitatori al giorno: ogni visita è una richiesta al Worker e qualche riga scritta. Per restare nei limiti il Worker conta al massimo 5.000 visitatori al giorno (`MAX_DAY`); oltre, le visite non vengono salvate.

## Interfaccia (per sviluppatori)

| Metodo e percorso | Accesso | Uso |
|---|---|---|
| `POST /v` con `{"id":"<32 esadecimali>","a":0\|1}` | origine permessa | conta la visita del giorno (`a`: app installata) › 204 |
| `POST /forget` con `{"id"}` | origine permessa | cancella righe e conteggi ancora salvati di quel codice › 204 |
| `GET /s` | — | pagina privata dei numeri |
| `GET /s/data` | `Authorization: Bearer <STATS_KEY>` | numeri in JSON; con il binding `FLY` anche `fly` (richieste ad AeroDataBox, vedi `rotate-fly`) |
| `GET /health` | — | `{"ok":true,"ready":true}` |

Con `?t=1`, `/v`, `/forget` e `/s/data` usano l'archivio di prova. Origini permesse: `https://rotate-lab.github.io` (altre con la variabile `ORIGINS`, separate da virgola). Le altre origini ricevono 403.

# Voli per il commuting (Worker `rotate-fly`)

Un altro Worker, **separato** dagli altri, dà alla pagina *Commuting* (Utilities) e alla riga in Home gli orari dei voli tra la base e l'aeroporto di casa, e lo stato dell'ultimo volo del servizio (in orario, in ritardo, cancellato). Il codice è in [`worker/rotate-fly.js`](rotate-fly.js).

- L'app lo chiama solo se il commuting è acceso nel Profilo con un aeroporto di casa. Manda solo codici aeroporto, la data, il fuso della base e, per l'atterraggio, numero di volo, aeroporto di partenza e orario: niente nome, matricola o codice del telefono.
- Il Worker chiede i dati ad **AeroDataBox** (tramite RapidAPI) con la sua chiave: il fornitore vede il Worker, mai il telefono. Il Worker non salva l'indirizzo IP.
- Dalla v1.2.91 il Worker tiene il **tabellone della base**: partenze e arrivi di tutta la giornata, la stessa copia per tutti, e a ogni app manda solo i voli della sua tratta. Il fornitore dà al massimo 12 ore per richiesta, quindi una giornata sono 2 richieste (00-12 e 12-24, ora della base).
  - **Ogni notte** (alle 2 UTC) scarica il giorno tra 6 giorni delle basi usate negli ultimi 14 giorni (al massimo `MAX_BASES`, le più usate): oggi e i 6 giorni dopo sono sempre pronti. Se manca qualcosa (base nuova, notte saltata) lo prende la notte dopo o alla prima richiesta.
  - **Dal 7° al 13° giorno**: orari probabili, presi dallo stesso giorno della settimana prima; diventano veri quando il giorno entra nei 7. Più avanti l'app non chiede niente.
  - **Il giorno del viaggio**: alla prima richiesta la copia si riscarica con ritardi e cancellazioni; poi la metà di giornata in corso si riscarica al massimo ogni ora (`REFRESH`), solo se qualcuno guarda.
  - Il **tuo volo** (l'atterraggio in base) si prende dallo stesso tabellone, senza richieste in più.
  - Le copie durano **al massimo 7 giorni** (condizioni di AeroDataBox), poi si cancellano. Il Worker conta anche le richieste fatte al fornitore ogni giorno (solo numeri, ultimi 40 giorni) e tiene la lista delle basi usate (codice aeroporto, fuso, ultima richiesta; via dopo 60 giorni).
  - Sul piano gratuito di Cloudflare ogni chiamata ha poco tempo di calcolo: la risposta di un aeroporto grande (oltre 1 MB) si salva in pezzi e si legge un pezzo per chiamata. Di notte il lavoro lo fa il Durable Object a passi (una sveglia, *alarm*, per passo).
- L'app chiede i voli da sola (niente tasto Aggiorna) e mostra l'ora dell'ultimo aggiornamento. Le app fino alla v1.2.90 usano ancora `/dep`, `/arr` e `/flight` finché non si aggiornano.
- Finché il Worker non è attivo, l'app funziona lo stesso: la riga in Home mostra l'ora da cui sei libero e la pagina dice *Il servizio dei voli non è ancora attivo*.

## Configurazione (una volta)

1. **Chiave AeroDataBox**: crea un account su [rapidapi.com](https://rapidapi.com), apri la pagina di **AeroDataBox** › **Pricing** e scegli un piano (per provare va bene quello gratuito, *Basic*) › **Subscribe**. La chiave è la *X-RapidAPI-Key* che compare negli esempi della pagina. Prima di abbonarti guarda quante unità dà il piano al mese, quanto costano quelle in più e se ha *Hard Limit* (al limite si ferma invece di farti pagare). Leggi anche i termini d'uso del piano.
2. **Crea il Worker**: [dash.cloudflare.com](https://dash.cloudflare.com) › **Workers & Pages** › **Create** › **Create Worker** › nome `rotate-fly` › **Deploy** (va bene il codice di esempio).
3. **Carica il codice con lo spazio dati.** Come per `rotate-stats`, il Durable Object nasce insieme al codice (migrazione `v1` con `new_sqlite_classes`), quindi serve wrangler o l'API, non l'editor del dashboard.
   - Con wrangler, da un computer, nella cartella `worker`, un file `wrangler.toml` così, poi `npx wrangler deploy`:
     ```toml
     name = "rotate-fly"
     main = "rotate-fly.js"
     compatibility_date = "2025-09-01"
     workers_dev = true

     [[durable_objects.bindings]]
     name = "FLY"
     class_name = "Fly"

     [[migrations]]
     tag = "v1"
     new_sqlite_classes = ["Fly"]

     [triggers]
     crons = ["0 2 * * *"]

     [observability]
     enabled = false
     ```
   - Con l'API: `PUT /accounts/{account}/workers/scripts/rotate-fly` (modulo ES), con lo stesso binding `FLY` › `Fly` e la stessa migrazione. Il token deve avere il permesso *Workers Scripts: Edit* anche su `rotate-fly`. Ai caricamenti successivi si aggiunge `keep_bindings: ["secret_text","plain_text"]`, così le variabili restano. Il download della notte: `PUT /accounts/{account}/workers/scripts/rotate-fly/schedules` con `[{"cron":"0 2 * * *"}]` (nel dashboard: Worker › **Settings** › **Trigger events** › **Cron Triggers**).
4. **Variabili** (Worker › **Settings** › **Variables and Secrets** › **Add**):
   - `FLY_KEY`, tipo *Secret*: la chiave del punto 1. Mettila direttamente nel dashboard: non serve mandarla a nessuno.
   - `MAX_DAY`, tipo *Text*, facoltativa: quante richieste al giorno il Worker può fare al fornitore (vedi sotto). Senza, vale 80.
   - `MAX_MONTH`, tipo *Text*, facoltativa: quante richieste negli ultimi 31 giorni (vedi sotto). Senza, vale `MAX_DAY` × 31.
   - `RESERVE`, `REFRESH`, `MAX_BASES`, tipo *Text*, facoltative: vedi sotto (senza, valgono 30, 60 e 3).
5. **Verifica**: `https://rotate-fly.locaoneshot.workers.dev/health` deve mostrare `{"ok":true,"ready":true}`. Con `"ready":false` manca `FLY_KEY` o lo spazio dati.

Se il Worker ha un indirizzo diverso, va cambiato `FLY` in `index.html`.

## Costi e limiti

Per Cloudflare basta il piano gratuito. Per AeroDataBox conta la quota del piano, in *unità*: ogni richiesta del Worker al fornitore (12 ore di partenze e arrivi di una base, oppure lo stato di un volo per le app vecchie) vale 2 unità.

Quante richieste servono, con una base (per esempio FCO):

- la notte: 2 al giorno (il giorno tra 6 giorni), cioè circa 62 al mese; la prima notte di una base nuova fino a 16 (`MAX_BASES` basi al massimo, ognuna +2 al giorno solo se qualcuno la usa);
- il giorno del viaggio: fino a 2 alla prima apertura (ritardi e cancellazioni), poi al massimo 1 all'ora mentre qualcuno guarda, la stessa per tutti;
- gli orari probabili (7°-13° giorno) e il tuo volo: nessuna richiesta in più.

Questi limiti tengono il Worker sotto la quota:

- `MAX_MONTH`: richieste negli ultimi 31 giorni, oggi compreso. Mettilo a unità al mese ÷ 2, con un piccolo margine: per esempio 400 unità al mese → `190`. Siccome conta sempre gli ultimi 31 giorni, il totale resta nel piano qualunque sia il giorno in cui il piano si rinnova.
- `MAX_DAY`: richieste in un giorno (ora italiana). Serve solo a non consumare tutto il mese in un giorno: per esempio `40`.
- `RESERVE`: richieste dei 31 giorni tenute per la notte e per le copie che mancano (predefinito 30, al massimo un terzo di `MAX_MONTH`). Gli aggiornamenti dei ritardi si fermano prima: a `MAX_MONTH` − `RESERVE` nei 31 giorni e 4 richieste prima di `MAX_DAY` nel giorno.
- `REFRESH`: minuti tra due aggiornamenti della stessa metà di giornata (predefinito 60). `MAX_BASES`: basi scaricate ogni notte (predefinito 3).

Raggiunto un limite, l'app riceve l'ultima copia salvata con la sua ora, oppure il messaggio *Troppe richieste oggi*: la quota del piano non si supera mai. Se il fornitore dà errore, la stessa richiesta non lo richiama per qualche minuto (da 2 minuti a un'ora, secondo l'errore), così un guasto non consuma la quota. Se cambi piano, cambia anche `MAX_MONTH` e `MAX_DAY`.

## Interfaccia (per sviluppatori)

| Metodo e percorso | Accesso | Uso |
|---|---|---|
| `GET /day?b=FCO&o=BRI&d=2026-12-24&tz=Europe/Rome[&h=0\|1][&fn=AZ609&ff=JFK&ft=<ms>]` | origine permessa | voli tra la base `b` e l'aeroporto `o`, nei due sensi, del giorno `d` (ora della base); `h` = solo una metà (0 = 00-12, 1 = 12-24); `fn`/`ff`/`ft` = il tuo volo che atterra in `b` da `ff` (`ft` = atterraggio previsto, in ms) |
| `GET /dep`, `/arr`, `/flight` | origine permessa | come prima, per le app fino alla v1.2.90 |
| `GET /health` | — | `{"ok":true,"ready":true}` |

Risposta di `/day`: `{"f":[voli],"own":volo|null,"at":ms,"p":0|1,"stale":0|1,"src":"AeroDataBox","d":"2026-12-24","h":[[inizio,fine,ora della copia]…]}`, con `volo = {fn,al,aln,from,to,dep:{ap,s,e,r,t,g},arr:{…},st}` (`s` previsto, `e` stimato o effettivo, `r` decollo o atterraggio, tutti in ms UTC; `cs:1` se è un numero in codeshare). `at` è l'ora della copia più vecchia usata, `p:1` vuol dire orari probabili (dalla settimana prima), `stale:1` che l'aggiornamento non è riuscito e i voli sono quelli della copia (con `err`). Errori: 400 `params` o `range` (più di 13 giorni dopo oggi o prima di ieri), 403 `origin`, 405 `method`, 422 `range` (il fornitore non ha ancora quella data), 502 `key` o `provider`, 503 `config` (manca `FLY_KEY`) o `quota`.

Origini permesse: `https://rotate-lab.github.io` (altre con la variabile `ORIGINS`, separate da virgola). Le altre origini ricevono 403.

Entrypoint `Usage` (solo per altri Worker dello stesso account, con un binding di servizio; non ha un indirizzo internet): `usage()` › `{today, days:[[giorno, richieste]…], rl:{h:{intestazioni x-ratelimit-* dell'ultima risposta}, at:ms}|null, max:{d:MAX_DAY, m:MAX_MONTH}, key:true|false, at:ms, bases:[[aeroporto, ultima richiesta, metà salvate, ora dell'ultima copia]…]}`, con le richieste al fornitore degli ultimi 31 giorni (ora italiana). Lo usa la pagina privata di `rotate-stats`. Non dà mai la chiave, solo se c'è.
