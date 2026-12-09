import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntdApp, Button, Form, Input, Popconfirm, Space, Tabs, Typography } from 'antd';
import type { JudgePromptSettingsInput } from '@testagent/shared';
import { api } from '../api';
import AgentConfigPanel from '../components/AgentConfigPanel';

/** LLM judge 提示词：保存后在下一次运行生效，经子进程环境注入 provider */
function JudgePromptPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<JudgePromptSettingsInput>();

  const settings = useQuery({ queryKey: ['judge-settings'], queryFn: api.judgeSettings });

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
        用于催收套件的 LLM judge（reference 维度）：输入 expected_script、actual 与 strategy，输出
        score / passed / dimensions / reason。仅直连 OpenAI 兼容接口（JUDGE_API_BASE_URL /
        JUDGE_API_KEY / JUDGE_MODEL）时生效；回退外部 judge 服务时由该服务自行管理提示词。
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
          { key: 'judge', label: '提示词配置', children: <JudgePromptPanel /> },
        ]}
      />
    </>
  );
}
