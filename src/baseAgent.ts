import { getLLMService, LLMService } from "./llmService.js";
import { getMemory, MemoryType, SharedMemory } from "./memory.js";
import {
  getMessageBus,
  Message,
  MessageBus,
  MessagePriority,
  MessageType,
} from "./messageBus.js";

export enum AgentStatus {
  IDLE = "idle",
  WORKING = "working",
  WAITING = "waiting",
  ERROR = "error",
  OFFLINE = "offline",
}

export enum AgentCapability {
  SEARCH = "search",
  CREATE_CONTENT = "create_content",
  ANALYZE_DATA = "analyze_data",
  MARKETING = "marketing",
  SALES = "sales",
  CODING = "coding",
  WRITING = "writing",
  DESIGN = "design",
  TRADING = "trading",
  COMMUNICATION = "communication",
}

export interface AgentMetrics {
  tasks_completed: number;
  tasks_failed: number;
  total_execution_time: number;
  avg_task_time: number;
  last_active: Date;
  success_rate: number;
  revenue_generated: number;
  insights_produced: number;
}

export abstract class BaseAgent {
  public agentId: string;
  public agentType: string;
  public name: string;
  public description: string;
  public capabilities: AgentCapability[];
  public config: Record<string, unknown>;

  public status: AgentStatus = AgentStatus.IDLE;
  public metrics: AgentMetrics;
  public currentTask: string | null = null;

  protected messageBus: MessageBus;
  protected memory: SharedMemory;
  protected llm: LLMService;

  private running = false;
  private loopTimer: ReturnType<typeof setInterval> | null = null;
  private processingTick = false;

  public onTaskReceived?: (task: unknown) => void;
  public onTaskCompleted?: (
    agentId: string,
    payload: { task_id: string; task_type: string; result: Record<string, unknown> }
  ) => void;
  public onError?: (err: unknown) => void;

  constructor(params: {
    agentId: string;
    agentType: string;
    name?: string;
    description?: string;
    capabilities?: AgentCapability[];
    config?: Record<string, unknown>;
  }) {
    this.agentId = params.agentId;
    this.agentType = params.agentType;
    this.name = params.name || params.agentId;
    this.description = params.description || "";
    this.capabilities = params.capabilities || [];
    this.config = params.config || {};

    this.metrics = {
      tasks_completed: 0,
      tasks_failed: 0,
      total_execution_time: 0,
      avg_task_time: 0,
      last_active: new Date(),
      success_rate: 0,
      revenue_generated: 0,
      insights_produced: 0,
    };

    this.messageBus = getMessageBus();
    this.memory = getMemory();
    this.llm = getLLMService();
  }

  getCapabilities(): string[] {
    return this.capabilities.map((c) => c.valueOf());
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.status = AgentStatus.IDLE;

    this.messageBus.registerAgent(
      this.agentId,
      this.agentType,
      this.getCapabilities()
    );

    this.loopTimer = setInterval(() => {
      if (!this.running || this.processingTick) return;
      this.processingTick = true;
      void this.tick().finally(() => {
        this.processingTick = false;
      });
    }, 500);
  }

  stop(): void {
    this.running = false;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    this.status = AgentStatus.OFFLINE;
    this.messageBus.unregisterAgent(this.agentId);
  }

  /** Process pending messages once. Safe to call from serverless/tick endpoints. */
  public async drainOnce(): Promise<void> {
    if (this.processingTick) return;
    this.processingTick = true;
    try {
      await this.tick();
    } finally {
      this.processingTick = false;
    }
  }

  private async tick(): Promise<void> {
    try {
      this.messageBus.heartbeat(this.agentId);
      await this.processMessages();
      this.agentLoop();
      // Recover from transient loop errors once a tick completes successfully.
      if (this.status === AgentStatus.ERROR && !this.currentTask) {
        this.status = AgentStatus.IDLE;
      }
    } catch (err) {
      console.error(`[Agent ${this.agentId}] Loop error:`, err);
      this.status = AgentStatus.ERROR;
      if (this.onError) {
        this.onError(err);
      }
    }
  }

  private async processMessages(): Promise<void> {
    const messages = this.messageBus.getMessages(this.agentId);
    for (const message of messages) {
      try {
        await this.handleMessage(message);
      } catch (err) {
        console.error(`[Agent ${this.agentId}] Error handling message:`, err);
      }
    }
  }

  private async handleMessage(message: Message): Promise<void> {
    switch (message.type) {
      case MessageType.TASK_ASSIGN:
        await this.handleTaskAssign(message);
        break;
      case MessageType.BROADCAST:
        this.onBroadcast(message);
        break;
      case MessageType.DIRECT:
        this.onDirectMessage(message);
        break;
      case MessageType.QUERY: {
        const response = this.handleQuery(String(message.content ?? ""));
        this.messageBus.replyTo(message, response, this.agentId);
        break;
      }
      case MessageType.APPROVAL_RESPONSE:
        this.onApprovalResponse((message.content as Record<string, unknown>) || {});
        break;
      default:
        break;
    }
  }

  private async handleTaskAssign(message: Message): Promise<void> {
    let taskData = message.content as Record<string, unknown>;
    if (typeof taskData === "string") {
      try {
        taskData = JSON.parse(taskData) as Record<string, unknown>;
      } catch {
        taskData = { raw: taskData };
      }
    }

    const taskId = String(taskData.id || "");
    const taskType = String(taskData.type || "");
    const description = String(taskData.description || "");
    let inputData = (taskData.input_data || {}) as Record<string, unknown>;
    if (typeof inputData === "string") {
      try {
        inputData = JSON.parse(inputData) as Record<string, unknown>;
      } catch {
        inputData = { raw: inputData };
      }
    }

    if (!taskId || !taskType) {
      console.warn(`[Agent ${this.agentId}] Ignoring malformed task assignment`);
      return;
    }

    if (this.onTaskReceived) {
      this.onTaskReceived(taskData);
    }

    this.currentTask = taskId;
    this.status = AgentStatus.WORKING;
    this.messageBus.updateTaskStatus(taskId, "in_progress");
    const startMs = Date.now();

    try {
      const result = await this.executeTask(taskType, description, inputData);
      const executionTime = (Date.now() - startMs) / 1000;
      this.updateMetrics(true, executionTime);
      this.messageBus.completeTask(taskId, result);
      this.memory.storeResult(this.agentId, taskType, result);

      if (this.onTaskCompleted) {
        this.onTaskCompleted(this.agentId, {
          task_id: taskId,
          task_type: taskType,
          result,
        });
      }
    } catch (err) {
      const executionTime = (Date.now() - startMs) / 1000;
      this.updateMetrics(false, executionTime);
      this.messageBus.failTask(taskId, String(err));
      console.error(`[Agent ${this.agentId}] Task failed (${taskId}):`, err);
    } finally {
      this.currentTask = null;
      this.status = AgentStatus.IDLE;
    }
  }

  private updateMetrics(success: boolean, executionTime: number): void {
    if (success) {
      this.metrics.tasks_completed += 1;
    } else {
      this.metrics.tasks_failed += 1;
    }
    this.metrics.total_execution_time += executionTime;
    const total = this.metrics.tasks_completed + this.metrics.tasks_failed;
    this.metrics.avg_task_time = total > 0 ? this.metrics.total_execution_time / total : 0;
    this.metrics.last_active = new Date();
    if (total > 0) {
      this.metrics.success_rate = this.metrics.tasks_completed / total;
    }
  }

  abstract executeTask(
    taskType: string,
    description: string,
    inputData: Record<string, unknown>
  ): Promise<Record<string, unknown>> | Record<string, unknown>;

  protected agentLoop(): void {}
  protected onBroadcast(_message: Message): void {}
  protected onDirectMessage(_message: Message): void {}
  protected onApprovalResponse(_content: Record<string, unknown>): void {}

  protected handleQuery(_query: string): unknown {
    return { error: "Query not supported" };
  }

  async enrichWithLlm(
    taskType: string,
    description: string,
    inputData: Record<string, unknown>,
    ruleOutput: Record<string, unknown>,
    requiredFields: string[] = []
  ): Promise<Record<string, unknown>> {
    const baseOutput: Record<string, unknown> = structuredClone(ruleOutput);
    const llmOutput = await this.llm.generateTaskPayload({
      agentId: this.agentId,
      taskType,
      description,
      inputData,
      ruleContext: baseOutput,
      requiredFields,
    });

    for (const [key, value] of Object.entries(llmOutput)) {
      const existing = baseOutput[key];
      const isEmpty =
        existing === undefined ||
        existing === null ||
        existing === "" ||
        (Array.isArray(existing) && existing.length === 0) ||
        (typeof existing === "object" &&
          !Array.isArray(existing) &&
          Object.keys(existing as object).length === 0);

      if (isEmpty) {
        baseOutput[key] = value;
      }
    }

    if (!baseOutput.source) {
      baseOutput.source = llmOutput.source || "rules";
    }
    if (!baseOutput.generated_at) {
      baseOutput.generated_at = new Date().toISOString();
    }
    return baseOutput;
  }

  requestApproval(subject: string, details: Record<string, unknown>, value = 0): string {
    return this.messageBus.requestApproval(this.agentId, subject, details, value);
  }

  getStatus(): Record<string, unknown> {
    return {
      agent_id: this.agentId,
      agent_type: this.agentType,
      name: this.name,
      status: this.status,
      current_task: this.currentTask,
      metrics: { ...this.metrics },
      capabilities: this.getCapabilities(),
    };
  }

  broadcastStatus(): void {
    this.messageBus.sendBroadcast(this.agentId, "Status Update", this.getStatus());
  }

  escalate(
    subject: string,
    details: Record<string, unknown>,
    urgency: MessagePriority = MessagePriority.HIGH
  ): void {
    this.messageBus.escalate(this.agentId, subject, details, urgency);
  }

  protected storeMemory(key: string, value: unknown, memoryType = MemoryType.SHARED): void {
    this.memory.store(`${this.agentId}:${key}`, value, {
      memoryType,
      agentId: this.agentId,
    });
  }
}
