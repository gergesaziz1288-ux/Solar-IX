/* ============================================================================
   SOLAR IX — alert rules
   Three rules, all configurable, all with a default that keeps the phone quiet:

     1. A crack alert needs the same finding in several consecutive detections,
        not one frame. Glare and motion move; a crack stays put.
     2. A finished run only alerts when soiling or health actually moved.
     3. After an alert on a panel, that panel stays quiet for a cooldown.

   Nothing is dropped: a suppressed alert is returned with its reason so the
   server can log it in the database.

   Settings (environment variables, all optional):
     ALERT_CRACK_CONFIRM   consecutive detections before a crack alerts   (1)
     ALERT_SOILING_MIN     soiling change in points that counts as news   (5)
     ALERT_HEALTH_MIN      health change in points that counts as news    (5)
     ALERT_COOLDOWN_MIN    minutes a panel stays quiet after an alert    (10)
   ========================================================================= */

export const ALERT_DEFAULTS = {
  crackConfirm: 1,
  soilingMin: 5,
  healthMin: 5,
  cooldownMin: 10
};

const envNum = (name, fallback, min = 0) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
};

export function alertConfig() {
  return {
    crackConfirm: Math.round(envNum("ALERT_CRACK_CONFIRM", ALERT_DEFAULTS.crackConfirm, 1)),
    soilingMin: envNum("ALERT_SOILING_MIN", ALERT_DEFAULTS.soilingMin, 0),
    healthMin: envNum("ALERT_HEALTH_MIN", ALERT_DEFAULTS.healthMin, 0),
    cooldownMin: envNum("ALERT_COOLDOWN_MIN", ALERT_DEFAULTS.cooldownMin, 0)
  };
}

/* the same crack, jittered by a pixel, has to land on the same key: positions
   are rounded to a 4% grid of the frame */
export function crackKey(panel, crack) {
  const gx = Math.round((Number(crack.x) || 0) / 4) * 4;
  const gy = Math.round((Number(crack.y) || 0) / 4) * 4;
  return `${panel || "unlabelled"}|${gx}|${gy}`;
}

export function createAlerts(options = {}) {
  const cfg = { ...alertConfig(), ...options };
  const cooldownMs = cfg.cooldownMin * 60 * 1000;
  const now = options.now || (() => Date.now());

  let frame = 0;                 // counts detection payloads
  const tracks = new Map();      // key -> { count, lastFrame, crack }
  const alerted = new Set();     // keys already alerted (one alert per finding)
  const lastAlertAt = new Map(); // panel -> ms

  function cooldownLeft(panel) {
    const at = lastAlertAt.get(panel);
    if (!at) return 0;
    return Math.max(0, at + cooldownMs - now());
  }

  function noteAlert(panel) {
    lastAlertAt.set(panel, now());
  }

  /* ---- rule 1: a finding that stays put across detections ----------------- */
  function evaluateDetections({ panel, cracks = [] }) {
    frame += 1;
    const seen = new Set();
    const confirmed = [];
    const suppressed = [];

    for (const crack of cracks) {
      const key = crackKey(panel, crack);
      seen.add(key);
      const prev = tracks.get(key);
      const count = prev && prev.lastFrame === frame - 1 ? prev.count + 1 : 1;
      tracks.set(key, { count, lastFrame: frame, crack });

      if (count < cfg.crackConfirm) continue;
      if (alerted.has(key)) continue;        // this finding already had its alert
      alerted.add(key);

      const left = cooldownLeft(panel);
      if (left > 0) {
        suppressed.push({
          key, crack, kind: "crack", reason: "cooldown",
          detail: `same panel alerted ${Math.round((cooldownMs - left) / 60000)} min ago, ${Math.round(left / 60000)} min left`
        });
      } else {
        confirmed.push({ key, crack, seenIn: count });
        noteAlert(panel);
      }
    }

    /* a finding that is gone from this frame stops counting: "consecutive"
       means what it says */
    for (const key of [...tracks.keys()]) {
      if (!seen.has(key)) tracks.delete(key);
    }
    return { confirmed, suppressed, frame };
  }

  /* ---- rules 2 and 3: a run that says something new ----------------------- */
  function evaluateRun(run, previousRun) {
    const panel = run.panel || "unlabelled";
    const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

    const before = num(run.soilingBefore);
    const prevBefore = previousRun ? num(previousRun.soilingBefore) : null;
    const health = num(run.health);
    const prevHealth = previousRun ? num(previousRun.health) : null;

    const dSoiling = before != null && prevBefore != null ? Math.abs(before - prevBefore) : null;
    const dHealth = health != null && prevHealth != null ? Math.abs(health - prevHealth) : null;

    const detail = {
      panel,
      previous: previousRun ? previousRun.id : null,
      soilingBefore: before,
      previousSoilingBefore: prevBefore,
      soilingDelta: dSoiling,
      health,
      previousHealth: prevHealth,
      healthDelta: dHealth,
      soilingMin: cfg.soilingMin,
      healthMin: cfg.healthMin
    };

    if (!previousRun) {
      noteAlert(panel);   /* an alert went out: the panel's cooldown starts here */
      return { fire: true, reason: "first run for this panel", detail };
    }
    if (dSoiling == null && dHealth == null) {
      noteAlert(panel);
      return { fire: true, reason: "nothing comparable to the last run", detail };
    }

    const moved = (dSoiling != null && dSoiling >= cfg.soilingMin) || (dHealth != null && dHealth >= cfg.healthMin);
    if (!moved) {
      return { fire: false, reason: "below threshold", detail };
    }
    const left = cooldownLeft(panel);
    if (left > 0) {
      return {
        fire: false,
        reason: "cooldown",
        detail: { ...detail, cooldownLeftMin: Math.round(left / 60000) }
      };
    }
    noteAlert(panel);
    return { fire: true, reason: "moved past the threshold", detail };
  }

  return {
    config: cfg,
    evaluateDetections,
    evaluateRun,
    noteAlert,
    cooldownLeft,
    /* tests and restarts */
    reset() {
      frame = 0;
      tracks.clear();
      alerted.clear();
      lastAlertAt.clear();
    }
  };
}
