import { useQuery } from '@tanstack/react-query';
import { Table, Typography, type TableProps } from 'antd';
import type { BaselineItem } from '@testagent/shared';
import { api } from '../api';

export default function BaselinesPage() {
  const baselines = useQuery({ queryKey: ['baselines'], queryFn: api.baselines });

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
        dataSource={baselines.data ?? []}
        pagination={false}
      />
    </>
  );
}
