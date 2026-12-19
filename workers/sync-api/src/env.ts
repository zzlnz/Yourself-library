/** 后端运行环境的最小类型声明（避免引入 @cloudflare/workers-types 依赖） */

export interface D1ResultLike {
  success?: boolean;
  meta?: {
    changes?: number;
    last_row_id?: number;
  };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<D1ResultLike>;
  all<T = unknown>(): Promise<{ results?: T[] }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface DurableObjectStubLike {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
}

export interface SyncHubNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface SyncEnv {
  DB: D1DatabaseLike;
  SYNC_HUB: SyncHubNamespaceLike;
  JWT_SECRET?: string;
  ALLOWED_ORIGIN?: string;
}
