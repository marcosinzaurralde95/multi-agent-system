import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { RevenueEngine } from "../src/revenue.js";
import { resetPersistenceForTests } from "../src/persistence.js";

beforeEach(() => {
  resetPersistenceForTests(":memory:");
});

test("getTotals uses real time windows (no fabricated multipliers)", () => {
  const engine = new RevenueEngine();
  const now = Date.now();

  engine.record({
    stream: "services",
    source: "test",
    amount: 100,
    timestamp: new Date(now - 2 * 60 * 60 * 1000), // 2h ago -> daily/weekly/monthly
  });
  engine.record({
    stream: "services",
    source: "test",
    amount: 50,
    timestamp: new Date(now - 3 * 24 * 60 * 60 * 1000), // 3d ago -> weekly/monthly only
  });
  engine.record({
    stream: "services",
    source: "test",
    amount: 25,
    timestamp: new Date(now - 10 * 24 * 60 * 60 * 1000), // 10d ago -> monthly only
  });

  const totals = engine.getTotals(now);
  assert.equal(totals.daily, 100);
  assert.equal(totals.weekly, 150);
  assert.equal(totals.monthly, 175);
  assert.equal(totals.total, 175);
});

test("record rejects invalid amounts", () => {
  const engine = new RevenueEngine();
  assert.throws(() => engine.record({ stream: "services", source: "x", amount: -1 }), /Invalid revenue amount/);
  assert.throws(() => engine.record({ stream: "services", source: "x", amount: Number.NaN }), /Invalid revenue amount/);
});
