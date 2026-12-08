import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Table, Typography, type TableProps } from 'antd';
import type { BaselineItem } from '@testagent/shared';
import { api } from '../api';

const PAGE_SIZE = 20;

export default function BaselinesPage() {
  const [page, setPage] = useState(1);
  const baselines = useQuery({
    queryKey: ['baselines', page],
    queryFn: () => api.baselines({ page, pageSize: PAGE_SIZE }),
  });

  const columns: TableProps<BaselineItem>['columns'] = [
    { title: '类型', dataIndex: 'type' },
    { title: '基线运行', dataIndex: 'runId' },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      render: (value: string | null) => (value ? new Date(value).toLocaleString('zh-CN') : '-'),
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
