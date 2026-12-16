-- 预期工具由单工具字段 expected_tool / expected_tool_args 改为多行列表 expected_tools：
-- 每项 { tool, args?, remark? }，原有单个工具与入参迁移为第一行；旧字段移除。
update cases
set record = (record - 'expected_tool' - 'expected_tool_args')
  || jsonb_build_object(
    'expected_tools',
    jsonb_build_array(
      jsonb_strip_nulls(
        jsonb_build_object(
          'tool', record ->> 'expected_tool',
          'args', record -> 'expected_tool_args'
        )
      )
    )
  ),
    updated_at = now()
where record ? 'expected_tool'
  and coalesce(record ->> 'expected_tool', '') <> '';
