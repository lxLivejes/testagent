-- 用例编号：全局自增，接口层格式化为 TC-000001。
-- 复用 run_counters（各类业务编号共用的计数表），计数与用例插入同事务，避免跳号或重复。
-- additive；已应用的迁移禁止修改（见 CLAUDE.md §10）。

insert into run_counters (name, value)
values ('case', 0)
on conflict (name) do nothing;

-- 历史自定义 ID 若已是 TC- 前缀，从最大编号继续，避免新编号冲突
update run_counters
set value = coalesce(
  (
    select max((regexp_match(id, '^TC-([0-9]+)$'))[1]::integer)
    from cases
    where id ~ '^TC-[0-9]+$'
  ),
  0
)
where name = 'case';
