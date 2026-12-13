export enum MemoryType {
  SHORT_TERM = "short_term",
  LONG_TERM = "long_term",
  EPISODIC = "episodic",
  SEMANTIC = "semantic",
  WORKING = "working",
  SHARED = "shared",
}

export interface MemoryEntry {
  id: number;
  key: string;
  value: unknown;
  memory_type: MemoryType;
  agent_id: string;
  tags: string[];
  importance: number;
  created_at: Date;
  expires_at: Date | null;
  metadata: Record<string, unknown>;
}

export interface StoreOptions {
  memoryType?: MemoryType;
  agentId?: string;
  tags?: string[];
  importance?: number;
  expiresInSeconds?: number | null;
  metadata?: Record<string, unknown>;
}

export interface QueryOptions {
  memoryType?: MemoryType;
  tags?: string[];
  searchKey?: string;
  limit?: number;
}

type SubscriberCallback = (key: string, value: unknown) => void;

// MOCKED — in-memory replacement for SQLite + ChromaDB (data lost on process restart)
export class SharedMemory {
  private entries = new Map<string, MemoryEntry>();
  private nextId = 1;
  private subscribers = new Map<string, SubscriberCallback[]>();

  constructor() {
    console.info("[Memory] In-memory SharedMemory initialized (SQLite/ChromaDB stubbed)");
  }

  store(key: string, value: unknown, options: StoreOptions = {}): boolean {
    const {
      memoryType = MemoryType.SHORT_TERM,
      agentId = "",
      tags = [],
      importance = 1.0,
      expiresInSeconds = null,
      metadata = {},
    } = options;

    const now = new Date();
    const expiresAt =
      expiresInSeconds && expiresInSeconds > 0
        ? new Date(now.getTime() + expiresInSeconds * 1000)
        : null;

    const existing = this.entries.get(key);
    const entry: MemoryEntry = {
      id: existing ? existing.id : this.nextId++,
      key,
      value,
      memory_type: memoryType,
      agent_id: agentId,
      tags: [...tags],
      importance,
      created_at: now,
      expires_at: expiresAt,
      metadata: { ...metadata },
    };

    this.entries.set(key, entry);
    this.notifySubscribers(key, value);
    return true;
  }

  retrieve<T = unknown>(key: string, defaultValue: T | null = null): T {
    const entry = this.entries.get(key);
    if (!entry) {
      return defaultValue as T;
    }
    if (entry.expires_at && Date.now() > entry.expires_at.getTime()) {
      this.entries.delete(key);
      return defaultValue as T;
    }
    return entry.value as T;
  }

  semanticSearch(query: string, limit = 5): Array<{
    content: string;
    metadata: Record<string, unknown>;
    distance: number;
    key: string;
  }> {
    const needle = query.toLowerCase();
    const matches: Array<{
      content: string;
      metadata: Record<string, unknown>;
      distance: number;
      key: string;
    }> = [];

    for (const entry of this.entries.values()) {
      if (entry.expires_at && Date.now() > entry.expires_at.getTime()) {
        this.entries.delete(entry.key);
        continue;
      }
      if (
        entry.memory_type !== MemoryType.SEMANTIC &&
        entry.memory_type !== MemoryType.LONG_TERM
      ) {
        continue;
      }
      const content =
        typeof entry.value === "string" ? entry.value : JSON.stringify(entry.value);
      if (
        content.toLowerCase().includes(needle) ||
        entry.key.toLowerCase().includes(needle)
      ) {
        matches.push({
          content,
          metadata: {
            key: entry.key,
            agent_id: entry.agent_id,
            tags: entry.tags.join(","),
            timestamp: entry.created_at.toISOString(),
            ...entry.metadata,
          },
          distance: 0.1,
          key: entry.key,
        });
      }
    }

    return matches.slice(0, limit);
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  query(options: QueryOptions = {}): MemoryEntry[] {
    const { memoryType, tags, searchKey, limit = 100 } = options;
    const now = Date.now();
    const results: MemoryEntry[] = [];

    for (const [key, entry] of this.entries.entries()) {
      if (entry.expires_at && now > entry.expires_at.getTime()) {
        this.entries.delete(key);
        continue;
      }
      if (memoryType && entry.memory_type !== memoryType) {
        continue;
      }
      if (searchKey && !entry.key.includes(searchKey)) {
        continue;
      }
      if (tags && tags.length > 0) {
        const hasAll = tags.every((tag) => entry.tags.includes(tag));
        if (!hasAll) {
          continue;
        }
      }
      results.push(entry);
    }

    results.sort((a, b) => {
      if (b.importance !== a.importance) return b.importance - a.importance;
      return b.created_at.getTime() - a.created_at.getTime();
    });

    return results.slice(0, limit);
  }

  getRecent(limit = 50, memoryType?: MemoryType): MemoryEntry[] {
    return this.query({ memoryType, limit });
  }

  subscribe(keyPattern: string, callback: SubscriberCallback): void {
    const list = this.subscribers.get(keyPattern) || [];
    list.push(callback);
    this.subscribers.set(keyPattern, list);
  }

  private notifySubscribers(key: string, value: unknown): void {
    for (const [pattern, callbacks] of this.subscribers.entries()) {
      if (pattern === "*" || key.includes(pattern)) {
        for (const cb of callbacks) {
          try {
            cb(key, value);
          } catch (err) {
            console.error("[Memory] Subscriber error:", err);
          }
        }
      }
    }
  }

  cleanupExpired(): number {
    const now = Date.now();
    let deleted = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expires_at && now > entry.expires_at.getTime()) {
        this.entries.delete(key);
        deleted++;
      }
    }
    return deleted;
  }

  clear(memoryType?: MemoryType): void {
    if (!memoryType) {
      this.entries.clear();
      return;
    }
    for (const [key, entry] of this.entries.entries()) {
      if (entry.memory_type === memoryType) {
        this.entries.delete(key);
      }
    }
  }

  getStats(): { total_entries: number; by_type: Record<string, number> } {
    const byType: Record<string, number> = {};
    for (const entry of this.entries.values()) {
      byType[entry.memory_type] = (byType[entry.memory_type] || 0) + 1;
    }
    return {
      total_entries: this.entries.size,
      by_type: byType,
    };
  }

  storeTask(taskId: string, taskData: Record<string, unknown>): void {
    this.store(`task:${taskId}`, taskData, {
      memoryType: MemoryType.WORKING,
      expiresInSeconds: 86400,
    });
  }

  getTask(taskId: string): Record<string, unknown> | null {
    return this.retrieve<Record<string, unknown> | null>(`task:${taskId}`, null);
  }

  storeResult(agentId: string, operation: string, result: unknown): void {
    this.store(`result:${agentId}:${operation}:${Date.now()}`, result, {
      memoryType: MemoryType.EPISODIC,
      agentId,
      expiresInSeconds: 604800,
    });
  }

  storeKnowledge(topic: string, knowledge: Record<string, unknown>): void {
    this.store(`knowledge:${topic}`, knowledge, {
      memoryType: MemoryType.SEMANTIC,
      importance: 0.8,
    });
  }

  getKnowledge(topic: string): Record<string, unknown> | null {
    return this.retrieve<Record<string, unknown> | null>(`knowledge:${topic}`, null);
  }

  storeShared(key: string, value: unknown, importance = 1.0): void {
    this.store(key, value, {
      memoryType: MemoryType.SHARED,
      importance,
    });
  }

  getShared<T = unknown>(key: string, defaultValue: T | null = null): T {
    return this.retrieve<T>(key, defaultValue);
  }
}

let _memory: SharedMemory | null = null;

export function getMemory(): SharedMemory {
  if (!_memory) {
    _memory = new SharedMemory();
  }
  return _memory;
}

export function resetMemoryForTests(): void {
  _memory = null;
}
