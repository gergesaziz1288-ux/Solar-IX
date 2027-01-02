/* ============================================================================
   SOLAR IX — app server
   No dependencies. Node 18 or newer.

     node server.mjs            -> http://localhost:8080
     PORT=3000 node server.mjs  -> http://localhost:3000

   What it does:
     GET  /api/health              heartbeat, run count, subscriber count
     GET  /api/vapid-public-key    the public key the browser subscribes with
     POST /api/subscribe           store one device's push subscription
     POST /api/unsubscribe         drop it
     GET  /api/runs                every run: recorded plus posted
     POST /api/runs                one finished cleaning run -> pushes go out
     POST /api/test-push           send a sample push to every device
     POST /api/test-telegram       post a test message to the Telegram chat
     GET  /api/stream              server-sent events for open pages
     GET  /api/history             runs, alerts and suppressed alerts from the store
     POST /api/live/frame          one camera frame (raw JPEG) -> newest frame wins
     GET  /api/live/frame.jpg      the newest frame, for the camera panel
     POST /api/live/detections     the crack model's findings, in % of the frame
     GET  /api/live/state          what the camera panel needs on load
     GET  /api/live/stream         server-sent events: frame, detections, live
     POST /api/live/start          a run begins (labels the live panel)
     POST /api/live/stop           a run ends

   Push: one normal-priority notification per finished run, plus a separate
   high-priority one when the run found cracks. Keys are read from the
   environment (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) or made once and kept in
   data/vapid.json, so a redeploy does not invalidate every phone.
   ========================================================================= */

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeys, publicKeyFromPrivate, sendPush } from "./webpush.mjs";
import { createStore, migrateJsonl } from "./store.mjs";
import { createAlerts } from "./alerts.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
import { telegramEnabled, notifyTelegramRun, sendTelegram, testText, telegramLang, liveCrackText } from "./telegram.mjs";

const PORT = Number(process.env.PORT || 8080);
const LIVE_FILE = path.join(ROOT, "data", "runs-live.jsonl");
const VAPID_FILE = path.join(ROOT, "data", "vapid.json");
const SUBS_FILE = path.join(ROOT, "data", "push-subscriptions.json");

/* history and alert state. SQLite (node:sqlite) when the Node has it, the
   JSONL files otherwise; runs-live.jsonl from the old version is imported once. */
const DB_FILE = process.env.SOLAR_DB || path.join(ROOT, "data", "solar-ix.db");
const store = createStore({ dbFile: DB_FILE, liveFile: LIVE_FILE, log: console });
migrateJsonl(store, LIVE_FILE);
const alerts = createAlerts();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

/* ------------------------------------------------------------ VAPID keys -- */
function loadVapid() {
  const envPub = process.env.VAPID_PUBLIC_KEY;
  const envPriv = process.env.VAPID_PRIVATE_KEY;
  if (envPriv) {
    return { publicKey: envPub || publicKeyFromPrivate(envPriv), privateKey: envPriv, from: "environment" };
  }
  try {
    const saved = JSON.parse(fs.readFileSync(VAPID_FILE, "utf8"));
    if (saved.privateKey && saved.publicKey) return { ...saved, from: "data/vapid.json" };
  } catch { /* not created yet */ }
  const made = generateKeys();
  try {
    fs.mkdirSync(path.dirname(VAPID_FILE), { recursive: true });
    fs.writeFileSync(VAPID_FILE, JSON.stringify(made, null, 2));
  } catch (err) {
    console.error("could not save data/vapid.json:", err.message);
  }
  return { ...made, from: "newly generated" };
}

const VAPID = loadVapid();
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:solar-ix@example.com";

/* ---------------------------------------------------------- subscriptions -- */
function readSubs() {
  try {
    const list = JSON.parse(fs.readFileSync(SUBS_FILE, "utf8"));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function writeSubs(list) {
  try {
    fs.mkdirSync(path.dirname(SUBS_FILE), { recursive: true });
    fs.writeFileSync(SUBS_FILE, JSON.stringify(list, null, 2));
  } catch (err) {
    console.error("could not write subscriptions:", err.message);
  }
}
let subscriptions = readSubs();

/* --------------------------------------------------------------- pushes --- */
const TEXT = {
  en: {
    runTitle: "SOLAR IX · cleaning finished",
    runBody: (r, n) =>
      `Panel ${r.panel} cleaned. Soiling ${fmt(r.soilingBefore)}% → ${fmt(r.soilingAfter)}%. ` +
      (n ? (n === 1 ? "1 crack found." : `${n} cracks found.`) : "No cracks found."),
    crackTitle: (r) => `Crack found · panel ${r.panel}`,
    crackBody: (r, first) =>
      `${r.cracks.length === 1 ? "1 crack" : r.cracks.length + " cracks"} on this panel` +
      (first ? `, first at column ${colOf(first.x)}, row ${rowOf(first.y)}` : "") +
      ". Open the app for the map.",
    testTitle: "SOLAR IX · notifications are on",
    testBody: "This is a test push. Finished runs will arrive here, and a crack raises a louder one.",
    liveCrackTitle: (p) => `Crack confirmed · panel ${p}`,
    liveCrackBody: (p, c, n) =>
      `${c.severity} crack at column ${colOf(c.x)}, row ${rowOf(c.y)} — seen in ${n} detections in a row, not a single frame.`
  },
  ar: {
    runTitle: "SOLAR IX · انتهى التنظيف",
    runBody: (r, n) =>
      `تم تنظيف اللوح ${r.panel}. الاتساخ ${fmt(r.soilingBefore)}% ← ${fmt(r.soilingAfter)}%. ` +
      (n ? (n === 1 ? "وُجد شرخ واحد." : `وُجد ${n} شروخ.`) : "لم تُوجد شروخ."),
    crackTitle: (r) => `شرخ على اللوح ${r.panel}`,
    crackBody: (r, first) =>
      (r.cracks.length === 1 ? "شرخ واحد" : `${r.cracks.length} شروخ`) + " على هذا اللوح" +
      (first ? `، أوله في العمود ${colOf(first.x)} والصف ${rowOf(first.y)}` : "") +
      ". افتح التطبيق لخريطة الشروخ.",
    testTitle: "SOLAR IX · الإشعارات شغالة",
    testBody: "ده إشعار تجريبي. كل تنضيفة تنتهي هتوصل هنا، والشرخ بيوصل بإشعار أقوى.",
    liveCrackTitle: (p) => `شرخ متأكد · اللوح ${p}`,
    liveCrackBody: (p, c, n) =>
      `شرخ ${c.severity === "high" ? "خطورته عالية" : c.severity === "medium" ? "خطورته متوسطة" : "خطورته منخفضة"} في العمود ${colOf(c.x)} والصف ${rowOf(c.y)} — ظهر في ${n} قراءة ورا بعض، مش صورة واحدة.`
  }
};
const fmt = (v) => (Math.round(Number(v) * 10) / 10).toFixed(1);
const colOf = (x) => "ABCDEF"[Math.min(5, Math.max(0, Math.floor((Number(x) || 0) / 16.67)))];
const rowOf = (y) => String(Math.min(4, Math.max(1, Math.floor((Number(y) || 0) / 25) + 1)));

async function pushToAll(makeMessage, opts = {}) {
  if (!subscriptions.length) return { sent: 0, failed: 0, removed: 0 };
  let sent = 0, failed = 0;
  const dead = [];
  for (const sub of subscriptions) {
    const lang = TEXT[sub.lang] ? sub.lang : "en";
    const message = makeMessage(TEXT[lang], lang);
    const result = await sendPush(sub, message, {
      publicKey: VAPID.publicKey,
      privateKey: VAPID.privateKey,
      subject: VAPID_SUBJECT,
      urgency: opts.urgency || "normal",
      ttl: opts.ttl
    });
    if (result.ok) sent++;
    else {
      failed++;
      console.log(`push failed ${result.status}: ${result.error || ""}`);
      if (result.gone) dead.push(sub.endpoint);
    }
  }
  if (dead.length) {
    subscriptions = subscriptions.filter((s) => !dead.includes(s.endpoint));
    writeSubs(subscriptions);
  }
  return { sent, failed, removed: dead.length };
}

function runMessages(run) {
  const cracks = Array.isArray(run.cracks) ? run.cracks : [];
  const normal = (T, lang) => ({
    title: T.runTitle,
    body: T.runBody(run, cracks.length),
    tag: `solarix-run-${run.panel}-${run.id}`,
    icon: "./icons/icon-192.png",
    badge: "./icons/badge-96.png",
    lang,
    data: { url: "./index.html?app=1#/dashboard", runId: run.id, kind: "run" }
  });
  const crack = (T, lang) => ({
    title: T.crackTitle(run),
    body: T.crackBody(run, cracks[0]),
    tag: `solarix-crack-${run.panel}-${run.id}`,
    icon: "./icons/icon-192.png",
    badge: "./icons/badge-96.png",
    lang,
    requireInteraction: true,
    vibrate: [120, 60, 120, 60, 220],
    data: { url: "./index.html?app=1#/dashboard", runId: run.id, kind: "crack" }
  });
  return { normal, crack, hasCracks: cracks.length > 0 };
}

/* One crack that held across several detections. Not a run: no run record, just
   the alert the phone should get. */
async function notifyLiveCrack(panel, crack, seenIn) {
  const message = (T, lang) => ({
    title: T.liveCrackTitle(panel),
    body: T.liveCrackBody(panel, crack, seenIn),
    tag: `solarix-live-crack-${panel}-${Math.round(crack.x)}-${Math.round(crack.y)}`,
    icon: "./icons/icon-192.png",
    badge: "./icons/badge-96.png",
    lang,
    requireInteraction: true,
    vibrate: [120, 60, 120, 60, 220],
    data: { url: "./index.html?app=1#/dashboard", kind: "live-crack" }
  });
  const push = await pushToAll(message, { urgency: "high" }).catch((err) => ({ sent: 0, error: err.message }));
  const tg = telegramEnabled()
    ? await sendTelegram(liveCrackText(panel, crack, seenIn)).catch((err) => ({ ok: false, error: err.message }))
    : { ok: false, skipped: true };
  console.log(`live crack on ${panel}: push ${push.sent || 0}${tg.ok ? " · telegram" : ""}`);
  return { push, telegram: tg };
}

async function notifyRun(run) {
  const { normal, crack, hasCracks } = runMessages(run);
  const first = await pushToAll(normal, { urgency: "normal" });
  let second = null;
  if (hasCracks) second = await pushToAll(crack, { urgency: "high" });
  console.log(
    `push: run ${first.sent}/${subscriptions.length}` +
      (second ? ` · crack ${second.sent}/${subscriptions.length}` : " · no cracks")
  );
  const tg = await notifyTelegramRun(run).catch((err) => ({ ok: false, error: err.message }));
  return { run: first, crack: second, telegram: tg };
}

/* ---- recorded runs, read from the same data file the page uses ---------- */
function recordedRuns() {
  try {
    const src = fs.readFileSync(path.join(ROOT, "data", "project.js"), "utf8");
    const win = {};
    new Function("window", src)(win);
    return (win.SOLARIX_DATA && win.SOLARIX_DATA.runs) || [];
  } catch (err) {
    console.error("could not read data/project.js:", err.message);
    return [];
  }
}

function postedRuns() {
  try {
    return store.runs({ limit: 500 });
  } catch (err) {
    console.error("could not read the run store:", err.message);
    return [];
  }
}

function allRuns() {
  const byId = new Map();
  for (const run of recordedRuns()) byId.set(run.id, run);
  for (const run of postedRuns()) byId.set(run.id, run);
  return [...byId.values()].sort((a, b) => new Date(b.ts) - new Date(a.ts));
}

/* ---- SSE clients --------------------------------------------------------- */
const clients = new Set();
function broadcast(run) {
  const payload = `data: ${JSON.stringify(run)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

/* ---- live camera ---------------------------------------------------------
   The laptop posts camera frames while a run is going. Only the newest frame
   is kept: a page that falls behind simply skips ahead, it never queues.
   Frames are held in memory, never on disk, until a run ends - then the final
   frame is written once to data/frames/<run-id>.jpg beside the run record.
   ------------------------------------------------------------------------- */
const FRAMES_DIR = path.join(ROOT, "data", "frames");
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const LIVE_FRESH_MS = 60000;
const LIVE_TOKEN = process.env.SOLAR_LIVE_TOKEN || "";

const live = {
  seq: 0,
  buf: null,
  w: 0,
  h: 0,
  at: 0,
  runId: null,
  panel: null,
  active: false,
  frames: 0,
  stamps: [],
  detections: null,
  detAt: 0
};

/* width and height straight out of the JPEG header, so the panel can size
   itself before the picture has finished loading */
function jpegSize(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
                  (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
    if (isSof) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

const liveClients = new Set();
function liveEvent(name, body) {
  const payload = `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`;
  for (const res of liveClients) {
    try { res.write(payload); } catch { liveClients.delete(res); }
  }
}

function liveAllowed(req) {
  if (!LIVE_TOKEN) return true;
  return req.headers["x-solar-token"] === LIVE_TOKEN;
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error(`frame larger than ${Math.round(limit / 1048576)} MB`)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function storeFrame(buf, meta = {}) {
  live.buf = buf;
  live.seq++;
  live.at = Date.now();
  live.frames++;
  const size = jpegSize(buf);
  if (size) { live.w = size.w; live.h = size.h; }
  if (meta.runId) live.runId = String(meta.runId).slice(0, 80);
  if (meta.panel) live.panel = String(meta.panel).slice(0, 40);
  if (meta.active !== false) live.active = true;
  live.stamps.push(live.at);
  while (live.stamps.length && live.at - live.stamps[0] > 3000) live.stamps.shift();
  liveEvent("frame", { seq: live.seq, at: live.at, w: live.w, h: live.h, runId: live.runId, panel: live.panel, active: live.active });
  return live.seq;
}

const liveFps = () => (live.stamps.length > 1
  ? Math.round(((live.stamps.length - 1) * 1000) / (live.stamps[live.stamps.length - 1] - live.stamps[0]))
  : 0);

const SEVERITIES = ["low", "medium", "high"];

function normaliseDetections(input) {
  const out = {};
  const pct = (v) => {
    if (v === null || v === undefined || v === "") return null;   /* Number(null) is 0: refuse it */
    const n = num(v);
    return Number.isFinite(n) ? Math.max(-50, Math.min(150, Math.round(n * 100) / 100)) : null;
  };
  const cracks = Array.isArray(input.cracks) ? input.cracks : [];
  out.cracks = cracks
    .filter((c) => c && pct(c.x) != null && pct(c.y) != null)
    .map((c, i) => ({
      id: c.id || `C-${i + 1}`,
      type: c.type || "microcrack",
      x: pct(c.x),
      y: pct(c.y),
      w: pct(c.w),
      h: pct(c.h),
      lengthMm: c.lengthMm != null && Number.isFinite(num(c.lengthMm)) ? num(c.lengthMm) : null,
      angle: c.angle != null && Number.isFinite(num(c.angle)) ? num(c.angle) : 0,
      severity: SEVERITIES.includes(c.severity) ? c.severity : "medium",
      conf: c.conf != null && Number.isFinite(num(c.conf)) ? Math.round(num(c.conf) * 1000) / 1000 : null
    }));
  const points = Array.isArray(input.points) ? input.points : [];
  out.points = points
    .filter((p) => p && pct(p.x) != null && pct(p.y) != null)
    .map((p, i) => ({
      x: pct(p.x),
      y: pct(p.y),
      severity: SEVERITIES.includes(p.severity) ? p.severity : "medium",
      label: p.label || p.id || `P-${i + 1}`
    }));
  const soilIn = input.soiling ?? input.dust ?? input.soilPct ?? input.dustPct;
  if (Number.isFinite(num(soilIn))) out.soiling = num(soilIn);
  const crackIn = input.crackPct ?? input.cracksPct ?? input.crackShare;
  if (Number.isFinite(num(crackIn))) out.crackPct = num(crackIn);
  if (input.note) out.note = String(input.note).slice(0, 200);
  if (input.panel) out.panel = String(input.panel).slice(0, 40);
  if (input.runId) out.runId = String(input.runId).slice(0, 80);
  if (input.frameSeq != null && Number.isFinite(num(input.frameSeq))) out.frameSeq = num(input.frameSeq);
  out.at = new Date().toISOString();
  return out;
}

function saveRunFrame(runId, buf) {
  try {
    fs.mkdirSync(FRAMES_DIR, { recursive: true });
    const safe = String(runId).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "run";
    fs.writeFileSync(path.join(FRAMES_DIR, `${safe}.jpg`), buf);
    return `data/frames/${safe}.jpg`;
  } catch (err) {
    console.error("could not save the run frame:", err.message);
    return null;
  }
}

/* a frame may arrive inside the run record as base64, which keeps a run to one
   POST; the JPEG is written once, under the run id */
function frameFromBody(body) {
  const raw = body.frameB64 || body.frameJpg || body.frame || null;
  if (!raw || typeof raw !== "string") return null;
  const b64 = raw.replace(/^data:image\/[a-z+]+;base64,/i, "");
  try {
    const buf = Buffer.from(b64, "base64");
    return buf.length > 64 && buf[0] === 0xff && buf[1] === 0xd8 ? buf : null;
  } catch {
    return null;
  }
}

/* ---- helpers ------------------------------------------------------------- */
function json(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
  });
  res.end(text);
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("payload too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v));

function normaliseRun(input) {
  const run = { ...input };
  if (!run.id) run.id = "run-" + new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  if (!run.ts) run.ts = new Date().toISOString();
  if (!run.panel) run.panel = "unlabelled";

  run.soilingBefore = num(run.soilingBefore);
  run.soilingAfter = num(run.soilingAfter);
  if (!Number.isFinite(run.soilingBefore) || !Number.isFinite(run.soilingAfter)) {
    throw new Error("soilingBefore and soilingAfter are required numbers");
  }
  if (run.health != null) run.health = num(run.health);
  if (run.rulYears != null) run.rulYears = num(run.rulYears);
  if (run.durationS != null) run.durationS = num(run.durationS);
  if (run.area != null) run.area = num(run.area);

  if (!Array.isArray(run.cracks)) run.cracks = [];
  run.cracks = run.cracks
    .filter((c) => c && Number.isFinite(num(c.x)) && Number.isFinite(num(c.y)))
    .map((c, i) => ({
      id: c.id || `C-${i + 1}`,
      type: c.type || "microcrack",
      x: num(c.x),
      y: num(c.y),
      lengthMm: Number.isFinite(num(c.lengthMm)) ? num(c.lengthMm) : null,
      angle: Number.isFinite(num(c.angle)) ? num(c.angle) : 0,
      severity: ["low", "medium", "high"].includes(c.severity) ? c.severity : "medium",
      /* a box model sends width and height in percent, and a confidence; keep
         them when they are there rather than throwing them away */
      w: c.w != null && Number.isFinite(num(c.w)) ? num(c.w) : null,
      h: c.h != null && Number.isFinite(num(c.h)) ? num(c.h) : null,
      conf: c.conf != null && Number.isFinite(num(c.conf)) ? num(c.conf) : null
    }));

  run.inspectionProvenance = run.inspectionProvenance || "measured";
  run.soilingProvenance = run.soilingProvenance || "measured";
  return run;
}

/* ---- static files -------------------------------------------------------- */
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";

  /* Only the public app files are served from this folder. The server's own
     sources, its data folder (push keys, the run database) and package files
     are never downloadable from the public URL. data/project.js stays public
     because index.html loads it as a script. */
  const low = rel.toLowerCase();
  const blocked =
    (low.startsWith("/data/") && low !== "/data/project.js") ||
    low.startsWith("/api/") ||
    low.startsWith("/.git") ||
    /\.(mjs|db|sqlite|sqlite3|env|key|pem|log)$/.test(low) ||
    /^\/(package\.json|package-lock\.json|readme\.md|dockerfile|procfile)$/.test(low);
  if (blocked) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
    return;
  }

  const file = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end("forbidden"); return; }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": ext === ".html" || ext === ".js" || ext === ".css" ? "no-cache" : "public, max-age=86400",
      "Service-Worker-Allowed": "/"
    });
    fs.createReadStream(file).pipe(res);
  });
}

/* ---- server -------------------------------------------------------------- */
/* ---- password gate ------------------------------------------------------
   The whole site sits behind one password so the link is not public. Set it
   with the SITE_PASS environment variable on the host, or change the default
   below. The camera sender posts frames to /api/live/* which stays open, so
   the robot keeps sending without the password. */
const SITE_PASS = process.env.SITE_PASS || "solarix2027";
const PASS_COOKIE = "solarix_pass";
const OPEN_PATHS = new Set([
  "/login",
  "/api/health",
  "/api/live/frame",
  "/api/live/detections",
  "/api/live/start",
  "/api/live/stop"
]);

function passToken() {
  return crypto.createHash("sha256").update(SITE_PASS + "|solarix-ix").digest("hex").slice(0, 40);
}
function cookieValue(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
function isAuthed(req) {
  return cookieValue(req, PASS_COOKIE) === passToken();
}
function loginPage(failed) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SOLAR IX — sign in</title>
<style>
:root{--bg:#0a0b0d;--panel:#12141a;--line:rgba(255,255,255,.1);--ink:#f2f3f5;--dim:#9aa1ad;--hot:#ff6a3d}
*{box-sizing:border-box}html,body{height:100%;margin:0;background:var(--bg);color:var(--ink);
font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif}
.wrap{min-height:100%;display:grid;place-items:center;padding:24px}
.card{width:100%;max-width:380px;background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:30px 26px}
.brand{font-size:12px;letter-spacing:.22em;color:var(--dim);text-transform:uppercase}
h1{font-size:22px;margin:14px 0 6px;font-weight:600}
p{color:var(--dim);font-size:13.5px;line-height:1.6;margin:0 0 20px}
input{width:100%;padding:13px 14px;border-radius:10px;border:1px solid var(--line);
background:#0c0e12;color:var(--ink);font-size:15px;outline:none}
input:focus{border-color:rgba(255,106,61,.6)}
button{width:100%;margin-top:12px;padding:13px;border-radius:10px;border:0;background:var(--hot);
color:#12141a;font-size:15px;font-weight:650;cursor:pointer}
.err{margin-top:12px;color:#ff7b85;font-size:13px}
</style></head><body><div class="wrap"><form class="card" method="post" action="/login">
<div class="brand">SOLAR IX</div><h1>Sign in</h1>
<p>This site is private. Enter the password to open it.</p>
<input type="password" name="password" placeholder="Password" autofocus autocomplete="current-password">
<button type="submit">Open</button>
${failed ? '<div class="err">Wrong password, try again.</div>' : ""}
</form></div></body></html>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const { pathname } = url;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
    }).end();
    return;
  }

  /* ---- password gate ---------------------------------------------------- */
  if (pathname === "/login") {
    if (req.method === "POST") {
      const body = await readBody(req);
      const sent = new URLSearchParams(body || "").get("password") || "";
      if (sent === SITE_PASS) {
        res.writeHead(303, {
          "Set-Cookie": PASS_COOKIE + "=" + passToken() + "; Path=/; HttpOnly; SameSite=Lax",
          Location: "/"
        }).end();
        return;
      }
      res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" }).end(loginPage(true));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(loginPage(false));
    return;
  }
  if (!OPEN_PATHS.has(pathname) && !isAuthed(req)) {
    if (pathname.startsWith("/api/")) {
      json(res, 401, { ok: false, error: "password required" });
    } else {
      res.writeHead(303, { Location: "/login" }).end();
    }
    return;
  }

  if (pathname === "/api/health") {
    json(res, 200, {
      ok: true,
      mode: "live",
      project: "SOLAR IX",
      runs: allRuns().length,
      subscribers: subscriptions.length,
      push: true,
      telegram: telegramEnabled(),
      telegramLang: telegramEnabled() ? telegramLang() : null,
      live: { seq: live.seq, frames: live.frames, active: live.active, at: live.at || null },
      history: store.stats(),
      alerts: alerts.config
    });
    return;
  }

  if (pathname === "/api/vapid-public-key") {
    json(res, 200, { key: VAPID.publicKey });
    return;
  }

  if (pathname === "/api/subscribe" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const endpoint = body && body.endpoint;
      const keys = body && body.keys;
      if (!endpoint || !keys || !keys.p256dh || !keys.auth) {
        json(res, 400, { ok: false, error: "endpoint and keys.p256dh / keys.auth are required" });
        return;
      }
      const lang = body.lang === "ar" ? "ar" : "en";
      subscriptions = subscriptions.filter((s) => s.endpoint !== endpoint);
      subscriptions.push({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, lang, added: new Date().toISOString() });
      writeSubs(subscriptions);
      console.log(`subscribed device (${lang}), total ${subscriptions.length}`);
      json(res, 201, { ok: true, subscribers: subscriptions.length });
    } catch (err) {
      json(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/unsubscribe" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const before = subscriptions.length;
      subscriptions = subscriptions.filter((s) => s.endpoint !== (body && body.endpoint));
      writeSubs(subscriptions);
      json(res, 200, { ok: true, removed: before - subscriptions.length });
    } catch (err) {
      json(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/test-telegram" && req.method === "POST") {
    if (!telegramEnabled()) {
      json(res, 503, { ok: false, error: "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are not set" });
      return;
    }
    const result = await sendTelegram(testText());
    json(res, result.ok ? 200 : 502, { ok: result.ok, ...result });
    return;
  }

  if (pathname === "/api/test-push" && req.method === "POST") {
    const result = await pushToAll((T, lang) => ({
      title: T.testTitle,
      body: T.testBody,
      tag: "solarix-test",
      icon: "./icons/icon-192.png",
      badge: "./icons/badge-96.png",
      lang,
      data: { url: "./index.html?app=1#/dashboard", kind: "test" }
    }));
    json(res, 200, { ok: true, subscribers: subscriptions.length, ...result });
    return;
  }

  if (pathname === "/api/runs" && req.method === "GET") {
    json(res, 200, { runs: allRuns() });
    return;
  }

  if (pathname === "/api/history") {
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || 200));
    const panel = url.searchParams.get("panel") || null;
    try {
      json(res, 200, {
        ok: true,
        runs: allRuns().slice(0, limit),
        stored: store.runs({ limit, panel }),
        alerts: store.alerts({ limit: 50 }),
        suppressed: store.suppressed({ limit: 50 }),
        stats: store.stats(),
        alertConfig: alerts.config
      });
    } catch (err) {
      json(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/runs" && req.method === "POST") {
    try {
      const body = await readBody(req, 8 * 1024 * 1024);
      const parsed = JSON.parse(body);
      const run = normaliseRun(parsed);

      /* the final frame travels with the run when the sender includes it; if it
         does not, the newest live frame is used, and the page draws the boxes
         from the stored detections */
      const posted = frameFromBody(parsed);
      const borrowed = !posted && live.buf && Date.now() - live.at < LIVE_FRESH_MS ? live.buf : null;
      const frameBuf = posted || borrowed;
      if (frameBuf) {
        const rel = saveRunFrame(run.id, frameBuf);
        if (rel) {
          run.frame = rel;
          const size = jpegSize(frameBuf);
          if (size) { run.frameW = size.w; run.frameH = size.h; }
          run.frameAnnotated = posted ? parsed.frameAnnotated === true : false;
        }
      }
      if (!run.detections && live.detections && Date.now() - live.detAt < 2 * LIVE_FRESH_MS) {
        run.detections = live.detections;
      }

      const previous = store.lastRunForPanel(run.panel);
      const decision = alerts.evaluateRun(run, previous);
      store.addRun(run);
      console.log(`run received  panel ${run.panel}  soiling ${run.soilingBefore} -> ${run.soilingAfter}  cracks ${run.cracks.length}` +
        (run.frame ? `  frame ${run.frame}` : "  no frame"));

      live.active = false;
      liveEvent("live", { active: false, runId: run.id, panel: run.panel, reason: "run-finished" });
      broadcast(run);
      json(res, 201, {
        ok: true,
        run,
        alert: { fired: decision.fire, reason: decision.reason }
      });

      if (decision.fire) {
        store.logAlert({
          panel: run.panel,
          kind: "run",
          reason: decision.reason,
          detail: JSON.stringify(decision.detail)
        });
        notifyRun(run).catch((err) => console.error("push error:", err.message));
      } else {
        /* kept, not lost: the run is in the history, the alert is in the log */
        store.logSuppressed({
          panel: run.panel,
          kind: "run",
          reason: decision.reason,
          detail: JSON.stringify(decision.detail)
        });
        console.log(`alert suppressed for ${run.panel}: ${decision.reason} (logged)`);
      }
    } catch (err) {
      json(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*"
    });
    res.write(": connected\n\n");
    clients.add(res);
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 25000);
    res.on("close", () => { clearInterval(ping); clients.delete(res); });
    return;
  }

  /* ---- live camera --------------------------------------------------- */
  if (pathname === "/api/live/frame" && req.method === "POST") {
    if (!liveAllowed(req)) { json(res, 401, { ok: false, error: "x-solar-token does not match SOLAR_LIVE_TOKEN" }); return; }
    try {
      const buf = await readRaw(req, MAX_FRAME_BYTES);
      if (buf.length < 4) { json(res, 400, { ok: false, error: "empty body: post the JPEG bytes as the request body" }); return; }
      if (buf[0] !== 0xff || buf[1] !== 0xd8) { json(res, 415, { ok: false, error: "body is not a JPEG (it must start with FF D8)" }); return; }
      const seq = storeFrame(buf, {
        runId: req.headers["x-run-id"] || url.searchParams.get("run"),
        panel: req.headers["x-panel"] || url.searchParams.get("panel"),
        active: req.headers["x-live-state"] !== "end"
      });
      json(res, 201, { ok: true, seq, w: live.w, h: live.h });
    } catch (err) {
      json(res, 413, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/live/detections" && req.method === "POST") {
    if (!liveAllowed(req)) { json(res, 401, { ok: false, error: "x-solar-token does not match SOLAR_LIVE_TOKEN" }); return; }
    try {
      const det = normaliseDetections(JSON.parse(await readBody(req)));
      live.detections = det;
      live.detAt = Date.now();
      if (det.runId) live.runId = det.runId;
      if (det.panel) live.panel = det.panel;

      /* a finding has to survive several detections before it is an alert */
      const panel = det.panel || live.panel || "unlabelled";
      const verdict = alerts.evaluateDetections({ panel, cracks: det.cracks });
      for (const item of verdict.suppressed) {
        store.logSuppressed({
          panel,
          kind: "crack",
          reason: item.reason,
          detail: JSON.stringify({ key: item.key, crack: item.crack, note: item.detail })
        });
      }
      for (const item of verdict.confirmed) {
        store.logAlert({
          panel,
          kind: "crack",
          reason: `seen in ${item.seenIn} consecutive detections`,
          detail: JSON.stringify({ key: item.key, crack: item.crack })
        });
        notifyLiveCrack(panel, item.crack, item.seenIn).catch((err) => console.error("crack alert error:", err.message));
      }

      liveEvent("detections", det);
      json(res, 201, {
        ok: true,
        cracks: det.cracks.length,
        points: det.points.length,
        alerts: verdict.confirmed.length,
        suppressed: verdict.suppressed.length
      });
    } catch (err) {
      json(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/live/frame.jpg") {
    if (!live.buf || Date.now() - live.at > LIVE_FRESH_MS) {
      res.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": live.buf.length,
      "Cache-Control": "no-store, no-transform",
      "X-Frame-Seq": String(live.seq),
      "X-Frame-At": new Date(live.at).toISOString(),
      "Access-Control-Allow-Origin": "*"
    });
    res.end(live.buf);
    return;
  }

  if (pathname === "/api/live/state") {
    json(res, 200, {
      ok: true,
      seq: live.seq,
      at: live.at || null,
      ageMs: live.at ? Date.now() - live.at : null,
      w: live.w,
      h: live.h,
      runId: live.runId,
      panel: live.panel,
      active: live.active,
      frames: live.frames,
      fps: liveFps(),
      detections: live.detections,
      detAgeMs: live.detAt ? Date.now() - live.detAt : null,
      token: LIVE_TOKEN ? true : false
    });
    return;
  }

  if (pathname === "/api/live/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*"
    });
    res.write(": live camera stream\n\n");
    if (live.seq) {
      res.write(`event: frame\ndata: ${JSON.stringify({ seq: live.seq, at: live.at, w: live.w, h: live.h, runId: live.runId, panel: live.panel, active: live.active })}\n\n`);
    }
    if (live.detections) res.write(`event: detections\ndata: ${JSON.stringify(live.detections)}\n\n`);
    liveClients.add(res);
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 20000);
    res.on("close", () => { clearInterval(ping); liveClients.delete(res); });
    return;
  }

  if (pathname === "/api/live/start" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      live.active = true;
      live.runId = body.runId ? String(body.runId).slice(0, 80) : live.runId;
      live.panel = body.panel ? String(body.panel).slice(0, 40) : live.panel;
      live.detections = null;
      live.detAt = 0;
      liveEvent("live", { active: true, runId: live.runId, panel: live.panel, reason: "run-started" });
      json(res, 200, { ok: true, active: true, runId: live.runId, panel: live.panel });
    } catch (err) {
      json(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  if (pathname === "/api/live/stop" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const saved = body.saveFrame && live.buf ? saveRunFrame(body.runId || live.runId || "last", live.buf) : null;
      live.active = false;
      liveEvent("live", { active: false, runId: live.runId, panel: live.panel, reason: "run-stopped" });
      json(res, 200, { ok: true, active: false, frame: saved });
    } catch (err) {
      json(res, 400, { ok: false, error: err.message });
    }
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, () => {
  console.log(`SOLAR IX app running at http://localhost:${PORT}`);
  console.log(`runs in memory: ${allRuns().length}`);
  console.log(`push devices: ${subscriptions.length}`);
  console.log(`VAPID keys from ${VAPID.from}`);
  console.log(`VAPID public key: ${VAPID.publicKey}`);
  console.log(`telegram alerts: ${telegramEnabled() ? "on (" + telegramLang() + ")" : "off — set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID"}`);
  console.log(`live camera: waiting for frames on POST /api/live/frame${LIVE_TOKEN ? " (token required)" : ""}`);
  console.log(`history: ${store.stats().runs} run(s) in ${store.kind}`);
  console.log(`alerts: crack after ${alerts.config.crackConfirm} detections, soiling ${alerts.config.soilingMin} pts, health ${alerts.config.healthMin} pts, ${alerts.config.cooldownMin} min cooldown per panel`);
});
