import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, Empty, Select, Space, Typography } from 'antd';
import * as echarts from 'echarts';
import type { TrendCaseMeta, TrendPoint } from '@testagent/shared';
import { api } from '../api';

type MetricKey = 'score' | 'passRate' | 'passKRate' | 'flakyCases';
type HeatMetric = 'passRate' | 'passK' | 'score';
type CaseMetric = 'score' | 'passRate' | 'passK';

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

const HEAT_METRICS: Array<{ value: HeatMetric; label: string }> = [
  { value: 'passRate', label: '用例通过率' },
  { value: 'passK', label: '用例 passK' },
  { value: 'score', label: '用例质量分（collection-agent）' },
];

const CASE_METRICS: Array<{ value: CaseMetric; label: string }> = [
  { value: 'score', label: '质量分' },
  { value: 'passRate', label: '通过率（%）' },
  { value: 'passK', label: 'passK' },
];

const DAY_OPTIONS = [7, 30, 90, 180].map((days) => ({
  value: days,
  label: `最近 ${days} 天`,
}));

/** 顺序色阶（单一蓝色，浅 → 深）；低值贴近底色，高值最醒目 */
const SEQUENTIAL_BLUE = [
  '#cde2fb',
  '#9ec5f4',
  '#6da7ec',
  '#3987e5',
  '#256abf',
  '#184f95',
  '#0d366b',
];
const AXIS_INK = '#898781';
const LABEL_INK = '#52514e';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  );
}

/** 初始化 / 销毁与 resize 由 hook 统一处理，option 变化只更新配置 */
function useEchart(option: echarts.EChartsOption, enabled: boolean) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!enabled || !containerRef.current) return;
    const chart = echarts.init(containerRef.current);
    chartRef.current = chart;
    const onResize = () => chart.resize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.dispose();
      chartRef.current = null;
    };
  }, [enabled]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, true);
    // 容器高度会随用例数变化，option 更新时同步尺寸
    chart.resize();
  }, [option]);

  return { containerRef, chartRef };
}

function heatValue(
  metric: HeatMetric,
  result: { score: number | null; passRate: number; passK: boolean },
): number | null {
  if (metric === 'score') return result.score;
  if (metric === 'passK') return result.passK ? 1 : 0;
  return result.passRate * 100;
}

function caseValue(
  metric: CaseMetric,
  result: { score: number | null; passRate: number; passK: boolean },
): number | null {
  if (metric === 'score') return result.score;
  if (metric === 'passRate') return result.passRate * 100;
  return result.passK ? 1 : 0;
}

export default function TrendsPage() {
  // smoke 没有质量分权重，默认展示通过率，避免首屏空白
  const [metric, setMetric] = useState<MetricKey>('passRate');
  const [days, setDays] = useState(30);
  // 默认选一个评测类型：用例热力图需要 suite，且避免把不同套件的分数混在一张图里
  const [type, setType] = useState<string | undefined>('promptfoo');
  const [heatMetric, setHeatMetric] = useState<HeatMetric>('passRate');
  const [caseMetric, setCaseMetric] = useState<CaseMetric>('passRate');
  const [selectedCase, setSelectedCase] = useState<string | undefined>();

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta });
  const trends = useQuery({
    queryKey: ['trends', days, type],
    queryFn: () => api.trends({ days, type }),
    refetchInterval: 30000,
  });

  const suite = useMemo(
    () => meta.data?.types.find((item) => item.id === type)?.suite,
    [meta.data, type],
  );
  const caseTrends = useQuery({
    queryKey: ['trend-cases', suite, days],
    queryFn: () => api.trendCases({ suite: suite!, days }),
    enabled: Boolean(suite),
    refetchInterval: 30000,
  });

  const points = useMemo(() => trends.data?.points ?? [], [trends.data]);
  const hasData = points.length > 0;
  const metricInfo = METRICS.find((item) => item.value === metric) ?? METRICS[0]!;

  const overviewOption = useMemo<echarts.EChartsOption>(() => {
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
      data: list.map((point) => ({
        value: [point.createdAt, metricInfo.pick(point)] as [string, number | null],
        // 部分用例运行与整 suite 运行口径不同，用菱形标记避免误读
        symbol: point.partial ? 'diamond' : 'circle',
        symbolSize: point.partial ? 9 : 6,
      })),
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

  const { containerRef: overviewRef } = useEchart(overviewOption, hasData);

  const casePoints = useMemo(() => caseTrends.data?.points ?? [], [caseTrends.data]);
  const caseMeta = useMemo(() => caseTrends.data?.cases ?? [], [caseTrends.data]);
  const hasCases = Boolean(suite) && casePoints.length > 0 && caseMeta.length > 0;

  const heatOption = useMemo<echarts.EChartsOption>(() => {
    const caseIndex = new Map(caseMeta.map((item, index) => [item.id, index]));
    const cells: Array<[number, number, number]> = [];
    casePoints.forEach((point, x) => {
      for (const [id, result] of Object.entries(point.results)) {
        const y = caseIndex.get(id);
        if (y === undefined) continue;
        const value = heatValue(heatMetric, result);
        if (value === null) continue;
        cells.push([x, y, Math.round(value * 10) / 10]);
      }
    });

    const labels = casePoints.map((point) => formatTime(point.createdAt));
    const passKMetric = heatMetric === 'passK';

    return {
      tooltip: {
        trigger: 'item',
        formatter: (params: unknown) => {
          const data = (params as { data?: unknown }).data;
          if (!Array.isArray(data)) return '';
          const [x, y, value] = data as [number, number, number];
          const item = caseMeta[y];
          const point = casePoints[x];
          const result = item && point ? point.results[item.id] : undefined;
          if (!item || !point || !result) return '';
          const lines = [
            escapeHtml(item.description),
            `${formatTime(point.createdAt)} · 运行 ${point.runId.slice(0, 8)} · ${point.partial ? '部分运行' : '完整运行'}`,
            passKMetric
              ? `用例 passK：${value ? '通过' : '未通过'}`
              : `${HEAT_METRICS.find((m) => m.value === heatMetric)?.label ?? ''}：${value.toFixed(1)}`,
          ];
          if (!passKMetric) lines.push(result.passK ? 'passK 通过' : 'passK 未通过');
          return lines.join('<br/>');
        },
      },
      grid: { left: 168, right: 24, top: 16, bottom: 64 },
      xAxis: {
        type: 'category',
        data: labels,
        splitArea: { show: true },
        axisLabel: { color: AXIS_INK, interval: 'auto' },
      },
      yAxis: {
        type: 'category',
        data: caseMeta.map((item) => item.description),
        splitArea: { show: true },
        axisLabel: { color: LABEL_INK, width: 150, overflow: 'truncate' },
      },
      visualMap: {
        min: 0,
        // passK 是 0/1 状态，其余指标是 0–100
        max: passKMetric ? 1 : 100,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 14,
        itemHeight: 140,
        textStyle: { color: LABEL_INK },
        // 0/1 状态用更深的下限，避免"未通过"与底色太接近
        inRange: { color: passKMetric ? ['#86b6ef', '#0d366b'] : SEQUENTIAL_BLUE },
      },
      series: [
        {
          type: 'heatmap',
          data: cells,
          // 2px 底色间隔，避免相邻格子的颜色互相污染
          itemStyle: { borderColor: '#ffffff', borderWidth: 2 },
          emphasis: { itemStyle: { borderColor: '#0b0b0b', borderWidth: 1 } },
        },
      ],
    };
  }, [caseMeta, casePoints, heatMetric]);

  const heatHeight = Math.max(220, Math.min(720, caseMeta.length * 26 + 90));
  const { containerRef: heatRef, chartRef: heatChartRef } = useEchart(heatOption, hasCases);

  useEffect(() => {
    const chart = heatChartRef.current;
    if (!chart) return;
    const onClick = (params: unknown) => {
      const data = (params as { data?: unknown }).data;
      if (!Array.isArray(data)) return;
      const item = caseMeta[Number(data[1])];
      if (item) setSelectedCase(item.id);
    };
    chart.on('click', onClick);
    return () => {
      chart.off('click', onClick);
    };
  }, [heatChartRef, hasCases, caseMeta]);

  const selectedMeta: TrendCaseMeta | undefined = useMemo(
    () => caseMeta.find((item) => item.id === selectedCase),
    [caseMeta, selectedCase],
  );

  const caseOption = useMemo<echarts.EChartsOption>(() => {
    if (!selectedMeta) return { series: [] };
    const data = casePoints
      .map((point) => {
        const result = point.results[selectedMeta.id];
        if (!result) return null;
        const value = caseValue(caseMetric, result);
        if (value === null) return null;
        return {
          value: [point.createdAt, value] as [string, number],
          symbol: point.partial ? 'diamond' : 'circle',
          symbolSize: point.partial ? 9 : 6,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    return {
      tooltip: {
        trigger: 'axis',
        valueFormatter: (value) => {
          if (typeof value !== 'number') return String(value ?? '-');
          if (caseMetric === 'passK') return value ? '通过' : '未通过';
          return value.toFixed(1);
        },
      },
      grid: { left: 56, right: 24, top: 32, bottom: 36 },
      xAxis: { type: 'time' },
      yAxis:
        caseMetric === 'passK'
          ? {
              type: 'value',
              min: 0,
              max: 1,
              interval: 1,
              axisLabel: {
                formatter: (value: string | number) => (Number(value) ? '通过' : '未通过'),
              },
            }
          : { type: 'value', scale: caseMetric === 'score' },
      series: [
        {
          name: selectedMeta.description,
          type: 'line',
          smooth: true,
          connectNulls: true,
          data,
        },
      ],
    };
  }, [caseMetric, casePoints, selectedMeta]);

  const caseHeight = 300;
  const { containerRef: caseRef } = useEchart(caseOption, Boolean(selectedMeta));

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          趋势
        </Typography.Title>
        <Space wrap>
          <Select
            allowClear
            placeholder="全部评测类型（仅总览）"
            style={{ width: 220 }}
            value={type}
            onChange={(value: string | undefined) => {
              setType(value);
              setSelectedCase(undefined);
            }}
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
          <>
            <div ref={overviewRef} style={{ width: '100%', height: 460 }} />
            <Typography.Text type="secondary">
              菱形标记为部分用例运行：分数与通过率只代表选中的用例，不能与整 suite 运行直接比较。
            </Typography.Text>
          </>
        ) : (
          <Empty description="暂无趋势数据：完成一次评测后自动记录得分" />
        )}
      </Card>
      <Card size="small" style={{ marginTop: 16 }}>
        <Space wrap style={{ marginBottom: 12 }}>
          <Typography.Text strong>用例热力图</Typography.Text>
          <Select
            style={{ width: 150 }}
            value={heatMetric}
            onChange={(value: HeatMetric) => setHeatMetric(value)}
            options={HEAT_METRICS}
          />
          <Select
            showSearch
            allowClear
            optionFilterProp="label"
            placeholder="查看用例趋势"
            style={{ width: 260 }}
            value={selectedCase}
            onChange={(value: string | undefined) => setSelectedCase(value)}
            options={caseMeta.map((item) => ({ value: item.id, label: item.description }))}
          />
        </Space>
        {hasCases ? (
          <>
            <div ref={heatRef} style={{ width: '100%', height: heatHeight }} />
            <Typography.Text type="secondary">
              点击热力图查看单用例趋势；空白表示该次运行未包含该用例（部分用例运行或历史运行无逐用例摘要）。
            </Typography.Text>
          </>
        ) : (
          <Empty
            description={
              suite
                ? '暂无用例维度数据：完成一次评测后自动记录逐用例摘要（历史运行不含该数据）'
                : '选择一种评测类型查看用例热力图'
            }
          />
        )}
      </Card>
      {selectedMeta ? (
        <Card size="small" style={{ marginTop: 16 }}>
          <Space wrap style={{ marginBottom: 12 }}>
            <Typography.Text strong>
              用例趋势：{selectedMeta.description}
              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                {selectedMeta.id} · {selectedMeta.severity}
              </Typography.Text>
            </Typography.Text>
            <Select
              style={{ width: 150 }}
              value={caseMetric}
              onChange={(value: CaseMetric) => setCaseMetric(value)}
              options={CASE_METRICS}
            />
          </Space>
          <div ref={caseRef} style={{ width: '100%', height: caseHeight }} />
        </Card>
      ) : null}
    </>
  );
}
