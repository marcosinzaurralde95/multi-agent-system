import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getConfig, getEnvConfig, validateRuntime } from "./src/config.js";
import { getMemory } from "./src/memory.js";
import { getMessageBus } from "./src/messageBus.js";
import { getOrchestrator, type SystemOrchestrator } from "./src/orchestrator.js";
import { getRevenueEngine } from "./src/revenue.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolvePublicDir(): string {
  const candidates = [
    path.join(__dirname, "public"),
    path.join(__dirname, "..", "public"),
    path.join(process.cwd(), "public"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return candidates[0];
}

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

function parsePositiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

type RateBucket = { count: number; resetAt: number };

function createRateLimiter(options?: { windowMs?: number; max?: number }) {
  const windowMs = options?.windowMs ?? getEnvConfig().MAMS_RATE_LIMIT_WINDOW_MS;
  const max = options?.max ?? getEnvConfig().MAMS_RATE_LIMIT_MAX;
  const buckets = new Map<string, RateBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    // Lazy cleanup to avoid unbounded growth.
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${ip}:${req.method}:${req.baseUrl || ""}${req.path}`;
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    existing.count += 1;
    if (existing.count > max) {
      const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "Too many requests" });
      return;
    }
    next();
  };
}

function requireApiToken(req: Request, res: Response, next: NextFunction): void {
  const token = process.env.MAMS_API_TOKEN;
  if (!token) {
    next();
    return;
  }
  const header = req.header("authorization") || "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const apiKey = (req.header("x-api-key") || "").trim();
  const provided = bearer || apiKey;
  if (!provided || provided !== token) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

function isSafeErrorMessage(message: string): boolean {
  // Allow short, actionable validation messages; hide internal/unexpected details.
  if (!message) return false;
  if (message.length > 160) return false;
  return /^(Unknown agent_id:|task_type is required|agent_id is required|Unknown strategy:|Unknown decision|Decision not found:|Not found)/i.test(
    message
  );
}

export function createApp(options?: {
  orchestrator?: SystemOrchestrator;
  startOrchestrator?: boolean;
}): { app: express.Express; orchestrator: SystemOrchestrator } {
  const orchestrator = options?.orchestrator ?? getOrchestrator();
  const shouldStart = options?.startOrchestrator ?? false;

  validateRuntime(false);
  orchestrator.initialize();
  if (shouldStart) {
    orchestrator.start();
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  const publicDir = resolvePublicDir();
  app.use(express.static(publicDir));

  const rateLimitMutations = createRateLimiter();
  const protectMutations = [rateLimitMutations, requireApiToken] as Array<
    (req: Request, res: Response, next: NextFunction) => void
  >;

  app.get("/api/dashboard", (_req: Request, res: Response) => {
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
      alerts: Array.isArray(alerts) ? alerts.slice(-10) : [],
      history,
    });
  });

  app.get("/api/status", (_req: Request, res: Response) => {
    res.json(orchestrator.getSystemStatus());
  });

  app.get("/api/health", (_req: Request, res: Response) => {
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

  app.post("/api/tasks", ...protectMutations, (req: Request, res: Response) => {
    const { task_type, agent_id, description, input_data } = req.body || {};
    if (!task_type || typeof task_type !== "string") {
      res.status(400).json({ error: "task_type is required" });
      return;
    }
    if (!agent_id || typeof agent_id !== "string") {
      res.status(400).json({ error: "agent_id is required" });
      return;
    }
    if (!orchestrator.agents[agent_id]) {
      res.status(400).json({
        error: `Unknown agent_id: ${agent_id}`,
        available_agents: Object.keys(orchestrator.agents),
      });
      return;
    }

    try {
      const taskId = orchestrator.createTask(
        task_type,
        agent_id,
        typeof description === "string" && description.trim() ? description : task_type,
        typeof input_data === "object" && input_data !== null && !Array.isArray(input_data)
          ? (input_data as Record<string, unknown>)
          : {}
      );
      res.status(201).json({ task_id: taskId, status: "queued" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: isSafeErrorMessage(message) ? message : "Invalid task request" });
    }
  });

  app.post(
    "/api/strategies/:name",
    ...protectMutations,
    asyncHandler(async (req: Request, res: Response) => {
      const name = String(req.params.name || "").trim();
      if (!name) {
        res.status(400).json({ error: "strategy name is required" });
        return;
      }
      try {
        const result = await orchestrator.executeStrategy(name);
        res.json({ status: "ok", ...result });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.toLowerCase().includes("unknown strategy")) {
          res.status(404).json({ error: message });
          return;
        }
        console.error("[Server] Strategy execution failed:", err);
        res.status(500).json({ error: "Strategy execution failed" });
      }
    })
  );

  app.all(
    "/api/tick",
    rateLimitMutations,
    asyncHandler(async (req: Request, res: Response) => {
      const apiToken = process.env.MAMS_API_TOKEN;
      const tickSecret = process.env.TICK_SECRET || process.env.CRON_SECRET;
      if (apiToken || tickSecret) {
        const header = req.header("authorization") || "";
        const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
        const apiKey = (req.header("x-api-key") || "").trim();
        const tickHeader = (req.header("x-tick-secret") || "").trim();
        const querySecret = typeof req.query.secret === "string" ? req.query.secret : "";
        const provided = bearer || apiKey || tickHeader || querySecret;
        const allowed =
          (apiToken && provided === apiToken) ||
          (tickSecret && provided === tickSecret);
        if (!allowed) {
          res.status(401).json({ error: "Unauthorized" });
          return;
        }
      }
      await orchestrator.tickOnce();
      res.json({
        status: "ok",
        mode: orchestrator.running ? "background" : "on-demand",
        iteration: orchestrator.iteration,
        running: orchestrator.running,
        timestamp: new Date().toISOString(),
      });
    })
  );

  app.get("/api/revenue", (_req: Request, res: Response) => {
    const engine = getRevenueEngine();
    res.json({
      total_revenue: engine.totalRevenue,
      totals: engine.getTotals(),
      streams: engine.getStreamPerformance(),
      report: engine.getRevenueReport("daily"),
      note: "Revenue entries are simulated/demo ledger records unless produced by real integrations.",
    });
  });

  app.get("/api/approvals", (_req: Request, res: Response) => {
    res.json({ pending: orchestrator.getPendingApprovals() });
  });

  app.post("/api/approvals/:id/approve", ...protectMutations, (req: Request, res: Response) => {
    const id = String(req.params.id || "");
    const approver = typeof req.body?.approver === "string" ? req.body.approver : "human";
    const reason = typeof req.body?.reason === "string" ? req.body.reason : "";
    const result = orchestrator.resolveApproval(id, true, approver, reason);
    if (!result.ok) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(result);
  });

  app.post("/api/approvals/:id/reject", ...protectMutations, (req: Request, res: Response) => {
    const id = String(req.params.id || "");
    const approver = typeof req.body?.approver === "string" ? req.body.approver : "human";
    const reason = typeof req.body?.reason === "string" ? req.body.reason : "";
    const result = orchestrator.resolveApproval(id, false, approver, reason);
    if (!result.ok) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.json(result);
  });

  // API 404 (must come before SPA catch-all)
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  // SPA/dashboard fallback for non-API routes
  app.get("*", (_req: Request, res: Response) => {
    const indexPath = path.join(publicDir, "index.html");
    if (!fs.existsSync(indexPath)) {
      res.status(500).json({ error: "Dashboard unavailable" });
      return;
    }
    res.sendFile(indexPath);
  });

  // Central error handler
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[Server] Unhandled error:", err);
    res.status(500).json({ error: "Internal server error" });
  });

  return { app, orchestrator };
}

export function startServer(): { app: express.Express; orchestrator: SystemOrchestrator; server: import("http").Server } {
  const { app, orchestrator } = createApp({ startOrchestrator: true });
  const PORT = parsePositiveInt(process.env.PORT, 3000);

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.info(`MAMS Dashboard & Orchestrator listening on http://0.0.0.0:${PORT}`);
  });

  function shutdownGracefully(signal: string) {
    console.info(`[Server] Received ${signal}, shutting down...`);
    try {
      orchestrator.shutdown();
    } catch (err) {
      console.error("[Server] Error during orchestrator shutdown:", err);
    }
    server.close(() => process.exit(0));
    // Failsafe exit.
    setTimeout(() => process.exit(1), 5000).unref();
  }

  process.on("SIGINT", () => shutdownGracefully("SIGINT"));
  process.on("SIGTERM", () => shutdownGracefully("SIGTERM"));

  return { app, orchestrator, server };
}

function isMainModule(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  const resolved = path.resolve(argv1);
  if (import.meta.url === pathToFileURL(resolved).href) return true;
  // Fallback for some runtimes/loaders.
  try {
    return path.resolve(__filename) === resolved;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  startServer();
}
