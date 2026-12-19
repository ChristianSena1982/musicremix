import express from "express";
import multer from "multer";
import cors from "cors";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const MUREKA_API_KEY = process.env.MUREKA_API_KEY;
const MUREKA_BASE_URL = process.env.MUREKA_BASE_URL || "https://api.mureka.ai";
const MAX_WAIT_MS = Number(process.env.MAX_WAIT_MS || 12 * 60 * 1000);

app.use(cors({ origin: process.env.ALLOWED_ORIGIN || true }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (![".mp3", ".m4a"].includes(ext)) {
      return cb(new Error("Mureka Remix accetta MP3 o M4A. Converti il file prima di caricarlo."));
    }
    cb(null, true);
  }
});

function apiHeaders(extra = {}) {
  if (!MUREKA_API_KEY) throw new Error("MUREKA_API_KEY non configurata su Render.");
  return { Authorization: `Bearer ${MUREKA_API_KEY}`, ...extra };
}
async function mureka(pathname, options = {}) {
  const response = await fetch(`${MUREKA_BASE_URL}${pathname}`, {
    ...options,
    headers: { ...apiHeaders(), ...(options.headers || {}) }
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  if (!response.ok) {
    const message = data.message || data.error || data.detail || `Mureka API errore ${response.status}`;
    throw new Error(typeof message === "string" ? message : JSON.stringify(message));
  }
  return data;
}
function findValue(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const key of keys) if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object") {
      const found = findValue(value, keys);
      if (found !== undefined) return found;
    }
  }
}
function findAudioUrl(obj) {
  const direct = findValue(obj, ["audio_url", "url", "audioUrl", "download_url"]);
  if (typeof direct === "string" && /^https?:\/\//i.test(direct)) return direct;
  if (Array.isArray(obj)) {
    for (const item of obj) { const u = findAudioUrl(item); if (u) return u; }
  } else if (obj && typeof obj === "object") {
    for (const value of Object.values(obj)) { const u = findAudioUrl(value); if (u) return u; }
  }
  return undefined;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, provider: "Mureka Remix 9.5", configured: Boolean(MUREKA_API_KEY) });
});

const jobs = new Map();

async function runRemixJob(jobId, uploadId, prompt) {
  const job = jobs.get(jobId);
  try {
    job.status = "processing";
    const taskData = await mureka("/v1/song/remix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upload_audio_id: uploadId,
        model: "mureka-9.5",
        prompt,
        lyrics: "",
        n: 1
      })
    });
    const taskId = findValue(taskData, ["task_id", "taskId"]);
    if (!taskId) throw new Error("Mureka non ha restituito task_id.");
    job.providerTaskId = String(taskId);

    const started = Date.now();
    while (Date.now() - started < MAX_WAIT_MS) {
      await sleep(5000);
      const queryData = await mureka(`/v1/song/query/${encodeURIComponent(taskId)}`);
      const audioUrl = findAudioUrl(queryData);
      const status = String(findValue(queryData, ["status", "state", "task_status"]) || "").toLowerCase();
      job.providerStatus = status || "processing";
      if (audioUrl && (!status || ["completed", "complete", "success", "succeeded", "finished", "done"].includes(status))) {
        job.audioUrl = audioUrl;
        job.status = "completed";
        job.completedAt = new Date().toISOString();
        return;
      }
      if (["failed", "error", "cancelled", "canceled"].includes(status)) {
        throw new Error(findValue(queryData, ["error", "message"]) || `Generazione fallita (task ${taskId}).`);
      }
    }
    throw new Error(`Tempo massimo superato. Task Mureka: ${taskId}`);
  } catch (error) {
    job.status = "failed";
    job.error = error.message || "Errore durante la generazione.";
    console.error(`[job ${jobId}]`, error);
  }
}

app.post("/api/remix", upload.single("audio"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "Carica un file MP3 o M4A." });
    const style = String(req.body.style || "Tech House").slice(0, 80);
    const userPrompt = String(req.body.prompt || "").slice(0, 700);
    const bpm = Math.min(180, Math.max(70, Number(req.body.bpm) || 128));
    const energy = Math.min(100, Math.max(0, Number(req.body.energy) || 80));

    // Upload audio to Mureka before responding, then continue generation in background.
    const form = new FormData();
    form.append("purpose", "remix");
    const mime = req.file.mimetype || (path.extname(req.file.originalname).toLowerCase() === ".m4a" ? "audio/mp4" : "audio/mpeg");
    form.append("file", new Blob([req.file.buffer], { type: mime }), req.file.originalname);
    const uploadResponse = await fetch(`${MUREKA_BASE_URL}/v1/files/upload`, {
      method: "POST",
      headers: apiHeaders(),
      body: form
    });
    const uploadRaw = await uploadResponse.text();
    let uploadData;
    try { uploadData = uploadRaw ? JSON.parse(uploadRaw) : {}; } catch { uploadData = { raw: uploadRaw }; }
    if (!uploadResponse.ok) throw new Error(uploadData.message || uploadData.error || `Upload Mureka fallito (${uploadResponse.status})`);
    const uploadId = findValue(uploadData, ["upload_audio_id", "id", "file_id"]);
    if (!uploadId) throw new Error("Mureka non ha restituito upload_audio_id. Controlla la risposta API.");

    const prompt = [
      `Create a polished ${style} remix.`,
      `Target tempo: approximately ${bpm} BPM.`,
      `Energy: ${energy}/100.`,
      "Make it musical, professionally arranged, punchy, balanced and suitable for release.",
      "Reimagine the arrangement and instrumentation while retaining recognizable musical identity where possible.",
      userPrompt
    ].filter(Boolean).join(" ");
    const jobId = crypto.randomUUID();
    jobs.set(jobId, { id: jobId, status: "queued", createdAt: new Date().toISOString(), style });
    runRemixJob(jobId, uploadId, prompt); // intentionally runs after returning the job ID
    return res.status(202).json({ job_id: jobId, status: "queued" });
  } catch (error) {
    console.error("[remix upload]", error);
    const status = error.message?.includes("File too large") ? 413 : 502;
    return res.status(status).json({ error: error.message || "Errore durante l'upload." });
  }
});

app.get("/api/remix/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Job non trovato. Potrebbe essere scaduto dopo un riavvio del server." });
  res.json({
    job_id: job.id,
    status: job.status,
    provider_status: job.providerStatus || null,
    error: job.error || null,
    audio_url: job.status === "completed" ? `/api/remix/${job.id}/audio` : null
  });
});

app.get("/api/remix/:jobId/audio", async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || job.status !== "completed" || !job.audioUrl) {
    return res.status(404).json({ error: "Audio non ancora disponibile." });
  }
  try {
    const audioResponse = await fetch(job.audioUrl);
    if (!audioResponse.ok) throw new Error("Download audio da Mureka non riuscito.");
    res.setHeader("Content-Type", audioResponse.headers.get("content-type") || "audio/mpeg");
    res.setHeader("Content-Disposition", 'attachment; filename="neon-remix.mp3"');
    res.setHeader("Cache-Control", "no-store");
    res.send(Buffer.from(await audioResponse.arrayBuffer()));
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});

app.use((err, _req, res, _next) => {
  console.error("[server]", err);
  res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: err.message || "Richiesta non valida." });
});

app.listen(PORT, () => console.log(`NEON Remix backend attivo sulla porta ${PORT}`));
