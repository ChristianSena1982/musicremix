# NEON Remix — backend Node.js + Mureka Remix 9.5

## Requisiti
- Node.js 20 o superiore
- Una API key Mureka abilitata a Remix
- Render Web Service (consigliato)

## Avvio in locale
```bash
npm install
cp .env.example .env
# Inserisci MUREKA_API_KEY nel file .env
npm start
```
Apri `http://localhost:3000/api/health`.

## Deploy su Render
1. Carica questa cartella in un repository GitHub.
2. In Render scegli **New > Web Service** e collega il repository.
3. Build Command: `npm install`
4. Start Command: `npm start`
5. Aggiungi in **Environment**:
   - `MUREKA_API_KEY` = la tua chiave privata
   - `MUREKA_BASE_URL` = `https://api.mureka.ai`
   - `MAX_WAIT_MS` = `720000`
   - `ALLOWED_ORIGIN` = URL del sito frontend (oppure `*` per test)
6. Deploy.

## Collegare il frontend NEON
Nel pannello “Connessione AI” dell'HTML, inserisci:
`https://TUO-SERVIZIO.onrender.com/api/remix`

Il frontend incluso invia `multipart/form-data` con `audio`, `style`, `prompt`, `bpm`, `energy`, `duration`. Il backend restituisce subito un `job_id`; il frontend interroga lo stato ogni 5 secondi e scarica il risultato quando è pronto. Il flusso asincrono evita di tenere aperta una richiesta HTTP per tutta la durata della generazione.

Se il frontend e il backend sono sullo stesso dominio, puoi usare `/api/remix`.

## Endpoint
- `GET /api/health` — stato backend e presenza della chiave (non mostra la chiave).
- `POST /api/remix` — file audio + parametri; risponde `202` con `job_id`.
- `GET /api/remix/:jobId` — stato della generazione.
- `GET /api/remix/:jobId/audio` — scarica il remix completato.

## Limiti da conoscere
- L'endpoint di upload Mureka documenta MP3/M4A e limite 10 MB per file.
- Remix 9.5 documenta sorgenti tra 10 e 480 secondi.
- La generazione Mureka è asincrona: questo server interroga il task ogni 5 secondi e attende fino a `MAX_WAIT_MS`. Il flusso è asincrono: `POST /api/remix` restituisce un job ID e `GET /api/remix/:jobId` espone lo stato. I job sono conservati in memoria: se Render riavvia il servizio durante una generazione, il job in corso può andare perso. Per un'app pubblica, aggiungi Redis o un database.
- Il campo durata del frontend è ricevuto, ma il modello Remix 9.5 documentato decide autonomamente la durata del risultato: questo backend non forza una durata precisa.
- Il prezzo indicativo pubblicato da Mureka per Remix 9.5 è circa $0.50 per traccia; controlla il listino del tuo account prima di usarlo.
- Usa solo file che hai il diritto di caricare e trasformare. Non condividere la chiave API nel frontend o in chat.

## Nota sulla risposta API
Le risposte Mureka possono evolvere. Il server cerca in modo tollerante `upload_audio_id`, `task_id` e un URL audio nei payload. Se il provider modifica lo schema, controlla i log Render e aggiorna i nomi dei campi in `server.js`.
