import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DirectorAgent } from "../src/director.js";
import { getRevenueEngine } from "../src/revenue.js";
import { resetAllSingletons } from "./helpers.js";

beforeEach(() => {
  resetAllSingletons();
});

test("high-impact opportunity becomes awaiting_human_approval and does not spam alerts", async () => {
  // Minimum estimated impact is 500 (score 1 * 500), so threshold 100 forces human approval.
  const director = new DirectorAgent({ auto_approval_limit: 50, human_approval_limit: 100 });
  const approvals: Array<Record<string, unknown>> = [];
  director.onApprovalRequired = (decision) => {
    approvals.push(decision);
    return "pending";
  };

  const res = await director.executeTask("opportunity_evaluation", "Evaluate opportunity", {
    opportunity: "enterprise-offer",
  });

  assert.equal(res.status, "awaiting_human_approval");
  assert.equal(director.pendingDecisions.length, 1);
  assert.equal(director.pendingDecisions[0].status, "awaiting_human_approval");
  assert.equal(approvals.length, 1);

  // Simulate repeated agent loop ticks; should not re-notify.
  (director as unknown as { agentLoop: () => void }).agentLoop();
  (director as unknown as { agentLoop: () => void }).agentLoop();
  assert.equal(approvals.length, 1);
  assert.equal(director.pendingDecisions.length, 1);
});

test("resolveApproval approves a pending decision", async () => {
  const director = new DirectorAgent({ auto_approval_limit: 50, human_approval_limit: 100 });
  const res = await director.executeTask("opportunity_evaluation", "Evaluate opportunity", {
    opportunity: "needs-approval",
  });
  const decisionId = String(res.decision_id);
  assert.ok(decisionId);
  assert.equal(res.status, "awaiting_human_approval");

  const resolved = director.resolveApproval(decisionId, true, "tester", "ok");
  assert.equal(resolved.ok, true);
  assert.equal(resolved.status, "approved");
  assert.equal(director.pendingDecisions.length, 0);
  assert.equal(director.completedDecisions[0].status, "approved");
});

test("receiveReport records revenue into ledger and goals reflect real windows", () => {
  const director = new DirectorAgent();
  const engine = getRevenueEngine();

  director.receiveReport("sales", { revenue_generated: 120, source: "deal" });
  director.receiveReport("sales", { revenue_generated: 30, source: "upsell" });

  const totals = engine.getTotals();
  assert.equal(totals.total, 150);
  assert.equal(director.revenueGoals.daily.current, 150);
  assert.equal(director.revenueGoals.weekly.current, 150);
  assert.equal(director.revenueGoals.monthly.current, 150);

  // Ensure no fabricated multiplier was applied.
  assert.notEqual(director.revenueGoals.monthly.current, 150 * 12);
});
