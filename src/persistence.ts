import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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

export class PersistenceStore {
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
    }
    this.initSchema();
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

  // --- Revenue ---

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

  // --- Decisions ---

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

  // --- Tasks ---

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

  // --- Alerts ---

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

  // --- KV snapshots ---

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

let _persistence: PersistenceStore | null = null;
let _persistencePath: string | null = null;

export function getPersistence(dbPath?: string): PersistenceStore {
  const explicit = dbPath || process.env.MAMS_DB_PATH;
  const resolved = explicit || path.join(process.cwd(), "data", "mams.db");

  if (!_persistence) {
    _persistence = new PersistenceStore(resolved);
    _persistencePath = resolved;
    return _persistence;
  }

  // Switch only when an explicit path is provided and differs.
  if (explicit && _persistencePath !== resolved) {
    try {
      _persistence.close();
    } catch {
      // ignore
    }
    _persistence = new PersistenceStore(resolved);
    _persistencePath = resolved;
  }

  return _persistence;
}

export function resetPersistenceForTests(dbPath = ":memory:"): PersistenceStore {
  if (_persistence) {
    try {
      _persistence.close();
    } catch {
      // ignore
    }
  }
  _persistence = new PersistenceStore(dbPath);
  _persistencePath = dbPath;
  return _persistence;
}

export function closePersistenceForTests(): void {
  if (_persistence) {
    try {
      _persistence.close();
    } catch {
      // ignore
    }
  }
  _persistence = null;
  _persistencePath = null;
}
