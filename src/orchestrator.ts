import {
  AnalystAgent,
  ComplianceAgent,
  CreatorAgent,
  FinanceAgent,
  MarketerAgent,
  QualityAgent,
  ResearcherAgent,
  SalesAgent,
} from "./agents.js";
import { AgentStatus, BaseAgent } from "./baseAgent.js";
import { AppConfig, EnvConfig, getConfig, getEnvConfig } from "./config.js";
import { DirectorAgent } from "./director.js";
import { getMemory, SharedMemory } from "./memory.js";
import { getMessageBus, MessageBus } from "./messageBus.js";
import { getRevenueEngine } from "./revenue.js";
import { getPersistence, isPromise } from "./persistence.js";

export class SystemOrchestrator {
  public config: AppConfig;
  public envConfig: EnvConfig;
  public memory: SharedMemory;
  public messageBus: MessageBus;
  public agents: Record<string, BaseAgent> = {};
  public director: DirectorAgent | null = null;

  public running = false;
  public initialized = false;
  public startTime: Date | null = null;

  private mainTimer: ReturnType<typeof setInterval> | null = null;
  public iteration = 0;
  private tasksRehydrated = false;

  public onAlert?: (alert: Record<string, unknown>) => void;
  public onDashboardUpdate?: (data: Record<string, unknown>) => void;

  constructor() {
    this.config = getConfig();
    this.envConfig = getEnvConfig();
    this.memory = getMemory();
    this.messageBus = getMessageBus();
  }

  initialize(): void {
    if (this.initialized) return;
    console.info("============================================================");
    console.info("MAMS - Matrix Agentic Money System");
    console.info("Initializing autonomous agent system...");
    console.info("============================================================");

    this.initializeDirector();
    this.initializeSpecializedAgents();
    this.registerAllAgents();
    this.loadPersistedAlerts();
    this.loadPersistedSnapshots();
    this.initialized = true;
    console.info("System initialization complete");
  }

  private loadPersistedAlerts(): void {
    try {
      const result = getPersistence().loadAlerts(100);
      const apply = (rows: Array<{ timestamp: string; severity: string; message: string }>) => {
        const alerts = rows.map((r) => ({
          timestamp: r.timestamp,
          severity: r.severity,
          message: r.message,
        }));
        if (alerts.length > 0) {
          this.memory.storeShared("alerts", alerts, 0.9);
        }
      };
      if (isPromise(result)) {
        void result.then(apply).catch((err) => {
          console.warn("[Orchestrator] Could not load persisted alerts:", err);
        });
        return;
      }
      apply(result);
    } catch (err) {
      console.warn("[Orchestrator] Could not load persisted alerts:", err);
    }
  }

  private loadPersistedSnapshots(): void {
    try {
      const p = getPersistence();
      const a = p.loadSnapshot<Record<string, Record<string, unknown>>>("agent_status");
      const b = p.loadSnapshot<Record<string, unknown>>("revenue_goals");
      const c = p.loadSnapshot<Record<string, unknown>>("dashboard_data");
      const apply = (
        agentStatus: Record<string, Record<string, unknown>> | null,
        revenueGoals: Record<string, unknown> | null,
        dashboardData: Record<string, unknown> | null
      ) => {
        if (agentStatus) this.memory.storeShared("agent_status", agentStatus, 0.8);
        if (revenueGoals) this.memory.storeShared("revenue_goals", revenueGoals, 0.9);
        if (dashboardData) this.memory.storeShared("dashboard_data", dashboardData, 0.8);
      };
      if (isPromise(a) || isPromise(b) || isPromise(c)) {
        void Promise.all([Promise.resolve(a), Promise.resolve(b), Promise.resolve(c)])
          .then(([ra, rb, rc]) => apply(ra, rb, rc))
          .catch((err) => console.warn("[Orchestrator] Could not load persisted snapshots:", err));
        return;
      }
      apply(a, b, c);
    } catch (err) {
      console.warn("[Orchestrator] Could not load persisted snapshots:", err);
    }
  }

  private initializeDirector(): void {
    this.director = new DirectorAgent({
      auto_approval_limit: this.config.system.auto_approval_limit,
      human_approval_limit: this.config.system.require_human_approval_above,
    });
    this.director.onAlert = (msg, sev) => this.handleAlert(msg, sev);
    this.director.onApprovalRequired = (dec) => this.handleApprovalRequired(dec);
    this.agents.director = this.director;
  }

  private initializeSpecializedAgents(): void {
    const classes: Record<string, new (cfg: Record<string, unknown>) => BaseAgent> = {
      researcher: ResearcherAgent,
      creator: CreatorAgent,
      marketer: MarketerAgent,
      sales: SalesAgent,
      analyst: AnalystAgent,
      quality: QualityAgent,
      compliance: ComplianceAgent,
      finance: FinanceAgent,
    };

    for (const [agentId, AgentClass] of Object.entries(classes)) {
      const agentConfig =
        (this.config[agentId as keyof AppConfig] as Record<string, unknown>) || {};
      const agent = new AgentClass(agentConfig);
      agent.onTaskCompleted = (id, payload) => this.onAgentTaskCompleted(id, payload);
      agent.onError = (err) => this.onAgentError(agentId, err);
      this.agents[agentId] = agent;
    }
  }

  private registerAllAgents(): void {
    for (const [agentId, agent] of Object.entries(this.agents)) {
      this.messageBus.registerAgent(agentId, agent.agentType, agent.getCapabilities());
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startTime = new Date();

    for (const agent of Object.values(this.agents)) {
      agent.start();
    }

    this.rehydrateOnce();

    // Populate initial health + dashboard state immediately
    this.systemHealthCheck();
    this.updateDashboard();

    this.mainTimer = setInterval(() => {
      if (!this.running) return;
      try {
        this.iteration += 1;
        if (this.iteration % 5 === 0) {
          this.systemHealthCheck();
          this.updateDashboard();
        }
        if (this.iteration % 20 === 0) {
          this.pruneState();
        }
        if (this.iteration % 10 === 0) {
          this.logHeartbeat(this.iteration);
        }
      } catch (err) {
        console.error("[Orchestrator] Main loop error:", err);
        this.handleAlert(`System error: ${String(err)}`, "critical");
      }
    }, 3000);

    console.info("[Orchestrator] SYSTEM STARTED - Running in autonomous mode");
  }

  private pruneState(): void {
    const removedExpired = this.memory.cleanupExpired();
    const prunedTasks = this.messageBus.pruneCompletedTasks(500);
    try {
      const r = getPersistence().pruneAlerts(500);
      if (isPromise(r)) void r.catch((err) => console.warn("[Orchestrator] Could not prune persisted alerts:", err));
    } catch (err) {
      console.warn("[Orchestrator] Could not prune persisted alerts:", err);
    }
    if (removedExpired > 0 || prunedTasks > 0) {
      console.debug(
        `[Orchestrator] Pruned state: expired_memory=${removedExpired}, tasks=${prunedTasks}`
      );
    }
  }

  private systemHealthCheck(): void {
    const uptimeSeconds = this.startTime
      ? (Date.now() - this.startTime.getTime()) / 1000
      : 0;

    const agentsSnapshot: Record<string, Record<string, unknown>> = {};
    for (const [agentId, agent] of Object.entries(this.agents)) {
      agentsSnapshot[agentId] = {
        status: agent.status,
        current_task: agent.currentTask,
        metrics: { ...agent.metrics },
      };
    }

    const health = {
      timestamp: new Date().toISOString(),
      uptime_seconds: uptimeSeconds,
      agents: agentsSnapshot,
      memory: this.memory.getStats(),
      message_bus: this.messageBus.getStats(),
    };

    const ts = Math.floor(Date.now() / 1000);
    this.memory.storeShared("system_health", health);
    this.memory.storeShared(`system_health:${ts}`, health, 0.7);
    this.memory.storeShared("agent_status", agentsSnapshot, 0.8);
    try {
      const p = getPersistence();
      const r1 = p.saveSnapshot("system_health", health);
      const r2 = p.saveSnapshot("agent_status", agentsSnapshot);
      if (isPromise(r1)) void r1.catch((err) => console.warn("[Orchestrator] Could not persist health snapshot:", err));
      if (isPromise(r2)) void r2.catch((err) => console.warn("[Orchestrator] Could not persist agent snapshot:", err));
    } catch (err) {
      console.warn("[Orchestrator] Could not persist health snapshots:", err);
    }

    for (const [agentId, status] of Object.entries(agentsSnapshot)) {
      if (status.status === AgentStatus.ERROR) {
        this.handleAlert(`Agent ${agentId} in error state`, "critical");
      }
    }
  }

  private updateDashboard(): void {
    if (!this.director) return;
    const dashboardData = this.director.getDashboardData();
    // Keep revenue in sync with the canonical ledger, not just director snapshots.
    const revenueTotals = getRevenueEngine().getTotals();
    const revenue = (dashboardData.revenue as Record<string, unknown>) || {};
    revenue.daily = revenueTotals.daily;
    revenue.weekly = revenueTotals.weekly;
    revenue.monthly = revenueTotals.monthly;
    revenue.total_recorded = revenueTotals.total;
    revenue.source = "revenue_engine_ledger";
    dashboardData.revenue = revenue;

    this.memory.storeShared("dashboard_data", dashboardData, 0.8);
    this.memory.storeShared("revenue_goals", revenue, 0.9);
    try {
      const p = getPersistence();
      const r1 = p.saveSnapshot("dashboard_data", dashboardData);
      const r2 = p.saveSnapshot("revenue_goals", revenue);
      if (isPromise(r1)) void r1.catch((err) => console.warn("[Orchestrator] Could not persist dashboard snapshot:", err));
      if (isPromise(r2)) void r2.catch((err) => console.warn("[Orchestrator] Could not persist revenue snapshot:", err));
    } catch (err) {
      console.warn("[Orchestrator] Could not persist dashboard snapshots:", err);
    }
    if (this.onDashboardUpdate) {
      this.onDashboardUpdate(dashboardData);
    }
  }

  private logHeartbeat(iteration: number): void {
    const active = Object.values(this.agents).filter(
      (a) => a.status === AgentStatus.WORKING
    ).length;
    const totalTasks = Object.values(this.agents).reduce(
      (sum, a) => sum + a.metrics.tasks_completed,
      0
    );
    console.debug(
      `[Orchestrator] Heartbeat #${iteration} | Active: ${active}/${
        Object.keys(this.agents).length
      } agents | Tasks completed: ${totalTasks}`
    );
  }

  private onAgentTaskCompleted(
    agentId: string,
    payload: { task_id: string; task_type: string; result: Record<string, unknown> }
  ): void {
    this.memory.storeShared(`task_result:${agentId}:${payload.task_id}`, payload, 0.75);
    if (this.director) {
      this.director.receiveReport(agentId, {
        ...payload.result,
        task_type: payload.task_type,
      });
    }
  }

  private onAgentError(agentId: string, error: unknown): void {
    this.handleAlert(`Agent ${agentId} error: ${String(error)}`, "error");
  }

  handleAlert(message: string, severity = "info"): void {
    const alert = {
      timestamp: new Date().toISOString(),
      severity,
      message,
    };
    this.memory.storeShared(`alert:${Math.floor(Date.now() / 1000)}`, alert, 0.9);
    const alerts = this.memory.retrieve<Array<Record<string, unknown>>>("alerts", []);
    const list = Array.isArray(alerts) ? [...alerts, alert] : [alert];
    const trimmed = list.slice(-100);
    this.memory.storeShared("alerts", trimmed, 0.9);
    try {
      const r = getPersistence().saveAlert(alert);
      if (isPromise(r)) void r.catch((err) => console.warn("[Orchestrator] Could not persist alert:", err));
    } catch (err) {
      console.warn("[Orchestrator] Could not persist alert:", err);
    }
    if (this.onAlert) {
      this.onAlert(alert);
    }
  }

  private handleApprovalRequired(decision: Record<string, unknown>): void {
    // Notification only. Resolution happens via Director.resolveApproval() / API.
    const id = String(decision.id ?? "");
    const impact = Number(decision.estimated_impact ?? 0);
    this.handleAlert(
      `Decision ${id} requires human approval (estimated impact: ${impact})`,
      "warning"
    );
  }

  private rehydrateOnce(): void {
    if (this.tasksRehydrated) return;
    const recovered = this.messageBus.rehydratePendingTasks();
    this.tasksRehydrated = true;
    if (recovered > 0) {
      console.info(`[Orchestrator] Re-dispatched ${recovered} pending task(s) from persistence`);
    }
  }

  /**
   * Run one orchestration pass (drain agent queues + refresh health/dashboard).
   * Useful for serverless environments where background intervals are not reliable.
   */
  async tickOnce(): Promise<void> {
    if (!this.initialized) this.initialize();
    this.rehydrateOnce();
    for (const agent of Object.values(this.agents)) {
      await agent.drainOnce();
    }
    this.iteration += 1;
    this.systemHealthCheck();
    this.updateDashboard();
    if (this.iteration % 20 === 0) {
      this.pruneState();
    }
  }

  shutdown(): void {
    this.running = false;
    if (this.mainTimer) {
      clearInterval(this.mainTimer);
      this.mainTimer = null;
    }
    for (const agent of Object.values(this.agents)) {
      try {
        agent.stop();
      } catch (err) {
        console.error("[Orchestrator] Error stopping agent:", err);
      }
    }
    this.pruneState();
  }

  getSystemStatus(): Record<string, unknown> {
    const revenue = getRevenueEngine().getTotals();
    return {
      running: this.running,
      uptime: this.startTime ? (Date.now() - this.startTime.getTime()) / 1000 : 0,
      agents: Object.fromEntries(
        Object.entries(this.agents).map(([id, agent]) => [
          id,
          { status: agent.status, current_task: agent.currentTask },
        ])
      ),
      revenue_goals: {
        daily: { target: this.config.revenue_targets.daily, current: revenue.daily },
        weekly: { target: this.config.revenue_targets.weekly, current: revenue.weekly },
        monthly: { target: this.config.revenue_targets.monthly, current: revenue.monthly },
        total_recorded: revenue.total,
        source: "revenue_engine_ledger",
      },
    };
  }

  createTask(
    taskType: string,
    agentId: string,
    description: string,
    inputData: Record<string, unknown> = {}
  ): string {
    if (!this.agents[agentId]) {
      throw new Error(`Unknown agent_id: ${agentId}`);
    }
    const normalizedTaskType = String(taskType || "").trim();
    if (!normalizedTaskType) {
      throw new Error("task_type is required");
    }

    const task = this.messageBus.createTask(
      normalizedTaskType,
      String(description || normalizedTaskType),
      agentId,
      undefined,
      null,
      inputData
    );
    return task.id;
  }

  async executeStrategy(strategyName: string): Promise<Record<string, unknown>> {
    if (strategyName === "content_scale") {
      this.createTask("scan_trends", "researcher", "Find trending topics for content", {
        depth: "comprehensive",
      });
      this.createTask("create_blog_post", "creator", "Create blog posts from research", {
        count: 10,
      });
      this.createTask(
        "social_distribution",
        "marketer",
        "Distribute content across channels"
      );
      return { strategy: "content_scale", tasks: 3, status: "dispatched" };
    }
    if (strategyName === "market_expansion") {
      this.createTask("scan_trends", "researcher", "Research new market opportunities", {
        depth: "market",
      });
      this.createTask("competitor_analysis", "researcher", "Analyze competitor presence", {});
      this.createTask("create_social_content", "creator", "Create localized content", {
        count: 5,
      });
      this.createTask("social_distribution", "marketer", "Set up new traffic channels", {});
      return { strategy: "market_expansion", tasks: 4, status: "dispatched" };
    }
    if (strategyName === "conversion_boost") {
      this.createTask("funnel_analysis", "sales", "Analyze conversion funnel", {});
      this.createTask("performance_report", "analyst", "Analyze landing page performance", {});
      this.createTask("optimize_conversion", "sales", "Implement upsells and optimize checkout", {});
      return { strategy: "conversion_boost", tasks: 3, status: "dispatched" };
    }
    if (strategyName === "full_growth") {
      if (this.director) {
        return this.director.executeTask("strategic_planning", "Full growth planning", {
          horizon: "90_days",
        });
      }
      throw new Error("Director not available");
    }
    throw new Error(`Unknown strategy: ${strategyName}`);
  }

  getPendingApprovals(): Array<Record<string, unknown>> {
    return this.director ? this.director.getPendingApprovals() : [];
  }

  resolveApproval(
    decisionId: string,
    approved: boolean,
    approver = "human",
    reason = ""
  ): { ok: boolean; status: string; error?: string } {
    if (!this.director) {
      return { ok: false, status: "unavailable", error: "Director not available" };
    }
    return this.director.resolveApproval(decisionId, approved, approver, reason);
  }
}

let _orchestrator: SystemOrchestrator | null = null;

export function getOrchestrator(): SystemOrchestrator {
  if (!_orchestrator) {
    _orchestrator = new SystemOrchestrator();
  }
  return _orchestrator;
}

export function resetOrchestratorForTests(): void {
  if (_orchestrator) {
    try {
      _orchestrator.shutdown();
    } catch {
      // ignore
    }
  }
  _orchestrator = null;
}
