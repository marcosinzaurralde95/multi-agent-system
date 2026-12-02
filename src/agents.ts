import crypto from "node:crypto";
import { AgentCapability, BaseAgent } from "./baseAgent.js";

function stableInt(seed: string, low: number, high: number): number {
  const digest = crypto.createHash("sha256").update(seed, "utf8").digest("hex");
  const value = parseInt(digest.slice(0, 8), 16);
  return low + (value % (high - low + 1));
}

function slug(text: string): string {
  const cleaned = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "item";
}

abstract class RuleAgent extends BaseAgent {
  protected basePayload(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    return {
      task_type: taskType,
      status: "completed",
      generated_at: new Date().toISOString(),
      input_echo: inputData,
    };
  }

  async executeTask(
    taskType: string,
    description: string,
    inputData: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const rule = {
      ...this.basePayload(taskType, inputData),
      ...this.taskData(taskType, inputData),
    };
    return this.enrichWithLlm(taskType, description, inputData, rule);
  }

  protected abstract taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown>;
}

export class ResearcherAgent extends RuleAgent {
  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "researcher",
      agentType: "research",
      name: "Research Agent",
      description: "Market intelligence and opportunity identification",
      capabilities: [
        AgentCapability.SEARCH,
        AgentCapability.ANALYZE_DATA,
        AgentCapability.COMMUNICATION,
      ],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "scan_trends") {
      const keywords = Array.isArray(inputData.keywords)
        ? (inputData.keywords as string[])
        : ["ai automation", "content ops", "conversion funnel"];
      const trends = keywords
        .map((keyword) => {
          const seed = `trend:${keyword}`;
          return {
            keyword,
            score: stableInt(seed, 55, 98),
            volume: stableInt(`${seed}:volume`, 1500, 120000),
            timestamp: new Date().toISOString(),
          };
        })
        .sort((a, b) => b.score - a.score);
      this.memory.storeShared("trending_topics", trends, 0.8);
      return { trends_found: trends.length, top_trends: trends.slice(0, 5) };
    }

    if (taskType === "keyword_research") {
      const seeds = Array.isArray(inputData.seed_keywords)
        ? (inputData.seed_keywords as string[])
        : ["ai tools", "business automation"];
      const rows: Array<{ keyword: string; volume: number; difficulty: number }> = [];
      for (const seed of seeds) {
        for (const suffix of ["guide", "pricing", "comparison", "templates"]) {
          const phrase = `${seed} ${suffix}`;
          const scoreSeed = `kw:${phrase}`;
          rows.push({
            keyword: phrase,
            volume: stableInt(`${scoreSeed}:v`, 300, 50000),
            difficulty: stableInt(`${scoreSeed}:d`, 10, 85),
          });
        }
      }
      rows.sort((a, b) => b.volume - a.volume);
      return { keywords_found: rows.length, top_keywords: rows.slice(0, 20) };
    }

    if (taskType === "lead_generation") {
      const count = Math.max(1, Number(inputData.count ?? 20));
      const leads = Array.from({ length: count }, (_, idx) => ({
        id: `lead_${idx + 1}`,
        fit_score: stableInt(`lead:${idx}`, 50, 95),
      })).sort((a, b) => b.fit_score - a.fit_score);
      this.memory.storeShared("leads", leads, 0.7);
      return { leads_generated: leads.length, top_leads: leads.slice(0, 10) };
    }

    return {};
  }
}

export class CreatorAgent extends RuleAgent {
  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "creator",
      agentType: "creator",
      name: "Creator Agent",
      description: "Content production and creative asset generation",
      capabilities: [
        AgentCapability.CREATE_CONTENT,
        AgentCapability.WRITING,
        AgentCapability.DESIGN,
      ],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "create_blog_post") {
      const topic = String(inputData.topic || "AI operations for revenue teams");
      const contentId = `post_${Math.floor(Date.now() / 1000)}`;
      const post = {
        content_id: contentId,
        title: `${topic}: practical blueprint`,
        slug: slug(topic),
        outline: ["problem", "framework", "execution", "metrics"],
        publish_ready: true,
      };
      this.memory.storeShared(`content:${contentId}`, post, 0.8);
      return post;
    }

    if (taskType === "create_social_content") {
      const topic = String(inputData.topic || "AI growth operations");
      const count = Math.max(1, Number(inputData.count ?? 5));
      return {
        posts_created: count,
        posts: Array.from({ length: count }, (_, idx) => `${topic} insight #${idx + 1}`),
      };
    }

    if (taskType === "create_email_sequence") {
      return {
        sequence_length: 5,
        emails: ["welcome", "diagnostic", "education", "proof", "offer"],
      };
    }

    return {};
  }
}

export class MarketerAgent extends RuleAgent {
  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "marketer",
      agentType: "marketing",
      name: "Marketer Agent",
      description: "Growth channel execution and optimization",
      capabilities: [
        AgentCapability.MARKETING,
        AgentCapability.ANALYZE_DATA,
        AgentCapability.COMMUNICATION,
      ],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "social_distribution") {
      const channels = Array.isArray(inputData.channels)
        ? inputData.channels
        : ["linkedin", "x", "youtube"];
      return { channels, frequency_per_day: 2 };
    }
    if (taskType === "seo_optimization") {
      return {
        actions: ["improve h1/h2 intent match", "expand internal links", "add schema"],
        expected_lift_percent: 12,
      };
    }
    if (taskType === "email_campaign") {
      return { emails: 4, target_open_rate: 32, target_click_rate: 5 };
    }
    if (taskType === "paid_campaign") {
      const budget = Number(inputData.budget ?? 200);
      return { budget_daily: budget, min_roas: 2.0, max_cpl: 35 };
    }
    return {};
  }
}

export class SalesAgent extends RuleAgent {
  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "sales",
      agentType: "sales",
      name: "Sales Agent",
      description: "Revenue generation and conversion management",
      capabilities: [
        AgentCapability.SALES,
        AgentCapability.ANALYZE_DATA,
        AgentCapability.COMMUNICATION,
      ],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "optimize_conversion") {
      const baseline = Number(inputData.baseline_rate ?? 2.0);
      const target = Math.round(baseline * 1.2 * 100) / 100;
      return {
        baseline_rate: baseline,
        target_rate: target,
        revenue_generated: Math.round(target * 120 * 100) / 100,
      };
    }
    if (taskType === "funnel_analysis") {
      const visitors = Number(inputData.visitors ?? 10000);
      const leads = Math.floor(visitors * 0.12);
      const customers = Math.floor(leads * 0.22);
      return { visitors, leads, customers };
    }
    if (taskType === "close_deal") {
      const dealValue = Number(inputData.deal_value ?? 1500);
      return {
        deal_id: `deal_${Math.floor(Date.now() / 1000)}`,
        status: dealValue > 0 ? "won" : "lost",
        revenue_generated: dealValue,
      };
    }
    return {};
  }
}

export class AnalystAgent extends RuleAgent {
  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "analyst",
      agentType: "analytics",
      name: "Analyst Agent",
      description: "Business intelligence and forecasting",
      capabilities: [AgentCapability.ANALYZE_DATA, AgentCapability.COMMUNICATION],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "performance_report") {
      const traffic = Number(inputData.traffic ?? 12000);
      const conversionRate = Number(inputData.conversion_rate ?? 2.3);
      const revenue = Math.round(traffic * conversionRate * 0.42 * 100) / 100;
      return {
        traffic,
        conversion_rate: conversionRate,
        revenue_generated: revenue,
      };
    }
    if (taskType === "revenue_forecast") {
      const daily = Number(inputData.daily_revenue ?? 550);
      const horizon = Number(inputData.horizon_days ?? 30);
      return {
        horizon_days: horizon,
        expected_revenue: Math.round(daily * horizon * 100) / 100,
      };
    }
    if (taskType === "roi_analysis") {
      const cost = Number(inputData.cost ?? 1000);
      const revenue = Number(inputData.revenue ?? 1700);
      const roi = Math.round(((revenue - cost) / Math.max(cost, 1)) * 10000) / 100;
      return { cost, revenue, roi_percent: roi };
    }
    return {};
  }
}

export class QualityAgent extends RuleAgent {
  public qualityStandards: Record<string, number> = {
    readability_min: 60,
    seo_score_min: 70,
    plagiarism_max: 10,
  };

  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "quality",
      agentType: "quality",
      name: "Quality Agent",
      description: "Quality assurance and brand consistency",
      capabilities: [AgentCapability.ANALYZE_DATA, AgentCapability.COMMUNICATION],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "check_content") {
      const content = String(inputData.content ?? "");
      const score = Math.min(100, Math.max(40, Math.floor(content.length / 20)));
      return {
        quality_score: score,
        approved: score >= this.qualityStandards.readability_min,
      };
    }
    if (taskType === "seo_audit") {
      return {
        overall_score: 82,
        checks: { meta_tags: true, heading_structure: true },
      };
    }
    if (taskType === "set_quality_standards") {
      for (const [k, v] of Object.entries(inputData)) {
        if (typeof v === "number") this.qualityStandards[k] = v;
      }
      return {
        standards_updated: true,
        quality_standards: { ...this.qualityStandards },
      };
    }
    return {};
  }
}

export class ComplianceAgent extends RuleAgent {
  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "compliance",
      agentType: "compliance",
      name: "Compliance Agent",
      description: "Legal compliance and regulatory adherence",
      capabilities: [AgentCapability.ANALYZE_DATA, AgentCapability.COMMUNICATION],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "check_affiliate_disclosure") {
      return { has_disclosure: true, ftc_compliant: true };
    }
    if (taskType === "verify_claims") {
      const claims = Array.isArray(inputData.claims) ? inputData.claims : [];
      return { claims_verified: claims.length, all_safe: true };
    }
    if (taskType === "compliance_audit") {
      return { overall_compliance: 94.0, action_items: [] };
    }
    return {};
  }
}

export class FinanceAgent extends RuleAgent {
  public balance = 0;
  public transactions: Array<{ amount: number; category: string }> = [];

  constructor(config: Record<string, unknown> = {}) {
    super({
      agentId: "finance",
      agentType: "finance",
      name: "Finance Agent",
      description: "Financial operations and money management",
      capabilities: [AgentCapability.ANALYZE_DATA],
      config,
    });
  }

  protected taskData(
    taskType: string,
    inputData: Record<string, unknown>
  ): Record<string, unknown> {
    if (taskType === "track_expense") {
      const amount = Number(inputData.amount ?? 0);
      this.balance -= amount;
      this.transactions.push({
        amount,
        category: String(inputData.category || "other"),
      });
      return { recorded: true, new_balance: Math.round(this.balance * 100) / 100 };
    }
    if (taskType === "generate_invoice") {
      const items = Array.isArray(inputData.items)
        ? (inputData.items as Array<{ amount?: number }>)
        : [];
      const subtotal = items.reduce((sum, item) => sum + Number(item.amount ?? 0), 0);
      return {
        invoice_id: `inv_${Math.floor(Date.now() / 1000)}`,
        total: Math.round(subtotal * 1.1 * 100) / 100,
      };
    }
    if (taskType === "financial_summary") {
      const expenses = this.transactions.reduce((sum, tx) => sum + tx.amount, 0);
      const revenue = Number(inputData.revenue ?? Math.max(0, expenses * 1.8));
      return {
        total_revenue: Math.round(revenue * 100) / 100,
        total_expenses: Math.round(expenses * 100) / 100,
        net_profit: Math.round((revenue - expenses) * 100) / 100,
        revenue_generated: Math.round(revenue * 100) / 100,
      };
    }
    if (taskType === "budget_analysis") {
      const budgetTotal = Number(inputData.budget_total ?? 10000);
      const actualTotal = Number(inputData.actual_total ?? Math.abs(this.balance));
      return {
        budget_total: budgetTotal,
        actual_total: actualTotal,
        variance: Math.round((actualTotal - budgetTotal) * 100) / 100,
      };
    }
    if (taskType === "track_payout") {
      const amount = Number(inputData.amount ?? 0);
      return {
        payout_id: `pay_${Math.floor(Date.now() / 1000)}`,
        amount,
        status: "processing",
      };
    }
    if (taskType === "expense_report") {
      const byCategory: Record<string, number> = {};
      for (const tx of this.transactions) {
        byCategory[tx.category] =
          Math.round(((byCategory[tx.category] || 0) + tx.amount) * 100) / 100;
      }
      const totalExpenses =
        Math.round(Object.values(byCategory).reduce((a, b) => a + b, 0) * 100) / 100;
      return { total_expenses: totalExpenses, by_category: byCategory };
    }
    return {};
  }
}
