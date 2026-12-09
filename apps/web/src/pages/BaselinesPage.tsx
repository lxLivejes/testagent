import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntdApp, Button, Popconfirm, Table, Typography, type TableProps } from 'antd';
import type { BaselineItem } from '@testagent/shared';
import { formatRunNumber } from '@testagent/shared';
import { api } from '../api';

const PAGE_SIZE = 20;

function summaryOf(record: Record<string, unknown>): Record<string, unknown> {
  return record.summary && typeof record.summary === 'object'
    ? (record.summary as Record<string, unknown>)
    : {};
}

function formatScore(value: unknown): string {
  return typeof value === 'number' ? String(Math.round(value)) : '-';
}

function formatRate(value: unknown): string {
  return typeof value === 'number' ? `${(value * 100).toFixed(0)}%` : '-';
}

export default function BaselinesPage() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const baselines = useQuery({
    queryKey: ['baselines', page],
    queryFn: () => api.baselines({ page, pageSize: PAGE_SIZE }),
  });

  const remove = useMutation({
    mutationFn: (type: string) => api.deleteBaseline(type),
    onSuccess: () => {
      message.success('已删除基线');
      void queryClient.invalidateQueries({ queryKey: ['baselines'] });
    },
    onError: (error: Error) => message.error('删除基线失败：' + error.message),
  });

  const columns: TableProps<BaselineItem>['columns'] = [
    { title: '类型', dataIndex: 'type' },
    {
      title: '基线运行',
      dataIndex: 'runSeq',
      render: (value: number) => formatRunNumber(value),
    },
    {
      title: '说明',
      dataIndex: 'record',
      render: (record: Record<string, unknown>) => String(record.label ?? '-'),
    },
    {
      title: '质量分',
      dataIndex: 'record',
      width: 90,
      render: (record: Record<string, unknown>) => formatScore(summaryOf(record).score),
    },
    {
      title: '通过率',
      dataIndex: 'record',
      width: 90,
      render: (record: Record<string, unknown>) => formatRate(summaryOf(record).passRate),
    },
    {
      title: '用例数',
      dataIndex: 'record',
      width: 80,
      render: (record: Record<string, unknown>) => String(summaryOf(record).cases ?? '-'),
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      render: (value: string | null) => (value ? new Date(value).toLocaleString('zh-CN') : '-'),
    },
    {
      title: '操作',
      width: 80,
      render: (_, row) => (
        <Popconfirm
          title={`删除 ${row.type} 基线？`}
          onConfirm={() => remove.mutate(row.type)}
          okText="删除"
          cancelText="取消"
        >
          <Button danger type="link" size="small" loading={remove.isPending}>
            删除
          </Button>
        </Popconfirm>
      ),
    },
  ];

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          基线
        </Typography.Title>
      </div>
      <Table<BaselineItem>
        rowKey="type"
        loading={baselines.isLoading}
        columns={columns}
        dataSource={baselines.data?.items ?? []}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: baselines.data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
      />
    </>
  );
}
