import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntdApp, Button, Form, Input, Popconfirm, Space, Tabs, Typography } from 'antd';
import type { JudgePromptSettingsInput, ScriptQuerySettingsInput } from '@testagent/shared';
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
        用于催收 Agent类型的 LLM judge（reference 维度）：输入 expected_script、actual 与
        strategy，输出 score / passed / dimensions / reason。仅直连 OpenAI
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
      ]}
    />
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
        ]}
      />
    </>
  );
}
