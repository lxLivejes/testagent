-- 人工判定：是否通过由人按每次执行判定，未判定不参与通过率统计。
-- additive；已应用的迁移禁止修改（见 CLAUDE.md §10）。

create table run_case_verdicts (
  run_id text not null references runs(id) on delete cascade,
  case_id text not null,
  run_index integer not null, -- 0 基，与 result.json 中同一用例的执行顺序一致
  verdict text not null check (verdict in ('pass', 'fail')),
  updated_at timestamptz not null default now(),
  primary key (run_id, case_id, run_index)
);
