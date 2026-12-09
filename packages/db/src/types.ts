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
  type: string;
  status: string;
  note: string;
  agent_id: string | null;
  repeat: number;
  exit_code: number | null;
  case_ids: Generated<unknown>;
  engine: string | null;
  analysis: Generated<unknown>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  started_at: Generated<Date | null>;
  finished_at: Generated<Date | null>;
  error: Generated<string | null>;
  summary: Generated<unknown>;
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
  cases: CasesTable;
  baselines: BaselinesTable;
  run_results: RunResultsTable;
  run_configs: RunConfigsTable;
  run_logs: RunLogsTable;
  run_case_verdicts: RunCaseVerdictsTable;
  app_settings: AppSettingsTable;
  run_counters: RunCountersTable;
}
