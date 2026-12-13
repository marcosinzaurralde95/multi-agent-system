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

test("E2E smoke: create task -> tick -> completed result visible in API/dashboard", async () => {
  // 1) Create a task
  const createRes = await fetch(`${baseUrl}/api/tasks`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      task_type: "scan_trends",
      agent_id: "researcher",
      description: "E2E smoke scan",
      input_data: { keywords: ["ai", "automation"] },
    }),
  });
  assert.equal(createRes.status, 201);
  const createdBody = (await createRes.json()) as { task_id: string; status: string };
  assert.equal(createdBody.status, "queued");
  assert.ok(createdBody.task_id);

  // 2) Process on-demand
  const tickRes = await fetch(`${baseUrl}/api/tick`, { method: "POST" });
  assert.equal(tickRes.status, 200);
  const tickBody = (await tickRes.json()) as { status: string; iteration: number };
  assert.equal(tickBody.status, "ok");
  assert.ok(tickBody.iteration >= 1);

  // 3) Task completed
  const task = orchestrator!.messageBus.getTask(createdBody.task_id);
  assert.ok(task);
  assert.equal(task?.status, "completed");
  assert.ok(task?.output_data);

  // 4) Visible in status/dashboard
  const statusRes = await fetch(`${baseUrl}/api/status`);
  assert.equal(statusRes.status, 200);
  const statusBody = (await statusRes.json()) as {
    agents: Record<string, { status: string; current_task: string | null }>;
  };
  assert.equal(statusBody.agents.researcher.status, "idle");
  assert.equal(statusBody.agents.researcher.current_task, null);

  const dashboardRes = await fetch(`${baseUrl}/api/dashboard`);
  assert.equal(dashboardRes.status, 200);
  const dashboardBody = (await dashboardRes.json()) as {
    agent_status: Record<string, { metrics?: { tasks_completed?: number } }>;
    health: { agents?: Record<string, { metrics?: { tasks_completed?: number } }> };
  };
  assert.ok((dashboardBody.agent_status.researcher?.metrics?.tasks_completed ?? 0) >= 1);
  assert.ok((dashboardBody.health.agents?.researcher?.metrics?.tasks_completed ?? 0) >= 1);
});
