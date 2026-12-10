-- 评测集标签筛选：record -> 'tags' ?| text[] 走数组重叠运算，GIN 表达式索引支撑
create index if not exists idx_cases_record_tags on cases using gin ((record -> 'tags'));
