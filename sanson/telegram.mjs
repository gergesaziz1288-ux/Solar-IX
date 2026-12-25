/* ---------------------------------------------------------------------------
   Telegram alert channel
   ---------------------------------------------------------------------------
   The same run alerts the app pushes to phones, posted into a Telegram chat by
   a bot. Nothing to install on the phone, no permission prompt, and it works
   with the app closed.

   Turn it on with two environment values:
     TELEGRAM_BOT_TOKEN   from @BotFather
     TELEGRAM_CHAT_ID     the chat or group the bot should post into
   Optional:
     TELEGRAM_LANG        "ar" (default) or "en"
     TELEGRAM_API_BASE    override for tests

   The bot has to be a member of the chat, or the user has to have pressed
   Start once. Nothing else is needed: no OAuth, no account, no webhook.
--------------------------------------------------------------------------- */

const fmt = (v) => (Math.round(Number(v) * 10) / 10).toFixed(1);
const colOf = (x) => "ABCDEF"[Math.min(5, Math.max(0, Math.floor((Number(x) || 0) / 16.67)))];
const rowOf = (y) => String(Math.min(4, Math.max(1, Math.floor((Number(y) || 0) / 25) + 1)));
const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

const WORDS = {
  en: {
    runHead: "Cleaning finished",
    crackHead: "Crack found",
    panel: "Panel",
    soiling: "Soiling",
    cracks: "Cracks",
    none: "none",
    health: "Panel health",
    rul: "Life left",
    years: "years",
    first: (c) => `first at column ${colOf(c.x)}, row ${rowOf(c.y)}`,
    length: "length",
    type: "type",
    severity: "severity",
    open: "Open the app for the map.",
    types: { microcrack: "microcrack", branch: "branch" },
    sev: { low: "low", medium: "medium", high: "high" },
    test: "Test message. Finished runs will arrive here, and a crack raises a second, louder one."
  },
  ar: {
    runHead: "انتهى التنظيف",
    crackHead: "شرخ على اللوح",
    panel: "اللوح",
    soiling: "الاتساخ",
    cracks: "الشروخ",
    none: "لا يوجد",
    health: "صحة اللوح",
    rul: "العمر المتبقي",
    years: "سنة",
    first: (c) => `أوله في العمود ${colOf(c.x)} والصف ${rowOf(c.y)}`,
    length: "الطول",
    type: "النوع",
    severity: "الخطورة",
    open: "افتح التطبيق لخريطة الشروخ.",
    types: { microcrack: "شعري", branch: "فرعي" },
    sev: { low: "منخفضة", medium: "متوسطة", high: "عالية" },
    test: "رسالة تجريبية. كل تنضيفة تنتهي هتوصل هنا، والشرخ بيوصل برسالة تانية أقوى."
  }
};

export function telegramLang() {
  const raw = (process.env.TELEGRAM_LANG || "ar").toLowerCase();
  return raw.startsWith("en") ? "en" : "ar";
}

export function telegramEnabled() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

function when(iso, lang) {
  try {
    const d = new Date(iso);
    const opts = { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false };
    return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", opts)
      .format(d).replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "");
  } catch {
    return "";
  }
}

/* One run -> the messages to post: always a summary, plus a crack alert when
   the crack model found something. Same rule as the pushes. */
export function runAlertTexts(run, lang = telegramLang()) {
  const W = WORDS[lang] || WORDS.en;
  const cracks = Array.isArray(run.cracks) ? run.cracks : [];
  const out = [];

  const lines = [
    `<b>SOLAR IX · ${W.runHead}</b>`,
    `${W.panel} <b>${esc(run.panel)}</b>`,
    `${W.soiling}: <b>${fmt(run.soilingBefore)}%</b> ← ${fmt(run.soilingAfter)}%`,
    `${W.cracks}: ${cracks.length ? cracks.length : W.none}`
  ];
  if (run.health != null) lines.push(`${W.health}: ${esc(run.health)}/100`);
  if (run.rulYears != null) lines.push(`${W.rul}: ${fmt(run.rulYears)} ${W.years}`);
  const t = when(run.ts, lang);
  if (t) lines.push(t);
  out.push(lines.join("\n"));

  if (cracks.length) {
    const c = cracks[0];
    const cl = [
      `<b>⚠️ ${W.crackHead} ${esc(run.panel)}</b>`,
      cracks.length === 1 ? `${W.cracks}: 1` : `${W.cracks}: ${cracks.length}`,
      W.first(c),
      `${W.type}: ${W.types[c.type] || esc(c.type)} · ${W.length}: ${esc(c.lengthMm)} mm · ${W.severity}: ${W.sev[c.severity] || esc(c.severity)}`,
      W.open
    ];
    out.push(cl.join("\n"));
  }
  return out;
}

/* A crack confirmed live, before any run ends: it held across several
   detections, so it is not glare. */
export function liveCrackText(panel, crack, seenIn, lang = telegramLang()) {
  const W = WORDS[lang] || WORDS.en;
  const sev = (W.sev && W.sev[crack.severity]) || crack.severity;
  return [
    `<b>⚠️ ${W.crackHead} ${esc(panel)}</b>`,
    `${W.type}: ${(W.types && W.types[crack.type]) || esc(crack.type)} · ${W.severity}: ${sev}`,
    `${W.first(crack)}`,
    lang === "ar"
      ? `ظهر في ${seenIn} قراءة ورا بعض، مش صورة واحدة.`
      : `Seen in ${seenIn} detections in a row, not a single frame.`
  ].join("\n");
}

export function testText(lang = telegramLang()) {
  const W = WORDS[lang] || WORDS.en;
  return `<b>SOLAR IX</b>\n${W.test}`;
}

export async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return { ok: false, skipped: true, error: "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set" };
  const base = (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.ok === false) {
      return { ok: false, status: res.status, error: (body && body.description) || `HTTP ${res.status}` };
    }
    return { ok: true, message_id: body.result && body.result.message_id };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/* Post every message for one run, in order. Never throws: a Telegram outage
   must not break the run endpoint. */
export async function notifyTelegramRun(run, lang = telegramLang()) {
  if (!telegramEnabled()) return { ok: false, skipped: true, sent: 0 };
  let sent = 0;
  const errors = [];
  for (const text of runAlertTexts(run, lang)) {
    const r = await sendTelegram(text);
    if (r.ok) sent++;
    else errors.push(r.error);
  }
  if (errors.length) console.log(`telegram: ${sent} sent, error ${errors[0]}`);
  else console.log(`telegram: ${sent} message(s) posted`);
  return { ok: errors.length === 0, sent, errors };
}
