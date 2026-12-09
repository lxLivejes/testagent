import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, Empty, Select, Space, Typography } from 'antd';
import * as echarts from 'echarts';
import type { TrendPoint } from '@testagent/shared';
import { api } from '../api';

type MetricKey = 'score' | 'passRate' | 'passKRate' | 'flakyCases';

const METRICS: Array<{
  value: MetricKey;
  label: string;
  pick: (point: TrendPoint) => number | null;
}> = [
  { value: 'score', label: '质量分', pick: (point) => point.score },
  {
    value: 'passRate',
    label: '通过率（%）',
    pick: (point) => (point.passRate === null ? null : point.passRate * 100),
  },
  {
    value: 'passKRate',
    label: 'passK 率（%）',
    pick: (point) => (point.passKRate === null ? null : point.passKRate * 100),
  },
  { value: 'flakyCases', label: 'flaky 用例数', pick: (point) => point.flakyCases },
];

const DAY_OPTIONS = [7, 30, 90, 180].map((days) => ({
  value: days,
  label: `最近 ${days} 天`,
}));

export default function TrendsPage() {
  const [metric, setMetric] = useState<MetricKey>('score');
  const [days, setDays] = useState(30);
  const [type, setType] = useState<string | undefined>();
  const chartRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta });
  const trends = useQuery({
    queryKey: ['trends', days, type],
    queryFn: () => api.trends({ days, type }),
    refetchInterval: 30000,
  });

  const points = useMemo(() => trends.data?.points ?? [], [trends.data]);
  const hasData = points.length > 0;
  const metricInfo = METRICS.find((item) => item.value === metric) ?? METRICS[0]!;

  const option = useMemo<echarts.EChartsOption>(() => {
    const byType = new Map<string, TrendPoint[]>();
    for (const point of points) {
      const list = byType.get(point.type) ?? [];
      list.push(point);
      byType.set(point.type, list);
    }

    const series = Array.from(byType.entries()).map(([name, list]) => ({
      name,
      type: 'line' as const,
      smooth: true,
      connectNulls: true,
      symbolSize: 6,
      data: list.map((point) => [point.createdAt, metricInfo.pick(point)]),
    }));

    return {
      tooltip: {
        trigger: 'axis',
        valueFormatter: (value) =>
          typeof value === 'number' ? value.toFixed(1) : String(value ?? '-'),
      },
      legend: { top: 0 },
      grid: { left: 56, right: 24, top: 44, bottom: 36 },
      xAxis: { type: 'time' },
      yAxis: {
        type: 'value',
        name: metricInfo.label,
        scale: metric !== 'flakyCases',
      },
      series,
    };
  }, [points, metric, metricInfo]);

  useEffect(() => {
    if (!hasData || !chartRef.current) return;
    const chart = echarts.init(chartRef.current);
    instanceRef.current = chart;
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
      instanceRef.current = null;
    };
  }, [hasData]);

  useEffect(() => {
    instanceRef.current?.setOption(option, true);
  }, [option]);

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          趋势
        </Typography.Title>
        <Space wrap>
          <Select
            allowClear
            placeholder="全部评测类型"
            style={{ width: 200 }}
            value={type}
            onChange={(value: string | undefined) => setType(value)}
            options={(meta.data?.types ?? []).map((item) => ({
              value: item.id,
              label: item.label,
            }))}
          />
          <Select
            style={{ width: 140 }}
            value={days}
            onChange={(value: number) => setDays(value)}
            options={DAY_OPTIONS}
          />
          <Select
            style={{ width: 160 }}
            value={metric}
            onChange={(value: MetricKey) => setMetric(value)}
            options={METRICS.map((item) => ({ value: item.value, label: item.label }))}
          />
        </Space>
      </div>
      <Card size="small">
        {hasData ? (
          <div ref={chartRef} style={{ width: '100%', height: 460 }} />
        ) : (
          <Empty description="暂无趋势数据：完成一次评测后自动记录得分" />
        )}
      </Card>
    </>
  );
}
