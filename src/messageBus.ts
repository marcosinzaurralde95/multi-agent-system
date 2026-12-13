import crypto from "node:crypto";
import { getPersistence, isPromise } from "./persistence.js";
import type { PersistedTask } from "./persistence.js";

function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export enum MessagePriority {
  LOW = 0,
  NORMAL = 1,
  HIGH = 2,
  URGENT = 3,
  CRITICAL = 4,
}

export enum MessageType {
  TASK_ASSIGN = "task_assign",
  TASK_RESULT = "task_result",
  TASK_STATUS = "task_status",
  BROADCAST = "broadcast",
  DIRECT = "direct",
  REPLY = "reply",
  APPROVAL_REQUEST = "approval_request",
  APPROVAL_RESPONSE = "approval_response",
  ESCALATION = "escalation",
  HEARTBEAT = "heartbeat",
  STATUS_UPDATE = "status_update",
  ALERT = "alert",
  QUERY = "query",
  RESPONSE = "response",
  PROPOSE = "propose",
  ACCEPT = "accept",
  REJECT = "reject",
}

export interface Message {
  id: string;
  type: MessageType;
  sender: string;
  recipient: string;
  subject: string;
  content: unknown;
  priority: MessagePriority;
  correlation_id: string;
  metadata: Record<string, unknown>;
  created_at: Date;
  expires_at: Date | null;
  retry_count: number;
}

export interface Task {
  id: string;
  type: string;
  description: string;
  assigned_to: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  priority: MessagePriority;
  input_data: Record<string, unknown>;
  output_data: Record<string, unknown> | null;
  error: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  deadline: Date | null;
  retry_count: number;
  metadata: Record<string, unknown>;
}

export interface AgentInfo {
  id: string;
  type: string;
  capabilities: string[];
  status: string;
  registered_at: Date;
  last_heartbeat: Date;
}

type MessageCallback = (message: Message) => void;

export class MessageBus {
  private mailboxes = new Map<string, Message[]>();
  private subscriptions = new Map<string, MessageCallback[]>();
  private pendingTasks = new Map<string, Task>();
  private taskQueues = new Map<string, Task[]>();
  private agents = new Map<string, AgentInfo>();
  private messageHistory: Message[] = [];
  private maxHistory = 1000;

  constructor() {
    console.info("[MessageBus] Initialized");
    this.loadFromPersistence();
  }

  private loadFromPersistence(): void {
    try {
      const result = getPersistence().loadTasks();
      const apply = (rows: PersistedTask[]) => {
        for (const row of rows) {
          const status = row.status as Task["status"];
          const task: Task = {
            id: row.id,
            type: row.type,
            description: row.description,
            assigned_to: row.assigned_to,
            // Tasks that were in-progress during a crash should be re-queued.
            status: status === "in_progress" ? "pending" : status,
            priority: row.priority as MessagePriority,
            input_data: safeJsonParse<Record<string, unknown>>(row.input_data_json, {}),
            output_data: safeJsonParse<Record<string, unknown> | null>(row.output_data_json, null),
            error: row.error,
            created_at: toDate(row.created_at) || new Date(),
            started_at: toDate(row.started_at),
            completed_at: toDate(row.completed_at),
            deadline: toDate(row.deadline),
            retry_count: row.retry_count,
            metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
          };
          this.pendingTasks.set(task.id, task);
          const queue = this.taskQueues.get(task.assigned_to) || [];
          queue.push(task);
          this.taskQueues.set(task.assigned_to, queue);
        }
      };
      if (isPromise(result)) {
        void result.then(apply).catch((err) => {
          console.warn("[MessageBus] Could not load persisted tasks:", err);
        });
        return;
      }
      apply(result);
    } catch (err) {
      console.warn("[MessageBus] Could not load persisted tasks:", err);
    }
  }

  /** Re-dispatch pending tasks after a restart (mailboxes are in-memory). */
  rehydratePendingTasks(): number {
    let count = 0;
    for (const task of this.pendingTasks.values()) {
      if (task.status !== "pending") continue;
      this.persistTask(task);
      this.sendMessage(
        "system",
        task.assigned_to,
        MessageType.TASK_ASSIGN,
        `Recovered task: ${task.type}`,
        {
          id: task.id,
          type: task.type,
          description: task.description,
          assigned_to: task.assigned_to,
          status: task.status,
          priority: task.priority,
          input_data: task.input_data,
          metadata: task.metadata,
        },
        task.priority
      );
      count++;
    }
    return count;
  }

  private persistTask(task: Task): void {
    try {
      const r = getPersistence().saveTask({
        id: task.id,
        type: task.type,
        description: task.description,
        assigned_to: task.assigned_to,
        status: task.status,
        priority: task.priority,
        input_data_json: JSON.stringify(task.input_data || {}),
        output_data_json: task.output_data ? JSON.stringify(task.output_data) : null,
        error: task.error,
        created_at: task.created_at.toISOString(),
        started_at: task.started_at ? task.started_at.toISOString() : null,
        completed_at: task.completed_at ? task.completed_at.toISOString() : null,
        deadline: task.deadline ? task.deadline.toISOString() : null,
        retry_count: task.retry_count,
        metadata_json: JSON.stringify(task.metadata || {}),
      });
      if (isPromise(r)) void r.catch((err) => console.warn("[MessageBus] Could not persist task:", err));
    } catch (err) {
      console.warn("[MessageBus] Could not persist task:", err);
    }
  }

  registerAgent(agentId: string, agentType: string, capabilities: string[] = []): void {
    const now = new Date();
    const existing = this.agents.get(agentId);
    this.agents.set(agentId, {
      id: agentId,
      type: agentType,
      capabilities,
      status: "online",
      registered_at: existing?.registered_at ?? now,
      last_heartbeat: now,
    });
  }

  unregisterAgent(agentId: string): void {
    const info = this.agents.get(agentId);
    if (info) {
      info.status = "offline";
      info.last_heartbeat = new Date();
      this.agents.set(agentId, info);
    }
  }

  getOnlineAgents(): AgentInfo[] {
    return Array.from(this.agents.values()).filter((a) => a.status === "online");
  }

  heartbeat(agentId: string): void {
    const info = this.agents.get(agentId);
    if (info) {
      info.last_heartbeat = new Date();
      if (info.status !== "online") {
        info.status = "online";
      }
    }
  }

  sendMessage(
    sender: string,
    recipient: string,
    messageType: MessageType,
    subject = "",
    content: unknown = null,
    priority: MessagePriority = MessagePriority.NORMAL,
    correlationId = "",
    expiresInSeconds: number | null = 3600
  ): Message {
    const now = new Date();
    const msg: Message = {
      id: crypto.randomUUID(),
      type: messageType,
      sender,
      recipient,
      subject,
      content,
      priority,
      correlation_id: correlationId,
      metadata: {},
      created_at: now,
      expires_at:
        expiresInSeconds && expiresInSeconds > 0
          ? new Date(now.getTime() + expiresInSeconds * 1000)
          : null,
      retry_count: 0,
    };

    if (recipient) {
      const list = this.mailboxes.get(recipient) || [];
      list.push(msg);
      this.mailboxes.set(recipient, list);
    } else {
      // Broadcast: deliver to all known agents (including offline) so they can drain later.
      for (const agentId of this.agents.keys()) {
        const list = this.mailboxes.get(agentId) || [];
        list.push(msg);
        this.mailboxes.set(agentId, list);
      }
    }

    this.messageHistory.push(msg);
    if (this.messageHistory.length > this.maxHistory) {
      this.messageHistory = this.messageHistory.slice(-this.maxHistory);
    }

    this.notifySubscribers(msg);
    return msg;
  }

  sendBroadcast(
    sender: string,
    subject: string,
    content: unknown,
    priority: MessagePriority = MessagePriority.NORMAL
  ): Message {
    return this.sendMessage(sender, "", MessageType.BROADCAST, subject, content, priority);
  }

  replyTo(originalMessage: Message, content: unknown, sender = ""): Message {
    return this.sendMessage(
      sender || originalMessage.recipient,
      originalMessage.sender,
      MessageType.REPLY,
      `Re: ${originalMessage.subject}`,
      content,
      MessagePriority.NORMAL,
      originalMessage.id
    );
  }

  getMessages(agentId: string, markRead = true): Message[] {
    const messages = this.mailboxes.get(agentId) || [];
    if (markRead) {
      this.mailboxes.set(agentId, []);
    }
    return messages;
  }

  peekMessages(agentId: string): Message[] {
    return [...(this.mailboxes.get(agentId) || [])];
  }

  subscribe(pattern: string, callback: MessageCallback): void {
    const list = this.subscriptions.get(pattern) || [];
    list.push(callback);
    this.subscriptions.set(pattern, list);
  }

  unsubscribe(pattern: string, callback: MessageCallback): void {
    const list = this.subscriptions.get(pattern);
    if (list) {
      this.subscriptions.set(
        pattern,
        list.filter((cb) => cb !== callback)
      );
    }
  }

  private notifySubscribers(message: Message): void {
    for (const [pattern, callbacks] of this.subscriptions.entries()) {
      if (this.matchesPattern(message, pattern)) {
        for (const cb of callbacks) {
          try {
            cb(message);
          } catch (err) {
            console.error("[MessageBus] Subscription callback error:", err);
          }
        }
      }
    }
  }

  private matchesPattern(message: Message, pattern: string): boolean {
    if (pattern === "*") return true;
    if (pattern === message.sender) return true;
    if (pattern === message.recipient) return true;
    if (message.subject.toLowerCase().includes(pattern.toLowerCase())) return true;
    if (message.type === pattern) return true;
    return false;
  }

  createTask(
    taskType: string,
    description: string,
    assignedTo: string,
    priority: MessagePriority = MessagePriority.NORMAL,
    deadlineSeconds: number | null = null,
    inputData: Record<string, unknown> = {},
    metadata: Record<string, unknown> = {}
  ): Task {
    const now = new Date();
    const task: Task = {
      id: crypto.randomUUID(),
      type: taskType,
      description,
      assigned_to: assignedTo,
      status: "pending",
      priority,
      input_data: inputData,
      output_data: null,
      error: null,
      created_at: now,
      started_at: null,
      completed_at: null,
      deadline:
        deadlineSeconds && deadlineSeconds > 0
          ? new Date(now.getTime() + deadlineSeconds * 1000)
          : null,
      retry_count: 0,
      metadata,
    };

    this.pendingTasks.set(task.id, task);
    const queue = this.taskQueues.get(assignedTo) || [];
    queue.push(task);
    this.taskQueues.set(assignedTo, queue);
    this.persistTask(task);

    this.sendMessage(
      "system",
      assignedTo,
      MessageType.TASK_ASSIGN,
      `New task: ${taskType}`,
      {
        id: task.id,
        type: task.type,
        description: task.description,
        assigned_to: task.assigned_to,
        status: task.status,
        priority: task.priority,
        input_data: task.input_data,
        metadata: task.metadata,
      },
      priority
    );

    return task;
  }

  getTask(taskId: string): Task | undefined {
    return this.pendingTasks.get(taskId);
  }

  updateTaskStatus(
    taskId: string,
    status: Task["status"],
    outputData: Record<string, unknown> | null = null,
    error: string | null = null
  ): boolean {
    const task = this.pendingTasks.get(taskId);
    if (!task) return false;

    task.status = status;
    if (status === "in_progress" && !task.started_at) {
      task.started_at = new Date();
    } else if (status === "completed" || status === "failed") {
      task.completed_at = new Date();
    }

    if (outputData) task.output_data = outputData;
    if (error) task.error = error;
    this.persistTask(task);

    const creator = task.metadata?.creator;
    if (typeof creator === "string" && creator) {
      this.sendMessage(
        "system",
        creator,
        MessageType.TASK_RESULT,
        `Task ${status}: ${task.type}`,
        { task_id: task.id, status, output_data: outputData, error }
      );
    }
    return true;
  }

  getTasksForAgent(agentId: string, status?: Task["status"]): Task[] {
    const tasks = this.taskQueues.get(agentId) || [];
    return status ? tasks.filter((t) => t.status === status) : tasks;
  }

  completeTask(taskId: string, result: Record<string, unknown>): boolean {
    return this.updateTaskStatus(taskId, "completed", result);
  }

  failTask(taskId: string, error: string): boolean {
    return this.updateTaskStatus(taskId, "failed", null, error);
  }

  retryTask(taskId: string): boolean {
    const task = this.pendingTasks.get(taskId);
    if (!task || task.status !== "failed") return false;

    task.status = "pending";
    task.retry_count += 1;
    task.error = null;
    task.completed_at = null;
    this.persistTask(task);

    this.sendMessage(
      "system",
      task.assigned_to,
      MessageType.TASK_ASSIGN,
      `Retry task: ${task.type}`,
      {
        id: task.id,
        type: task.type,
        description: task.description,
        assigned_to: task.assigned_to,
        status: task.status,
        priority: task.priority,
        input_data: task.input_data,
        metadata: task.metadata,
      }
    );
    return true;
  }

  pruneCompletedTasks(keepLast = 500): number {
    const terminal = Array.from(this.pendingTasks.values()).filter(
      (t) => t.status === "completed" || t.status === "failed"
    );
    if (terminal.length <= keepLast) return 0;

    terminal.sort((a, b) => {
      const at = (a.completed_at || a.created_at).getTime();
      const bt = (b.completed_at || b.created_at).getTime();
      return at - bt;
    });

    const toRemove = new Set(terminal.slice(0, terminal.length - keepLast).map((t) => t.id));
    for (const id of toRemove) {
      this.pendingTasks.delete(id);
    }

    for (const [agentId, queue] of this.taskQueues.entries()) {
      const filtered = queue.filter((t) => !toRemove.has(t.id));
      this.taskQueues.set(agentId, filtered);
    }

    try {
      const r = getPersistence().deleteTasks(Array.from(toRemove));
      if (isPromise(r)) void r.catch((err) => console.warn("[MessageBus] Could not prune persisted tasks:", err));
    } catch (err) {
      console.warn("[MessageBus] Could not prune persisted tasks:", err);
    }

    return toRemove.size;
  }

  requestApproval(
    requester: string,
    subject: string,
    details: Record<string, unknown>,
    value = 0
  ): string {
    const approvalId = crypto.randomUUID();
    const content = {
      approval_id: approvalId,
      requester,
      details,
      value,
      status: "pending",
      requested_at: new Date().toISOString(),
    };

    this.sendMessage(
      requester,
      "human",
      MessageType.APPROVAL_REQUEST,
      subject,
      content,
      value > 100 ? MessagePriority.HIGH : MessagePriority.NORMAL
    );

    const pending = this.mailboxes.get("pending_approvals") || [];
    pending.push({
      id: crypto.randomUUID(),
      type: MessageType.APPROVAL_REQUEST,
      sender: requester,
      recipient: "human",
      subject,
      content,
      priority: value > 100 ? MessagePriority.HIGH : MessagePriority.NORMAL,
      correlation_id: approvalId,
      metadata: {},
      created_at: new Date(),
      expires_at: null,
      retry_count: 0,
    });
    this.mailboxes.set("pending_approvals", pending);

    return approvalId;
  }

  getPendingApprovals(): Array<Record<string, unknown>> {
    const pending = this.mailboxes.get("pending_approvals") || [];
    return pending
      .map((m) => (m.content as Record<string, unknown>) || {})
      .filter((c) => c.status === "pending");
  }

  approve(approvalId: string, approver = "human"): boolean {
    return this.resolveApproval(approvalId, true, approver);
  }

  reject(approvalId: string, reason = "", approver = "human"): boolean {
    return this.resolveApproval(approvalId, false, approver, reason);
  }

  private resolveApproval(
    approvalId: string,
    approved: boolean,
    approver: string,
    reason = ""
  ): boolean {
    for (const [mailboxId, messages] of this.mailboxes.entries()) {
      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const content = msg.content as Record<string, unknown> | null;
        if (content && content.approval_id === approvalId && content.status === "pending") {
          content.status = approved ? "approved" : "rejected";
          content.approver = approver;
          content.resolved_at = new Date().toISOString();
          if (!approved) {
            content.reason = reason;
          }

          this.sendMessage(
            "system",
            msg.sender,
            MessageType.APPROVAL_RESPONSE,
            approved ? "Request Approved" : "Request Rejected",
            content
          );

          // Remove the resolved message from the mailbox (especially pending_approvals).
          messages.splice(i, 1);
          this.mailboxes.set(mailboxId, messages);
          return true;
        }
      }
    }
    return false;
  }

  escalate(
    fromAgent: string,
    subject: string,
    details: Record<string, unknown>,
    urgency: MessagePriority = MessagePriority.HIGH
  ): void {
    this.sendMessage(
      fromAgent,
      "human",
      MessageType.ESCALATION,
      `ESCALATION: ${subject}`,
      details,
      urgency
    );
  }

  getStats(): {
    total_agents: number;
    online_agents: number;
    pending_tasks: number;
    total_messages: number;
    message_history_size: number;
    subscriptions: number;
  } {
    let totalMessages = 0;
    for (const m of this.mailboxes.values()) {
      totalMessages += m.length;
    }

    return {
      total_agents: this.agents.size,
      online_agents: Array.from(this.agents.values()).filter((a) => a.status === "online")
        .length,
      pending_tasks: this.pendingTasks.size,
      total_messages: totalMessages,
      message_history_size: this.messageHistory.length,
      subscriptions: this.subscriptions.size,
    };
  }

  getAgentStatus(): Record<string, AgentInfo> {
    const out: Record<string, AgentInfo> = {};
    for (const [id, info] of this.agents.entries()) {
      out[id] = { ...info };
    }
    return out;
  }
}

let _messageBus: MessageBus | null = null;

export function getMessageBus(): MessageBus {
  if (!_messageBus) {
    _messageBus = new MessageBus();
  }
  return _messageBus;
}

export function resetMessageBusForTests(): void {
  _messageBus = null;
}
