import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Table,
  Typography,
  type TableProps,
} from 'antd';
import { useNavigate } from 'react-router-dom';
import type { CaseItem, RunTypeInfo } from '@testagent/shared';
import { api } from '../api';

const PAGE_SIZE = 20;

interface RunFormValues {
  agentId: string;
  repeat: number;
  note?: string;
}

export default function CasesPage() {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [runCase, setRunCase] = useState<CaseItem | null>(null);
  const [form] = Form.useForm<RunFormValues>();

  const cases = useQuery({
    queryKey: ['cases', page],
    queryFn: () => api.cases({ page, pageSize: PAGE_SIZE }),
  });
  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });

  const typeBySuite = useMemo(() => {
    const map = new Map<string, RunTypeInfo>();
    for (const type of meta.data?.types ?? []) {
      if (type.kind === 'promptfoo' && type.suite) map.set(type.suite, type);
    }
    return map;
  }, [meta.data]);

  const selectedType = runCase ? typeBySuite.get(runCase.suite) : undefined;

  // 催收套件只接受 AG-UI Agent；冒烟等对话套件用非 AG-UI Agent
  const agentOptions = (agents.data ?? [])
    .filter((agent) => {
      if (!runCase) return false;
      const format = agent.config.response.format;
      return runCase.suite === 'collection-agent' ? format === 'agui' : format !== 'agui';
    })
    .map((agent) => ({ value: agent.id, label: agent.name }));

  const createRun = useMutation({
    mutationFn: (values: RunFormValues) => {
      if (!runCase || !selectedType) throw new Error('该用例所属套件暂不支持运行');
      return api.createRun({
        type: selectedType.id,
        agentId: values.agentId,
        caseIds: [runCase.id],
        repeat: values.repeat,
        note: values.note ?? '',
      });
    },
    onSuccess: () => {
      message.success('已加入评测队列');
      setRunCase(null);
      form.resetFields();
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      navigate('/runs');
    },
    onError: (error: Error) => message.error('发起运行失败：' + error.message),
  });

  const openRun = (row: CaseItem): void => {
    if (!typeBySuite.has(row.suite)) {
      message.error(`套件 ${row.suite} 暂不支持运行`);
      return;
    }
    form.resetFields();
    setRunCase(row);
  };

  const columns: TableProps<CaseItem>['columns'] = [
    { title: '套件', dataIndex: 'suite' },
    { title: '用例 ID', dataIndex: 'id' },
    {
      title: '标题',
      render: (_, row) => String(row.record.title ?? row.record.name ?? '-'),
    },
    {
      title: '更新时间',
      dataIndex: 'updatedAt',
      render: (value: string | null) => (value ? new Date(value).toLocaleString('zh-CN') : '-'),
    },
    {
      title: '操作',
      width: 90,
      render: (_, row) => (
        <Button type="link" size="small" onClick={() => openRun(row)}>
          运行
        </Button>
      ),
    },
  ];

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          评测集
        </Typography.Title>
      </div>
      <Table<CaseItem>
        rowKey={(row) => `${row.suite}/${row.id}`}
        loading={cases.isLoading}
        columns={columns}
        dataSource={cases.data?.items ?? []}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: cases.data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
      />

      <Modal
        title={`运行用例 ${runCase?.id ?? ''}`}
        open={Boolean(runCase)}
        onCancel={() => {
          setRunCase(null);
          form.resetFields();
        }}
        onOk={() => form.submit()}
        confirmLoading={createRun.isPending}
        okText="开始运行"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ repeat: 1 }}
          onFinish={(values) => createRun.mutate(values)}
        >
          <Form.Item
            name="agentId"
            label="被测 Agent"
            rules={[{ required: true, message: '请选择 Agent' }]}
          >
            <Select
              options={agentOptions}
              placeholder={
                runCase?.suite === 'collection-agent' ? '选择 AG-UI 响应格式的 Agent' : '选择 Agent'
              }
            />
          </Form.Item>
          <Form.Item name="repeat" label="重复次数" rules={[{ required: true }]}>
            <InputNumber min={1} max={5} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input placeholder="可选" />
          </Form.Item>
          <Typography.Text type="secondary">
            单用例运行不能设为基线；结果仍会写入趋势。
          </Typography.Text>
        </Form>
      </Modal>
    </>
  );
}
