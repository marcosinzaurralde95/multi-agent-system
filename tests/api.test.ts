import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../server.js";
import { SystemOrchestrator } from "../src/orchestrator.js";
import { resetAllSingletons } from "./helpers.js";

let server: import("node:http").Server | null = null;
let orchestrator: SystemOrchestrator | null = null;
let baseUrl = "";

beforeEach(async () => {
  resetAllSingletons();
  orchestrator = new SystemOrchestrator();
  const created = createApp({ orchestrator, startOrchestrator: false });
  orchestrator = created.orchestrator;
  await new Promise<void>((resolve) => {
    server = created.app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  if (orchestrator) {
    orchestrator.shutdown();
    orchestrator = null;
  }
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  resetAllSingletons();
});

test("GET /api/health returns ok and system info", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.status, "ok");
  assert.ok(body.memory);
  assert.ok(body.message_bus);
});

test("POST /api/tasks rejects unknown agent_id", async () => {
  const res = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ task_type: "scan_trends", agent_id: "ghost", description: "x" }),
  });
  assert.equal(res.status, 400);
  const body = await res.json() as Record<string, unknown>;
  assert.match(String(body.error), /Unknown agent_id/);
});

test("POST /api/tasks accepts a valid task for a known agent", async () => {
  const res = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      task_type: "scan_trends",
      agent_id: "researcher",
      description: "Find trends",
      input_data: { keywords: ["ai"] },
    }),
  });
  assert.equal(res.status, 201);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.status, "queued");
  assert.ok(typeof body.task_id === "string" && body.task_id.length > 0);
});

test("POST /api/strategies/:name returns 404 for unknown strategy", async () => {
  const res = await fetch(`${baseUrl}/api/strategies/not_a_real_strategy`, { method: "POST" });
  assert.equal(res.status, 404);
  const body = await res.json() as Record<string, unknown>;
  assert.match(String(body.error), /Unknown strategy/);
});

test("unknown /api route returns JSON 404 (not SPA HTML)", async () => {
  const res = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(res.status, 404);
  const contentType = res.headers.get("content-type") || "";
  assert.match(contentType, /application\/json/);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.error, "Not found");
});

test("approvals endpoint lists and resolves pending human approvals", async () => {
  // Force a pending human approval via the director.
  const director = orchestrator!.director!;
  director.autoApprovalLimit = 50;
  director.humanApprovalLimit = 100;
  await director.executeTask("opportunity_evaluation", "Evaluate opportunity", {
    opportunity: "needs-human-approval",
  });

  const listRes = await fetch(`${baseUrl}/api/approvals`);
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json() as { pending: Array<Record<string, unknown>> };
  assert.equal(listBody.pending.length, 1);
  const id = String(listBody.pending[0].id);

  const approveRes = await fetch(`${baseUrl}/api/approvals/${id}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ approver: "test", reason: "ok" }),
  });
  assert.equal(approveRes.status, 200);
  const approveBody = await approveRes.json() as Record<string, unknown>;
  assert.equal(approveBody.ok, true);
  assert.equal(approveBody.status, "approved");

  const listRes2 = await fetch(`${baseUrl}/api/approvals`);
  const listBody2 = await listRes2.json() as { pending: Array<Record<string, unknown>> };
  assert.equal(listBody2.pending.length, 0);
});

test("POST /api/tick runs an on-demand orchestration pass", async () => {
  const res = await fetch(`${baseUrl}/api/tick`, { method: "POST" });
  assert.equal(res.status, 200);
  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.status, "ok");
  assert.equal(typeof body.iteration, "number");
});

test("POST /api/tick rejects invalid secret when TICK_SECRET is set", async () => {
  const prev = process.env.TICK_SECRET;
  process.env.TICK_SECRET = "secret123";
  try {
    const forbidden = await fetch(`${baseUrl}/api/tick`, { method: "POST" });
    assert.equal(forbidden.status, 401);

    const allowed = await fetch(`${baseUrl}/api/tick`, {
      method: "POST",
      headers: { "x-tick-secret": "secret123" },
    });
    assert.equal(allowed.status, 200);
  } finally {
    if (prev === undefined) delete process.env.TICK_SECRET;
    else process.env.TICK_SECRET = prev;
  }
});

test("mutating endpoints require MAMS_API_TOKEN when configured", async () => {
  const prev = process.env.MAMS_API_TOKEN;
  process.env.MAMS_API_TOKEN = "top-secret";
  try {
    const noAuth = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task_type: "scan_trends", agent_id: "researcher" }),
    });
    assert.equal(noAuth.status, 401);

    const badAuth = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: JSON.stringify({ task_type: "scan_trends", agent_id: "researcher" }),
    });
    assert.equal(badAuth.status, 401);

    const ok = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer top-secret" },
      body: JSON.stringify({ task_type: "scan_trends", agent_id: "researcher" }),
    });
    assert.equal(ok.status, 201);
  } finally {
    if (prev === undefined) delete process.env.MAMS_API_TOKEN;
    else process.env.MAMS_API_TOKEN = prev;
  }
});
