import { Button, Select } from 'antd';

interface PaginationBarProps {
  page: number;
  pageSize: number;
  total: number;
  /** 每页条数选项；默认与后端 pageSize 上限一致 */
  pageSizes?: number[];
  onChange: (page: number, pageSize: number) => void;
}

/**
 * 公共分页条，交互对齐旧项目 TestAgent-PI 的 PaginationBar：
 * 上一页 / 第 N 页 共 M 页 / 每页条数 / 下一页。
 * 换每页条数时回到第 1 页，避免停在超出总页数的空页。
 */
export default function PaginationBar({
  page,
  pageSize,
  total,
  pageSizes = [20, 50, 100],
  onChange,
}: PaginationBarProps) {
  if (total <= 0) return null;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        padding: '16px 0 4px',
      }}
    >
      <Button size="small" disabled={page <= 1} onClick={() => onChange(page - 1, pageSize)}>
        上一页
      </Button>
      <span style={{ fontSize: 13, color: '#8c8c8c' }}>
        第 {page} 页 / 共 {pageCount} 页
      </span>
      <Select
        size="small"
        style={{ width: 120 }}
        value={pageSize}
        options={pageSizes.map((size) => ({ value: size, label: `每页 ${size} 条` }))}
        onChange={(size: number) => onChange(1, size)}
      />
      <Button
        size="small"
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1, pageSize)}
      >
        下一页
      </Button>
    </div>
  );
}
