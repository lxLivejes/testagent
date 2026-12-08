import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Table, Typography, type TableProps } from 'antd';
import type { CaseItem } from '@testagent/shared';
import { api } from '../api';

const PAGE_SIZE = 20;

export default function CasesPage() {
  const [page, setPage] = useState(1);
  const cases = useQuery({
    queryKey: ['cases', page],
    queryFn: () => api.cases({ page, pageSize: PAGE_SIZE }),
  });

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
    </>
  );
}
