import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  type TableProps,
} from 'antd';
import type { Run } from '@testagent/shared';
import { api } from '../api';

const statusColor: Record<string, string> = {
  queued: 'default',
  running: 'processing',
  succeeded: 'success',
  failed: 'error',
  cancelled: 'warning',
  interrupted: 'warning',
};

interface CreateValues {
  type: string;
  note?: string;
  agentId?: string;
  repeat: number;
}

function formatPassRate(value: number | null | undefined): string {
  if (value === null || value === undefined) return '-';
  return `${((value + Number.EPSILON) * 100).toFixed(0)}%`;
}

export default function RunsPage() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<CreateValues>();
  const selectedType = Form.useWatch('type', form);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string | undefined>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });
  const runs = useQuery({
    queryKey: ['runs', page, status],
    queryFn: () => api.runs({ page, pageSize: 20, status }),
    refetchInterval: 3000,
  });
  const detail = useQuery({
    queryKey: ['run', selectedId],
    queryFn: () => api.run(selectedId!),
    enabled: Boolean(selectedId),
    refetchInterval: 2000,
  });
  const log = useQuery({
    queryKey: ['run-log', selectedId],
    queryFn: () => api.runLog(selectedId!),
    enabled: Boolean(selectedId),
    refetchInterval: 2000,
  });
  const config = useQuery({
    queryKey: ['run-config', selectedId],
    queryFn: () => api.runConfig(selectedId!),
    enabled: Boolean(selectedId && detail.data?.engine === 'promptfoo'),
    refetchInterval: 2000,
  });

  const createRun = useMutation({
    mutationFn: (values: CreateValues) =>
      api.createRun({
        type: values.type,
        note: values.note ?? '',
        repeat: values.repeat,
        agentId: values.agentId,
      }),
    onSuccess: () => {
      message.success('已加入评测队列');
      setCreateOpen(false);
      form.resetFields();
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const cancelRun = useMutation({
    mutationFn: (id: string) => api.cancelRun(id),
    onSuccess: () => {
      message.success('已取消运行');
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['run', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['run-config', selectedId] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const columns: TableProps<Run>['columns'] = [
    {
      title: '运行 ID',
      dataIndex: 'id',
      render: (value: string) => <a onClick={() => setSelectedId(value)}>{value}</a>,
    },
    { title: '类型', dataIndex: 'type' },
    {
      title: '状态',
      dataIndex: 'status',
      render: (value: string) => <Tag color={statusColor[value] ?? 'default'}>{value}</Tag>,
    },
    {
      title: '通过/失败',
      dataIndex: 'summary',
      render: (summary: Run['summary'] | null) =>
        summary ? (
          <Space size="small" wrap>
            <Tag color="success">{summary.passed ?? 0}</Tag>
            <Tag color="error">{summary.failed ?? 0}</Tag>
            <Tag>{formatPassRate(summary.passRate)}</Tag>
          </Space>
        ) : null,
    },
    { title: '备注', dataIndex: 'note', ellipsis: true },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      render: (value: string) => new Date(value).toLocaleString('zh-CN'),
    },
  ];

  const typeOptions = (meta.data?.types ?? [{ id: 'demo', label: 'Demo 评测', kind: 'demo' }]).map(
    (type) => ({ value: type.id, label: type.label }),
  );
  const selectedTypeKind = (meta.data?.types ?? []).find((type) => type.id === selectedType)?.kind;
  const isPromptfoo = selectedTypeKind === 'promptfoo';
  // 催收话术 suite 只接受 AG-UI Agent，避免选出必然失败的组合
  const isAguiSuite = selectedType === 'collection-agent';
  const agentOptions = (agents.data ?? [])
    .filter((agent) => !isAguiSuite || agent.config.response.format === 'agui')
    .map((agent) => ({ value: agent.id, label: agent.name }));
  const agentRequired = () => ({
    required: isPromptfoo,
    message: '发起 Promptfoo 评测需要选择 Agent',
  });

  const active = detail.data ? ['queued', 'running'].includes(detail.data.status) : false;

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          运行中心
        </Typography.Title>
        <Space>
          <Select
            allowClear
            placeholder="按状态筛选"
            style={{ width: 150 }}
            value={status}
            onChange={(value: string | undefined) => {
              setStatus(value);
              setPage(1);
            }}
            options={Object.keys(statusColor).map((value) => ({ value, label: value }))}
          />
          <Button onClick={() => void runs.refetch()}>刷新</Button>
          <Button type="primary" onClick={() => setCreateOpen(true)}>
            发起评测
          </Button>
        </Space>
      </div>

      <Table<Run>
        rowKey="id"
        loading={runs.isLoading}
        columns={columns}
        dataSource={runs.data?.items ?? []}
        pagination={{
          current: page,
          pageSize: 20,
          total: runs.data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
      />

      <Modal
        title="发起评测"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createRun.isPending}
        okText="开始"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'demo', repeat: 1 }}
          onFinish={(values) => {
            const kind = (meta.data?.types ?? []).find((type) => type.id === values.type)?.kind;
            if (kind === 'promptfoo' && !values.agentId) {
              message.error('发起 Promptfoo 评测需要选择 Agent');
              return;
            }
            createRun.mutate(values);
          }}
        >
          <Form.Item name="type" label="评测类型" rules={[{ required: true }]}>
            <Select
              options={typeOptions}
              onChange={() => form.setFieldValue('agentId', undefined)}
            />
          </Form.Item>
          <Form.Item name="agentId" label="被测 Agent" rules={[agentRequired]}>
            <Select
              options={agentOptions}
              allowClear
              placeholder={
                isAguiSuite ? '选择 AG-UI 响应格式的 Agent' : '选择 Agent（Promptfoo 评测必选）'
              }
            />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input placeholder="可选" />
          </Form.Item>
          <Form.Item name="repeat" label="重复次数" rules={[{ required: true, message: '必填' }]}>
            <InputNumber min={1} max={5} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        open={Boolean(selectedId)}
        onClose={() => setSelectedId(null)}
        width={720}
        title={`运行详情 ${selectedId ?? ''}`}
        extra={
          active && detail.data ? (
            <Button
              danger
              loading={cancelRun.isPending}
              onClick={() => cancelRun.mutate(detail.data!.id)}
            >
              取消运行
            </Button>
          ) : null
        }
      >
        {detail.isLoading || !detail.data ? (
          <Spin />
        ) : (
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            <Space wrap>
              <Tag color={statusColor[detail.data.status] ?? 'default'}>{detail.data.status}</Tag>
              <span>{detail.data.type}</span>
              <span>创建于 {new Date(detail.data.createdAt).toLocaleString('zh-CN')}</span>
            </Space>
            {detail.data.error ? (
              <Typography.Text type="danger">{detail.data.error}</Typography.Text>
            ) : null}
            {detail.data.summary ? (
              <Space size="small" wrap>
                <Tag color="success">通过 {detail.data.summary.passed ?? 0}</Tag>
                <Tag color="error">失败 {detail.data.summary.failed ?? 0}</Tag>
                <Tag color="default">{detail.data.summary.errors ?? 0}</Tag>
                <Tag>{formatPassRate(detail.data.summary.passRate)}</Tag>
              </Space>
            ) : null}
            {config.isLoading || !config.data ? (
              <Typography.Text>加载生成配置…</Typography.Text>
            ) : (
              <Space>
                <Typography.Text>生成配置（不含密钥）：</Typography.Text>
                <Button type="link" onClick={() => config.refetch()}>
                  刷新
                </Button>
                <a href={`/api/runs/${encodeURIComponent(selectedId!)}/config`}>查看生成配置</a>
              </Space>
            )}
            <div className="log-view">{log.data || '暂无日志'}</div>
          </Space>
        )}
      </Drawer>
    </>
  );
}
