import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type MaybePromise<T> = T | Promise<T>;

export interface PersistedRevenueEntry {
  id: string;
  stream: string;
  source: string;
  amount: number;
  currency: string;
  timestamp: string;
  metadata_json: string;
}

export interface PersistedDecision {
  id: string;
  decision_type: string;
  description: string;
  agents_involved_json: string;
  estimated_impact: number;
  estimated_cost: number;
  status: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  reason: string | null;
  result_json: string | null;
}

export interface PersistedTask {
  id: string;
  type: string;
  description: string;
  assigned_to: string;
  status: string;
  priority: number;
  input_data_json: string;
  output_data_json: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  deadline: string | null;
  retry_count: number;
  metadata_json: string;
}

export interface PersistedAlert {
  id?: number;
  timestamp: string;
  severity: string;
  message: string;
}

export interface PersistenceAdapter {
  readonly kind: "sqlite" | "postgres";
  init(): MaybePromise<void>;
  close(): MaybePromise<void>;

  saveRevenueEntry(entry: PersistedRevenueEntry): MaybePromise<void>;
  loadRevenueEntries(): MaybePromise<PersistedRevenueEntry[]>;

  saveDecision(decision: PersistedDecision): MaybePromise<void>;
  loadDecisions(): MaybePromise<PersistedDecision[]>;

  saveTask(task: PersistedTask): MaybePromise<void>;
  loadTasks(): MaybePromise<PersistedTask[]>;
  deleteTasks(ids: string[]): MaybePromise<void>;

  saveAlert(alert: PersistedAlert): MaybePromise<number | void>;
  loadAlerts(limit?: number): MaybePromise<PersistedAlert[]>;
  pruneAlerts(keepLast?: number): MaybePromise<void>;

  saveSnapshot(key: string, value: unknown): MaybePromise<void>;
  loadSnapshot<T = unknown>(key: string): MaybePromise<T | null>;
  loadAllSnapshots(): MaybePromise<Array<{ key: string; value: unknown; updated_at: string }>>;

  getStats(): MaybePromise<{ revenue_entries: number; decisions: number; tasks: number; alerts: number; snapshots: number }>;
}

export function isPromise<T>(value: MaybePromise<T>): value is Promise<T> {
  return typeof value === "object" && value !== null && typeof (value as Promise<T>).then === "function";
}

export function resolveMaybePromise<T>(value: MaybePromise<T>, onValue: (v: T) => void, onError?: (err: unknown) => void): void {
  if (isPromise(value)) {
    void value.then(onValue).catch((err) => {
      if (onError) onError(err);
      else console.warn("[Persistence] Async operation failed:", err);
    });
    return;
  }
  try {
    onValue(value);
  } catch (err) {
    if (onError) onError(err);
    else console.warn("[Persistence] Operation failed:", err);
  }
}

export class SqlitePersistenceStore implements PersistenceAdapter {
  public readonly kind = "sqlite" as const;
  public readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath = process.env.MAMS_DB_PATH || path.join(process.cwd(), "data", "mams.db")) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode=WAL;");
      this.db.exec("PRAGMA synchronous=NORMAL;");
      this.db.exec("PRAGMA busy_timeout=5000;");
    }
    this.initSchema();
  }

  init(): void {
    // schema already initialized in constructor
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS revenue_entries (
        id TEXT PRIMARY KEY,
        stream TEXT NOT NULL,
        source TEXT NOT NULL,
        amount REAL NOT NULL,
        currency TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        metadata_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        decision_type TEXT NOT NULL,
        description TEXT NOT NULL,
        agents_involved_json TEXT NOT NULL,
        estimated_impact REAL NOT NULL,
        estimated_cost REAL NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT,
        decided_by TEXT,
        reason TEXT,
        result_json TEXT
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        description TEXT NOT NULL,
        assigned_to TEXT NOT NULL,
        status TEXT NOT NULL,
        priority INTEGER NOT NULL,
        input_data_json TEXT NOT NULL,
        output_data_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        deadline TEXT,
        retry_count INTEGER NOT NULL,
        metadata_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_snapshots (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_revenue_timestamp ON revenue_entries(timestamp);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON tasks(assigned_to);
      CREATE INDEX IF NOT EXISTS idx_alerts_timestamp ON alerts(timestamp);
    `);
  }

  close(): void {
    this.db.close();
  }

  saveRevenueEntry(entry: PersistedRevenueEntry): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO revenue_entries
       (id, stream, source, amount, currency, timestamp, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      entry.id,
      entry.stream,
      entry.source,
      entry.amount,
      entry.currency,
      entry.timestamp,
      entry.metadata_json
    );
  }

  loadRevenueEntries(): PersistedRevenueEntry[] {
    return this.db.prepare(
      `SELECT id, stream, source, amount, currency, timestamp, metadata_json
       FROM revenue_entries ORDER BY timestamp ASC`
    ).all() as unknown as PersistedRevenueEntry[];
  }

  saveDecision(decision: PersistedDecision): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO decisions
       (id, decision_type, description, agents_involved_json, estimated_impact, estimated_cost,
        status, created_at, decided_at, decided_by, reason, result_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      decision.id,
      decision.decision_type,
      decision.description,
      decision.agents_involved_json,
      decision.estimated_impact,
      decision.estimated_cost,
      decision.status,
      decision.created_at,
      decision.decided_at,
      decision.decided_by,
      decision.reason,
      decision.result_json
    );
  }

  loadDecisions(): PersistedDecision[] {
    return this.db.prepare(
      `SELECT id, decision_type, description, agents_involved_json, estimated_impact, estimated_cost,
              status, created_at, decided_at, decided_by, reason, result_json
       FROM decisions ORDER BY created_at ASC`
    ).all() as unknown as PersistedDecision[];
  }

  saveTask(task: PersistedTask): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO tasks
       (id, type, description, assigned_to, status, priority, input_data_json, output_data_json,
        error, created_at, started_at, completed_at, deadline, retry_count, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      task.id,
      task.type,
      task.description,
      task.assigned_to,
      task.status,
      task.priority,
      task.input_data_json,
      task.output_data_json,
      task.error,
      task.created_at,
      task.started_at,
      task.completed_at,
      task.deadline,
      task.retry_count,
      task.metadata_json
    );
  }

  loadTasks(): PersistedTask[] {
    return this.db.prepare(
      `SELECT id, type, description, assigned_to, status, priority, input_data_json, output_data_json,
              error, created_at, started_at, completed_at, deadline, retry_count, metadata_json
       FROM tasks ORDER BY created_at ASC`
    ).all() as unknown as PersistedTask[];
  }

  deleteTasks(ids: string[]): void {
    if (ids.length === 0) return;
    const stmt = this.db.prepare(`DELETE FROM tasks WHERE id = ?`);
    for (const id of ids) {
      stmt.run(id);
    }
  }

  saveAlert(alert: PersistedAlert): number {
    const result = this.db.prepare(
      `INSERT INTO alerts (timestamp, severity, message) VALUES (?, ?, ?)`
    ).run(alert.timestamp, alert.severity, alert.message);
    return Number(result.lastInsertRowid);
  }

  loadAlerts(limit = 100): PersistedAlert[] {
    const rows = this.db.prepare(
      `SELECT id, timestamp, severity, message FROM alerts ORDER BY id DESC LIMIT ?`
    ).all(limit) as unknown as PersistedAlert[];
    return rows.reverse();
  }

  pruneAlerts(keepLast = 500): void {
    this.db.prepare(
      `DELETE FROM alerts WHERE id NOT IN (
         SELECT id FROM alerts ORDER BY id DESC LIMIT ?
       )`
    ).run(keepLast);
  }

  saveSnapshot(key: string, value: unknown): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO kv_snapshots (key, value_json, updated_at)
       VALUES (?, ?, ?)`
    ).run(key, JSON.stringify(value), new Date().toISOString());
  }

  loadSnapshot<T = unknown>(key: string): T | null {
    const row = this.db.prepare(
      `SELECT value_json FROM kv_snapshots WHERE key = ?`
    ).get(key) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  loadAllSnapshots(): Array<{ key: string; value: unknown; updated_at: string }> {
    const rows = this.db.prepare(
      `SELECT key, value_json, updated_at FROM kv_snapshots ORDER BY updated_at ASC`
    ).all() as Array<{ key: string; value_json: string; updated_at: string }>;
    return rows.map((row) => {
      let value: unknown = null;
      try {
        value = JSON.parse(row.value_json);
      } catch {
        value = null;
      }
      return { key: row.key, value, updated_at: row.updated_at };
    });
  }

  getStats(): { revenue_entries: number; decisions: number; tasks: number; alerts: number; snapshots: number } {
    const count = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number };
      return Number(row.c);
    };
    return {
      revenue_entries: count("revenue_entries"),
      decisions: count("decisions"),
      tasks: count("tasks"),
      alerts: count("alerts"),
      snapshots: count("kv_snapshots"),
    };
  }
}

// Backward-compatible alias used by tests/imports.
export { SqlitePersistenceStore as PersistenceStore };

// ---------------------------------------------------------------------------
// Postgres adapter (for serverless / managed DB deployments)
// ---------------------------------------------------------------------------

type PgPool = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number }>;
  end: () => Promise<void>;
};

export class PostgresPersistenceStore implements PersistenceAdapter {
  public readonly kind = "postgres" as const;
  public readonly connectionString: string;
  private pool: PgPool | null = null;
  private initPromise: Promise<void> | null = null;

  constructor(connectionString: string) {
    this.connectionString = connectionString;
  }

  private async getPool(): Promise<PgPool> {
    if (this.pool) return this.pool;
    const mod = await import("pg");
    const Pool = (mod as unknown as { Pool: new (opts: { connectionString: string; max?: number; ssl?: unknown }) => PgPool }).Pool;
    const ssl =
      this.connectionString.includes("sslmode=require") || this.connectionString.includes("supabase")
        ? { rejectUnauthorized: false }
        : undefined;
    this.pool = new Pool({
      connectionString: this.connectionString,
      max: 5,
      ssl,
    });
    return this.pool;
  }

  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.initInternal();
    return this.initPromise;
  }

  private async initInternal(): Promise<void> {
    const pool = await this.getPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS revenue_entries (
        id TEXT PRIMARY KEY,
        stream TEXT NOT NULL,
        source TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        metadata_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS decisions (
        id TEXT PRIMARY KEY,
        decision_type TEXT NOT NULL,
        description TEXT NOT NULL,
        agents_involved_json TEXT NOT NULL,
        estimated_impact DOUBLE PRECISION NOT NULL,
        estimated_cost DOUBLE PRECISION NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decided_at TEXT,
        decided_by TEXT,
        reason TEXT,
        result_json TEXT
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        description TEXT NOT NULL,
        assigned_to TEXT NOT NULL,
        status TEXT NOT NULL,
        priority INTEGER NOT NULL,
        input_data_json TEXT NOT NULL,
        output_data_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        deadline TEXT,
        retry_count INTEGER NOT NULL,
        metadata_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alerts (
        id BIGSERIAL PRIMARY KEY,
        timestamp TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_snapshots (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_revenue_timestamp ON revenue_entries(timestamp);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON tasks(assigned_to);
      CREATE INDEX IF NOT EXISTS idx_alerts_timestamp ON alerts(timestamp);
    `);
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  private async ready(): Promise<PgPool> {
    await this.init();
    return this.getPool();
  }

  async saveRevenueEntry(entry: PersistedRevenueEntry): Promise<void> {
    const pool = await this.ready();
    await pool.query(
      `INSERT INTO revenue_entries (id, stream, source, amount, currency, timestamp, metadata_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET stream=EXCLUDED.stream, source=EXCLUDED.source, amount=EXCLUDED.amount,
       currency=EXCLUDED.currency, timestamp=EXCLUDED.timestamp, metadata_json=EXCLUDED.metadata_json`,
      [entry.id, entry.stream, entry.source, entry.amount, entry.currency, entry.timestamp, entry.metadata_json]
    );
  }

  async loadRevenueEntries(): Promise<PersistedRevenueEntry[]> {
    const pool = await this.ready();
    const res = await pool.query(
      `SELECT id, stream, source, amount, currency, timestamp, metadata_json FROM revenue_entries ORDER BY timestamp ASC`
    );
    return res.rows as PersistedRevenueEntry[];
  }

  async saveDecision(decision: PersistedDecision): Promise<void> {
    const pool = await this.ready();
    await pool.query(
      `INSERT INTO decisions (id, decision_type, description, agents_involved_json, estimated_impact, estimated_cost,
        status, created_at, decided_at, decided_by, reason, result_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO UPDATE SET
         decision_type=EXCLUDED.decision_type, description=EXCLUDED.description,
         agents_involved_json=EXCLUDED.agents_involved_json, estimated_impact=EXCLUDED.estimated_impact,
         estimated_cost=EXCLUDED.estimated_cost, status=EXCLUDED.status, created_at=EXCLUDED.created_at,
         decided_at=EXCLUDED.decided_at, decided_by=EXCLUDED.decided_by, reason=EXCLUDED.reason, result_json=EXCLUDED.result_json`,
      [
        decision.id, decision.decision_type, decision.description, decision.agents_involved_json,
        decision.estimated_impact, decision.estimated_cost, decision.status, decision.created_at,
        decision.decided_at, decision.decided_by, decision.reason, decision.result_json,
      ]
    );
  }

  async loadDecisions(): Promise<PersistedDecision[]> {
    const pool = await this.ready();
    const res = await pool.query(
      `SELECT id, decision_type, description, agents_involved_json, estimated_impact, estimated_cost,
              status, created_at, decided_at, decided_by, reason, result_json
       FROM decisions ORDER BY created_at ASC`
    );
    return res.rows as PersistedDecision[];
  }

  async saveTask(task: PersistedTask): Promise<void> {
    const pool = await this.ready();
    await pool.query(
      `INSERT INTO tasks (id, type, description, assigned_to, status, priority, input_data_json, output_data_json,
        error, created_at, started_at, completed_at, deadline, retry_count, metadata_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (id) DO UPDATE SET
         type=EXCLUDED.type, description=EXCLUDED.description, assigned_to=EXCLUDED.assigned_to,
         status=EXCLUDED.status, priority=EXCLUDED.priority, input_data_json=EXCLUDED.input_data_json,
         output_data_json=EXCLUDED.output_data_json, error=EXCLUDED.error, created_at=EXCLUDED.created_at,
         started_at=EXCLUDED.started_at, completed_at=EXCLUDED.completed_at, deadline=EXCLUDED.deadline,
         retry_count=EXCLUDED.retry_count, metadata_json=EXCLUDED.metadata_json`,
      [
        task.id, task.type, task.description, task.assigned_to, task.status, task.priority,
        task.input_data_json, task.output_data_json, task.error, task.created_at,
        task.started_at, task.completed_at, task.deadline, task.retry_count, task.metadata_json,
      ]
    );
  }

  async loadTasks(): Promise<PersistedTask[]> {
    const pool = await this.ready();
    const res = await pool.query(
      `SELECT id, type, description, assigned_to, status, priority, input_data_json, output_data_json,
              error, created_at, started_at, completed_at, deadline, retry_count, metadata_json
       FROM tasks ORDER BY created_at ASC`
    );
    return res.rows as PersistedTask[];
  }

  async deleteTasks(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const pool = await this.ready();
    await pool.query(`DELETE FROM tasks WHERE id = ANY($1::text[])`, [ids]);
  }

  async saveAlert(alert: PersistedAlert): Promise<number> {
    const pool = await this.ready();
    const res = await pool.query(
      `INSERT INTO alerts (timestamp, severity, message) VALUES ($1,$2,$3) RETURNING id`,
      [alert.timestamp, alert.severity, alert.message]
    );
    const row = res.rows[0] as { id?: number } | undefined;
    return Number(row?.id ?? 0);
  }

  async loadAlerts(limit = 100): Promise<PersistedAlert[]> {
    const pool = await this.ready();
    const res = await pool.query(
      `SELECT id, timestamp, severity, message FROM alerts ORDER BY id DESC LIMIT $1`,
      [limit]
    );
    return (res.rows as PersistedAlert[]).reverse();
  }

  async pruneAlerts(keepLast = 500): Promise<void> {
    const pool = await this.ready();
    await pool.query(
      `DELETE FROM alerts WHERE id NOT IN (
         SELECT id FROM alerts ORDER BY id DESC LIMIT $1
       )`,
      [keepLast]
    );
  }

  async saveSnapshot(key: string, value: unknown): Promise<void> {
    const pool = await this.ready();
    await pool.query(
      `INSERT INTO kv_snapshots (key, value_json, updated_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (key) DO UPDATE SET value_json=EXCLUDED.value_json, updated_at=EXCLUDED.updated_at`,
      [key, JSON.stringify(value), new Date().toISOString()]
    );
  }

  async loadSnapshot<T = unknown>(key: string): Promise<T | null> {
    const pool = await this.ready();
    const res = await pool.query(`SELECT value_json FROM kv_snapshots WHERE key = $1`, [key]);
    const row = res.rows[0] as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  async loadAllSnapshots(): Promise<Array<{ key: string; value: unknown; updated_at: string }>> {
    const pool = await this.ready();
    const res = await pool.query(`SELECT key, value_json, updated_at FROM kv_snapshots ORDER BY updated_at ASC`);
    return (res.rows as Array<{ key: string; value_json: string; updated_at: string }>).map((row) => {
      let value: unknown = null;
      try {
        value = JSON.parse(row.value_json);
      } catch {
        value = null;
      }
      return { key: row.key, value, updated_at: row.updated_at };
    });
  }

  async getStats(): Promise<{ revenue_entries: number; decisions: number; tasks: number; alerts: number; snapshots: number }> {
    const pool = await this.ready();
    const count = async (table: string): Promise<number> => {
      const res = await pool.query(`SELECT COUNT(*)::int as c FROM ${table}`);
      const row = res.rows[0] as { c: number } | undefined;
      return Number(row?.c ?? 0);
    };
    const [revenue_entries, decisions, tasks, alerts, snapshots] = await Promise.all([
      count("revenue_entries"),
      count("decisions"),
      count("tasks"),
      count("alerts"),
      count("kv_snapshots"),
    ]);
    return { revenue_entries, decisions, tasks, alerts, snapshots };
  }
}

// ---------------------------------------------------------------------------
// Factory / singleton
// ---------------------------------------------------------------------------

let _persistence: PersistenceAdapter | null = null;
let _persistenceKey: string | null = null;

function resolvePersistenceConfig(): { kind: "sqlite" | "postgres"; key: string; connectionString?: string; dbPath?: string } {
  const driver = (process.env.MAMS_DB_DRIVER || "").toLowerCase();
  const pgUrl = process.env.MAMS_DATABASE_URL || process.env.DATABASE_URL || "";
  if (driver === "postgres" || (!driver && pgUrl)) {
    const connectionString = pgUrl;
    if (!connectionString) {
      throw new Error("MAMS_DATABASE_URL (or DATABASE_URL) is required when MAMS_DB_DRIVER=postgres");
    }
    return { kind: "postgres", key: `postgres:${connectionString}`, connectionString };
  }
  const dbPath = process.env.MAMS_DB_PATH || path.join(process.cwd(), "data", "mams.db");
  return { kind: "sqlite", key: `sqlite:${dbPath}`, dbPath };
}

export function getPersistence(): PersistenceAdapter {
  const cfg = resolvePersistenceConfig();
  if (_persistence && _persistenceKey === cfg.key) {
    return _persistence;
  }
  // If an explicit singleton was set (e.g. tests) and no explicit env override exists,
  // keep it.
  const explicit = process.env.MAMS_DB_DRIVER || process.env.MAMS_DATABASE_URL || process.env.DATABASE_URL || process.env.MAMS_DB_PATH;
  if (_persistence && !explicit) {
    return _persistence;
  }
  if (_persistence) {
    try {
      void _persistence.close();
    } catch {
      // ignore
    }
  }
  if (cfg.kind === "postgres") {
    _persistence = new PostgresPersistenceStore(cfg.connectionString!);
  } else {
    _persistence = new SqlitePersistenceStore(cfg.dbPath);
  }
  _persistenceKey = cfg.key;
  return _persistence;
}

export function resetPersistenceForTests(dbPath = ":memory:"): SqlitePersistenceStore {
  if (_persistence) {
    try {
      void _persistence.close();
    } catch {
      // ignore
    }
  }
  const store = new SqlitePersistenceStore(dbPath);
  _persistence = store;
  _persistenceKey = `sqlite:${dbPath}`;
  return store;
}

export function closePersistenceForTests(): void {
  if (_persistence) {
    try {
      void _persistence.close();
    } catch {
      // ignore
    }
  }
  _persistence = null;
  _persistenceKey = null;
}
