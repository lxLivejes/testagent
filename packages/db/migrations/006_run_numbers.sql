-- 运行编号：全局自增，接口层格式化为 RUN0000001。
-- 用独立计数表而不是序列，便于后续按类型/租户拆分母；计数与运行插入同事务，避免跳号。
-- additive；已应用的迁移禁止修改（见 CLAUDE.md §10）。

create table run_counters (
  name  text primary key,
  value integer not null default 0
);

insert into run_counters (name, value) values ('run', 0);

alter table runs add column seq integer;

-- 历史运行按创建时间回填，保证页面已有数据也能显示编号
update runs r
set seq = numbered.rn
from (
  select id, row_number() over (order by created_at asc, id asc) as rn
  from runs
) numbered
where r.id = numbered.id;

alter table runs alter column seq set not null;
create unique index idx_runs_seq on runs(seq);

-- 计数表从当前最大编号继续，避免新运行与历史编号冲突
update run_counters
set value = coalesce((select max(seq) from runs), 0)
where name = 'run';
