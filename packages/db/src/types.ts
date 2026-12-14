import type { Generated } from 'kysely';

export interface AgentsTable {
  id: string;
  name: string;
  config: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface RunsTable {
  id: string;
  /** 全局自增运行编号，展示为 RUN0000001；创建时从 run_counters 分配 */
  seq: number;
  /** 评测集 id；demo 为特殊值 */
  type: string;
  status: string;
  note: string;
  agent_id: string | null;
  repeat: number;
  exit_code: number | null;
  case_ids: Generated<unknown>;
  /** 与 case_ids 同序的用例名称快照（title / name，缺失回退编号） */
  case_names: Generated<unknown>;
  /** 涉及用例标签的去重并集，供列表筛选 */
  case_tags: Generated<unknown>;
  engine: string | null;
  analysis: Generated<unknown>;
  /** promptfoo / p8 / demo；历史运行由迁移回填 */
  executor: string | null;
  /** P8 运行时传给 PI 的 operator（报告归属与团队作用域） */
  operator: string | null;
  /** 运行级人工标记：candidate / pending，null 表示未标记 */
  mark: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  started_at: Generated<Date | null>;
  finished_at: Generated<Date | null>;
  error: Generated<string | null>;
  summary: Generated<unknown>;
}

export interface CaseSetsTable {
  id: string;
  name: string;
  /** promptfoo / p8 */
  kind: string;
  description: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CasesTable {
  suite: string;
  id: string;
  sort_order: number;
  record: unknown;
  updated_at: Generated<Date | null>;
}

export interface BaselinesTable {
  type: string;
  run_id: string;
  record: unknown;
  created_at: Generated<Date>;
}

export interface RunResultsTable {
  run_id: string;
  result: unknown;
  created_at: Generated<Date>;
}

export interface RunConfigsTable {
  run_id: string;
  text: string;
  created_at: Generated<Date>;
}

export interface RunLogsTable {
  run_id: string;
  text: string;
  updated_at: Generated<Date>;
}

export interface RunCaseVerdictsTable {
  run_id: string;
  case_id: string;
  run_index: number;
  verdict: string;
  updated_at: Date;
}

export interface AppSettingsTable {
  key: string;
  value: unknown;
  updated_at: Generated<Date>;
}

/** 各类业务编号的计数器；value 在事务内自增后分配，不回收 */
export interface RunCountersTable {
  name: string;
  value: number;
}

export interface Database {
  agents: AgentsTable;
  runs: RunsTable;
  case_sets: CaseSetsTable;
  cases: CasesTable;
  baselines: BaselinesTable;
  run_results: RunResultsTable;
  run_configs: RunConfigsTable;
  run_logs: RunLogsTable;
  run_case_verdicts: RunCaseVerdictsTable;
  app_settings: AppSettingsTable;
  run_counters: RunCountersTable;
}
