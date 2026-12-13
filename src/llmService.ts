import { getEnvConfig } from "./config.js";

const DEFAULT_TIMEOUT_MS = 15_000;

export class LLMService {
  private env = getEnvConfig();
  public enabled: boolean;
  public model: string;
  public timeoutMs: number;

  constructor(options?: { timeoutMs?: number }) {
    this.enabled = Boolean(this.env.OPENAI_API_KEY && this.env.OPENAI_BASE_URL);
    this.model = this.env.OPENROUTER_MODEL;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (this.enabled) {
      console.info(`[LLMService] Enabled with model: ${this.model}`);
    } else {
      console.warn(
        "[LLMService] Running in rules-only mode (OPENAI_API_KEY / OPENAI_BASE_URL not configured)"
      );
    }
  }

  private extractJson(content: string): Record<string, unknown> | null {
    if (!content) return null;
    const stripped = content.trim();
    if (stripped.startsWith("{") && stripped.endsWith("}")) {
      try {
        const data = JSON.parse(stripped);
        return typeof data === "object" && data !== null && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const data = JSON.parse(stripped.slice(start, end + 1));
        return typeof data === "object" && data !== null && !Array.isArray(data)
          ? (data as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  private fallbackPayload(
    agentId: string,
    taskType: string,
    description: string,
    inputData: Record<string, unknown>,
    requiredFields: string[]
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      agent: agentId,
      task_type: taskType,
      summary: `Rules-based execution for '${taskType}'`,
      next_actions: [
        "Validate input data",
        "Execute deterministic workflow",
        "Persist result in shared memory",
      ],
      source: "rules",
      generated_at: new Date().toISOString(),
    };

    for (const field of requiredFields) {
      if (!(field in payload)) {
        payload[field] = inputData[field] ?? null;
      }
    }

    if (description) {
      payload.description = description;
    }

    return payload;
  }

  async generateTaskPayload(params: {
    agentId: string;
    taskType: string;
    description: string;
    inputData: Record<string, unknown>;
    ruleContext?: Record<string, unknown>;
    requiredFields?: string[];
  }): Promise<Record<string, unknown>> {
    const {
      agentId,
      taskType,
      description,
      inputData,
      ruleContext = {},
      requiredFields = [],
    } = params;

    const fallback = this.fallbackPayload(
      agentId,
      taskType,
      description,
      inputData,
      requiredFields
    );

    if (!this.enabled || !this.env.OPENAI_BASE_URL || !this.env.OPENAI_API_KEY) {
      return fallback;
    }

    const systemPrompt =
      "You are an operations AI for a multi-agent business system. " +
      "Return strict JSON object only. Do not use markdown. " +
      "Keep output practical and deterministic.";

    const userPrompt = {
      agent_id: agentId,
      task_type: taskType,
      description,
      input_data: inputData,
      rule_context: ruleContext,
      required_fields: requiredFields,
      instructions: [
        "Return valid JSON object.",
        "Include concise operational recommendations.",
        "Never invent API credentials or external results.",
      ],
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const baseUrl = this.env.OPENAI_BASE_URL.replace(/\/+$/, "");
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: 0.2,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: JSON.stringify(userPrompt) },
          ],
        }),
      });

      if (!res.ok) {
        return fallback;
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content || "";
      const parsed = this.extractJson(content);
      if (!parsed) {
        return fallback;
      }

      return {
        ...fallback,
        ...parsed,
        source: "openrouter",
        generated_at: new Date().toISOString(),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[LLMService] Request failed for ${agentId}:${taskType}: ${message}`);
      return fallback;
    } finally {
      clearTimeout(timeout);
    }
  }
}

let _llmService: LLMService | null = null;

export function getLLMService(): LLMService {
  if (!_llmService) {
    _llmService = new LLMService();
  }
  return _llmService;
}

export function resetLLMServiceForTests(): void {
  _llmService = null;
}
