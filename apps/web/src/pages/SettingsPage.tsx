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
          { key: 'script', label: '话术查询', children: <ScriptQueryPanel /> },
          { key: 'judge', label: '提示词配置', children: <JudgePromptPanel /> },
        ]}
      />
    </>
  );
}
