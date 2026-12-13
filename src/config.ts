import "dotenv/config";

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

export interface SystemConfig {
  name: string;
  version: string;
  mode: string;
  log_level: string;
  timezone: string;
  auto_approval_limit: number;
  require_human_approval_above: number;
  max_daily_budget: number;
  max_concurrent_agents: number;
  task_timeout_seconds: number;
  retry_attempts: number;
  emergency_kill_switch: boolean;
}

export interface RevenueTargets {
  daily: number;
  weekly: number;
  monthly: number;
  yearly: number;
}

export interface AppConfig {
  system: SystemConfig;
  revenue_targets: RevenueTargets;
  director: Record<string, unknown>;
  researcher: Record<string, unknown>;
  creator: Record<string, unknown>;
  marketer: Record<string, unknown>;
  sales: Record<string, unknown>;
  analyst: Record<string, unknown>;
  quality: Record<string, unknown>;
  compliance: Record<string, unknown>;
  finance: Record<string, unknown>;
  dashboard: Record<string, unknown>;
  database: Record<string, unknown>;
  scheduler: Record<string, unknown>;
}

export interface EnvConfig {
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  OPENROUTER_MODEL: string;
  LOG_LEVEL: string;
  AUTO_APPROVAL_LIMIT: number;
  MAX_DAILY_SPEND: number;
  REVENUE_TARGET: number;
  PORT: number;
  MAMS_DB_PATH: string;
  MAMS_DB_DRIVER?: string;
  MAMS_DATABASE_URL?: string;
  MAMS_API_TOKEN?: string;
  MAMS_RATE_LIMIT_WINDOW_MS: number;
  MAMS_RATE_LIMIT_MAX: number;
}

function asNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const DEFAULT_CONFIG: AppConfig = {
  system: {
    name: "MAMS - Matrix Agentic Money System",
    version: "1.0.0",
    mode: "autonomous",
    log_level: process.env.LOG_LEVEL || "INFO",
    timezone: "America/New_York",
    auto_approval_limit: asNumber(process.env.AUTO_APPROVAL_LIMIT, 100),
    require_human_approval_above: 1000,
    max_daily_budget: asNumber(process.env.MAX_DAILY_SPEND, 500),
    max_concurrent_agents: 10,
    task_timeout_seconds: 300,
    retry_attempts: 3,
    emergency_kill_switch: false,
  },
  revenue_targets: {
    daily: 333,
    weekly: 2333,
    monthly: asNumber(process.env.REVENUE_TARGET, 10000),
    yearly: 120000,
  },
  director: {
    name: "Director Agent",
    role: "Chief Executive Orchestrator",
    decision_thresholds: {
      immediate_action: 50,
      investigate_deeper: 30,
      escalate_to_human: 1000,
    },
    scan_interval_minutes: 5,
    priority_weights: {
      revenue_impact: 0.4,
      speed: 0.3,
      risk: 0.3,
    },
  },
  researcher: {
    name: "Researcher Agent",
    role: "Market Intelligence Specialist",
    search_interval_minutes: 15,
    trending_threshold: 1000,
    competition_analysis_depth: 5,
  },
  creator: {
    name: "Creator Agent",
    role: "Content Production Specialist",
  },
  marketer: {
    name: "Marketer Agent",
    role: "Growth & Distribution Specialist",
  },
  sales: {
    name: "Sales Agent",
    role: "Revenue Generation Specialist",
  },
  analyst: {
    name: "Analyst Agent",
    role: "Business Intelligence Specialist",
  },
  quality: {
    name: "Quality Agent",
    role: "Quality Assurance Specialist",
  },
  compliance: {
    name: "Compliance Agent",
    role: "Legal & Ethics Specialist",
  },
  finance: {
    name: "Finance Agent",
    role: "Financial Operations Specialist",
  },
  dashboard: {
    port: asNumber(process.env.PORT, 3000),
    refresh_seconds: 5,
  },
  database: {
    type: "memory",
    path: "in-memory",
  },
  scheduler: {
    timezone: "America/New_York",
  },
};

let _config: AppConfig | null = null;
let _envConfig: EnvConfig | null = null;

export function getConfig(): AppConfig {
  if (!_config) {
    _config = structuredClone(DEFAULT_CONFIG);
  }
  return _config;
}

export function getEnvConfig(): EnvConfig {
  if (!_envConfig) {
    _envConfig = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
      OPENROUTER_MODEL: process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini",
      LOG_LEVEL: process.env.LOG_LEVEL || "INFO",
      AUTO_APPROVAL_LIMIT: asNumber(process.env.AUTO_APPROVAL_LIMIT, 100),
      MAX_DAILY_SPEND: asNumber(process.env.MAX_DAILY_SPEND, 500),
      REVENUE_TARGET: asNumber(process.env.REVENUE_TARGET, 10000),
      PORT: asNumber(process.env.PORT, 3000),
      MAMS_DB_PATH: process.env.MAMS_DB_PATH || "data/mams.db",
      MAMS_DB_DRIVER: process.env.MAMS_DB_DRIVER || undefined,
      MAMS_DATABASE_URL: process.env.MAMS_DATABASE_URL || process.env.DATABASE_URL || undefined,
      MAMS_API_TOKEN: process.env.MAMS_API_TOKEN || undefined,
      MAMS_RATE_LIMIT_WINDOW_MS: asNumber(process.env.MAMS_RATE_LIMIT_WINDOW_MS, 60_000),
      MAMS_RATE_LIMIT_MAX: asNumber(process.env.MAMS_RATE_LIMIT_MAX, 120),
    };
  }
  return _envConfig;
}

export function validateRuntime(requireOpenRouter = false): { config: AppConfig; env: EnvConfig } {
  const config = getConfig();
  const env = getEnvConfig();
  if (requireOpenRouter) {
    const missing: string[] = [];
    if (!env.OPENAI_API_KEY) missing.push("OPENAI_API_KEY");
    if (!env.OPENAI_BASE_URL) missing.push("OPENAI_BASE_URL");
    if (missing.length > 0) {
      throw new ConfigValidationError(
        `Missing required OpenAI-compatible API environment variables: ${missing.join(", ")}`
      );
    }
  }
  return { config, env };
}

export function getApiKey(provider: string): string | undefined {
  const normalized = provider.toUpperCase().replace(/[^A-Z0-9_]/g, "");
  if (!normalized) return undefined;
  return process.env[`${normalized}_API_KEY`];
}

export function getRevenueTarget(period: keyof RevenueTargets = "monthly"): number {
  return getConfig().revenue_targets[period] ?? 10000;
}

export function resetConfigForTests(): void {
  _config = null;
  _envConfig = null;
}
