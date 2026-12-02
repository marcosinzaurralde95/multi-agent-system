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

export class SystemOrchestrator {
  public config: AppConfig;
  public envConfig: EnvConfig;
  public memory: SharedMemory;
  public messageBus: MessageBus;
  public agents: Record<string, BaseAgent> = {};
  public director: DirectorAgent | null = null;

  public running = false;
  public startTime: Date | null = null;

  private mainTimer: ReturnType<typeof setInterval> | null = null;
  private iteration = 0;

  public onAlert?: (alert: Record<string, unknown>) => void;
  public onDashboardUpdate?: (data: Record<string, unknown>) => void;

  constructor() {
    this.config = getConfig();
    this.envConfig = getEnvConfig();
    this.memory = getMemory();
    this.messageBus = getMessageBus();
  }

  initialize(): void {
    console.info("============================================================");
    console.info("MAMS - Matrix Agentic Money System");
    console.info("Initializing autonomous agent system...");
    console.info("============================================================");

    this.initializeDirector();
    this.initializeSpecializedAgents();
    this.registerAllAgents();
    console.info("System initialization complete");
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

    for (const [agentId, status] of Object.entries(agentsSnapshot)) {
      if (status.status === "error") {
        this.handleAlert(`Agent ${agentId} in error state`, "critical");
      }
    }
  }

  private updateDashboard(): void {
    if (!this.director) return;
    const dashboardData = this.director.getDashboardData();
    this.memory.storeShared("dashboard_data", dashboardData, 0.8);
    this.memory.storeShared("revenue_goals", dashboardData.revenue || {}, 0.9);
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
      this.director.receiveReport(agentId, payload.result);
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
    this.memory.storeShared("alerts", list.slice(-100), 0.9);
    if (this.onAlert) {
      this.onAlert(alert);
    }
  }

  private handleApprovalRequired(decision: Record<string, unknown>): string {
    const value = Number(decision.estimated_impact ?? 0);
    if (value < this.config.system.auto_approval_limit) {
      return "approved";
    }
    return "pending";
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
    this.memory.cleanupExpired();
  }

  getSystemStatus(): Record<string, unknown> {
    return {
      running: this.running,
      uptime: this.startTime ? (Date.now() - this.startTime.getTime()) / 1000 : 0,
      agents: Object.fromEntries(
        Object.entries(this.agents).map(([id, agent]) => [
          id,
          { status: agent.status, current_task: agent.currentTask },
        ])
      ),
      revenue_goals: this.director ? this.director.revenueGoals : {},
    };
  }

  createTask(
    taskType: string,
    agentId: string,
    description: string,
    inputData: Record<string, unknown> = {}
  ): string {
    const task = this.messageBus.createTask(
      taskType,
      description,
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
      return { strategy: "content_scale", tasks: 3 };
    }
    if (strategyName === "market_expansion") {
      return {
        strategy: "market_expansion",
        tasks: [
          "Research new market opportunities",
          "Analyze competitor presence",
          "Create localized content",
          "Set up new traffic channels",
        ],
      };
    }
    if (strategyName === "conversion_boost") {
      return {
        strategy: "conversion_boost",
        tasks: [
          "Analyze conversion funnel",
          "A/B test landing pages",
          "Implement upsells",
          "Optimize checkout flow",
        ],
      };
    }
    if (strategyName === "full_growth") {
      if (this.director) {
        return this.director.executeTask("strategic_planning", "Full growth planning", {
          horizon: "90_days",
        });
      }
      return { error: "Director not available" };
    }
    return { error: `Unknown strategy: ${strategyName}` };
  }
}

let _orchestrator: SystemOrchestrator | null = null;

export function getOrchestrator(): SystemOrchestrator {
  if (!_orchestrator) {
    _orchestrator = new SystemOrchestrator();
  }
  return _orchestrator;
}
