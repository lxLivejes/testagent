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
  seq: number;
  type: string;
  status: string;
  note: string;
  agent_id: string | null;
  repeat: number;
  exit_code: number | null;
  case_ids: string[] | null;
  /** 与 case_ids 同序的用例名称快照；旧测试数据可省略 */
  case_names?: string[] | null;
  /** 沿用 case_ids 顺序的标签去重并集；旧测试数据可省略 */
  case_tags?: string[] | null;
  engine: string | null;
  executor?: string | null;
  operator?: string | null;
  /** 运行级人工标记：candidate / pending；旧测试数据可省略 */
  mark?: string | null;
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

export interface SettingRowLike {
  key: string;
  value: unknown;
  updated_at: Date;
}

export interface CaseSetRowLike {
  id: string;
  name: string;
  kind: string;
  description: string;
  created_at: Date;
  updated_at: Date;
}

export interface RunFakeStore {
  runs: RunRowLike[];
  agents: AgentRowLike[];
  caseSets?: CaseSetRowLike[];
  cases: CaseRowLike[];
  runConfigIds: string[];
  writes: Write[];
  /** 编号计数器；未设置时按 value=0 初始化 */
  runCounters?: Array<{ name: string; value: number }>;
  runResults?: Array<{ run_id: string; result: unknown; created_at: Date }>;
  baselines?: Array<{ type: string; run_id: string; record: unknown; created_at: Date }>;
  settings?: SettingRowLike[];
  verdicts?: Array<{
    run_id: string;
    case_id: string;
    run_index: number;
    verdict: string;
    updated_at: Date;
  }>;
}

export interface Write {
  sql: string;
  parameters: readonly unknown[];
}

function lastParam(params: readonly unknown[]): unknown {
  return params[params.length - 1];
}

/** jsonb 列在 fake 里保持数组形态：插入/更新值可能是 JSON 字符串 */
function jsonArray(value: unknown): string[] | undefined {
  if (typeof value === 'string') return JSON.parse(value) as string[];
  return Array.isArray(value) ? value.map(String) : undefined;
}

/** 从 where/update 子句里取 `"col" = $N` 的参数下标（0 基），没有返回 -1 */
function paramIndex(sql: string, column: string): number {
  const match = sql.match(new RegExp(`"${column}"\\s*=\\s*\\$(\\d+)`));
  return match ? parseInt(match[1]!, 10) - 1 : -1;
}

/**
 * 内存型 Kysely：查询按 SQL 形态返回预置数据，记录所有 SQL 写入，
 * 供 Runner 测试（成功/失败/取消/超时/缺二进制）与日志断言使用。
 */
class RecordingRunDriver implements Driver {
  constructor(private readonly store: RunFakeStore) {}

  /** 旧测试数据没有 case_names 快照，按当前用例库回退 */
  private liveCaseNames(row: RunRowLike): string[] {
    const ids = row.case_ids ?? [];
    return ids.map((id) => {
      const item = this.store.cases.find((c) => c.suite === row.type && c.id === id);
      const record = (item?.record ?? {}) as Record<string, unknown>;
      const name = record.title ?? record.name;
      return typeof name === 'string' && name.trim() ? name.trim() : id;
    });
  }

  /** 旧测试数据没有 case_tags 快照，按当前用例库回退 */
  private liveCaseTags(row: RunRowLike): string[] {
    const ids = row.case_ids ?? [];
    const tags: string[] = [];
    for (const item of this.store.cases) {
      if (item.suite !== row.type || !ids.includes(item.id)) continue;
      const record = (item.record ?? {}) as Record<string, unknown>;
      for (const tag of Array.isArray(record.tags) ? record.tags.map(String) : []) {
        if (!tags.includes(tag)) tags.push(tag);
      }
    }
    return tags;
  }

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
      // returningAll：按 SQL 的列顺序映射参数，构造本次插入的行并写回 store
      const params = compiled.parameters;
      const columns = this.insertColumns(compiled.sql);
      const values = new Map(columns.map((column, index) => [column, params[index]]));
      const rawCaseIds = values.get('case_ids');
      const row: RunRowLike = {
        id: String(values.get('id')),
        seq: Number(values.get('seq')),
        type: String(values.get('type')),
        status: String(values.get('status')),
        note: String(values.get('note')),
        agent_id: (values.get('agent_id') as string | null) ?? null,
        repeat: Number(values.get('repeat')),
        exit_code: null,
        case_ids:
          typeof rawCaseIds === 'string'
            ? (JSON.parse(rawCaseIds) as string[])
            : ((rawCaseIds as string[] | null) ?? null),
        case_names: jsonArray(values.get('case_names')),
        case_tags: jsonArray(values.get('case_tags')),
        engine: null,
        executor: (values.get('executor') as string | null) ?? null,
        operator: (values.get('operator') as string | null) ?? null,
        mark: (values.get('mark') as string | null) ?? null,
        analysis: null,
        summary: null,
        error: null,
        created_at: values.get('created_at') as Date,
        updated_at: values.get('updated_at') as Date,
        started_at: null,
        finished_at: null,
      };
      this.store.runs.push(row);
      return { rows: [row] };
    }
    if (/update ["']run_counters["']?/.test(compiled.sql)) {
      // set "value" = "value" + $n where "name" = $m returning "value"
      const counters = (this.store.runCounters ??= [{ name: 'run', value: 0 }]);
      const nameIdx = paramIndex(compiled.sql, 'name');
      const name = nameIdx >= 0 ? String(compiled.parameters[nameIdx]) : 'run';
      let counter = counters.find((item) => item.name === name);
      if (!counter) {
        counter = { name, value: 0 };
        counters.push(counter);
      }
      counter.value += 1;
      return { rows: [{ value: counter.value }] };
    }
    if (/update "runs"/.test(compiled.sql)) {
      // applyRunUpdate 已返回 { rows: 应用后的行 }，直接返回避免二次包裹
      return this.applyRunUpdate(compiled);
    }
    if (/from "runs"/.test(compiled.sql)) {
      const inMatch = compiled.sql.match(/"id"\s+in\s+\(([^)]+)\)/);
      if (inMatch) {
        const indices = Array.from(inMatch[1]!.matchAll(/\$(\d+)/g)).map(
          (match) => parseInt(match[1]!, 10) - 1,
        );
        const ids = new Set(indices.map((index) => String(compiled.parameters[index])));
        return { rows: this.store.runs.filter((row) => ids.has(row.id)) };
      }
      // 评审接口：where "seq" in ($1, $2)
      const seqInMatch = compiled.sql.match(/"seq"\s+in\s+\(([^)]+)\)/);
      if (seqInMatch) {
        const indices = Array.from(seqInMatch[1]!.matchAll(/\$(\d+)/g)).map(
          (match) => parseInt(match[1]!, 10) - 1,
        );
        const seqs = new Set(indices.map((index) => Number(compiled.parameters[index])));
        return { rows: this.store.runs.filter((row) => seqs.has(row.seq)) };
      }
      // where "id" = $n：单条查询
      const idIdx = paramIndex(compiled.sql, 'id');
      if (idIdx >= 0) {
        return {
          rows: this.store.runs.filter((row) => row.id === String(compiled.parameters[idIdx])),
        };
      }
      // 列表查询：应用 type/status 过滤并按创建时间倒序，与真实查询一致
      let rows = this.store.runs.slice();
      const typeIdx = paramIndex(compiled.sql, 'type');
      if (typeIdx >= 0) {
        rows = rows.filter((row) => row.type === String(compiled.parameters[typeIdx]));
      }
      const statusIdx = paramIndex(compiled.sql, 'status');
      if (statusIdx >= 0) {
        rows = rows.filter((row) => row.status === String(compiled.parameters[statusIdx]));
      }
      const seqIdx = paramIndex(compiled.sql, 'seq');
      if (seqIdx >= 0) {
        rows = rows.filter((row) => row.seq === Number(compiled.parameters[seqIdx]));
      }
      const markIdx = paramIndex(compiled.sql, 'mark');
      if (markIdx >= 0) {
        rows = rows.filter((row) => row.mark === String(compiled.parameters[markIdx]));
      }
      // 用例编号精确筛选：case_ids @> jsonb_build_array($n::text)
      const caseIdMatch = /jsonb_build_array\(\$(\d+)::text\)/.exec(compiled.sql);
      if (caseIdMatch) {
        const wanted = String(compiled.parameters[parseInt(caseIdMatch[1]!, 10) - 1]);
        rows = rows.filter((row) => (row.case_ids ?? []).includes(wanted));
      }
      // 用例名称：case_names 快照转 JSON 文本后 ilike，旧测试数据回退实时用例
      if (compiled.sql.includes('"runs"."case_names"::text ilike')) {
        const nameMatch = /"runs"\."case_names"::text ilike \$(\d+)/i.exec(compiled.sql);
        const keyword = String(compiled.parameters[parseInt(nameMatch![1]!, 10) - 1] ?? '')
          .replace(/^%|%$/g, '')
          .toLowerCase();
        rows = rows.filter((row) => {
          const names = row.case_names?.length ? row.case_names : this.liveCaseNames(row);
          return JSON.stringify(names).toLowerCase().includes(keyword);
        });
      }
      // 人工判定：pass = 有通过且无失败；fail = 存在失败判定
      if (compiled.sql.includes('run_case_verdicts')) {
        const verdicts = this.store.verdicts ?? [];
        const has = (runId: string, value: string) =>
          verdicts.some((item) => item.run_id === runId && item.verdict === value);
        if (/verdict = 'pass'/.test(compiled.sql)) {
          rows = rows.filter((row) => has(row.id, 'pass') && !has(row.id, 'fail'));
        } else if (/verdict = 'fail'/.test(compiled.sql)) {
          rows = rows.filter((row) => has(row.id, 'fail'));
        }
      }
      // 标签筛选：命中 case_tags 快照中的任一标签，与 JSONB ?| 语义一致
      if (compiled.sql.includes('?|')) {
        const tagsIdx = compiled.parameters.findIndex((param) => Array.isArray(param));
        const selected = tagsIdx >= 0 ? (compiled.parameters[tagsIdx] as string[]).map(String) : [];
        rows = rows.filter((row) => {
          const tags = row.case_tags?.length ? row.case_tags : this.liveCaseTags(row);
          return tags.some((tag) => selected.includes(tag));
        });
      }
      if (/count\(/i.test(compiled.sql)) return { rows: [{ count: rows.length }] };
      rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return { rows };
    }
    if (/insert into ["']case_sets["']?/.test(compiled.sql)) {
      const columns = this.insertColumns(compiled.sql, 'case_sets');
      const values = new Map(columns.map((column, index) => [column, compiled.parameters[index]]));
      const row: CaseSetRowLike = {
        id: String(values.get('id')),
        name: String(values.get('name')),
        kind: String(values.get('kind')),
        description: String(values.get('description') ?? ''),
        created_at: values.get('created_at') as Date,
        updated_at: values.get('updated_at') as Date,
      };
      (this.store.caseSets ??= []).push(row);
      return { rows: [row] };
    }
    if (/update ["']case_sets["']?/.test(compiled.sql)) {
      const setIdx = compiled.sql.indexOf('set ');
      const rest = compiled.sql.slice(setIdx + 4);
      const whereIdx = rest.indexOf(' where ');
      const whereClause = whereIdx >= 0 ? rest.slice(whereIdx + 6) : '';
      const setClause = (whereIdx >= 0 ? rest.slice(0, whereIdx) : rest).trim();
      const setPairs = new Map<string, number>();
      for (const m of setClause.matchAll(/"(\w+)"\s*=\s*\$(\d+)/g)) {
        setPairs.set(m[1], parseInt(m[2], 10) - 1);
      }
      const idIdx = paramIndex(whereClause, 'id');
      const id = idIdx >= 0 ? String(compiled.parameters[idIdx]) : '';
      const applies: CaseSetRowLike[] = [];
      this.store.caseSets = (this.store.caseSets ?? []).map((row) => {
        if (row.id !== id) return row;
        const next = { ...row } as Record<string, unknown>;
        for (const [column, paramIdx] of setPairs) next[column] = compiled.parameters[paramIdx];
        const updated = next as unknown as CaseSetRowLike;
        applies.push(updated);
        return updated;
      });
      return { rows: applies };
    }
    if (/delete from ["']case_sets["']?/.test(compiled.sql)) {
      const id = String(lastParam(compiled.parameters));
      this.store.caseSets = (this.store.caseSets ?? []).filter((row) => row.id !== id);
      return { rows: [] };
    }
    if (/from ["']case_sets["']?/.test(compiled.sql)) {
      let rows = (this.store.caseSets ?? []).slice();
      const idIdx = paramIndex(compiled.sql, 'id');
      if (idIdx >= 0) {
        rows = rows.filter((row) => row.id === String(compiled.parameters[idIdx]));
      }
      if (/count\(/i.test(compiled.sql)) return { rows: [{ count: rows.length }] };
      rows.sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
      return { rows };
    }
    if (/from "agents"/.test(compiled.sql)) {
      const id = lastParam(compiled.parameters);
      return { rows: id ? this.store.agents.filter((row) => row.id === String(id)) : [] };
    }
    if (/insert into ["']app_settings["']?/.test(compiled.sql)) {
      // 列顺序与 settings service 的 values 一致：key / value / updated_at；upsert 覆盖同 key
      const [key, value, updatedAt] = compiled.parameters;
      const settings = (this.store.settings ??= []);
      const next: SettingRowLike = {
        key: String(key),
        value,
        updated_at: (updatedAt as Date | undefined) ?? new Date(),
      };
      const index = settings.findIndex((row) => row.key === next.key);
      if (index >= 0) settings[index] = next;
      else settings.push(next);
      return { rows: [next] };
    }
    if (/delete from ["']app_settings["']?/.test(compiled.sql)) {
      const key = String(compiled.parameters[0]);
      const settings = this.store.settings ?? [];
      const index = settings.findIndex((row) => row.key === key);
      if (index >= 0) settings.splice(index, 1);
      return { rows: [] };
    }
    if (/from ["']app_settings["']?/.test(compiled.sql)) {
      const keyIdx = paramIndex(compiled.sql, 'key');
      const rows = (this.store.settings ?? []).filter(
        (row) => keyIdx < 0 || row.key === String(compiled.parameters[keyIdx]),
      );
      return { rows };
    }
    if (/insert into ["']cases["']?/.test(compiled.sql)) {
      // 列顺序与 service 的 values 对象一致：suite / id / sort_order / record / updated_at
      const [suite, id, sortOrder, record, updatedAt] = compiled.parameters;
      const row: CaseRowLike = {
        suite: String(suite),
        id: String(id),
        sort_order: Number(sortOrder),
        record,
        updated_at: (updatedAt as Date | undefined) ?? new Date(),
      };
      this.store.cases.push(row);
      return { rows: [row] };
    }
    if (/update ["']cases["']?/.test(compiled.sql)) {
      return this.applyCaseUpdate(compiled);
    }
    if (/delete from ["']cases["']?/.test(compiled.sql)) {
      const suite = String(compiled.parameters[0]);
      const id = String(compiled.parameters[1]);
      const index = this.store.cases.findIndex((row) => row.suite === suite && row.id === id);
      if (index < 0) return { rows: [] };
      const [removed] = this.store.cases.splice(index, 1);
      return { rows: removed ? [{ suite: removed.suite, id: removed.id }] : [] };
    }
    if (
      /jsonb_array_elements_text/.test(compiled.sql) &&
      /from ["']cases["']?/.test(compiled.sql)
    ) {
      // 标签字典：展开 record->'tags' 去重，供 GET /api/cases/tags 使用
      let rows = this.store.cases.slice();
      const suiteIdx = paramIndex(compiled.sql, 'suite');
      if (suiteIdx >= 0) {
        rows = rows.filter((row) => row.suite === String(compiled.parameters[suiteIdx]));
      }
      const tags = new Set<string>();
      for (const row of rows) {
        const record = (row.record ?? {}) as Record<string, unknown>;
        if (Array.isArray(record.tags)) {
          for (const tag of record.tags) tags.add(String(tag));
        }
      }
      return {
        rows: Array.from(tags)
          .sort()
          .map((tag) => ({ tag })),
      };
    }
    if (/from ["']cases["']?/.test(compiled.sql)) {
      let rows = this.store.cases.slice();
      const suiteIdx = paramIndex(compiled.sql, 'suite');
      if (suiteIdx >= 0) {
        rows = rows.filter((row) => row.suite === String(compiled.parameters[suiteIdx]));
      }
      const idIdx = paramIndex(compiled.sql, 'id');
      if (idIdx >= 0) {
        rows = rows.filter((row) => row.id === String(compiled.parameters[idIdx]));
      }
      // 名称关键字：P8 name / 对话 title、query，与 ILIKE 一样忽略大小写包含
      const nameParam = /"record"->>'name' ilike \$(\d+)/i.exec(compiled.sql);
      if (nameParam) {
        const keyword = String(compiled.parameters[parseInt(nameParam[1]!, 10) - 1])
          .replace(/^%|%$/g, '')
          .toLowerCase();
        rows = rows.filter((row) => {
          const record = (row.record ?? {}) as Record<string, unknown>;
          return ['name', 'title', 'query'].some((key) =>
            String(record[key] ?? '')
              .toLowerCase()
              .includes(keyword),
          );
        });
      }
      // 标签：?| 任一命中
      const tagsParam = /->'tags'\s*\?\|[^$]*\$(\d+)/i.exec(compiled.sql);
      if (tagsParam) {
        const wanted = compiled.parameters[parseInt(tagsParam[1]!, 10) - 1];
        const selected = Array.isArray(wanted) ? wanted.map(String) : [];
        rows = rows.filter((row) => {
          const record = (row.record ?? {}) as Record<string, unknown>;
          const tags = Array.isArray(record.tags) ? record.tags.map(String) : [];
          return tags.some((tag) => selected.includes(tag));
        });
      }
      if (/count\(/i.test(compiled.sql)) return { rows: [{ count: rows.length }] };
      if (/max\(/i.test(compiled.sql)) {
        const max = rows.reduce((acc, row) => Math.max(acc, row.sort_order), -1);
        return { rows: [{ max: rows.length ? max : null }] };
      }
      // 用例列表：updated_at 倒序（空值最后），同时间戳按 suite / 顺序 / id 兜底
      rows.sort((a, b) => {
        const aTime = a.updated_at ? a.updated_at.getTime() : -Infinity;
        const bTime = b.updated_at ? b.updated_at.getTime() : -Infinity;
        if (aTime !== bTime) return bTime - aTime;
        return (
          a.suite.localeCompare(b.suite) || a.sort_order - b.sort_order || a.id.localeCompare(b.id)
        );
      });
      const limitMatch = compiled.sql.match(/limit \$(\d+)/i);
      const offsetMatch = compiled.sql.match(/offset \$(\d+)/i);
      const limit = limitMatch
        ? Number(compiled.parameters[parseInt(limitMatch[1]!, 10) - 1])
        : rows.length;
      const offset = offsetMatch
        ? Number(compiled.parameters[parseInt(offsetMatch[1]!, 10) - 1])
        : 0;
      return { rows: rows.slice(offset, offset + limit) };
    }
    if (/insert into ["']run_case_verdicts["']?/.test(compiled.sql)) {
      const [runId, caseId, runIndex, verdict, updatedAt] = compiled.parameters;
      const verdicts = (this.store.verdicts ??= []);
      const next = {
        run_id: String(runId),
        case_id: String(caseId),
        run_index: Number(runIndex),
        verdict: String(verdict),
        updated_at: (updatedAt as Date | undefined) ?? new Date(),
      };
      const index = verdicts.findIndex(
        (row) =>
          row.run_id === next.run_id &&
          row.case_id === next.case_id &&
          row.run_index === next.run_index,
      );
      if (index >= 0) verdicts[index] = next;
      else verdicts.push(next);
      return { rows: [] };
    }
    if (/delete from ["']run_case_verdicts["']?/.test(compiled.sql)) {
      const runIdIdx = paramIndex(compiled.sql, 'run_id');
      const caseIdIdx = paramIndex(compiled.sql, 'case_id');
      const runIndexIdx = paramIndex(compiled.sql, 'run_index');
      const verdicts = this.store.verdicts ?? [];
      const index = verdicts.findIndex(
        (row) =>
          row.run_id === String(compiled.parameters[runIdIdx]) &&
          row.case_id === String(compiled.parameters[caseIdIdx]) &&
          row.run_index === Number(compiled.parameters[runIndexIdx]),
      );
      if (index < 0) return { rows: [] };
      verdicts.splice(index, 1);
      return { rows: [] };
    }
    if (/from ["']run_case_verdicts["']?/.test(compiled.sql)) {
      let rows = (this.store.verdicts ?? []).slice();
      const inMatch = compiled.sql.match(/"run_id"\s+in\s+\(([^)]+)\)/);
      if (inMatch) {
        const indices = Array.from(inMatch[1]!.matchAll(/\$(\d+)/g)).map(
          (match) => parseInt(match[1]!, 10) - 1,
        );
        const ids = new Set(indices.map((index) => String(compiled.parameters[index])));
        rows = rows.filter((row) => ids.has(row.run_id));
      } else {
        const runIdIdx = paramIndex(compiled.sql, 'run_id');
        if (runIdIdx >= 0) {
          rows = rows.filter((row) => row.run_id === String(compiled.parameters[runIdIdx]));
        }
      }
      const caseIdIdx = paramIndex(compiled.sql, 'case_id');
      if (caseIdIdx >= 0) {
        rows = rows.filter((row) => row.case_id === String(compiled.parameters[caseIdIdx]));
      }
      const runIndexIdx = paramIndex(compiled.sql, 'run_index');
      if (runIndexIdx >= 0) {
        rows = rows.filter((row) => row.run_index === Number(compiled.parameters[runIndexIdx]));
      }
      return { rows };
    }
    if (/insert into ["']run_configs["']?/.test(compiled.sql)) {
      // 记录落库的 run_id，供测试断言配置按运行落库
      const runId = compiled.parameters[0] as string | undefined;
      this.store.runConfigIds.push(runId ?? `cfg-${this.store.runConfigIds.length + 1}`);
      return { rows: [] };
    }
    if (/insert into ["']run_results["']?/.test(compiled.sql)) {
      const columns = this.insertColumns(compiled.sql, 'run_results');
      const values = new Map(columns.map((column, index) => [column, compiled.parameters[index]]));
      const next = {
        run_id: String(values.get('run_id')),
        result: values.get('result'),
        created_at: (values.get('created_at') as Date | undefined) ?? new Date(),
      };
      const results = (this.store.runResults ??= []);
      const index = results.findIndex((row) => row.run_id === next.run_id);
      if (index >= 0) results[index] = next;
      else results.push(next);
      return { rows: [next] };
    }
    if (/from ["']run_results["']/.test(compiled.sql)) {
      const inMatch = compiled.sql.match(/"run_id"\s+in\s+\(([^)]+)\)/);
      if (inMatch) {
        const indices = Array.from(inMatch[1]!.matchAll(/\$(\d+)/g)).map(
          (match) => parseInt(match[1]!, 10) - 1,
        );
        const ids = new Set(indices.map((index) => String(compiled.parameters[index])));
        return { rows: (this.store.runResults ?? []).filter((row) => ids.has(row.run_id)) };
      }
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

  /** 解析 insert into "runs" (col1, col2, …) 的列名，按参数顺序映射 */
  private insertColumns(sql: string, table = 'runs'): string[] {
    const match = sql.match(new RegExp(`insert into ["']?${table}["']?\\s*\\(([^)]+)\\)`, 'i'));
    if (!match) return [];
    return match[1]!.split(',').map((column) => column.trim().replace(/^["']|["']$/g, ''));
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
          // jsonb 列写入时是 JSON 字符串，落库行保持数组形态便于断言
          next[column] =
            ['case_ids', 'case_names', 'case_tags'].includes(column) && typeof value === 'string'
              ? JSON.parse(value)
              : value;
        }
        const updated = { ...row, ...next } as RunRowLike;
        const idx = this.store.runs.findIndex((r) => r.id === row.id);
        if (idx >= 0) this.store.runs[idx] = updated;
        return updated;
      });
    return { rows: applied };
  }

  /** update "cases" set "record" = $n … where "suite" = $n and "id" = $n */
  private applyCaseUpdate(compiled: { sql: string; parameters: readonly unknown[] }): {
    rows: unknown[];
  } {
    const setIdx = compiled.sql.indexOf('set ');
    if (setIdx < 0) return { rows: [] };
    const rest = compiled.sql.slice(setIdx + 4);
    const whereIdx = rest.indexOf(' where ');
    const whereClause = whereIdx >= 0 ? rest.slice(whereIdx + 6) : '';
    const setClause = (whereIdx >= 0 ? rest.slice(0, whereIdx) : rest).trim();

    const setPairs = new Map<string, number>();
    for (const m of setClause.matchAll(/"(\w+)"\s*=\s*\$(\d+)/g)) {
      setPairs.set(m[1], parseInt(m[2], 10) - 1);
    }
    const suiteIdx = paramIndex(whereClause, 'suite');
    const idIdx = paramIndex(whereClause, 'id');
    if (suiteIdx < 0 || idIdx < 0) return { rows: [] };
    const suite = String(compiled.parameters[suiteIdx]);
    const id = String(compiled.parameters[idIdx]);

    const applied: CaseRowLike[] = [];
    this.store.cases = this.store.cases.map((row) => {
      if (row.suite !== suite || row.id !== id) return row;
      const next: Record<string, unknown> = { ...row };
      for (const [column, paramIdx] of setPairs) next[column] = compiled.parameters[paramIdx];
      const updated = next as unknown as CaseRowLike;
      applied.push(updated);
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
