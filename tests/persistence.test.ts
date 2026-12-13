import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetAllSingletons } from "./helpers.js";
import { closePersistenceForTests, resetPersistenceForTests } from "../src/persistence.js";
import { RevenueEngine } from "../src/revenue.js";
import { MessageBus } from "../src/messageBus.js";
import { DirectorAgent } from "../src/director.js";
import { getPersistence } from "../src/persistence.js";

let tmpDir = "";
let dbPath = "";

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mams-persist-"));
  dbPath = path.join(tmpDir, "mams.db");
  resetAllSingletons();
  closePersistenceForTests();
  resetPersistenceForTests(dbPath);
});

afterEach(() => {
  closePersistenceForTests();
  resetAllSingletons();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("revenue ledger survives restart (reload from SQLite)", () => {
  const engine1 = new RevenueEngine();
  engine1.record({ stream: "services", source: "test", amount: 120, metadata: { simulated: true } });
  engine1.record({ stream: "affiliate", source: "partner", amount: 30, metadata: { simulated: true } });
  assert.equal(engine1.getTotals().total, 150);

  // Simulate process restart: reset singletons but keep the same DB file.
  resetAllSingletons();
  closePersistenceForTests();
  resetPersistenceForTests(dbPath);

  const engine2 = new RevenueEngine();
  const totals = engine2.getTotals();
  assert.equal(totals.total, 150);
  assert.equal(engine2.revenueEntries.length, 2);
  assert.equal(engine2.revenueEntries[0].amount, 120);
});

test("tasks survive restart and pending tasks can be rehydrated", () => {
  const bus1 = new MessageBus();
  bus1.registerAgent("researcher", "research", []);
  const task = bus1.createTask("scan_trends", "Scan", "researcher", undefined, null, { topic: "ai" });
  assert.equal(bus1.getTask(task.id)?.status, "pending");

  // Simulate restart.
  resetAllSingletons();
  closePersistenceForTests();
  resetPersistenceForTests(dbPath);

  const bus2 = new MessageBus();
  bus2.registerAgent("researcher", "research", []);
  const loaded = bus2.getTask(task.id);
  assert.ok(loaded);
  assert.equal(loaded?.status, "pending");
  assert.deepEqual(loaded?.input_data, { topic: "ai" });

  // Rehydrate should re-dispatch pending tasks to mailboxes.
  const recovered = bus2.rehydratePendingTasks();
  assert.equal(recovered, 1);
  const messages = bus2.getMessages("researcher");
  assert.equal(messages.length, 1);
  assert.equal((messages[0].content as Record<string, unknown>).id, task.id);
});

test("director decisions survive restart and pending approvals remain resolvable", async () => {
  const director1 = new DirectorAgent({ auto_approval_limit: 50, human_approval_limit: 100 });
  const res = await director1.executeTask("opportunity_evaluation", "Evaluate opportunity", {
    opportunity: "persisted-opportunity",
  });
  assert.equal(res.status, "awaiting_human_approval");
  const decisionId = String(res.decision_id);
  assert.equal(director1.getPendingApprovals().length, 1);

  // Simulate restart.
  resetAllSingletons();
  closePersistenceForTests();
  resetPersistenceForTests(dbPath);

  const director2 = new DirectorAgent({ auto_approval_limit: 50, human_approval_limit: 100 });
  const pending = director2.getPendingApprovals();
  assert.equal(pending.length, 1);
  assert.equal(String(pending[0].id), decisionId);

  const resolved = director2.resolveApproval(decisionId, true, "tester", "ok");
  assert.equal(resolved.ok, true);
  assert.equal(resolved.status, "approved");
});

test("alerts and snapshots persist in SQLite", async () => {
  const p = getPersistence();
  await p.saveAlert({ timestamp: new Date().toISOString(), severity: "warning", message: "hello" });
  await p.saveAlert({ timestamp: new Date().toISOString(), severity: "critical", message: "boom" });
  await p.saveSnapshot("agent_status", { researcher: { status: "idle" } });

  // Simulate restart.
  resetAllSingletons();
  closePersistenceForTests();
  resetPersistenceForTests(dbPath);

  const p2 = getPersistence();
  const alerts = await p2.loadAlerts(10);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].message, "hello");
  assert.equal(alerts[1].severity, "critical");

  const snapshot = await p2.loadSnapshot<Record<string, { status: string }>>("agent_status");
  assert.deepEqual(snapshot, { researcher: { status: "idle" } });
});

test("persistence factory selects postgres adapter when DATABASE_URL is configured", async () => {
  const prevDriver = process.env.MAMS_DB_DRIVER;
  const prevUrl = process.env.MAMS_DATABASE_URL;
  const prevDb = process.env.DATABASE_URL;
  const prevPath = process.env.MAMS_DB_PATH;
  closePersistenceForTests();
  process.env.MAMS_DB_DRIVER = "postgres";
  process.env.MAMS_DATABASE_URL = "postgres://user:pass@localhost:5432/mams_test";
  delete process.env.DATABASE_URL;
  delete process.env.MAMS_DB_PATH;
  try {
    const p = getPersistence();
    assert.equal((p as unknown as { kind: string }).kind, "postgres");
  } finally {
    if (prevDriver === undefined) delete process.env.MAMS_DB_DRIVER; else process.env.MAMS_DB_DRIVER = prevDriver;
    if (prevUrl === undefined) delete process.env.MAMS_DATABASE_URL; else process.env.MAMS_DATABASE_URL = prevUrl;
    if (prevDb === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDb;
    if (prevPath === undefined) delete process.env.MAMS_DB_PATH; else process.env.MAMS_DB_PATH = prevPath;
    closePersistenceForTests();
  }
});
