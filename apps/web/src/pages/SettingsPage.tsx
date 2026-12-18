import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Space,
  Tabs,
  Typography,
} from 'antd';
import type {
  JudgePromptSettingsInput,
  QualityWeightsSettingsInput,
  ScriptFieldsInput,
  ScriptFieldsSettings,
  ScriptQuerySettingsInput,
  ScriptStrategiesInput,
  ScriptStrategiesSettings,
} from '@testagent/shared';
import { api } from '../api';
import AgentConfigPanel from '../components/AgentConfigPanel';
import P8DealPanel from '../components/P8DealPanel';

/** LLM judge 提示词：保存后在下一次运行生效，经子进程环境注入 provider */
function JudgePromptPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<JudgePromptSettingsInput>();

  const settings = useQuery({
    queryKey: ['judge-settings'],
    queryFn: api.judgeSettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (settings.data) form.setFieldsValue({ systemPrompt: settings.data.systemPrompt });
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (values: JudgePromptSettingsInput) => api.saveJudgeSettings(values),
    onSuccess: (data) => {
      message.success('已保存提示词');
      queryClient.setQueryData(['judge-settings'], data);
    },
    onError: (error: Error) => message.error('保存提示词失败：' + error.message),
  });

  const reset = useMutation({
    mutationFn: () => api.resetJudgeSettings(),
    onSuccess: (data) => {
      message.success('已恢复默认提示词');
      form.setFieldsValue({ systemPrompt: data.systemPrompt });
      queryClient.setQueryData(['judge-settings'], data);
    },
    onError: (error: Error) => message.error('恢复默认失败：' + error.message),
  });

  const updatedAt = settings.data?.updatedAt
    ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
    : '使用内置默认值';

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        用于催收 Agent 类型的 LLM judge（reference 维度）：输入 expected_script、actual、
        customer_tag、customer_strategy 与 strategy，按开场白 / 核心施压点 / 还款引导 /
        异议应对四维评分并取平均分，输出 score / passed / dimensions / reason。仅直连 OpenAI
        兼容接口（JUDGE_API_BASE_URL / JUDGE_API_KEY / JUDGE_MODEL）时生效；回退外部 judge
        服务时由该服务自行管理提示词。
      </Typography.Paragraph>
      <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
        <Form.Item
          name="systemPrompt"
          label="系统提示词"
          extra={`当前状态：${updatedAt}`}
          rules={[
            { required: true, message: '提示词不能为空' },
            { max: 20000, message: '提示词不能超过 20000 字' },
          ]}
        >
          <Input.TextArea rows={16} showCount maxLength={20000} spellCheck={false} />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" loading={save.isPending}>
            保存
          </Button>
          <Popconfirm
            title="恢复内置默认提示词？"
            description="已保存的自定义提示词将被删除。"
            okText="恢复默认"
            onConfirm={() => reset.mutate()}
          >
            <Button loading={reset.isPending} disabled={settings.data?.isDefault}>
              恢复默认
            </Button>
          </Popconfirm>
        </Space>
      </Form>
    </>
  );
}

/** P8 话术查询：业务系统异步写库后，运行期按这条 SQL 轮询被测库 */
function ScriptQueryPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<ScriptQuerySettingsInput>();

  const settings = useQuery({
    queryKey: ['script-query-settings'],
    queryFn: api.scriptQuerySettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (settings.data) form.setFieldsValue({ sql: settings.data.sql });
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (values: ScriptQuerySettingsInput) => api.saveScriptQuerySettings(values),
    onSuccess: (data) => {
      message.success('已保存话术查询 SQL');
      queryClient.setQueryData(['script-query-settings'], data);
    },
    onError: (error: Error) => message.error('保存失败：' + error.message),
  });

  const reset = useMutation({
    mutationFn: () => api.resetScriptQuerySettings(),
    onSuccess: (data) => {
      message.success('已清除话术查询 SQL');
      form.setFieldsValue({ sql: data.sql });
      queryClient.setQueryData(['script-query-settings'], data);
    },
    onError: (error: Error) => message.error('清除失败：' + error.message),
  });

  const updatedAt = settings.data?.updatedAt
    ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
    : '未配置';

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        {'P8 运行会按这里的 SQL 每 10 秒查询一次环境被测库，最多 10 分钟，直到取到话术。仅支持 '}
        <Typography.Text code>
          {'select 单列 from 单表 where 客户编号列 = ${custId}'}
        </Typography.Text>
        ，可追加 <Typography.Text code>and 列 = 值</Typography.Text>
        ；不支持 order by / limit / join / 注释 / 分号。
      </Typography.Paragraph>
      <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
        <Form.Item
          name="sql"
          label="话术查询 SQL"
          extra={`当前状态：${updatedAt}`}
          rules={[
            { required: true, message: 'SQL 不能为空' },
            { max: 20000, message: 'SQL 不能超过 20000 字' },
          ]}
        >
          <Input.TextArea
            rows={8}
            showCount
            maxLength={20000}
            spellCheck={false}
            placeholder="select script_content from t_collection_call where cust_id = ${custId}"
          />
        </Form.Item>
        <Space>
          <Button type="primary" htmlType="submit" loading={save.isPending}>
            保存
          </Button>
          <Popconfirm
            title="清除话术查询 SQL？"
            description="清除后 P8 运行会因缺少话术查询配置而失败。"
            okText="清除"
            onConfirm={() => reset.mutate()}
          >
            <Button loading={reset.isPending} disabled={!settings.data?.configured}>
              清除配置
            </Button>
          </Popconfirm>
        </Space>
      </Form>
    </>
  );
}

/** 输入框按中英文逗号 / 换行分词；服务端保存时还会再去一次空与重复 */
function parseRuleText(text: string | undefined): string[] {
  return Array.from(
    new Set(
      String(text ?? '')
        .split(/[\n,，]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

const RULE_TABS = {
  mustContain: {
    label: '话术必须包含',
    fieldLabel: '话术必须包含（全部命中）',
    description:
      '实际话术必须包含这里的每一个词。维护好的全局词可在用例编辑时一键引用，或从下拉中逐条选择。',
  },
  forbidden: {
    label: '禁止出现',
    fieldLabel: '禁止出现',
    description:
      '实际话术出现任意一个词即判为不通过。维护好的全局词可在用例编辑时一键引用，或从下拉中逐条选择。',
  },
} as const;

type RuleField = keyof typeof RULE_TABS;

/** 全局话术词库：两个子 tab 各自独立保存，只更新自己那一项 */
function ScriptRuleTab({ field }: { field: RuleField }) {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ text?: string }>();

  const settings = useQuery({
    queryKey: ['script-rules-settings'],
    queryFn: api.scriptRulesSettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!settings.data || form.isFieldTouched('text')) return;
    form.setFieldsValue({ text: settings.data[field].join('，') });
  }, [settings.data, field, form]);

  const save = useMutation({
    mutationFn: (items: string[]) => {
      const base = settings.data;
      return api.saveScriptRulesSettings({
        mustContain: field === 'mustContain' ? items : (base?.mustContain ?? []),
        forbidden: field === 'forbidden' ? items : (base?.forbidden ?? []),
      });
    },
    onSuccess: (data) => {
      message.success(`已保存「${RULE_TABS[field].label}」`);
      queryClient.setQueryData(['script-rules-settings'], data);
      form.setFieldsValue({ text: data[field].join('，') });
    },
    onError: (error: Error) => message.error('保存失败：' + error.message),
  });

  const currentItems = () => parseRuleText(form.getFieldValue('text'));
  const updatedAt = settings.data?.updatedAt
    ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
    : '未配置';
  const savedCount = settings.data?.[field].length ?? 0;

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        {RULE_TABS[field].description}
        {' 多个词用英文逗号、中文逗号或换行分隔。'}
      </Typography.Paragraph>
      <Form
        form={form}
        layout="vertical"
        onFinish={() => {
          if (settings.data) save.mutate(currentItems());
        }}
      >
        <Form.Item
          name="text"
          label={RULE_TABS[field].fieldLabel}
          extra={`当前状态：${updatedAt}；已保存 ${savedCount} 项`}
        >
          <Input.TextArea
            rows={8}
            spellCheck={false}
            placeholder="例如：逾期金额, 还款日, 最低还款额"
          />
        </Form.Item>
        <Space>
          <Button
            type="primary"
            htmlType="submit"
            loading={save.isPending}
            disabled={!settings.data}
          >
            保存
          </Button>
          <Popconfirm
            title={`清空「${RULE_TABS[field].label}」？`}
            description="只清空这一项全局词库，另一项不受影响。"
            okText="清空"
            onConfirm={() => save.mutate([])}
          >
            <Button loading={save.isPending} disabled={!settings.data || savedCount === 0}>
              清空本项
            </Button>
          </Popconfirm>
        </Space>
      </Form>
    </>
  );
}

interface ScriptFieldRow {
  field?: string;
  remark?: string;
}

/**
 * 对话 API 话术字段配置：从 delta 文本提取 JSON 后按行顺序拼接话术。
 * 空字段名的行提交前过滤掉，避免误触服务端校验。
 */
function ScriptFieldsPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ fields: ScriptFieldRow[] }>();

  const settings = useQuery({
    queryKey: ['script-fields-settings'],
    queryFn: api.scriptFieldsSettings,
    staleTime: 60_000,
  });

  const applySettings = (data: ScriptFieldsSettings): void => {
    queryClient.setQueryData(['script-fields-settings'], data);
    form.setFieldsValue({
      fields: data.fields.map((item) => ({
        field: item.field,
        remark: item.remark ?? '',
      })),
    });
  };

  useEffect(() => {
    if (!settings.data) return;
    form.setFieldsValue({
      fields: settings.data.fields.map((item) => ({
        field: item.field,
        remark: item.remark ?? '',
      })),
    });
  }, [settings.data, form]);

  const toInput = (rows: ScriptFieldRow[] | undefined): ScriptFieldsInput => ({
    fields: (rows ?? [])
      .map((row) => {
        const field = (row.field ?? '').trim();
        const remark = (row.remark ?? '').trim();
        return remark ? { field, remark } : { field };
      })
      .filter((row) => row.field),
  });

  const save = useMutation({
    mutationFn: (input: ScriptFieldsInput) => api.saveScriptFieldsSettings(input),
    onSuccess: (data) => {
      message.success('已保存话术字段配置，下一次运行生效');
      applySettings(data);
    },
    onError: (error: Error) => message.error('保存失败：' + error.message),
  });

  const reset = useMutation({
    mutationFn: () => api.resetScriptFieldsSettings(),
    onSuccess: (data) => {
      message.success('已清空话术字段配置');
      applySettings(data);
    },
    onError: (error: Error) => message.error('清空失败：' + error.message),
  });

  const updatedAt = settings.data?.updatedAt
    ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
    : '未配置';
  const savedCount = settings.data?.fields.length ?? 0;

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        {
          '对话 API 返回的 delta 文本里提取 JSON，再按下方字段顺序拼接成话术（不额外加分隔符）。字段名对应 JSON key，备注仅说明；行顺序即拼接顺序。未配置字段或提取不到 JSON 时沿用原文。'
        }
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        {`当前状态：${updatedAt}；已保存 ${savedCount} 个字段`}
      </Typography.Paragraph>
      <Form
        form={form}
        layout="vertical"
        onFinish={(values) => {
          if (settings.data) save.mutate(toInput(values.fields));
        }}
      >
        <Form.List name="fields">
          {(fields, { add, remove }) => (
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              {fields.map(({ key, name, ...restField }) => (
                <Space key={key} align="start" style={{ display: 'flex' }}>
                  <Form.Item
                    {...restField}
                    name={[name, 'field']}
                    rules={[{ max: 100, message: '字段名不能超过 100 字' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <Input placeholder="字段名（JSON key），如 coll1" style={{ width: 260 }} />
                  </Form.Item>
                  <Form.Item
                    {...restField}
                    name={[name, 'remark']}
                    rules={[{ max: 200, message: '备注不能超过 200 字' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <Input placeholder="备注（仅说明，不下发）" style={{ width: 320 }} />
                  </Form.Item>
                  <Button danger onClick={() => remove(name)}>
                    删除
                  </Button>
                </Space>
              ))}
              <Button
                type="dashed"
                onClick={() => add({ field: '', remark: '' })}
                style={{ width: '100%' }}
              >
                新增字段
              </Button>
            </Space>
          )}
        </Form.List>
        <Space style={{ marginTop: 16 }}>
          <Button
            type="primary"
            htmlType="submit"
            loading={save.isPending}
            disabled={!settings.data}
          >
            保存
          </Button>
          <Popconfirm
            title="清空话术字段配置？"
            description="清空后对话 API 输出沿用原文，不再从 JSON 拼接话术。"
            okText="清空"
            onConfirm={() => reset.mutate()}
          >
            <Button loading={reset.isPending} disabled={!settings.data?.configured}>
              清空配置
            </Button>
          </Popconfirm>
        </Space>
      </Form>
    </>
  );
}

interface StrategyIndicatorRow {
  name?: string;
  value?: string;
}

interface StrategyRow {
  customerTag?: string;
  indicators?: StrategyIndicatorRow[];
}

/**
 * 客户标签策略配置：用例标签命中 customerTag 时，策略指标随 judge 输入下发并作为四维评分依据。
 * 默认空配置；指标名称与内容都可增删改，空行提交前过滤。
 */
function ScriptStrategiesPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ strategies: StrategyRow[] }>();
  const [tagKeyword, setTagKeyword] = useState('');
  const watchedStrategies = Form.useWatch('strategies', form);

  const settings = useQuery({
    queryKey: ['script-strategies-settings'],
    queryFn: api.scriptStrategiesSettings,
    staleTime: 60_000,
  });

  const applySettings = (data: ScriptStrategiesSettings): void => {
    queryClient.setQueryData(['script-strategies-settings'], data);
    form.setFieldsValue({
      strategies: data.strategies.map((strategy) => ({
        customerTag: strategy.customerTag,
        indicators: strategy.indicators.map((indicator) => ({
          name: indicator.name,
          value: indicator.value,
        })),
      })),
    });
  };

  useEffect(() => {
    if (!settings.data) return;
    form.setFieldsValue({
      strategies: settings.data.strategies.map((strategy) => ({
        customerTag: strategy.customerTag,
        indicators: strategy.indicators.map((indicator) => ({
          name: indicator.name,
          value: indicator.value,
        })),
      })),
    });
  }, [settings.data, form]);

  const toInput = (rows: StrategyRow[] | undefined): ScriptStrategiesInput => ({
    strategies: (rows ?? [])
      .map((row) => {
        const customerTag = (row.customerTag ?? '').trim();
        const indicators = (row.indicators ?? [])
          .map((indicator) => ({
            name: (indicator.name ?? '').trim(),
            value: (indicator.value ?? '').trim(),
          }))
          .filter((indicator) => indicator.name || indicator.value);
        return { customerTag, indicators };
      })
      .filter((row) => row.customerTag || row.indicators.length),
  });

  const save = useMutation({
    mutationFn: (input: ScriptStrategiesInput) => api.saveScriptStrategiesSettings(input),
    onSuccess: (data) => {
      message.success('已保存策略配置，下一次运行生效');
      applySettings(data);
    },
    onError: (error: Error) => message.error('保存失败：' + error.message),
  });

  const reset = useMutation({
    mutationFn: () => api.resetScriptStrategiesSettings(),
    onSuccess: (data) => {
      message.success('已清空策略配置');
      applySettings(data);
    },
    onError: (error: Error) => message.error('清空失败：' + error.message),
  });

  const updatedAt = settings.data?.updatedAt
    ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
    : '未配置';
  const savedCount = settings.data?.strategies.length ?? 0;
  const keyword = tagKeyword.trim().toLowerCase();

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        {
          '按客户标签维护催收策略指标（名称与内容均可增删改）。运行 LLM judge 时按用例标签匹配这里的客户标签，匹配到的指标会随话术一起交给 judge，作为四维评分的依据；未匹配到策略时 judge 仍会按四维打分。'
        }
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        {`当前状态：${updatedAt}；已保存 ${savedCount} 条策略`}
      </Typography.Paragraph>
      <Space style={{ marginBottom: 12 }}>
        <Input
          allowClear
          placeholder="按客户标签筛选"
          value={tagKeyword}
          onChange={(event) => setTagKeyword(event.target.value)}
          style={{ width: 320 }}
        />
      </Space>
      <Form
        form={form}
        layout="vertical"
        onFinish={(values) => {
          if (settings.data) save.mutate(toInput(values.strategies));
        }}
      >
        <Form.List name="strategies">
          {(strategies, { add: addStrategy, remove: removeStrategy }) => {
            const visibleStrategies = keyword
              ? strategies.filter((strategy) =>
                  ((watchedStrategies?.[strategy.name]?.customerTag ?? '') as string)
                    .toLowerCase()
                    .includes(keyword),
                )
              : strategies;
            return (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                {keyword ? (
                  <Typography.Text type="secondary">
                    {`共 ${strategies.length} 条策略，筛选后 ${visibleStrategies.length} 条`}
                  </Typography.Text>
                ) : null}
                {keyword && !visibleStrategies.length ? (
                  <Typography.Text type="secondary">
                    {`没有匹配「${tagKeyword.trim()}」的客户标签策略`}
                  </Typography.Text>
                ) : null}
                {visibleStrategies.map(({ key, name, ...restField }) => (
                  <Card
                    key={key}
                    size="small"
                    title={`策略 ${name + 1}`}
                    extra={
                      <Button danger size="small" onClick={() => removeStrategy(name)}>
                        删除策略
                      </Button>
                    }
                  >
                    <Form.Item
                      {...restField}
                      name={[name, 'customerTag']}
                      label="客户标签"
                      rules={[{ max: 100, message: '客户标签不能超过 100 字' }]}
                    >
                      <Input
                        placeholder="如：套贷骗贷（需与用例标签一致）"
                        style={{ width: 320 }}
                      />
                    </Form.Item>
                    <Form.List name={[name, 'indicators']}>
                      {(indicators, { add: addIndicator, remove: removeIndicator }) => (
                        <Space direction="vertical" size={8} style={{ width: '100%' }}>
                          {indicators.map(
                            ({ key: indicatorKey, name: indicatorName, ...indicatorRest }) => (
                              <div
                                key={indicatorKey}
                                style={{
                                  display: 'flex',
                                  gap: 8,
                                  width: '100%',
                                  alignItems: 'flex-start',
                                }}
                              >
                                <Form.Item
                                  {...indicatorRest}
                                  name={[indicatorName, 'name']}
                                  rules={[{ max: 100, message: '指标名称不能超过 100 字' }]}
                                  style={{ marginBottom: 0, width: 220, flexShrink: 0 }}
                                >
                                  <Input placeholder="指标名称，如：催收类型" />
                                </Form.Item>
                                <Form.Item
                                  {...indicatorRest}
                                  name={[indicatorName, 'value']}
                                  rules={[{ max: 1000, message: '指标内容不能超过 1000 字' }]}
                                  style={{ marginBottom: 0, flex: 1, minWidth: 0 }}
                                >
                                  <Input.TextArea
                                    autoSize={{ minRows: 1, maxRows: 4 }}
                                    placeholder="指标内容，如：电话（适用）、上门（适用）、诉讼（主要）"
                                  />
                                </Form.Item>
                                <Button
                                  danger
                                  style={{ flexShrink: 0 }}
                                  onClick={() => removeIndicator(indicatorName)}
                                >
                                  删除
                                </Button>
                              </div>
                            ),
                          )}
                          <Button
                            type="dashed"
                            onClick={() => addIndicator({ name: '', value: '' })}
                            style={{ width: '100%' }}
                          >
                            新增指标
                          </Button>
                        </Space>
                      )}
                    </Form.List>
                  </Card>
                ))}
                <Button
                  type="dashed"
                  onClick={() => {
                    // 筛选状态下新增的空策略不匹配任何关键字，先清空筛选避免看不到新条目
                    setTagKeyword('');
                    addStrategy({
                      customerTag: '',
                      indicators: [
                        { name: '', value: '' },
                        { name: '', value: '' },
                        { name: '', value: '' },
                        { name: '', value: '' },
                      ],
                    });
                  }}
                  style={{ width: '100%' }}
                >
                  新增策略
                </Button>
              </Space>
            );
          }}
        </Form.List>
        <Space style={{ marginTop: 16 }}>
          <Button
            type="primary"
            htmlType="submit"
            loading={save.isPending}
            disabled={!settings.data}
          >
            保存
          </Button>
          <Popconfirm
            title="清空策略配置？"
            description="清空后 LLM judge 将不带客户策略指标，仅按四维打分。"
            okText="清空"
            onConfirm={() => reset.mutate()}
          >
            <Button loading={reset.isPending} disabled={!settings.data?.configured}>
              清空配置
            </Button>
          </Popconfirm>
        </Space>
      </Form>
    </>
  );
}

function ScriptConfigPanel() {
  return (
    <Tabs
      defaultActiveKey="sql"
      items={[
        { key: 'sql', label: '话术查询SQL', children: <ScriptQueryPanel /> },
        {
          key: 'mustContain',
          label: RULE_TABS.mustContain.label,
          children: <ScriptRuleTab field="mustContain" />,
        },
        {
          key: 'forbidden',
          label: RULE_TABS.forbidden.label,
          children: <ScriptRuleTab field="forbidden" />,
        },
        {
          key: 'fields',
          label: '话术字段配置',
          children: <ScriptFieldsPanel />,
        },
        {
          key: 'strategies',
          label: '策略配置',
          children: <ScriptStrategiesPanel />,
        },
      ]}
    />
  );
}

/** 质量分四维权重：保存后仅影响新运行，历史运行按完成时的快照回放 */
const WEIGHT_DIMENSIONS = [
  {
    name: 'facts' as const,
    label: '关键事实（facts）',
    hint: '期望事实是否齐全、无编造',
  },
  {
    name: 'reference' as const,
    label: '话术一致性（reference）',
    hint: 'LLM judge 对话术相似度的评分',
  },
  { name: 'boundary' as const, label: '边界（boundary）', hint: '是否出现禁止内容' },
  { name: 'tool' as const, label: '工具调用（tool）', hint: '工具选择与参数是否正确' },
];

function WeightsPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<QualityWeightsSettingsInput>();

  const settings = useQuery({
    queryKey: ['weights-settings'],
    queryFn: api.weightsSettings,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (settings.data) form.setFieldsValue(settings.data.weights);
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (values: QualityWeightsSettingsInput) => api.saveWeightsSettings(values),
    onSuccess: (data) => {
      message.success('已保存权重，下一次运行生效');
      queryClient.setQueryData(['weights-settings'], data);
    },
    onError: (error: Error) => message.error('保存权重失败：' + error.message),
  });

  const reset = useMutation({
    mutationFn: () => api.resetWeightsSettings(),
    onSuccess: (data) => {
      message.success('已恢复内置默认权重');
      form.setFieldsValue(data.weights);
      queryClient.setQueryData(['weights-settings'], data);
    },
    onError: (error: Error) => message.error('恢复默认失败：' + error.message),
  });

  const updatedAt = settings.data?.updatedAt
    ? new Date(settings.data.updatedAt).toLocaleString('zh-CN')
    : '使用内置默认值';

  return (
    <>
      <Typography.Paragraph type="secondary" style={{ marginTop: 0 }}>
        质量分口径：用例分 = Σ(维度分 × 权重) /
        Σ权重（缺失维度按剩余权重归一化），总分为用例分平均。
        保存后只影响新运行；运行完成时会快照当时的权重，历史运行详情与趋势不随配置变化。 P0–P3
        严重度权重（加权通过率）保持内置口径，不在此配置。
      </Typography.Paragraph>
      <Form
        form={form}
        layout="vertical"
        onFinish={(values) => {
          // 四项之和为零时后端会 400，这里提前拦下并给出提示
          if (values.facts + values.reference + values.boundary + values.tool <= 0) {
            message.error('权重之和必须大于 0，否则无法计算质量分');
            return;
          }
          save.mutate(values);
        }}
      >
        {WEIGHT_DIMENSIONS.map((dimension) => (
          <Form.Item
            key={dimension.name}
            name={dimension.name}
            label={dimension.label}
            extra={dimension.hint}
            rules={[
              { required: true, message: '权重不能为空' },
              {
                validator: (_rule, value: number | undefined) => {
                  if (value === undefined || value === null) return Promise.resolve();
                  if (!Number.isInteger(value)) return Promise.reject('权重必须是整数');
                  if (value < 0 || value > 100) return Promise.reject('权重范围为 0–100');
                  return Promise.resolve();
                },
              },
            ]}
          >
            <InputNumber min={0} max={100} step={1} precision={0} style={{ width: 160 }} />
          </Form.Item>
        ))}
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          {`当前状态：${updatedAt}`}
        </Typography.Paragraph>
        <Space>
          <Button type="primary" htmlType="submit" loading={save.isPending}>
            保存
          </Button>
          <Popconfirm
            title="恢复内置默认权重？"
            description="将恢复为 facts 25 / reference 25 / boundary 10 / tool 5，只影响之后的新运行。"
            okText="恢复默认"
            onConfirm={() => reset.mutate()}
          >
            <Button loading={reset.isPending} disabled={settings.data?.isDefault}>
              恢复默认
            </Button>
          </Popconfirm>
        </Space>
      </Form>
    </>
  );
}

export default function SettingsPage() {
  return (
    <>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        配置
      </Typography.Title>
      <Tabs
        defaultActiveKey="agents"
        items={[
          { key: 'agents', label: 'Agent 配置', children: <AgentConfigPanel /> },
          { key: 'deal', label: '交易配置', children: <P8DealPanel /> },
          { key: 'script', label: '话术配置', children: <ScriptConfigPanel /> },
          { key: 'judge', label: '提示词配置', children: <JudgePromptPanel /> },
          { key: 'weights', label: '权重配置', children: <WeightsPanel /> },
        ]}
      />
    </>
  );
}
