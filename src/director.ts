import crypto from "node:crypto";
import { AgentCapability, BaseAgent } from "./baseAgent.js";
import { getConfig } from "./config.js";
import { getRevenueEngine } from "./revenue.js";
import { getPersistence, isPromise } from "./persistence.js";
import type { PersistedDecision } from "./persistence.js";
import { MessagePriority } from "./messageBus.js";

function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function stableScore(seed: string, low = 1, high = 10): number {
  const digest = crypto.createHash("sha256").update(seed, "utf8").digest("hex");
  const value = parseInt(digest.slice(0, 8), 16);
  return low + (value % (high - low + 1));
}

export class RevenueGoal {
  public target: number;
  public current: number;
  public period: string;
  public progress = 0;
  public on_track = false;

  constructor(target: number, current: number, period: string) {
    this.target = target;
    this.current = current;
    this.period = period;
    this.update(current);
  }

  update(current: number): void {
    this.current = Math.max(0, current);
    this.progress = this.target > 0 ? (this.current / this.target) * 100 : 0;
    this.on_track = this.progress >= 50;
  }
}

export interface Decision {
  id: string;
  decision_type: string;
  description: string;
  agents_involved: string[];
  estimated_impact: number;
  estimated_cost: number;
  status: string;
  created_at: Date;
  decided_at?: Date;
  decided_by?: string;
  reason?: string;
  result?: Record<string, unknown>;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
}

export class DirectorAgent extends BaseAgent {
  public currentStrategy: Record<string, unknown> = {};
  public activeCampaigns: string[] = [];
  public pendingDecisions: Decision[] = [];
  public completedDecisions: Decision[] = [];
  public revenueGoals: Record<"daily" | "weekly" | "monthly", RevenueGoal>;

  public dailySpend = 0;
  private lastBudgetReset = new Date().toISOString().slice(0, 10);
  public maxDailyBudget: number;
  public killSwitch: boolean;

  public autoApprovalLimit: number;
  public humanApprovalLimit: number;

  public onApprovalRequired?: (decision: Record<string, unknown>) => string | void;
  public onAlert?: (message: string, severity: string) => void;

  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "director",
      agentType: "director",
      name: "Director Agent (CEO)",
      description: "Chief Executive Orchestrator",
      capabilities: [AgentCapability.ANALYZE_DATA, AgentCapability.COMMUNICATION],
      config,
    });

    const cfg = getConfig();
    this.revenueGoals = {
      daily: new RevenueGoal(cfg.revenue_targets.daily, 0, "daily"),
      weekly: new RevenueGoal(cfg.revenue_targets.weekly, 0, "weekly"),
      monthly: new RevenueGoal(cfg.revenue_targets.monthly, 0, "monthly"),
    };

    this.maxDailyBudget = cfg.system.max_daily_budget;
    this.killSwitch = cfg.system.emergency_kill_switch;
    this.autoApprovalLimit = Number(config.auto_approval_limit ?? cfg.system.auto_approval_limit ?? 100);
    this.humanApprovalLimit = Number(
      config.human_approval_limit ?? cfg.system.require_human_approval_above ?? 1000
    );

    this.loadFromPersistence();
  }

  private loadFromPersistence(): void {
    try {
      const result = getPersistence().loadDecisions();
      const apply = (rows: PersistedDecision[]) => {
        this.pendingDecisions = [];
        this.completedDecisions = [];
        for (const row of rows) {
          const decision: Decision = {
            id: row.id,
            decision_type: row.decision_type,
            description: row.description,
            agents_involved: safeJsonParse<string[]>(row.agents_involved_json, []),
            estimated_impact: row.estimated_impact,
            estimated_cost: row.estimated_cost,
            status: row.status,
            created_at: new Date(row.created_at),
            decided_at: row.decided_at ? new Date(row.decided_at) : undefined,
            decided_by: row.decided_by ?? undefined,
            reason: row.reason ?? undefined,
            result: row.result_json ? safeJsonParse<Record<string, unknown>>(row.result_json, {}) : undefined,
          };
          if (decision.status === "pending" || decision.status === "awaiting_human_approval") {
            this.pendingDecisions.push(decision);
          } else {
            this.completedDecisions.push(decision);
          }
        }
      };
      if (isPromise(result)) {
        void result.then(apply).catch((err) => {
          console.warn("[Director] Could not load persisted decisions:", err);
        });
        return;
      }
      apply(result);
    } catch (err) {
      console.warn("[Director] Could not load persisted decisions:", err);
    }
  }

  private persistDecision(decision: Decision): void {
    try {
      const r = getPersistence().saveDecision({
        id: decision.id,
        decision_type: decision.decision_type,
        description: decision.description,
        agents_involved_json: JSON.stringify(decision.agents_involved || []),
        estimated_impact: decision.estimated_impact,
        estimated_cost: decision.estimated_cost,
        status: decision.status,
        created_at: decision.created_at.toISOString(),
        decided_at: decision.decided_at ? decision.decided_at.toISOString() : null,
        decided_by: decision.decided_by ?? null,
        reason: decision.reason ?? null,
        result_json: decision.result ? JSON.stringify(decision.result) : null,
      });
      if (isPromise(r)) void r.catch((err) => console.warn("[Director] Could not persist decision:", err));
    } catch (err) {
      console.warn("[Director] Could not persist decision:", err);
    }
  }

  async executeTask(
    taskType: string,
    description: string,
    inputData: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    let ruleResult: Record<string, unknown>;
    switch (taskType) {
      case "strategic_planning":
        ruleResult = this.strategicPlanning(inputData);
        break;
      case "resource_allocation":
        ruleResult = this.resourceAllocation(inputData);
        break;
      case "opportunity_evaluation":
        ruleResult = this.evaluateOpportunity(inputData);
        break;
      case "campaign_orchestration":
        ruleResult = this.orchestrateCampaign(inputData);
        break;
      case "performance_review":
        ruleResult = this.performanceReview(inputData);
        break;
      case "risk_assessment":
        ruleResult = this.riskAssessment();
        break;
      case "agent_coordination":
        ruleResult = this.coordinateAgents(inputData);
        break;
      case "revenue_optimization":
        ruleResult = this.optimizeRevenue();
        break;
      default:
        ruleResult = { status: "completed", message: "Director task completed" };
        break;
    }
    return this.enrichWithLlm(taskType, description, inputData, ruleResult);
  }

  private strategicPlanning(inputData: Record<string, unknown>): Record<string, unknown> {
    const horizon = String(inputData.horizon || "90_days");
    const focusAreas = [
      {
        area: "content_scale",
        action: "Increase content production and distribution cadence",
        agent: "creator",
        kpi: "articles_per_week",
        target: 14,
      },
      {
        area: "funnel_conversion",
        action: "Optimize lead funnel and checkout flow",
        agent: "sales",
        kpi: "conversion_rate",
        target: 3.0,
      },
      {
        area: "channel_efficiency",
        action: "Prioritize channels with highest ROI",
        agent: "marketer",
        kpi: "roas",
        target: 2.5,
      },
    ];

    const strategy = {
      id: makeId("strategy"),
      horizon,
      focus_areas: focusAreas,
      created_at: new Date().toISOString(),
    };
    this.currentStrategy = strategy;
    this.memory.storeShared("current_strategy", strategy, 0.9);
    this.assignStrategyTasks(strategy);
    return {
      strategy_id: strategy.id,
      focus_areas: focusAreas,
      tasks_created: focusAreas.length,
    };
  }

  private resourceAllocation(inputData: Record<string, unknown>): Record<string, unknown> {
    const totalBudget = Number(inputData.budget ?? 500);
    if (!Number.isFinite(totalBudget) || totalBudget < 0) {
      return { error: "budget must be a non-negative number" };
    }
    const priorities = Array.isArray(inputData.priorities) && inputData.priorities.length > 0
      ? (inputData.priorities as Array<Record<string, unknown>>)
      : [{ agent: "marketer" }, { agent: "creator" }, { agent: "sales" }];

    const weighted: Array<Record<string, unknown>> = [];
    let remaining = totalBudget;
    priorities.forEach((priority, index) => {
      const weight = index === 0 ? 0.45 : 0.275;
      const amount = Math.round(totalBudget * weight * 100) / 100;
      remaining -= amount;
      weighted.push({
        agent: priority.agent || "unknown",
        amount,
        tasks: priority.tasks || [],
      });
    });

    return {
      allocation: {
        distribution: weighted,
        reserve: Math.round(Math.max(remaining, 0) * 100) / 100,
      },
      total_budget: totalBudget,
    };
  }

  private evaluateOpportunity(inputData: Record<string, unknown>): Record<string, unknown> {
    const opportunity = inputData.opportunity || {};
    const seed = JSON.stringify(opportunity);
    const scores = {
      market_size: stableScore(`${seed}market`),
      competition: stableScore(`${seed}competition`),
      timing: stableScore(`${seed}timing`),
      resources_available: stableScore(`${seed}resources`),
      monetization_potential: stableScore(`${seed}monetization`),
    };
    const values = Object.values(scores);
    const overallScore =
      Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100;
    const estimatedImpact = Math.round(overallScore * 500 * 100) / 100;

    const decision: Decision = {
      id: makeId("opp"),
      decision_type: "opportunity",
      description: String(opportunity),
      agents_involved: ["researcher", "creator"],
      estimated_impact: estimatedImpact,
      estimated_cost: 0,
      status: "pending",
      created_at: new Date(),
    };

    this.pendingDecisions.push(decision);
    this.resolveDecision(decision);
    this.persistDecision(decision);

    return {
      decision_id: decision.id,
      scores,
      overall_score: overallScore,
      estimated_impact: estimatedImpact,
      decision: decision.status === "approved" ? "pursue" : decision.status === "awaiting_human_approval" ? "awaiting_human_approval" : "defer",
      status: decision.status,
    };
  }

  private orchestrateCampaign(inputData: Record<string, unknown>): Record<string, unknown> {
    const campaignName = String(inputData.name || "Campaign");
    const campaignId = makeId("campaign");
    const plan: Array<[string, string]> = [
      ["researcher", "scan_trends"],
      ["creator", "create_blog_post"],
      ["marketer", "social_distribution"],
      ["sales", "optimize_conversion"],
      ["analyst", "performance_report"],
    ];

    for (const [agentId, taskType] of plan) {
      this.messageBus.createTask(
        taskType,
        `${campaignName}: ${taskType}`,
        agentId,
        MessagePriority.HIGH,
        null,
        { campaign_id: campaignId, campaign_name: campaignName },
        { campaign_id: campaignId }
      );
    }

    this.activeCampaigns.push(campaignId);
    return {
      campaign_id: campaignId,
      name: campaignName,
      tasks_dispatched: plan.length,
    };
  }

  private performanceReview(inputData: Record<string, unknown>): Record<string, unknown> {
    const period = String(inputData.period || "weekly");
    const agentsStatus = this.messageBus.getAgentStatus();
    const online = Object.values(agentsStatus).filter((a) => a.status === "online").length;
    const totals = getRevenueEngine().getTotals();
    return {
      period,
      generated_at: new Date().toISOString(),
      agents_online: online,
      active_campaigns: this.activeCampaigns.length,
      revenue: {
        daily: totals.daily,
        weekly: totals.weekly,
        monthly: totals.monthly,
        total: totals.total,
      },
    };
  }

  private riskAssessment(): Record<string, unknown> {
    const risks = [
      { category: "Market", risk: "Traffic volatility", score: 6, mitigation: "Diversify channels" },
      { category: "Operational", risk: "Task queue saturation", score: 4, mitigation: "Scale workers" },
      { category: "Financial", risk: "Low conversion efficiency", score: 5, mitigation: "Optimize funnel" },
    ];
    const highPriority = risks.filter((r) => r.score >= 6);
    const avg = risks.reduce((sum, r) => sum + r.score, 0) / risks.length;
    return {
      risks_identified: risks.length,
      high_priority_risks: highPriority,
      overall_risk_score: Math.round(avg * 100) / 100,
    };
  }

  private coordinateAgents(inputData: Record<string, unknown>): Record<string, unknown> {
    const taskDescription = String(inputData.task || "Collaborative objective");
    const agentIds = Array.isArray(inputData.agents)
      ? (inputData.agents as string[])
      : ["researcher", "creator", "marketer"];
    const collaborationId = makeId("collab");

    for (const agentId of agentIds) {
      this.messageBus.createTask(
        "collaborative",
        taskDescription,
        agentId,
        MessagePriority.HIGH,
        null,
        { collaboration_id: collaborationId, objective: taskDescription }
      );
    }
    return {
      collaboration_id: collaborationId,
      agents_coordinated: agentIds.length,
    };
  }

  private optimizeRevenue(): Record<string, unknown> {
    const totals = getRevenueEngine().getTotals();
    const current = totals.monthly;
    const initiatives = [
      { area: "pricing", action: "Review offer packaging", impact_estimate: 800 },
      { area: "retention", action: "Email reactivation flow", impact_estimate: 500 },
      { area: "acquisition", action: "Focus high-intent channels", impact_estimate: 900 },
    ];
    const totalImpact = initiatives.reduce((sum, i) => sum + i.impact_estimate, 0);
    return {
      current_monthly_revenue: current,
      projected_monthly_revenue: current + totalImpact,
      initiatives,
    };
  }

  private assignStrategyTasks(strategy: { focus_areas: Array<Record<string, unknown>> }): void {
    for (const focus of strategy.focus_areas) {
      this.messageBus.createTask(
        "strategy_execution",
        `Execute: ${focus.action}`,
        String(focus.agent),
        MessagePriority.HIGH,
        null,
        { focus_area: focus }
      );
    }
  }

  private resolveDecision(decision: Decision): void {
    if (decision.status !== "pending") return;

    if (this.killSwitch) {
      this.blockDecision(decision, "blocked_by_killswitch", "Emergency kill switch is enabled");
      return;
    }

    this.resetDailyBudgetIfNeeded();

    if (decision.estimated_impact > this.humanApprovalLimit) {
      decision.status = "awaiting_human_approval";
      this.persistDecision(decision);
      if (this.onApprovalRequired) {
        this.onApprovalRequired({
          id: decision.id,
          subject: decision.description,
          estimated_impact: decision.estimated_impact,
          status: decision.status,
        });
      }
      return;
    }

    // Within human-approval threshold: auto-approve if within budget.
    this.autoApprove(decision);
  }

  private resetDailyBudgetIfNeeded(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today > this.lastBudgetReset) {
      this.dailySpend = 0;
      this.lastBudgetReset = today;
    }
  }

  private blockDecision(decision: Decision, status: string, reason: string): void {
    decision.status = status;
    decision.decided_at = new Date();
    decision.reason = reason;
    this.completedDecisions.push(decision);
    this.pendingDecisions = this.pendingDecisions.filter((d) => d.id !== decision.id);
    this.persistDecision(decision);
  }

  private autoApprove(decision: Decision): void {
    if (decision.status !== "pending") return;

    if (this.killSwitch) {
      this.blockDecision(decision, "blocked_by_killswitch", "Emergency kill switch is enabled");
      return;
    }

    this.resetDailyBudgetIfNeeded();

    if (this.dailySpend + decision.estimated_cost > this.maxDailyBudget) {
      this.blockDecision(decision, "blocked_by_budget", "Daily budget limit exceeded");
      return;
    }

    decision.status = "approved";
    decision.decided_at = new Date();
    decision.decided_by = "system";
    this.dailySpend += decision.estimated_cost;
    this.completedDecisions.push(decision);
    this.pendingDecisions = this.pendingDecisions.filter((d) => d.id !== decision.id);
    this.persistDecision(decision);
  }

  resolveApproval(
    decisionId: string,
    approved: boolean,
    approver = "human",
    reason = ""
  ): { ok: boolean; status: string; error?: string } {
    const decision = this.pendingDecisions.find((d) => d.id === decisionId);
    if (!decision) {
      return { ok: false, status: "not_found", error: `Decision not found: ${decisionId}` };
    }

    if (approved) {
      if (this.killSwitch) {
        this.blockDecision(decision, "blocked_by_killswitch", "Emergency kill switch is enabled");
        return { ok: true, status: decision.status };
      }
      this.resetDailyBudgetIfNeeded();
      if (this.dailySpend + decision.estimated_cost > this.maxDailyBudget) {
        this.blockDecision(decision, "blocked_by_budget", "Daily budget limit exceeded");
        return { ok: true, status: decision.status };
      }
      decision.status = "approved";
      decision.decided_at = new Date();
      decision.decided_by = approver;
      decision.reason = reason || undefined;
      this.dailySpend += decision.estimated_cost;
      this.completedDecisions.push(decision);
      this.pendingDecisions = this.pendingDecisions.filter((d) => d.id !== decision.id);
      this.persistDecision(decision);
      return { ok: true, status: decision.status };
    }

    decision.status = "rejected";
    decision.decided_at = new Date();
    decision.decided_by = approver;
    decision.reason = reason || undefined;
    this.completedDecisions.push(decision);
    this.pendingDecisions = this.pendingDecisions.filter((d) => d.id !== decision.id);
    this.persistDecision(decision);
    return { ok: true, status: decision.status };
  }

  protected agentLoop(): void {
    this.updateRevenueTracking();
    this.checkPendingDecisions();
    this.monitorAgentHealth();
  }

  private updateRevenueTracking(): void {
    // Canonical source of truth: the RevenueEngine ledger (real recorded entries).
    const totals = getRevenueEngine().getTotals();
    this.revenueGoals.daily.update(totals.daily);
    this.revenueGoals.weekly.update(totals.weekly);
    this.revenueGoals.monthly.update(totals.monthly);

    this.memory.storeShared(
      "revenue_goals",
      {
        daily: {
          target: this.revenueGoals.daily.target,
          current: this.revenueGoals.daily.current,
          progress: this.revenueGoals.daily.progress,
          on_track: this.revenueGoals.daily.on_track,
        },
        weekly: {
          target: this.revenueGoals.weekly.target,
          current: this.revenueGoals.weekly.current,
          progress: this.revenueGoals.weekly.progress,
          on_track: this.revenueGoals.weekly.on_track,
        },
        monthly: {
          target: this.revenueGoals.monthly.target,
          current: this.revenueGoals.monthly.current,
          progress: this.revenueGoals.monthly.progress,
          on_track: this.revenueGoals.monthly.on_track,
        },
        total_recorded: totals.total,
        source: "revenue_engine_ledger",
        updated_at: new Date().toISOString(),
      },
      0.9
    );
  }

  private checkPendingDecisions(): void {
    for (const decision of [...this.pendingDecisions]) {
      if (decision.status === "awaiting_human_approval") {
        continue; // already escalated; do not spam
      }
      this.resolveDecision(decision);
    }
  }

  private monitorAgentHealth(): void {
    const agentStatus = this.messageBus.getAgentStatus();
    for (const [agentId, status] of Object.entries(agentStatus)) {
      if (status.status === "offline" && this.onAlert) {
        this.onAlert(`Agent ${agentId} is offline`, "warning");
      }

      // Detect stale heartbeats (agent registered but no heartbeat for > 2 minutes).
      const last = status.last_heartbeat instanceof Date
        ? status.last_heartbeat.getTime()
        : Date.parse(String(status.last_heartbeat));
      if (Number.isFinite(last) && Date.now() - last > 2 * 60 * 1000 && this.onAlert) {
        this.onAlert(`Agent ${agentId} heartbeat is stale`, "warning");
      }
    }
  }

  receiveReport(agentId: string, report: Record<string, unknown>): void {
    this.memory.storeShared(
      `report:${agentId}:${Date.now()}`,
      report,
      0.8
    );

    const reportedRevenue = Number(report.revenue_generated ?? report.revenue ?? 0);
    if (Number.isFinite(reportedRevenue) && reportedRevenue > 0) {
      // Record into the canonical ledger. Goals are refreshed from the ledger.
      getRevenueEngine().record({
        stream: String(report.revenue_stream ?? "services"),
        source: String(report.source ?? agentId),
        amount: reportedRevenue,
        metadata: {
          agent_id: agentId,
          task_type: report.task_type,
          simulated: true,
        },
      });
      this.updateRevenueTracking();
    }
  }

  broadcastDirective(directive: string, data: Record<string, unknown> = {}): void {
    this.messageBus.sendBroadcast(this.agentId, directive, data, MessagePriority.HIGH);
  }

  getDashboardData(): Record<string, unknown> {
    const agents = this.messageBus.getAgentStatus();
    const online = Object.values(agents).filter((a) => a.status === "online").length;
    const totals = getRevenueEngine().getTotals();

    return {
      revenue: {
        daily: this.revenueGoals.daily.current,
        daily_target: this.revenueGoals.daily.target,
        daily_progress: this.revenueGoals.daily.progress,
        weekly: this.revenueGoals.weekly.current,
        weekly_target: this.revenueGoals.weekly.target,
        monthly: this.revenueGoals.monthly.current,
        monthly_target: this.revenueGoals.monthly.target,
        total_recorded: totals.total,
        source: "revenue_engine_ledger",
      },
      agents: {
        total: Object.keys(agents).length,
        online,
        performance: agents,
      },
      campaigns: { active: this.activeCampaigns.length },
      decisions: {
        pending: this.pendingDecisions.length,
        awaiting_human_approval: this.pendingDecisions.filter(
          (d) => d.status === "awaiting_human_approval"
        ).length,
        completed: this.completedDecisions.length,
      },
      alerts: this.getActiveAlerts(),
    };
  }

  getPendingApprovals(): Array<Record<string, unknown>> {
    return this.pendingDecisions
      .filter((d) => d.status === "awaiting_human_approval")
      .map((d) => ({
        id: d.id,
        type: d.decision_type,
        description: d.description,
        estimated_impact: d.estimated_impact,
        estimated_cost: d.estimated_cost,
        created_at: d.created_at.toISOString(),
        status: d.status,
      }));
  }

  private getActiveAlerts(): Array<Record<string, unknown>> {
    const alerts = this.memory.retrieve<Array<Record<string, unknown>>>("alerts", []);
    if (!Array.isArray(alerts)) return [];
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return alerts.slice(-20).filter((alert) => {
      const ts = typeof alert.timestamp === "string" ? Date.parse(alert.timestamp) : NaN;
      return Number.isNaN(ts) || ts >= cutoff;
    });
  }
}
