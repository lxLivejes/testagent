-- 运行级操作标记：人工把整次执行标为候选 / 待定，供列表筛选。
-- 与 run_case_verdicts 的逐用例判定相互独立；additive，已应用的迁移禁止修改（见 CLAUDE.md §10）。

alter table runs add column mark text;
alter table runs add constraint runs_mark_check
  check (mark is null or mark in ('candidate', 'pending'));

-- 按标记筛选 + 创建时间倒序是列表的主查询形态
create index idx_runs_mark_created_at on runs (mark, created_at desc);
