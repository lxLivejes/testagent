import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type Driver,
} from 'kysely';

export interface RunRowLike {
  id: string;
  type: string;
  status: string;
  note: string;
  agent_id: string | null;
  repeat: number;
  exit_code: number | null;
  case_ids: string[] | null;
  engine: string | null;
  analysis?: unknown;
  summary: unknown;
  error: string | null;
  created_at: Date;
  updated_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface AgentRowLike {
  id: string;
  name: string;
  config: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface CaseRowLike {
  suite: string;
  id: string;
  sort_order: number;
  record: unknown;
  updated_at: Date | null;
}

export interface RunFakeStore {
  runs: RunRowLike[];
  agents: AgentRowLike[];
  cases: CaseRowLike[];
  runConfigIds: string[];
  writes: Write[];
  runResults?: Array<{ run_id: string; result: unknown; created_at: Date }>;
  baselines?: Array<{ type: string; run_id: string; record: unknown; created_at: Date }>;
}

export interface Write {
  sql: string;
  parameters: readonly unknown[];
}

function lastParam(params: readonly unknown[]): unknown {
  return params[params.length - 1];
}

/**
 * 内存型 Kysely：查询按 SQL 形态返回预置数据，记录所有 SQL 写入，
 * 供 Runner 测试（成功/失败/取消/超时/缺二进制）与日志断言使用。
 */
class RecordingRunDriver implements Driver {
  constructor(private readonly store: RunFakeStore) {}

  async init(): Promise<void> {}
  async beginTransaction(): Promise<void> {}
  async commitTransaction(): Promise<void> {}
  async rollbackTransaction(): Promise<void> {}
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}

  async acquireConnection(): Promise<DatabaseConnection> {
    const runQuery = (compiled: { sql: string; parameters: readonly unknown[] }) => {
      this.store.writes.push({ sql: compiled.sql, parameters: compiled.parameters });
      return this.rowsFor(compiled);
    };
    return {
      adapter: new PostgresAdapter(),
      async executeQuery(compiled: { sql: string; parameters: readonly unknown[] }) {
        return runQuery(compiled);
      },
      async *streamQuery() {
        // 测试不需要流式查询
      },
    } as unknown as DatabaseConnection;
  }

  private rowsFor(compiled: { sql: string; parameters: readonly unknown[] }): { rows: unknown[] } {
    if (/insert into ["']runs["']?/.test(compiled.sql)) {
      // returningAll：构造本次插入的 runs 行并写入 store，再返回，保持 Kysely returning 语义一致
      const params = compiled.parameters;
      const row: RunRowLike = {
        id: String(params[0]),
        type: String(params[1]),
        status: String(params[2]),
        note: String(params[3]),
        agent_id: params[4],
        repeat: Number(params[5]),
        exit_code: null,
        case_ids:
          typeof params[6] === 'string'
            ? (JSON.parse(params[6]) as string[])
            : ((params[6] as string[] | null) ?? null),
        engine: null,
        analysis: null,
        summary: null,
        error: null,
        created_at: params[7] as Date,
        updated_at: params[8] as Date,
        started_at: null,
        finished_at: null,
      };
      this.store.runs.push(row);
      return { rows: [row] };
    }
    if (/update "runs"/.test(compiled.sql)) {
      // applyRunUpdate 已返回 { rows: 应用后的行 }，直接返回避免二次包裹
      return this.applyRunUpdate(compiled);
    }
    if (/from "runs"/.test(compiled.sql)) {
      const id = lastParam(compiled.parameters);
      return { rows: id ? this.store.runs.filter((row) => row.id === String(id)) : [] };
    }
    if (/from "agents"/.test(compiled.sql)) {
      const id = lastParam(compiled.parameters);
      return { rows: id ? this.store.agents.filter((row) => row.id === String(id)) : [] };
    }
    if (/from "cases"/.test(compiled.sql)) {
      const suite = lastParam(compiled.parameters);
      return {
        rows: suite
          ? this.store.cases.filter((row) => row.suite === String(suite))
          : this.store.cases,
      };
    }
    if (/insert into ["']run_configs["']?/.test(compiled.sql)) {
      // 记录落库的 run_id，供测试断言配置按运行落库
      const runId = compiled.parameters[0] as string | undefined;
      this.store.runConfigIds.push(runId ?? `cfg-${this.store.runConfigIds.length + 1}`);
      return { rows: [] };
    }
    if (/from ["']run_results["']/.test(compiled.sql)) {
      const runId = lastParam(compiled.parameters);
      return {
        rows: (this.store.runResults ?? []).filter((row) => row.run_id === String(runId)),
      };
    }
    if (/delete from ["']baselines["']/.test(compiled.sql)) {
      const type = String(lastParam(compiled.parameters));
      const baselines = this.store.baselines ?? [];
      const index = baselines.findIndex((row) => row.type === type);
      if (index < 0) return { rows: [] };
      baselines.splice(index, 1);
      return { rows: [{ type }] };
    }
    if (/from ["']baselines["']/.test(compiled.sql)) {
      const rows = this.store.baselines ?? [];
      if (/count\(/i.test(compiled.sql)) return { rows: [{ count: rows.length }] };
      const filtered = /where ["']type["']/.test(compiled.sql)
        ? rows.filter((row) => row.type === String(lastParam(compiled.parameters)))
        : rows;
      return { rows: filtered };
    }
    if (/insert into ["']baselines["']/.test(compiled.sql)) {
      const [type, runId, record] = compiled.parameters;
      const createdAt = (compiled.parameters[3] as Date | undefined) ?? new Date();
      const baselines = (this.store.baselines ??= []);
      const next = {
        type: String(type),
        run_id: String(runId),
        record,
        created_at: createdAt,
      };
      const index = baselines.findIndex((row) => row.type === next.type);
      if (index >= 0) baselines[index] = next;
      else baselines.push(next);
      return { rows: [] };
    }
    return { rows: [] };
  }

  /** 按 SQL 形态（update "runs" set … where …）把参数应用到 store.runs */
  private applyRunUpdate(compiled: { sql: string; parameters: readonly unknown[] }): {
    rows: unknown[];
  } {
    const setIdx = compiled.sql.indexOf('set ');
    if (setIdx < 0) return { rows: [] };
    const rest = compiled.sql.slice(setIdx + 4);
    const whereIdx = rest.indexOf(' where ');
    const whereClause = (whereIdx >= 0 ? rest.slice(whereIdx + 6) : '') || '';
    const whereParts = whereClause.split(' and ');
    const idParam = (() => {
      for (const part of whereParts) {
        const m = part.match(/"id"\s*=\s*\$(\d+)/);
        if (m) return parseInt(m[1], 10) - 1;
      }
      return -1;
    })();
    if (idParam < 0) return { rows: [] };

    const setClause = (whereIdx >= 0 ? rest.slice(0, whereIdx) : rest).trim();
    const setPairs = new Map<string, number>();
    for (const m of setClause.matchAll(/"(\w+)"\s*=\s*\$(\d+)/g)) {
      setPairs.set(m[1], parseInt(m[2], 10) - 1);
    }

    const idValue = compiled.parameters[idParam];
    const applied = this.store.runs
      .filter((row) => row.id === String(idValue))
      .map((row) => {
        const next: Record<string, unknown> = {};
        for (const [column, paramIdx] of setPairs) {
          const value = compiled.parameters[paramIdx];
          // jsonb case_ids 写入时是 JSON 字符串，落库行保持数组形态便于断言
          next[column] =
            column === 'case_ids' && typeof value === 'string' ? JSON.parse(value) : value;
        }
        const updated = { ...row, ...next } as RunRowLike;
        const idx = this.store.runs.findIndex((r) => r.id === row.id);
        if (idx >= 0) this.store.runs[idx] = updated;
        return updated;
      });
    return { rows: applied };
  }
}

export function makeFakeRunDb(store: RunFakeStore): Kysely {
  return new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new RecordingRunDriver(store),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

export { type RunRowLike, type AgentRowLike, type CaseRowLike, type RunFakeStore, type Write };
