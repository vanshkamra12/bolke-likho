// BolKe Likho server: serves the built app and one optional API route.
// Zero dependencies (Node 20+). Starts without any keys.
//
//   GET  /api/health  -> { ok: true }
//   GET  /api/config  -> { sarvam: boolean }  (is SARVAM_API_KEY set?)
//   POST /api/stt     -> forwards one audio clip to Sarvam speech-to-text
//                        (503 "key not set" when SARVAM_API_KEY is missing)

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT) || 3000;
const SARVAM_API_KEY = (process.env.SARVAM_API_KEY || "").trim();
const SARVAM_MODEL = process.env.SARVAM_MODEL || "saaras:v4";
const SARVAM_MODE = process.env.SARVAM_MODE || "codemix";
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

const here = fileURLToPath(new URL(".", import.meta.url));
const DIST = resolve(here, "..", "dist");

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

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleStt(req, res) {
  if (!SARVAM_API_KEY) return sendJson(res, 503, { error: "key not set", detail: "Set SARVAM_API_KEY in .env to use Sarvam." });
  let audio;
  try {
    audio = await readBody(req, MAX_AUDIO_BYTES);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  if (audio.length < 1000) return sendJson(res, 400, { error: "audio too short" });

  const type = String(req.headers["content-type"] || "audio/webm").split(";")[0];
  const ext = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "mp4" : type.includes("wav") ? "wav" : "webm";
  const form = new FormData();
  form.append("file", new Blob([audio], { type }), `clip.${ext}`);
  form.append("model", SARVAM_MODEL);
  form.append("mode", SARVAM_MODE);
  form.append("language_code", "hi-IN");
  const keyterms = req.headers["x-keyterms"];
  if (keyterms && SARVAM_MODEL === "saaras:v4") {
    try {
      const list = JSON.parse(decodeURIComponent(String(keyterms)));
      if (Array.isArray(list) && list.length) form.append("keyterms", JSON.stringify(list.slice(0, 50)));
    } catch {
      /* ignore bad header */
    }
  }

  try {
    const r = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers: { "api-subscription-key": SARVAM_API_KEY },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return sendJson(res, 502, { error: "sarvam error", status: r.status, detail: data });
    return sendJson(res, 200, { transcript: data.transcript ?? "", language_code: data.language_code ?? null });
  } catch (e) {
    return sendJson(res, 502, { error: "sarvam unreachable", detail: String(e?.message || e) });
  }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, "http://localhost");
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(DIST, path));
  if (!file.startsWith(DIST)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  let target = file;
  try {
    if (!(await stat(target)).isFile()) throw new Error("not a file");
  } catch {
    target = join(DIST, "index.html"); // single-page app fallback
  }
  try {
    const body = await readFile(target);
    const isAsset = target.includes(`${join(DIST, "assets")}`);
    res.writeHead(200, {
      "Content-Type": MIME[extname(target)] || "application/octet-stream",
      "Cache-Control": isAsset ? "public, max-age=31536000, immutable" : "no-cache",
      // The page needs the microphone; nothing else.
      "Permissions-Policy": "microphone=(self)",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("App not built. Run: npm run build");
  }
}

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === "/api/health") return sendJson(res, 200, { ok: true });
    if (pathname === "/api/config") return sendJson(res, 200, { sarvam: Boolean(SARVAM_API_KEY) });
    if (pathname === "/api/stt") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
      return await handleStt(req, res);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "method not allowed" });
    return await serveStatic(req, res);
  } catch (e) {
    sendJson(res, 500, { error: "server error", detail: String(e?.message || e) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BolKe Likho running on http://localhost:${PORT}`);
  console.log(`Sarvam speech engine: ${SARVAM_API_KEY ? "enabled" : "key not set (Chrome built-in engine will be used)"}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
