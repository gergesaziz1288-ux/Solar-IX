/* ============================================================================
   SOLAR IX — history store
   Runs, their metrics, the stored image path and the alert state live in one
   SQLite file: data/solar-ix.db.

   Node 22.5+ has SQLite built in (node:sqlite), so there is still nothing to
   install. On an older Node the same API is served from the JSONL files the
   site used before, and the server prints one line saying so - the site keeps
   working either way.

   On first start, any data/runs-live.jsonl left from the old version is
   imported into the database and renamed to runs-live.jsonl.imported, so
   nothing already recorded is lost.
   ========================================================================= */
import fs from "node:fs";
import path from "node:path";

let DatabaseSync = null;
let sqliteProblem = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch (err) {
  sqliteProblem = err.message;
}

const runColumns = (run) => ({
  id: String(run.id),
  panel: run.panel == null ? null : String(run.panel),
  ts: run.ts == null ? null : String(run.ts),
  received_at: new Date().toISOString(),
  soiling_before: Number.isFinite(Number(run.soilingBefore)) ? Number(run.soilingBefore) : null,
  soiling_after: Number.isFinite(Number(run.soilingAfter)) ? Number(run.soilingAfter) : null,
  health: Number.isFinite(Number(run.health)) ? Number(run.health) : null,
  rul_years: Number.isFinite(Number(run.rulYears)) ? Number(run.rulYears) : null,
  duration_s: Number.isFinite(Number(run.durationS)) ? Number(run.durationS) : null,
  area: Number.isFinite(Number(run.area)) ? Number(run.area) : null,
  crack_count: Array.isArray(run.cracks) ? run.cracks.length : 0,
  frame: run.frame == null ? null : String(run.frame),
  frame_annotated: run.frameAnnotated === true ? 1 : 0,
  payload: JSON.stringify(run)
});

/* --------------------------------------------------------------- SQLite --- */
class SqliteStore {
  constructor(dbFile, log) {
    this.kind = "sqlite";
    this.file = dbFile;
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    this.db = new DatabaseSync(dbFile);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        panel TEXT,
        ts TEXT,
        received_at TEXT,
        soiling_before REAL,
        soiling_after REAL,
        health REAL,
        rul_years REAL,
        duration_s REAL,
        area REAL,
        crack_count INTEGER,
        frame TEXT,
        frame_annotated INTEGER,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS runs_panel_ts ON runs(panel, ts);
      CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        panel TEXT,
        kind TEXT NOT NULL,
        reason TEXT,
        detail TEXT
      );
      CREATE TABLE IF NOT EXISTS suppressed (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        panel TEXT,
        kind TEXT NOT NULL,
        reason TEXT,
        detail TEXT
      );
    `);
    this._insert = this.db.prepare(`
      INSERT INTO runs (id, panel, ts, received_at, soiling_before, soiling_after, health,
                        rul_years, duration_s, area, crack_count, frame, frame_annotated, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        panel=excluded.panel, ts=excluded.ts, received_at=excluded.received_at,
        soiling_before=excluded.soiling_before, soiling_after=excluded.soiling_after,
        health=excluded.health, rul_years=excluded.rul_years, duration_s=excluded.duration_s,
        area=excluded.area, crack_count=excluded.crack_count, frame=excluded.frame,
        frame_annotated=excluded.frame_annotated, payload=excluded.payload
    `);
    this._alert = this.db.prepare("INSERT INTO alerts (ts, panel, kind, reason, detail) VALUES (?, ?, ?, ?, ?)");
    this._suppressed = this.db.prepare("INSERT INTO suppressed (ts, panel, kind, reason, detail) VALUES (?, ?, ?, ?, ?)");
    log && log.log(`history: SQLite at ${path.relative(process.cwd(), dbFile)}`);
  }

  addRun(run) {
    const c = runColumns(run);
    this._insert.run(c.id, c.panel, c.ts, c.received_at, c.soiling_before, c.soiling_after,
      c.health, c.rul_years, c.duration_s, c.area, c.crack_count, c.frame, c.frame_annotated, c.payload);
    return run;
  }

  runs({ limit = 200, panel = null } = {}) {
    const rows = panel
      ? this.db.prepare("SELECT payload FROM runs WHERE panel = ? ORDER BY ts DESC LIMIT ?").all(panel, limit)
      : this.db.prepare("SELECT payload FROM runs ORDER BY ts DESC LIMIT ?").all(limit);
    return rows.map((r) => safeParse(r.payload));
  }

  lastRunForPanel(panel) {
    const row = this.db.prepare("SELECT payload FROM runs WHERE panel = ? ORDER BY ts DESC LIMIT 1").get(panel);
    return row ? safeParse(row.payload) : null;
  }

  logAlert(a) {
    this._alert.run(a.ts || new Date().toISOString(), a.panel || null, a.kind, a.reason || null, a.detail || null);
  }

  logSuppressed(a) {
    this._suppressed.run(a.ts || new Date().toISOString(), a.panel || null, a.kind, a.reason || null, a.detail || null);
  }

  alerts({ limit = 50 } = {}) {
    return this.db.prepare("SELECT ts, panel, kind, reason, detail FROM alerts ORDER BY id DESC LIMIT ?").all(limit);
  }

  suppressed({ limit = 50 } = {}) {
    return this.db.prepare("SELECT ts, panel, kind, reason, detail FROM suppressed ORDER BY id DESC LIMIT ?").all(limit);
  }

  stats() {
    const one = (sql) => {
      const row = this.db.prepare(sql).get();
      return row ? Number(Object.values(row)[0]) : 0;
    };
    return {
      kind: this.kind,
      runs: one("SELECT COUNT(*) AS n FROM runs"),
      alerts: one("SELECT COUNT(*) AS n FROM alerts"),
      suppressed: one("SELECT COUNT(*) AS n FROM suppressed"),
      panels: this.db.prepare("SELECT DISTINCT panel FROM runs WHERE panel IS NOT NULL ORDER BY panel").all().map((r) => r.panel)
    };
  }

  close() {
    try { this.db.close(); } catch { /* already closed */ }
  }
}

/* ------------------------------------------------------- JSONL fallback --- */
class FileStore {
  constructor(liveFile, log) {
    this.kind = "jsonl";
    this.live = liveFile;
    this.alertsFile = path.join(path.dirname(liveFile), "alerts.jsonl");
    this.suppressedFile = path.join(path.dirname(liveFile), "suppressed.jsonl");
    log && log.log(`history: node:sqlite is not available on this Node (${sqliteProblem || "unknown"}), using JSONL files. Node 22.5 or newer stores it in data/solar-ix.db.`);
  }

  _append(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(obj) + "\n");
  }

  _read(file) {
    try {
      return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(safeParse).filter(Boolean);
    } catch {
      return [];
    }
  }

  addRun(run) {
    const all = this._read(this.live).filter((r) => r.id !== run.id);
    all.push(run);
    fs.mkdirSync(path.dirname(this.live), { recursive: true });
    fs.writeFileSync(this.live, all.map((r) => JSON.stringify(r)).join("\n") + (all.length ? "\n" : ""));
    return run;
  }

  runs({ limit = 200, panel = null } = {}) {
    const all = this._read(this.live).sort((a, b) => new Date(b.ts) - new Date(a.ts));
    return (panel ? all.filter((r) => r.panel === panel) : all).slice(0, limit);
  }

  lastRunForPanel(panel) {
    return this.runs({ limit: 1, panel })[0] || null;
  }

  logAlert(a) { this._append(this.alertsFile, { ts: a.ts || new Date().toISOString(), ...a }); }
  logSuppressed(a) { this._append(this.suppressedFile, { ts: a.ts || new Date().toISOString(), ...a }); }
  alerts({ limit = 50 } = {}) { return this._read(this.alertsFile).slice(-limit).reverse(); }
  suppressed({ limit = 50 } = {}) { return this._read(this.suppressedFile).slice(-limit).reverse(); }

  stats() {
    const runs = this._read(this.live);
    return {
      kind: this.kind,
      runs: runs.length,
      alerts: this._read(this.alertsFile).length,
      suppressed: this._read(this.suppressedFile).length,
      panels: [...new Set(runs.map((r) => r.panel).filter(Boolean))].sort()
    };
  }

  close() {}
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/* ------------------------------------------------------------------ open --- */
export function createStore({ dbFile, liveFile, log = console }) {
  if (DatabaseSync) {
    try {
      return new SqliteStore(dbFile, log);
    } catch (err) {
      log.error(`history: could not open ${dbFile} (${err.message}), falling back to JSONL`);
    }
  }
  return new FileStore(liveFile, log);
}

/* Move what the old version wrote into the database, once. */
export function migrateJsonl(store, liveFile, log = console) {
  if (store.kind !== "sqlite") return { imported: 0, skipped: true };
  if (store.stats().runs > 0) return { imported: 0, skipped: true };
  let lines = [];
  try {
    lines = fs.readFileSync(liveFile, "utf8").split("\n").filter(Boolean);
  } catch {
    return { imported: 0, skipped: true };
  }
  let imported = 0;
  for (const line of lines) {
    const run = safeParse(line);
    if (!run || !run.id) continue;
    try { store.addRun(run); imported++; } catch { /* a broken line must not stop the rest */ }
  }
  if (imported) {
    try { fs.renameSync(liveFile, liveFile + ".imported"); } catch { /* leave it if it cannot be renamed */ }
    log.log(`history: imported ${imported} run(s) from ${path.basename(liveFile)} into the database`);
  }
  return { imported, skipped: false };
}
