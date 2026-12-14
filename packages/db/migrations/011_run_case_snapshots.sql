-- 运行用例快照：名称与 case_ids 同序、标签为去重并集，
-- 让列表按用例名称 / 标签筛选时不再实时 join cases。
-- 历史数据按回填时的用例库生成；用例在运行后被改名/删除时无法还原当时的值。
alter table runs add column case_names jsonb not null default '[]'::jsonb;
alter table runs add column case_tags jsonb not null default '[]'::jsonb;

update runs r
set case_names = coalesce(
      (
        select jsonb_agg(
                 coalesce(
                   nullif(btrim(c.record->>'title'), ''),
                   nullif(btrim(c.record->>'name'), ''),
                   item.id
                 )
                 order by item.ord
               )
        -- 左连接保持与 case_ids 同序；用例已删除时名称回退编号
        from jsonb_array_elements_text(r.case_ids) with ordinality as item(id, ord)
        left join cases c on c.suite = r.type and c.id = item.id
      ),
      '[]'::jsonb
    ),
    case_tags = coalesce(
      (
        select jsonb_agg(distinct tag.value)
        from jsonb_array_elements_text(r.case_ids) as ids(id)
        join cases c on c.suite = r.type and c.id = ids.id
        cross join lateral jsonb_array_elements_text(
          case
            when jsonb_typeof(c.record->'tags') = 'array' then c.record->'tags'
            else '[]'::jsonb
          end
        ) as tag(value)
      ),
      '[]'::jsonb
    );

-- 标签「任一命中」用 ?| 操作符，需要默认 jsonb_ops GIN（不能用 jsonb_path_ops）
create index idx_runs_case_tags on runs using gin (case_tags);
