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
  Switch,
  Table,
  Typography,
  type TableProps,
} from 'antd';
import type { AgentInput, AgentKind, AgentPublic } from '@testagent/shared';
import { api } from '../api';
import ModalFooter from './ModalFooter';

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
  /** 请求体 mode 字段；留空表示不发送（部分接口会按 mode 改变回答风格） */
  mode?: string;
  /** 每次请求生成新的 conversationId */
  conversationId?: boolean;
  /** kind=p8：PI 执行环境编码 */
  envCode?: string;
  /** kind=p8：话术环境编码；留空回退到 envCode */
  scriptEnvCode?: string;
}

function toPayload(values: AgentFormValues): AgentInput {
  // 单轮 LLM 的配置项待定，先只记录类型；对话 API 沿用现有连接参数
  if (values.kind === 'llm') {
    return { name: values.name, config: { kind: 'llm' } };
  }
  if (values.kind === 'p8') {
    const scriptEnvCode = values.scriptEnvCode?.trim();
    return {
      name: values.name,
      config: {
        kind: 'p8',
        p8: {
          envCode: values.envCode ?? '',
          ...(scriptEnvCode ? { scriptEnvCode } : {}),
        },
      },
    };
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
      request: {
        // 空串显式覆盖 provider 内置默认的 api，表示不发送 mode
        mode: (values.mode ?? '').trim(),
        ...(values.conversationId ? { conversationId: true } : {}),
      },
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
  // 环境列表只在「打开弹窗且确实是 P8」时拉取；用独立状态而不是 watch 表单值，
  // 因为关闭弹窗不会清空表单，上次选过的 p8 会让新建弹窗首帧误发请求
  const [envEnabled, setEnvEnabled] = useState(false);
  const agentKind = Form.useWatch('kind', form) ?? 'chat';

  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents, staleTime: 60_000 });

  // 只有选中 P8（或编辑 P8 Agent）时才拉环境列表，避免每次进配置页都依赖 PI
  const environments = useQuery({
    queryKey: ['pi-environments'],
    queryFn: () => api.piEnvironments(),
    enabled: open && envEnabled,
    retry: false,
  });

  const refreshEnvironments = (): void => {
    void queryClient.fetchQuery({
      queryKey: ['pi-environments'],
      queryFn: () => api.piEnvironments({ refresh: true }),
    });
  };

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
        // 旧配置没有 request，按 provider 默认值 api 回显，避免保存时意外改成不发送
        mode: editing.config.request?.mode ?? 'api',
        conversationId: Boolean(editing.config.request?.conversationId),
        envCode: editing.config.p8?.envCode,
        scriptEnvCode: editing.config.p8?.scriptEnvCode,
      });
    } else {
      form.resetFields();
      form.setFieldsValue({
        kind: 'chat',
        authType: 'none',
        format: 'sse',
        chatPath: '/api/chat/stream',
        retrievalPath: '/api/ext-kb/search',
        // 新 Agent 默认不发送 mode；需要旧接口契约时再填 api
        mode: '',
        conversationId: false,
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
      width: 130,
      render: (_, row) =>
        row.config.kind === 'p8' ? 'P8' : row.config.kind === 'llm' ? '单轮 LLM' : '对话 API',
    },
    {
      title: '连接 / 环境',
      render: (_, row) =>
        row.config.kind === 'p8'
          ? `执行 ${row.config.p8?.envCode ?? '-'}${
              row.config.p8?.scriptEnvCode ? ` / 话术 ${row.config.p8.scriptEnvCode}` : ''
            }`
          : row.config.baseUrl || '-',
    },
    {
      title: '鉴权',
      render: (_, row) => {
        if (row.config.kind === 'p8') return '-';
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
              setEnvEnabled(row.config.kind === 'p8');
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

  const closeModal = () => {
    setOpen(false);
    setEditing(null);
  };

  return (
    <>
      <div className="page-head">
        <Typography.Text type="secondary">会话、检索与鉴权配置；密钥保存后不回显</Typography.Text>
        <Button
          type="primary"
          onClick={() => {
            setEditing(null);
            setEnvEnabled(false);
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
        onCancel={closeModal}
        width={560}
        footer={
          <ModalFooter
            confirmText="保存"
            onCancel={closeModal}
            onConfirm={() => form.submit()}
            confirmLoading={save.isPending}
          />
        }
      >
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="本地 Agent" />
          </Form.Item>
          <Form.Item name="kind" label="Agent 类型" rules={[{ required: true }]}>
            <Select
              onChange={(value) => setEnvEnabled(value === 'p8')}
              options={[
                { value: 'chat', label: '对话 API' },
                { value: 'llm', label: '单轮 LLM（配置待定）' },
                { value: 'p8', label: 'P8' },
              ]}
            />
          </Form.Item>
          {agentKind === 'p8' ? (
            <>
              <Form.Item
                name="envCode"
                label="执行环境"
                rules={[{ required: true, message: '请选择执行环境' }]}
                extra="环境来自 PI 的「配置管理 → 环境配置」；被测库也由该环境提供。"
              >
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="选择 PI 环境"
                  loading={environments.isLoading}
                  options={(environments.data?.items ?? []).map((item) => ({
                    value: item.code,
                    label: `${item.code} · ${item.name}${
                      item.targetDbType ? `（${item.targetDbType}）` : '（未配被测库）'
                    }`,
                  }))}
                />
              </Form.Item>
              <Form.Item
                name="scriptEnvCode"
                label="话术环境（可选）"
                extra="param-query 查话术使用；留空则与执行环境相同。"
              >
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="未配置时使用执行环境"
                  loading={environments.isLoading}
                  options={(environments.data?.items ?? []).map((item) => ({
                    value: item.code,
                    label: `${item.code} · ${item.name}${
                      item.targetDbType ? `（${item.targetDbType}）` : '（未配被测库）'
                    }`,
                  }))}
                />
              </Form.Item>
              {environments.isError ? (
                <Typography.Paragraph type="danger">
                  加载环境失败：{environments.error.message}
                  <Button
                    type="link"
                    size="small"
                    loading={environments.isFetching}
                    onClick={refreshEnvironments}
                  >
                    重试
                  </Button>
                </Typography.Paragraph>
              ) : null}
              <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
                P8：运行时不调用对话 API，而是向 PI 发起交易请求，并轮询被测库获取话术。
              </Typography.Paragraph>
            </>
          ) : agentKind === 'chat' ? (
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
              <Form.Item
                name="mode"
                label="mode 字段"
                extra="留空则不发送 mode；部分接口会按 mode 改变回答风格（如精简能力介绍）"
              >
                <Input placeholder="例如 api；留空不发送" />
              </Form.Item>
              <Form.Item
                name="conversationId"
                label="每次请求生成 conversationId"
                valuePropName="checked"
                extra="开启后每个用例使用新的 UUID，避免共享会话上下文"
              >
                <Switch />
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
