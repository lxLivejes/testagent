import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, Empty, Select, Space, Tag, Typography } from 'antd';
import type { EChartsOption } from 'echarts';
import * as echarts from 'echarts/core';
import { HeatmapChart, LineChart } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useSearchParams } from 'react-router-dom';
import type { TrendCaseMeta, TrendPoint } from '@testagent/shared';
import { formatRunNumber } from '@testagent/shared';
import { api } from '../api';

// 只注册 /trends 实际用到的图表与组件；全量 echarts 约 1.1MB，按需后大幅缩小
echarts.use([
  LineChart,
  HeatmapChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
]);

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
function useEchart(option: EChartsOption, enabled: boolean) {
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

function scoreOf(result: { score: number | null }): number | null {
  return result.score;
}

interface TrendRoundDatum {
  value: [string, number];
  runSeq?: number;
  /** 第几轮（从 1 开始）；缺省表示整体均分（历史运行没有逐轮分数） */
  round?: number;
  roundCount?: number;
}

/**
 * 一轮一个点：有逐轮分数时按轮展开，历史运行退回整体均分一点。
 * 快照里没有单轮完成时间，同一运行的各轮共用运行时间作为横轴。
 */
function roundPoints(
  createdAt: string,
  runSeq: number,
  roundScores: Array<number | null> | undefined,
  fallback: number | null,
): TrendRoundDatum[] {
  const points: TrendRoundDatum[] = [];
  for (const [index, value] of (roundScores ?? []).entries()) {
    if (value === null || !Number.isFinite(value)) continue;
    points.push({
      value: [createdAt, value],
      runSeq,
      round: index + 1,
      roundCount: roundScores?.length,
    });
  }
  if (points.length) return points;
  return fallback === null ? [] : [{ value: [createdAt, fallback], runSeq }];
}

/** 逐点 tooltip：标出运行号与轮次，避免同一次运行的多个点分不清 */
function trendTooltip(params: unknown): string {
  const list = Array.isArray(params) ? params : [params];
  return list
    .map((item) => {
      const param = item as { marker?: string; seriesName?: string; data?: TrendRoundDatum };
      const datum = param.data;
      if (!datum || !Array.isArray(datum.value)) return '';
      const value = datum.value[1];
      if (typeof value !== 'number') return '';
      const parts = [formatTime(datum.value[0])];
      if (datum.runSeq) parts.push(`运行 ${formatRunNumber(datum.runSeq)}`);
      parts.push(
        datum.round
          ? `第 ${datum.round} 轮 / 共 ${datum.roundCount ?? datum.round} 轮`
          : '整体均分',
      );
      parts.push(`质量分 ${value.toFixed(1)}`);
      const label = param.seriesName ? `${param.seriesName} · ` : '';
      return `${param.marker ?? ''}${label}${parts.join(' · ')}`;
    })
    .filter(Boolean)
    .join('<br/>');
}

export default function TrendsPage() {
  // 评测集「趋势」入口通过 query 带入评测类型与用例 id，落地即定位到该用例
  const [searchParams] = useSearchParams();
  const queryType = searchParams.get('type') ?? undefined;
  const queryCase = searchParams.get('case') ?? undefined;
  const [days, setDays] = useState(30);
  // 趋势只按质量分；默认选有质量分的 collection-agent，避免首屏空白
  const [type, setType] = useState<string | undefined>(queryType ?? 'collection-agent');
  const [selectedCase, setSelectedCase] = useState<string | undefined>(queryCase);

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: 60_000 });
  const trends = useQuery({
    queryKey: ['trends', days, type],
    queryFn: () => api.trends({ days, type }),
    // 从评测集进入时只关心当前用例，不再拉 suite 总览
    enabled: !queryCase,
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

  const overviewOption = useMemo<EChartsOption>(() => {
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
      data: list.flatMap((point) =>
        roundPoints(point.createdAt, point.runSeq, point.roundScores, point.score).map((datum) => ({
          ...datum,
          // 部分用例运行与整 suite 运行口径不同，用菱形标记避免误读
          symbol: point.partial ? 'diamond' : 'circle',
          symbolSize: point.partial ? 9 : 6,
        })),
      ),
    }));

    return {
      tooltip: {
        trigger: 'item',
        formatter: trendTooltip,
      },
      legend: { top: 0 },
      grid: { left: 56, right: 24, top: 44, bottom: 36 },
      xAxis: { type: 'time' },
      yAxis: {
        type: 'value',
        name: '质量分',
        scale: true,
      },
      series,
    };
  }, [points]);

  const { containerRef: overviewRef } = useEchart(overviewOption, hasData);

  const casePoints = useMemo(() => caseTrends.data?.points ?? [], [caseTrends.data]);
  const caseMeta = useMemo(() => caseTrends.data?.cases ?? [], [caseTrends.data]);
  const hasCases = Boolean(suite) && casePoints.length > 0 && caseMeta.length > 0;

  const heatOption = useMemo<EChartsOption>(() => {
    const caseIndex = new Map(caseMeta.map((item, index) => [item.id, index]));
    const cells: Array<[number, number, number]> = [];
    casePoints.forEach((point, x) => {
      for (const [id, result] of Object.entries(point.results)) {
        const y = caseIndex.get(id);
        if (y === undefined) continue;
        const value = scoreOf(result);
        if (value === null) continue;
        cells.push([x, y, Math.round(value * 10) / 10]);
      }
    });

    const labels = casePoints.map((point) => formatTime(point.createdAt));

    return {
      tooltip: {
        trigger: 'item',
        formatter: (params: unknown) => {
          const data = (params as { data?: unknown }).data;
          if (!Array.isArray(data)) return '';
          const [x, y, value] = data as [number, number, number];
          const item = caseMeta[y];
          const point = casePoints[x];
          if (!item || !point) return '';
          return [
            escapeHtml(item.description),
            `${formatTime(point.createdAt)} · 运行 ${formatRunNumber(point.runSeq)} · ${point.partial ? '部分运行' : '完整运行'}`,
            `质量分：${value.toFixed(1)}`,
          ].join('<br/>');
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
        max: 100,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 14,
        itemHeight: 140,
        textStyle: { color: LABEL_INK },
        inRange: { color: SEQUENTIAL_BLUE },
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
  }, [caseMeta, casePoints]);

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

  const caseOption = useMemo<EChartsOption>(() => {
    if (!selectedMeta) return { series: [] };
    const data = casePoints.flatMap((point) => {
      const result = point.results[selectedMeta.id];
      if (!result) return [];
      return roundPoints(point.createdAt, point.runSeq, result.attemptScores, scoreOf(result)).map(
        (datum) => ({
          ...datum,
          symbol: point.partial ? 'diamond' : 'circle',
          symbolSize: point.partial ? 9 : 6,
        }),
      );
    });

    return {
      tooltip: {
        trigger: 'item',
        formatter: trendTooltip,
      },
      grid: { left: 56, right: 24, top: 32, bottom: 36 },
      xAxis: { type: 'time' },
      yAxis: { type: 'value', scale: true },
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
  }, [casePoints, selectedMeta]);

  const caseHeight = 300;
  const { containerRef: caseRef } = useEchart(caseOption, Boolean(selectedMeta));
  const scopedCase = Boolean(queryCase);
  const typeLabel = meta.data?.types.find((item) => item.id === type)?.label ?? type;

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          {scopedCase ? '用例趋势' : '趋势'}
        </Typography.Title>
        <Space wrap>
          {scopedCase ? (
            <Tag>{typeLabel}</Tag>
          ) : (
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
          )}
          <Select
            style={{ width: 140 }}
            value={days}
            onChange={(value: number) => setDays(value)}
            options={DAY_OPTIONS}
          />
        </Space>
      </div>
      {scopedCase ? (
        <Card size="small">
          {selectedMeta ? (
            <>
              <Space wrap style={{ marginBottom: 12 }}>
                <Typography.Text strong>{selectedMeta.description}</Typography.Text>
                <Typography.Text type="secondary">
                  {selectedMeta.id} · {selectedMeta.severity}
                </Typography.Text>
              </Space>
              <div ref={caseRef} style={{ width: '100%', height: 360 }} />
              <Typography.Text type="secondary">
                当前视图只展示该用例的质量分走势；每轮一个点，菱形标记为部分用例运行。
              </Typography.Text>
            </>
          ) : (
            <Empty
              description={
                !suite || caseTrends.isPending
                  ? '正在加载用例趋势…'
                  : '该用例暂无趋势数据：完成一次包含它的评测后自动记录'
              }
            />
          )}
        </Card>
      ) : (
        <>
          <Card size="small">
            {hasData ? (
              <>
                <div ref={overviewRef} style={{ width: '100%', height: 460 }} />
                <Typography.Text type="secondary">
                  趋势只展示质量分，一次运行按轮次展开为一轮一点；菱形标记为部分用例运行，分数只代表选中的用例，不能与整
                  suite 运行直接比较。
                </Typography.Text>
              </>
            ) : (
              <Empty description="暂无质量分趋势：collection-agent 完成一次评测后自动记录得分" />
            )}
          </Card>
          <Card size="small" style={{ marginTop: 16 }}>
            <Space wrap style={{ marginBottom: 12 }}>
              <Typography.Text strong>用例热力图（质量分）</Typography.Text>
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
              </Space>
              <div ref={caseRef} style={{ width: '100%', height: caseHeight }} />
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}
