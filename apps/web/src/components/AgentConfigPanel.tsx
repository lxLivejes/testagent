import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Typography,
  type TableProps,
} from 'antd';
import type { AgentInput, AgentKind, AgentPublic } from '@testagent/shared';
import { api } from '../api';

interface AgentFormValues {
  name: string;
  kind: AgentKind;
  baseUrl: string;
  chatPath?: string;
  retrievalPath?: string;
  authType: 'login' | 'token' | 'none';
  loginPath?: string;
  username?: string;
  password?: string;
  token?: string;
  format: 'sse' | 'json' | 'agui';
}

function toPayload(values: AgentFormValues): AgentInput {
  // 单轮 LLM 的配置项待定，先只记录类型；对话 API 沿用现有连接参数
  if (values.kind === 'llm') {
    return { name: values.name, config: { kind: 'llm' } };
  }
  return {
    name: values.name,
    config: {
      kind: 'chat',
      baseUrl: values.baseUrl,
      chatPath: values.chatPath,
      retrievalPath: values.retrievalPath,
      auth: {
        type: values.authType,
        loginPath: values.loginPath,
        username: values.username,
        password: values.password || undefined,
        token: values.token || undefined,
      },
      response: { format: values.format },
    },
  };
}

/** 「配置 → Agent 配置」内容：被测 Agent 的连接与会话参数 */
export default function AgentConfigPanel() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<AgentFormValues>();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AgentPublic | null>(null);
  const agentKind = Form.useWatch('kind', form) ?? 'chat';

  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.setFieldsValue({
        name: editing.name,
        kind: editing.config.kind ?? 'chat',
        baseUrl: editing.config.baseUrl ?? '',
        chatPath: editing.config.chatPath,
        retrievalPath: editing.config.retrievalPath,
        authType: editing.config.auth.type,
        loginPath: editing.config.auth.loginPath,
        username: editing.config.auth.username,
        password: '',
        token: '',
        format: editing.config.response.format,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        kind: 'chat',
        authType: 'none',
        format: 'sse',
        chatPath: '/api/chat/stream',
        retrievalPath: '/api/ext-kb/search',
      });
    }
  }, [open, editing, form]);

  const save = useMutation({
    mutationFn: (values: AgentFormValues) => {
      const payload = toPayload(values);
      return editing ? api.updateAgent(editing.id, payload) : api.createAgent(payload);
    },
    onSuccess: () => {
      message.success(editing ? '已更新 Agent' : '已创建 Agent');
      setOpen(false);
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteAgent(id),
    onSuccess: () => {
      message.success('已删除 Agent');
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const columns: TableProps<AgentPublic>['columns'] = [
    { title: '名称', dataIndex: 'name' },
    {
      title: '类型',
      width: 110,
      render: (_, row) => (row.config.kind === 'llm' ? '单轮 LLM' : '对话 API'),
    },
    { title: 'Base URL', render: (_, row) => row.config.baseUrl || '-' },
    {
      title: '鉴权',
      render: (_, row) => {
        const saved = [row.hasPassword ? '已存密码' : '', row.hasToken ? '已存 Token' : ''].filter(
          Boolean,
        );
        return `${row.config.auth.type}${saved.length ? ` · ${saved.join(' / ')}` : ''}`;
      },
    },
    {
      title: '更新时间',
      dataIndex: 'updatedAt',
      render: (value: string) => new Date(value).toLocaleString('zh-CN'),
    },
    {
      title: '操作',
      render: (_, row) => (
        <Space>
          <Button
            size="small"
            onClick={() => {
              setEditing(row);
              setOpen(true);
            }}
          >
            编辑
          </Button>
          <Popconfirm
            title="删除该 Agent？"
            description="删除后不可恢复。"
            onConfirm={() => remove.mutate(row.id)}
          >
            <Button size="small" danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <>
      <div className="page-head">
        <Typography.Text type="secondary">会话、检索与鉴权配置；密钥保存后不回显</Typography.Text>
        <Button
          type="primary"
          onClick={() => {
            setEditing(null);
            setOpen(true);
          }}
        >
          新建 Agent
        </Button>
      </div>

      <Table<AgentPublic>
        rowKey="id"
        loading={agents.isLoading}
        columns={columns}
        dataSource={agents.data ?? []}
        pagination={false}
      />

      <Modal
        title={editing ? '编辑 Agent' : '新建 Agent'}
        open={open}
        onCancel={() => {
          setOpen(false);
          setEditing(null);
        }}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
        okText="保存"
        width={560}
      >
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="本地 Agent" />
          </Form.Item>
          <Form.Item name="kind" label="Agent 类型" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'chat', label: '对话 API' },
                { value: 'llm', label: '单轮 LLM（配置待定）' },
              ]}
            />
          </Form.Item>
          {agentKind === 'chat' ? (
            <>
              <Form.Item
                name="baseUrl"
                label="Base URL"
                rules={[{ required: true, message: '请输入 Base URL' }]}
              >
                <Input placeholder="http://127.0.0.1:3000" />
              </Form.Item>
              <Form.Item name="chatPath" label="对话路径">
                <Input placeholder="/api/chat/stream" />
              </Form.Item>
              <Form.Item name="retrievalPath" label="检索路径">
                <Input placeholder="/api/ext-kb/search" />
              </Form.Item>
              <Form.Item name="authType" label="鉴权方式">
                <Select
                  options={[
                    { value: 'none', label: '无鉴权' },
                    { value: 'token', label: '固定 Token' },
                    { value: 'login', label: '账号登录' },
                  ]}
                />
              </Form.Item>
              <Form.Item noStyle shouldUpdate={(prev, cur) => prev.authType !== cur.authType}>
                {({ getFieldValue }) =>
                  getFieldValue('authType') === 'login' ? (
                    <>
                      <Form.Item name="loginPath" label="登录路径">
                        <Input placeholder="/auth/login" />
                      </Form.Item>
                      <Form.Item name="username" label="账号">
                        <Input />
                      </Form.Item>
                      <Form.Item name="password" label="密码">
                        <Input.Password placeholder={editing ? '留空沿用已存密码' : ''} />
                      </Form.Item>
                    </>
                  ) : getFieldValue('authType') === 'token' ? (
                    <Form.Item name="token" label="Token">
                      <Input.Password placeholder={editing ? '留空沿用已存 Token' : ''} />
                    </Form.Item>
                  ) : null
                }
              </Form.Item>
              <Form.Item name="format" label="响应格式">
                <Select
                  options={[
                    { value: 'sse', label: 'SSE' },
                    { value: 'json', label: 'JSON' },
                    { value: 'agui', label: 'AG-UI' },
                  ]}
                />
              </Form.Item>
            </>
          ) : (
            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
              单轮 LLM 的连接与模型参数配置待定，当前仅保存类型，暂不参与评测。
            </Typography.Paragraph>
          )}
        </Form>
      </Modal>
    </>
  );
}
