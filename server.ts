import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getConfig, validateRuntime } from "./src/config.js";
import { getMemory } from "./src/memory.js";
import { getMessageBus } from "./src/messageBus.js";
import { getOrchestrator } from "./src/orchestrator.js";
import { getRevenueEngine } from "./src/revenue.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

// Initialize and start MAMS orchestrator (equivalent to start.py run)
validateRuntime(false);
const orchestrator = getOrchestrator();
orchestrator.initialize();
orchestrator.start();

// Serve static dashboard UI
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/dashboard", (_req, res) => {
  const memory = getMemory();
  const revenue = memory.retrieve<Record<string, unknown>>("revenue_goals", {}) || {};
  const health = memory.retrieve<Record<string, unknown>>("system_health", {}) || {};
  const agentStatus =
    memory.retrieve<Record<string, Record<string, unknown>>>("agent_status", {}) || {};
  const alerts = memory.retrieve<Array<Record<string, unknown>>>("alerts", []) || [];

  const historyEntries = memory.query({ searchKey: "system_health:", limit: 120 });
  const history = historyEntries
    .map((entry) => entry.value)
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .sort((a, b) => String(a.timestamp || "").localeCompare(String(b.timestamp || "")));

  res.json({
    revenue,
    health,
    agent_status: agentStatus,
    alerts: alerts.slice(-10),
    history,
  });
});

app.get("/api/status", (_req, res) => {
  res.json(orchestrator.getSystemStatus());
});

app.get("/api/health", (_req, res) => {
  const cfg = getConfig();
  const memory = getMemory();
  const bus = getMessageBus();
  res.json({
    status: "ok",
    system: { name: cfg.system.name, version: cfg.system.version },
    memory: memory.getStats(),
    message_bus: bus.getStats(),
  });
});

app.post("/api/tasks", (req, res) => {
  const { task_type, agent_id, description, input_data } = req.body || {};
  if (!task_type || !agent_id) {
    res.status(400).json({ error: "task_type and agent_id are required" });
    return;
  }
  const taskId = orchestrator.createTask(
    String(task_type),
    String(agent_id),
    String(description || task_type),
    typeof input_data === "object" && input_data !== null ? input_data : {}
  );
  res.status(201).json({ task_id: taskId });
});

app.post("/api/strategies/:name", async (req, res) => {
  const result = await orchestrator.executeStrategy(req.params.name);
  res.json(result);
});

app.get("/api/revenue", (_req, res) => {
  const engine = getRevenueEngine();
  res.json({
    total_revenue: engine.totalRevenue,
    streams: engine.getStreamPerformance(),
    report: engine.getRevenueReport("daily"),
  });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = Number(process.env.PORT || 3000);
const server = app.listen(PORT, "0.0.0.0", () => {
  console.info(`MAMS Dashboard & Orchestrator listening on http://0.0.0.0:${PORT}`);
});

function shutdownGracefully() {
  orchestrator.shutdown();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdownGracefully);
process.on("SIGTERM", shutdownGracefully);
