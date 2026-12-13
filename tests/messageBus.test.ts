import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { MessageBus, MessageType } from "../src/messageBus.js";
import { resetPersistenceForTests } from "../src/persistence.js";

beforeEach(() => {
  resetPersistenceForTests(":memory:");
});

test("unregisterAgent marks agent offline (does not delete)", () => {
  const bus = new MessageBus();
  bus.registerAgent("a1", "worker", ["x"]);
  assert.equal(bus.getAgentStatus()["a1"].status, "online");

  bus.unregisterAgent("a1");
  const status = bus.getAgentStatus()["a1"];
  assert.ok(status);
  assert.equal(status.status, "offline");
});

test("approve removes pending approval and notifies requester", () => {
  const bus = new MessageBus();
  bus.registerAgent("sales", "sales", []);
  const approvalId = bus.requestApproval("sales", "Spend", { amount: 10 }, 10);

  const pendingBefore = bus.getPendingApprovals();
  assert.equal(pendingBefore.length, 1);
  assert.equal(pendingBefore[0].approval_id, approvalId);

  const ok = bus.approve(approvalId, "tester");
  assert.equal(ok, true);
  assert.equal(bus.getPendingApprovals().length, 0);

  const messages = bus.getMessages("sales");
  const response = messages.find((m) => m.type === MessageType.APPROVAL_RESPONSE);
  assert.ok(response);
  const content = response.content as Record<string, unknown>;
  assert.equal(content.status, "approved");
});

test("pruneCompletedTasks keeps recent terminal tasks bounded", () => {
  const bus = new MessageBus();
  bus.registerAgent("worker", "worker", []);

  for (let i = 0; i < 5; i++) {
    const task = bus.createTask("t", `task ${i}`, "worker");
    bus.completeTask(task.id, { ok: true });
  }

  const pruned = bus.pruneCompletedTasks(2);
  assert.equal(pruned, 3);
  const stats = bus.getStats();
  assert.equal(stats.pending_tasks, 2);
});
