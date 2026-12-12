// BolKe Likho server: serves the built app and one optional API route.
// Zero dependencies (Node 20+). Starts without any keys.
//
//   GET  /api/health  -> { ok: true }
//   GET  /api/config  -> { sarvam: boolean, model }  (is SARVAM_API_KEY set?)
//   POST /api/stt     -> forwards one audio clip to Sarvam speech-to-text
//                        (503 "key not set" when SARVAM_API_KEY is missing).
//                        Always model saaras:v4. Mode is verbatim unless the
//                        X-Sarvam-Mode header (verbatim|codemix|transcribe) asks
//                        otherwise; the exam and the accuracy bench both send "verbatim".
//                        Only from this page (same origin) or, for scripts, from
//                        this machine; at most STT_PER_MINUTE requests a minute per IP.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT) || 3000;
const SARVAM_API_KEY = (process.env.SARVAM_API_KEY || "").trim();
// Fixed, whatever .env says: the exam script must be word for word (verbatim, no
// normalisation), and saaras:v4 is the model the accuracy pilot measured.
const SARVAM_MODEL = "saaras:v4";
const SARVAM_MODE = "verbatim";
const SARVAM_MODES = new Set(["verbatim", "codemix", "transcribe"]);
const SARVAM_URL = "https://api.sarvam.ai/speech-to-text";
const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // one hold is a few hundred KB; this is generous
const MIN_AUDIO_BYTES = 1000; // smaller than any real clip: a click, not speech
const MAX_KEYTERMS = 50;
/** /api/stt requests allowed per client IP in any 60 s, so a stray page or script cannot run up the Sarvam bill. */
const STT_PER_MINUTE = 30;

const DIST = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "dist");
const ASSETS = join(DIST, "assets") + sep;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

async function readBody(req, limit) {
  // Refuse an oversized upload before reading it, when the client says its size.
  if (Number(req.headers["content-length"]) > limit) throw new HttpError(413, "audio too large");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "audio too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function audioExtension(mimeType) {
  for (const ext of ["ogg", "mp4", "wav"]) if (mimeType.includes(ext)) return ext;
  return "webm";
}

/** Glossary terms from the X-Keyterms header (URI-encoded JSON array), or null. */
function parseKeyterms(header) {
  if (!header) return null;
  try {
    const list = JSON.parse(decodeURIComponent(String(header)));
    return Array.isArray(list) && list.length ? list.slice(0, MAX_KEYTERMS).map(String) : null;
  } catch {
    return null; // a bad header only loses the hint, not the transcription
  }
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Only this app may use /api/stt: a browser request must come from a page served here
 * (same origin); a request with no browser headers (curl, a script) only from this machine.
 */
function sttAllowed(req) {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }
  return Boolean(site) || LOOPBACK.has(req.socket.remoteAddress);
}

const sttTimes = new Map(); // client IP -> times of its recent /api/stt requests
/** Seconds to wait before the next request is allowed, or 0 if it may go now (and is counted). */
function sttWait(ip, now = Date.now()) {
  const recent = (sttTimes.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= STT_PER_MINUTE) {
    sttTimes.set(ip, recent);
    return Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000));
  }
  recent.push(now);
  sttTimes.set(ip, recent);
  if (sttTimes.size > 1000) for (const [k, v] of sttTimes) if (!v.some((t) => now - t < 60_000)) sttTimes.delete(k);
  return 0;
}

async function handleStt(req, res) {
  if (!sttAllowed(req)) return sendJson(res, 403, { error: "forbidden", detail: "Only the BolKe Likho page on this server may use /api/stt." });
  const wait = sttWait(req.socket.remoteAddress ?? "");
  if (wait) {
    res.setHeader("Retry-After", String(wait));
    return sendJson(res, 429, { error: "rate limited", detail: `At most ${STT_PER_MINUTE} requests a minute.` });
  }
  if (!SARVAM_API_KEY) return sendJson(res, 503, { error: "key not set", detail: "Set SARVAM_API_KEY in .env to use Sarvam." });
  let audio;
  try {
    audio = await readBody(req, MAX_AUDIO_BYTES);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  if (audio.length < MIN_AUDIO_BYTES) return sendJson(res, 400, { error: "audio too short" });

  const type = String(req.headers["content-type"] || "audio/webm").split(";")[0];
  const form = new FormData();
  form.append("file", new Blob([audio], { type }), `clip.${audioExtension(type)}`);
  form.append("model", SARVAM_MODEL);
  const asked = String(req.headers["x-sarvam-mode"] || "");
  const mode = SARVAM_MODES.has(asked) ? asked : SARVAM_MODE;
  form.append("mode", mode);
  form.append("language_code", "hi-IN");
  // Key-term biasing is a saaras:v4 feature; other models reject the field.
  const keyterms = SARVAM_MODEL === "saaras:v4" ? parseKeyterms(req.headers["x-keyterms"]) : null;
  if (keyterms) form.append("keyterms", JSON.stringify(keyterms));

  try {
    const r = await fetch(SARVAM_URL, {
      method: "POST",
      headers: { "api-subscription-key": SARVAM_API_KEY },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return sendJson(res, 502, { error: "sarvam error", status: r.status, detail: data });
    return sendJson(res, 200, { transcript: data.transcript ?? "", language_code: data.language_code ?? null, model: SARVAM_MODEL, mode });
  } catch (e) {
    return sendJson(res, 502, { error: "sarvam unreachable", detail: String(e?.message || e) });
  }
}

/** The file under DIST for a URL path, or null if the path tries to leave DIST. */
function resolveStatic(pathname) {
  const file = join(DIST, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
  // Compare with a trailing separator: a bare prefix check let "/../dist-old/x" through.
  return file === DIST || file.startsWith(DIST + sep) ? file : null;
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function serveStatic(req, res, pathname) {
  const file = resolveStatic(pathname);
  if (!file) return sendText(res, 403, "Forbidden");
  let target = file;
  if (!(await isFile(file))) {
    // A missing file with an extension is a real 404 (e.g. an old hashed asset);
    // answering it with index.html would hand the browser HTML as a script.
    if (extname(file)) return sendText(res, 404, "Not found");
    target = join(DIST, "index.html"); // single-page app: every route is the app
  }
  let body;
  try {
    body = await readFile(target);
  } catch {
    return sendText(res, 500, "App not built. Run: npm run build");
  }
  res.writeHead(200, {
    "Content-Type": MIME[extname(target)] || "application/octet-stream",
    // Vite puts a content hash in every asset name, so assets never change.
    "Cache-Control": target.startsWith(ASSETS) ? "public, max-age=31536000, immutable" : "no-cache",
    "Permissions-Policy": "microphone=(self)", // the page needs the microphone; nothing else
    "X-Content-Type-Options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

async function route(req, res) {
  const url = new URL(req.url, "http://localhost");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return sendText(res, 400, "Bad request");
  }
  if (pathname === "/api/health") return sendJson(res, 200, { ok: true });
  if (pathname === "/api/config") return sendJson(res, 200, { sarvam: Boolean(SARVAM_API_KEY), model: SARVAM_MODEL });
  if (pathname === "/api/stt") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
    return handleStt(req, res);
  }
  if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "not found" });
  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "method not allowed" });
  return serveStatic(req, res, pathname);
}

const server = createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: "server error", detail: String(e?.message || e) });
    else res.destroy();
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BolKe Likho running on http://localhost:${PORT}`);
  console.log(`Sarvam speech engine: ${SARVAM_API_KEY ? `enabled (${SARVAM_MODEL}, ${SARVAM_MODE})` : "key not set (Chrome built-in engine will be used)"}`);
  for (const name of ["SARVAM_MODEL", "SARVAM_MODE"]) {
    if (process.env[name]) console.log(`${name} is ignored: Sarvam always runs as ${SARVAM_MODEL} ${SARVAM_MODE}.`);
  }
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
