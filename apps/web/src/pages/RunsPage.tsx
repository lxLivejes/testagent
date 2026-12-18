import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Card,
  Drawer,
  Dropdown,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  type TableProps,
} from 'antd';
import type {
  BaselineDiff,
  BaselineDiffStatus,
  JudgeDimensions,
  P8CaseStatus,
  P8RunResultView,
  Run,
  RunAnalysisAttempt,
  RunAnalysisCase,
  RunCaseVerdict,
  RunMark,
} from '@testagent/shared';
import { formatRunNumber, JUDGE_DIMENSIONS } from '@testagent/shared';
import { api } from '../api';
import ModalFooter from '../components/ModalFooter';
import PaginationBar from '../components/PaginationBar';
import ScriptDiff from '../components/ScriptDiff';

/** 运行状态的中文展示与颜色；接口/数据库仍使用英文状态值 */
const statusMeta: Record<string, { label: string; color: string }> = {
  queued: { label: '等待执行', color: 'default' },
  running: { label: '执行中', color: 'processing' },
  succeeded: { label: '执行完成', color: 'success' },
  failed: { label: '执行失败', color: 'error' },
  cancelled: { label: '已取消', color: 'warning' },
  interrupted: { label: '执行异常', color: 'warning' },
};

function statusLabel(status: string): string {
  return statusMeta[status]?.label ?? status;
}

function statusColor(status: string): string {
  return statusMeta[status]?.color ?? 'default';
}

/** 运行级人工标记的中文展示与颜色；接口/数据库仍使用英文值 */
const markMeta: Record<RunMark, { label: string; color: string }> = {
  candidate: { label: '候选', color: 'blue' },
  pending: { label: '待定', color: 'gold' },
};

const markOptions = (Object.keys(markMeta) as RunMark[]).map((value) => ({
  value,
  label: markMeta[value].label,
}));

/** 编号输入归一化：接受 RUN0000001 / run1 / 1，返回正整数序号；非法返回 undefined */
function parseRunSeq(input: string): number | undefined {
  const match = input.trim().match(/^(?:run)?0*([1-9]\d*)$/i);
  if (!match) return undefined;
  const seq = Number(match[1]);
  return Number.isSafeInteger(seq) ? seq : undefined;
}

const diffStatusColor: Record<BaselineDiffStatus, string> = {
  regressed: 'error',
  fixed: 'success',
  new: 'blue',
  missing: 'default',
  samePass: 'success',
  sameFail: 'error',
};

const diffStatusLabel: Record<BaselineDiffStatus, string> = {
  regressed: '回归',
  fixed: '修好',
  new: '新增',
  missing: '缺失',
  samePass: '持平通过',
  sameFail: '持平失败',
};

function formatScore(value: number | null | undefined): string {
  return value === null || value === undefined ? '-' : String(Math.round(value));
}

/** 0–100 分值保留一位小数，与旧项目 eval-external/web/run.js 的 fmtPoints 一致 */
function formatPoints(value: number | null | undefined): string {
  if (value === null || value === undefined) return '-';
  const numeric = Number(value);
  return Number.isFinite(numeric) ? (Math.round(numeric * 10) / 10).toFixed(1) : '-';
}

/** 质量维度中文说明，沿用旧项目 web/metric-labels.js */
const METRIC_LABELS: Record<string, string> = {
  tool: '工具调用：是否调用推荐工具、参数是否正确（5 分）',
  facts: '实际生成话术里必须包含的事实',
  completeness: '事实覆盖率',
  citation: '出处 / 引用',
  boundary: '实际生成话术的禁用词 / 数据不足时明确说明 / 空回答',
  retrieval: '查客户、客群标签、画像、策略是否取对',
  match: '返回码、模板 ID、客群、渠道、策略、是否回退',
  variables: '天数、金额、违约次数、承诺句是否逐项一致',
  compliance: '话术必须包含的事实/渠道动作，以及脚本长度',
  reference: 'LLM judge 按预期生成话术打分（0–100）',
  evidence: '检索证据',
  filters: '过滤条件',
};

function metricLabel(name: string): string {
  return METRIC_LABELS[name] ? `${name} · ${METRIC_LABELS[name]}` : name;
}

/** LLM judge 四维话术评分展示；旧运行或未返回四维分时不渲染 */
function JudgeDimensionsNote({ dimensions }: { dimensions?: JudgeDimensions | null }) {
  if (!dimensions) return null;
  const items = JUDGE_DIMENSIONS.flatMap(({ key, label }) => {
    const value = dimensions[key];
    return typeof value === 'number' && Number.isFinite(value) ? [{ key, label, value }] : [];
  });
  if (!items.length) return null;
  return (
    <div style={{ marginTop: 4 }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        话术四维：
      </Typography.Text>
      {items.map((item) => (
        <Tag key={item.key} style={{ marginInlineEnd: 4 }}>
          {item.label} {item.value}
        </Tag>
      ))}
    </div>
  );
}

/** 工具调用说明：展示实际调用到的工具，未调用时明确说明 */
function toolCallsNote(toolCalls: string[] | undefined): string {
  const calls = toolCalls ?? [];
  return calls.length ? `已调用：${calls.join('、')}` : '未调用任何工具';
}

/** 关键事实说明：展示命中的事实；未命中时明确说明 */
function factsHitNote(
  expectedFacts: string[] | undefined,
  missingFacts: string[] | undefined,
): string {
  const expected = expectedFacts ?? [];
  if (!expected.length) return '';
  const missing = new Set(missingFacts ?? []);
  const hit = expected.filter((fact) => !missing.has(fact));
  return hit.length ? `已命中：${hit.join('、')}` : '未命中任何事实';
}

/** 原因列：失败原因 + 未满分维度的评分说明，避免分数 < 100 却没有解释 */
function caseReasonText(row: RunAnalysisCase): string {
  const parts = new Set(row.reasons);
  for (const [metric, score] of Object.entries(row.metrics)) {
    if (typeof score !== 'number' || !Number.isFinite(score) || score >= 1) continue;
    const reason = row.metricReasons?.[metric]?.join('；');
    if (metric === 'tool') {
      parts.add(`${metric}：${reason ? `${reason}；` : ''}${toolCallsNote(row.toolCalls)}`);
    } else if (metric === 'facts') {
      const note = factsHitNote(row.expectedFacts, row.missingFacts);
      const base = reason || '';
      const text = [base, note].filter(Boolean).join('；');
      if (text) parts.add(`${metric}：${text}`);
    } else if (reason) {
      parts.add(`${metric}：${reason}`);
    }
  }
  return parts.size ? Array.from(parts).join('；') : '-';
}

/** 逐次执行的原因：只取本次失败原因与本次未满分维度，避免串到其他执行 */
function attemptReasonText(attempt: RunAnalysisAttempt): string {
  const parts = new Set(attempt.reasons);
  for (const [metric, score] of Object.entries(attempt.metrics)) {
    if (typeof score !== 'number' || !Number.isFinite(score) || score >= 1) continue;
    const reason = attempt.metricReasons?.[metric]?.join('；');
    if (metric === 'tool') {
      parts.add(`${metric}：${reason ? `${reason}；` : ''}${toolCallsNote(attempt.toolCalls)}`);
    } else if (metric === 'facts') {
      const note = factsHitNote(attempt.expectedFacts, attempt.missingFacts);
      const base = reason || '';
      const text = [base, note].filter(Boolean).join('；');
      if (text) parts.add(`${metric}：${text}`);
    } else if (reason) {
      parts.add(`${metric}：${reason}`);
    }
  }
  return parts.size ? Array.from(parts).join('；') : '-';
}

/**
 * 原因文本渲染：boundary 断言的「出现禁用词：词A、词B」「缺少必须包含：词A、词B」中，
 * 冒号后的词表标红提醒，标签前缀与该条之外的文本维持原色。
 * 词表只延伸到条目结束（遇「；」或串尾），避免串红同格其他维度的说明。
 */
function renderReasonText(text: string) {
  if (text === '-') return text;
  const segments: ReactNode[] = [];
  const pattern = /(出现禁用词|缺少必须包含|缺)：([^；]*)|未调用(?: [^；]+|任何工具)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) segments.push(text.slice(cursor, match.index));
    if (match[1] !== undefined) {
      // 标签维持原色，仅词表标红
      segments.push(`${match[1]}：`);
      segments.push(
        <Typography.Text key={key++} type="danger">
          {match[2]}
        </Typography.Text>,
      );
    } else {
      // 未调用预期工具整段标红
      segments.push(
        <Typography.Text key={key++} type="danger">
          {match[0]}
        </Typography.Text>,
      );
    }
    cursor = match.index + match[0].length;
  }
  if (cursor === 0) return text;
  if (cursor < text.length) segments.push(text.slice(cursor));
  return segments;
}

function joinReasonSegments(segments: ReactNode[]) {
  return (
    <>
      {segments.map((segment, index) => (
        <span key={index}>
          {index > 0 ? '；' : null}
          {segment}
        </span>
      ))}
    </>
  );
}

/**
 * 工具维度说明：缺失的预期工具标红并展示实际调用；
 * 预期工具之外的调用标黄提醒，但不参与评分、不改变通过率。
 */
function renderToolMetricReason(detail: {
  reason: string;
  toolCalls?: string[];
  expectedTools?: string[];
}) {
  const calls = detail.toolCalls ?? [];
  const expected = detail.expectedTools ?? [];
  const missing = expected.filter((name) => !calls.includes(name));
  const extra = expected.length ? calls.filter((name) => !expected.includes(name)) : [];
  const base = detail.reason === '-' ? '' : detail.reason;
  const missingText = missing.length ? `未调用 ${missing.join('、')}` : '';
  const rest = base
    .split('；')
    .filter((part) => part && part !== missingText)
    .join('；');
  const segments: ReactNode[] = [];
  if (missing.length) {
    segments.push(
      <Typography.Text key="missing" type="danger">
        {missingText}
      </Typography.Text>,
    );
  }
  if (rest) {
    segments.push(<span key="reason">{renderReasonText(rest)}</span>);
  }
  if (expected.length) {
    const called = expected.filter((name) => calls.includes(name));
    if (called.length) {
      segments.push(
        <Typography.Text key="called" type="success">
          已调用：{called.join('、')}
        </Typography.Text>,
      );
    } else if (!calls.length) {
      segments.push(
        <Typography.Text key="called" type="secondary">
          未调用任何工具
        </Typography.Text>,
      );
    }
    if (extra.length) {
      segments.push(
        <Typography.Text key="extra" type="warning">
          额外调用：{extra.join('、')}（仅提醒，不扣分）
        </Typography.Text>,
      );
    }
  } else {
    segments.push(
      <Typography.Text key="called" type={missing.length ? 'secondary' : 'success'}>
        {toolCallsNote(calls)}
      </Typography.Text>,
    );
  }
  return joinReasonSegments(segments);
}

/** 关键事实维度说明：缺失的事实标红，并展示已命中的事实 */
function renderFactsMetricReason(detail: {
  reason: string;
  expectedFacts?: string[];
  missingFacts?: string[];
}) {
  const expected = detail.expectedFacts ?? [];
  const base = detail.reason === '-' ? '' : detail.reason;
  if (!expected.length) return renderReasonText(detail.reason);
  const missing = detail.missingFacts ?? [];
  const missingSet = new Set(missing);
  const hit = expected.filter((fact) => !missingSet.has(fact));
  const headline = base.replace(/[，,]?\s*缺：.*$/, '').trim();
  const segments: ReactNode[] = [];
  if (headline) segments.push(<span key="count">{renderReasonText(headline)}</span>);
  if (missing.length) {
    segments.push(
      <Typography.Text key="missing" type="danger">
        缺：{missing.join('、')}
      </Typography.Text>,
    );
  }
  segments.push(
    hit.length ? (
      <Typography.Text key="hit" type="success">
        已命中：{hit.join('、')}
      </Typography.Text>
    ) : (
      <Typography.Text key="hit" type="secondary">
        未命中任何事实
      </Typography.Text>
    ),
  );
  return joinReasonSegments(segments);
}

interface ScoreBreakdownRow {
  name: string;
  dimension: number | null;
  weight: number;
  contribution: number | null;
  reason: string;
}

type ScoreBreakdownSource = Pick<
  RunAnalysisCase,
  'metrics' | 'metricReasons' | 'toolCalls' | 'expectedFacts' | 'missingFacts'
>;

/** 复刻旧项目 openScoreBreakdown：按存在的维度重新归一化后计算 0–100 总分 */
function buildScoreBreakdown(row: ScoreBreakdownSource, weights: Record<string, number>) {
  const names = Object.keys(weights);
  // 权重为 0 的维度不参与归一化：否则仅剩零权重维度时 weightSum 为 0 会算出 NaN
  const available = names.filter((name) => {
    const value = row.metrics[name];
    return typeof value === 'number' && Number.isFinite(value) && weights[name]! > 0;
  });
  const weightSum = available.reduce((sum, name) => sum + weights[name]!, 0);
  const weightedSum = available.reduce(
    (sum, name) => sum + (row.metrics[name] as number) * weights[name]!,
    0,
  );
  const total = weightSum ? (weightedSum / weightSum) * 100 : null;
  const rows: ScoreBreakdownRow[] = names.map((name) => {
    const raw = row.metrics[name];
    const hasMetric = typeof raw === 'number' && Number.isFinite(raw);
    const value = raw as number | null;
    const weight = weights[name]!;
    const rawReason = row.metricReasons?.[name]?.join('；') || '';
    let reason = rawReason || '-';
    if (hasMetric && name === 'tool') {
      reason = `${rawReason ? `${rawReason}；` : ''}${toolCallsNote(row.toolCalls)}`;
    } else if (hasMetric && name === 'facts') {
      const note = factsHitNote(row.expectedFacts, row.missingFacts);
      reason = [rawReason, note].filter(Boolean).join('；') || '-';
    }
    return {
      name,
      dimension: hasMetric ? (value as number) * 100 : null,
      weight,
      contribution:
        hasMetric && weightSum ? (((value as number) * weight) / weightSum) * 100 : null,
      reason,
    };
  });
  const terms = available.map(
    (name) => `${formatPoints((row.metrics[name] as number) * 100)}×${weights[name]!}%`,
  );
  let formula: string;
  if (!terms.length) {
    formula = '没有可用的维度分';
  } else if (weightSum === 100) {
    formula = `${formatPoints(total)} = ${terms.join(' + ')}`;
  } else {
    formula = `${formatPoints(total)} = (${terms.join(' + ')}) / ${formatPoints(weightSum)}%`;
  }
  return { names, weightSum, total, rows, formula };
}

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

const p8StatusMeta: Record<P8CaseStatus, { label: string; color: string }> = {
  PASSED: { label: '通过', color: 'success' },
  FAILED: { label: '断言失败', color: 'error' },
  SKIP: { label: '未判定', color: 'default' },
  ERROR: { label: '执行错误', color: 'warning' },
  NOT_RUN: { label: '未执行', color: 'default' },
};

/** P8 专有明细：PI 四态、埋数、检查点、报告与话术轮询记录 */
function P8ResultPanel({ result }: { result: P8RunResultView }) {
  const columns: TableProps<P8RunResultView['results'][number]>['columns'] = [
    { title: '用例', dataIndex: 'caseId', width: 140, ellipsis: true },
    { title: '客户编号', dataIndex: 'custId', width: 120, ellipsis: true },
    { title: '交易码', dataIndex: 'txCode', width: 100, ellipsis: true },
    {
      title: '流水号',
      width: 260,
      render: (_, row) =>
        row.serialNum ? (
          // 26 位定长数字，260 宽可完整显示；保留复制按钮便于排障时到目标系统 / 挡板检索
          <Typography.Text copyable style={{ fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
            {row.serialNum}
          </Typography.Text>
        ) : (
          '-'
        ),
    },
    {
      title: 'PI 状态',
      width: 90,
      render: (_, row) => {
        const meta = p8StatusMeta[row.status] ?? { label: row.status, color: 'default' };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: '耗时',
      width: 80,
      render: (_, row) => (row.sendDurationMs === undefined ? '-' : `${row.sendDurationMs}ms`),
    },
    {
      title: '实际话术',
      width: 220,
      render: (_, row) =>
        row.script ? (
          <Typography.Text ellipsis={{ tooltip: row.script }} style={{ maxWidth: 200 }}>
            {row.script}
          </Typography.Text>
        ) : (
          '-'
        ),
    },
    {
      title: '本地检查',
      width: 100,
      render: (_, row) => {
        const checks = row.scriptChecks;
        if (!checks || !checks.configured) return '-';
        if (checks.pass) {
          return (
            <Tooltip title="包含 / 禁止 / 关键事实均通过（仅展示，不影响 PI 判定与通过率）">
              <Tag color="success">通过</Tag>
            </Tooltip>
          );
        }
        const parts: string[] = ['仅展示，不影响 PI 判定与通过率'];
        if (checks.contains.failed.length) {
          parts.push(`缺少必须包含：${checks.contains.failed.join('、')}`);
        }
        if (checks.forbidden.failed.length) {
          parts.push(`命中禁用词：${checks.forbidden.failed.join('、')}`);
        }
        if (checks.facts.failed.length) {
          parts.push(`缺少关键事实：${checks.facts.failed.join('、')}`);
        }
        return (
          <Tooltip title={parts.join('；')}>
            <Tag color="error">未通过</Tag>
          </Tooltip>
        );
      },
    },
    {
      title: '错误',
      width: 280,
      render: (_, row) =>
        row.error ? (
          <Typography.Text type="danger" style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
            {row.error}
          </Typography.Text>
        ) : (
          '-'
        ),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="small">
      <Space wrap align="center">
        <Typography.Text strong>P8 接口执行</Typography.Text>
        <Tag>执行环境 {result.envCode}</Tag>
        {result.scriptEnvCode !== result.envCode ? (
          <Tag>话术环境 {result.scriptEnvCode}</Tag>
        ) : null}
        {result.operator ? <Tag>操作人 {result.operator}</Tag> : null}
        <Tag color="success">通过 {result.summary.passed}</Tag>
        <Tag color="error">失败 {result.summary.failed}</Tag>
        <Tag color="warning">错误 {result.summary.errors}</Tag>
        <Tag>未判定 {result.summary.skipped}</Tag>
      </Space>
      <Table
        size="small"
        // 多次执行时同一 caseId 会重复出现，key 需带上行序号
        rowKey={(row, index) => `${row.caseId}:${index ?? 0}`}
        columns={columns}
        dataSource={result.results}
        pagination={{
          pageSize: 20,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          hideOnSinglePage: true,
        }}
        // 9 列合计 1390px，超过 Drawer 内容宽；横向滚动放在表格内部，避免整个抽屉滚动
        scroll={{ x: 1390 }}
        expandable={{
          expandedRowRender: (row) => (
            <pre
              style={{
                margin: 0,
                maxHeight: 320,
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontSize: 12,
              }}
            >
              {JSON.stringify(
                {
                  scriptMeta: row.scriptMeta,
                  scriptChecks: row.scriptChecks,
                  db: row.db,
                  assertions: row.assertions,
                  report: row.report,
                  raw: row.raw,
                },
                null,
                2,
              )}
            </pre>
          ),
        }}
      />
    </Space>
  );
}

export default function RunsPage() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<CreateValues>();
  const selectedType = Form.useWatch('type', form);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [status, setStatus] = useState<string | undefined>();
  // 文本条件（运行编号 / 用例编号 / 用例名称）区分输入中与已生效，
  // 统一由回车或「查询」按钮提交，避免每敲一个字就请求
  const [seqInput, setSeqInput] = useState('');
  const [seqFilter, setSeqFilter] = useState<number | undefined>();
  const [caseIdInput, setCaseIdInput] = useState('');
  const [caseIdFilter, setCaseIdFilter] = useState<string | undefined>();
  const [caseNameInput, setCaseNameInput] = useState('');
  const [caseNameFilter, setCaseNameFilter] = useState<string | undefined>();
  const [verdictFilter, setVerdictFilter] = useState<'pass' | 'fail' | undefined>();
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [markFilter, setMarkFilter] = useState<RunMark | undefined>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scoreCase, setScoreCase] = useState<RunAnalysisCase | null>(null);
  const [judgeCaseId, setJudgeCaseId] = useState<string | null>(null);
  const [streamsOpen, setStreamsOpen] = useState(false);
  // 标签策略弹窗：展示哪些标签、当前选中哪个；运行详情点标签传单个，判定弹窗传用例全部标签
  const [strategyModal, setStrategyModal] = useState<{
    tags: string[];
    activeTag: string | null;
  } | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: 60_000 });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents, staleTime: 60_000 });
  const tagOptions = useQuery({
    queryKey: ['case-tags'],
    queryFn: () => api.caseTags(),
    staleTime: 60_000,
  });
  const runs = useQuery({
    queryKey: [
      'runs',
      page,
      pageSize,
      status,
      seqFilter,
      caseIdFilter,
      caseNameFilter,
      verdictFilter,
      tagFilter,
      markFilter,
    ],
    queryFn: () =>
      api.runs({
        page,
        pageSize,
        status,
        seq: seqFilter,
        caseId: caseIdFilter,
        caseName: caseNameFilter,
        verdict: verdictFilter,
        tags: tagFilter.length ? tagFilter.join(',') : undefined,
        mark: markFilter,
      }),
    // 只有存在排队/执行中的运行时才轮询；本页全部结束就停
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      const hasActive = items.some((run) => run.status === 'queued' || run.status === 'running');
      return hasActive ? 5000 : false;
    },
  });
  const detail = useQuery({
    queryKey: ['run', selectedId],
    queryFn: () => api.run(selectedId!),
    enabled: Boolean(selectedId),
    // 运行结束后不再轮询详情
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'queued' || status === 'running' ? 5000 : false;
    },
  });
  // 列表不再展示输入，改在详情标题下方汇总；与列表原口径一致（按用例顺序、去空、顿号连接）
  const detailInputs = (detail.data?.caseItems ?? [])
    .map((item) => item.input)
    .filter(Boolean)
    .join('、');
  const analysis = useQuery({
    queryKey: ['run-analysis', selectedId],
    queryFn: () => api.runAnalysis(selectedId!),
    enabled:
      Boolean(selectedId) &&
      ['promptfoo', 'p8-exec'].includes(detail.data?.engine ?? '') &&
      ['succeeded', 'failed'].includes(detail.data?.status ?? ''),
    retry: false,
  });

  const p8Result = useQuery({
    queryKey: ['run-result', selectedId],
    queryFn: () => api.runResult(selectedId!),
    enabled:
      Boolean(selectedId) &&
      detail.data?.executor === 'p8' &&
      ['succeeded', 'failed'].includes(detail.data?.status ?? ''),
    retry: false,
  });

  const streams = useQuery({
    queryKey: ['run-streams', selectedId],
    queryFn: () => api.runStreams(selectedId!),
    enabled: Boolean(selectedId) && streamsOpen,
    retry: false,
  });
  // 只在打开标签弹窗时读取策略配置，与设置页共用缓存
  const strategySettings = useQuery({
    queryKey: ['script-strategies-settings'],
    queryFn: api.scriptStrategiesSettings,
    enabled: Boolean(strategyModal),
    staleTime: 60_000,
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
    },
    onError: (error: Error) => message.error(error.message),
  });

  const setBaseline = useMutation({
    mutationFn: (id: string) => api.setBaseline(id),
    onSuccess: () => {
      message.success('已设为基线');
      void queryClient.invalidateQueries({ queryKey: ['run-analysis', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['baselines'] });
    },
    onError: (error: Error) => message.error('设置基线失败：' + error.message),
  });

  const setVerdict = useMutation({
    mutationFn: (input: { caseId: string; runIndex: number; verdict: RunCaseVerdict | null }) =>
      api.setRunVerdict(selectedId!, input),
    onSuccess: (_data, variables) => {
      if (variables.verdict === 'pass') {
        message.success({ content: '已判断为成功', duration: 2 });
      } else if (variables.verdict === 'fail') {
        message.error({ content: '已判断为失败', duration: 2 });
      }
      void queryClient.invalidateQueries({ queryKey: ['run-analysis', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['run', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (error: Error) => message.error('保存判定失败：' + error.message),
  });

  const setMark = useMutation({
    mutationFn: (input: { id: string; mark: RunMark | null }) =>
      api.setRunMark(input.id, { mark: input.mark }),
    onSuccess: () => {
      message.success('已更新标记');
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['run', selectedId] });
    },
    onError: (error: Error) => message.error('更新标记失败：' + error.message),
  });

  const columns: TableProps<Run>['columns'] = [
    {
      title: '执行编号',
      dataIndex: 'seq',
      width: 66,
      render: (value: number, row: Run) => (
        <a onClick={() => setSelectedId(row.id)}>{formatRunNumber(value)}</a>
      ),
    },
    {
      title: '用例编号',
      width: 70,
      ellipsis: true,
      // 点击用例编号打开该运行的详情抽屉，与「详情」操作等价
      render: (_value: unknown, row: Run) =>
        row.caseIds.length ? (
          <a title={row.caseIds.join('、')} onClick={() => setSelectedId(row.id)}>
            {row.caseIds.join('、')}
          </a>
        ) : (
          '-'
        ),
    },
    {
      title: '用例名称',
      width: 200,
      ellipsis: true,
      render: (_value: unknown, row: Run) =>
        row.caseItems
          .map((item) => item.title)
          .filter(Boolean)
          .join('、') || '-',
    },
    {
      title: '标签',
      dataIndex: 'tags',
      // 按单标签 7 个字预留列宽（Tag 字号 12px + 内边距 + 单元格留白）
      width: 128,
      render: (value: string[] | undefined, row) => {
        // 旧版本把 P8 评测集 id 默认写成了用例标签，展示时隐藏，避免 UUID 裸露
        const tags = (value ?? []).filter((tag) => !(row.executor === 'p8' && tag === row.type));
        if (!tags.length) return '-';
        return (
          <Space size={[0, 4]} wrap>
            {tags.map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      // 列宽按需求压到一半，4 字状态文案会超出单元格
      width: 48,
      render: (value: string) => <Tag color={statusColor(value)}>{statusLabel(value)}</Tag>,
    },
    {
      title: '标记',
      dataIndex: 'mark',
      width: 80,
      render: (value: Run['mark']) =>
        value ? <Tag color={markMeta[value].color}>{markMeta[value].label}</Tag> : '-',
    },
    {
      title: '通过/失败',
      dataIndex: 'verdictSummary',
      // 按最宽标签「已判 1/1 次」预留，标签放不下时由 Space 自动换行
      width: 128,
      render: (_value: Run['verdictSummary'], row: Run) => {
        if (row.status === 'queued' || row.status === 'running') return null;
        const verdicts = row.verdictSummary;
        if (!verdicts) return <Tag>待判定</Tag>;
        return (
          <Space size="small" wrap>
            <Tag color="success">通过 {verdicts.passed}</Tag>
            <Tag color="error">失败 {verdicts.failed}</Tag>
            <Tag>
              已判 {verdicts.judged}/{verdicts.total} 次
            </Tag>
          </Space>
        );
      },
    },
    {
      title: '操作',
      width: 70,
      render: (_value: unknown, row: Run) => (
        <Space size={4} wrap>
          <Button
            type="link"
            size="small"
            style={{ paddingInline: 4 }}
            onClick={() => setSelectedId(row.id)}
          >
            详情
          </Button>
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'candidate', label: '候选' },
                { key: 'pending', label: '待定' },
                { type: 'divider' },
                { key: 'clear', label: '清除标记', disabled: !row.mark },
              ],
              onClick: ({ key }) =>
                setMark.mutate({
                  id: row.id,
                  mark: key === 'clear' ? null : (key as RunMark),
                }),
            }}
          >
            <Button type="link" size="small" style={{ paddingInline: 4 }}>
              标记
            </Button>
          </Dropdown>
        </Space>
      ),
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      // 136px 基础上再缩短三分之一
      width: 90,
      render: (value: string) => new Date(value).toLocaleString('zh-CN'),
    },
  ];

  /** 多次执行的用例直接平铺每次执行；单次执行仍保留用例汇总行 */
  type AnalysisRow =
    | { kind: 'case'; key: string; caseItem: RunAnalysisCase }
    | {
        kind: 'attempt';
        key: string;
        caseItem: RunAnalysisCase;
        attempt: RunAnalysisAttempt;
        verdict: RunCaseVerdict | null;
        actualScript: string;
      };

  const analysisColumns: TableProps<AnalysisRow>['columns'] = [
    {
      title: '用例',
      width: 180,
      ellipsis: true,
      render: (_value: unknown, row: AnalysisRow) => row.caseItem.id,
    },
    {
      title: '级别',
      width: 56,
      render: (_value: unknown, row: AnalysisRow) => row.caseItem.severity,
    },
    {
      title: '执行',
      width: 72,
      render: (_value: unknown, row: AnalysisRow) =>
        row.kind === 'attempt' ? `第 ${row.attempt.index + 1} 次` : `${row.caseItem.runs} 次`,
    },
    {
      title: '分数',
      width: 72,
      render: (_value: unknown, row: AnalysisRow) => {
        const value = row.kind === 'attempt' ? row.attempt.score : row.caseItem.score;
        if (value === null || value === undefined) return '-';
        return row.kind === 'case' ? (
          <Typography.Link
            onClick={() => setScoreCase(row.caseItem)}
            title="查看得分计算"
            style={{ textDecoration: 'underline', textUnderlineOffset: 2 }}
          >
            {formatPoints(value)}
          </Typography.Link>
        ) : (
          formatPoints(value)
        );
      },
    },
    {
      title: '人工判定',
      width: 120,
      render: (_value: unknown, row: AnalysisRow) => {
        if (row.kind === 'attempt') {
          return (
            <Space size={4}>
              {row.verdict === 'pass' ? (
                <Tag color="success">通过</Tag>
              ) : row.verdict === 'fail' ? (
                <Tag color="error">失败</Tag>
              ) : (
                <Tag>未判定</Tag>
              )}
              <Typography.Link onClick={() => setJudgeCaseId(row.caseItem.id)}>
                判定
              </Typography.Link>
            </Space>
          );
        }
        const verdicts = row.caseItem.verdicts ?? [];
        const passed = verdicts.filter((item) => item === 'pass').length;
        const failed = verdicts.filter((item) => item === 'fail').length;
        const judged = passed + failed;
        const pending = verdicts.length - judged;
        return (
          <Space size={4} wrap>
            {passed ? <Tag color="success">通过 {passed}</Tag> : null}
            {failed ? <Tag color="error">失败 {failed}</Tag> : null}
            {!judged ? <Tag>待判定</Tag> : pending ? <Tag>待判 {pending}</Tag> : null}
            <Typography.Link onClick={() => setJudgeCaseId(row.caseItem.id)}>
              {judged ? '改判' : '判定'}
            </Typography.Link>
          </Space>
        );
      },
    },
    {
      title: '实际输出',
      width: 170,
      render: (_value: unknown, row: AnalysisRow) => {
        // 单次执行用 case 行展示，actualScripts[0] 就是本次输出；多次执行才平铺 attempt
        const script =
          row.kind === 'attempt' ? row.actualScript : (row.caseItem.actualScripts[0] ?? '');
        return (
          <Typography.Text ellipsis={{ tooltip: script || '-' }} style={{ maxWidth: 150 }}>
            {script || '-'}
          </Typography.Text>
        );
      },
    },
    {
      title: '原因',
      width: 300,
      render: (_value: unknown, row: AnalysisRow) => (
        <div style={{ whiteSpace: 'normal', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
          {renderReasonText(
            row.kind === 'attempt' ? attemptReasonText(row.attempt) : caseReasonText(row.caseItem),
          )}
        </div>
      ),
    },
  ];

  const diffColumns: TableProps<BaselineDiff>['columns'] = [
    { title: '用例', dataIndex: 'id', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value: BaselineDiffStatus) => (
        <Tag color={diffStatusColor[value]}>{diffStatusLabel[value]}</Tag>
      ),
    },
    {
      title: '基线 passK',
      dataIndex: 'baselinePassK',
      width: 90,
      render: (value: boolean | null) => (value === null ? '-' : value ? '是' : '否'),
    },
    {
      title: '当前 passK',
      dataIndex: 'currentPassK',
      width: 90,
      render: (value: boolean | null) => (value === null ? '-' : value ? '是' : '否'),
    },
    {
      title: '通过率变化',
      dataIndex: 'currentPassRate',
      render: (value: number | null, row: BaselineDiff) =>
        value === null ? '-' : `${formatPassRate(row.baselinePassRate)} → ${formatPassRate(value)}`,
    },
  ];

  interface MetricDetail {
    metric: string;
    weight: string | number;
    score: string;
    reason: string;
    toolCalls?: string[];
    expectedTools?: string[];
    expectedFacts?: string[];
    missingFacts?: string[];
    judgeDimensions?: JudgeDimensions | null;
  }

  const metricColumns: TableProps<MetricDetail>['columns'] = [
    { title: '维度', dataIndex: 'metric', width: 100 },
    { title: '权重', dataIndex: 'weight', width: 70 },
    { title: '得分', dataIndex: 'score', width: 80 },
    {
      title: '说明',
      dataIndex: 'reason',
      render: (value: string, record: MetricDetail) => (
        <div style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
          {record.metric === 'tool'
            ? renderToolMetricReason(record)
            : record.metric === 'facts'
              ? renderFactsMetricReason(record)
              : renderReasonText(value)}
          {record.metric === 'reference' ? (
            <JudgeDimensionsNote dimensions={record.judgeDimensions} />
          ) : null}
        </div>
      ),
    },
  ];

  const metricRows = (
    metrics: Record<string, number | null>,
    metricReasons: Record<string, string[]> | undefined,
    weights: Record<string, number>,
    detail: {
      toolCalls?: string[];
      expectedTools?: string[];
      expectedFacts?: string[];
      missingFacts?: string[];
      judgeDimensions?: JudgeDimensions | null;
    },
  ): MetricDetail[] =>
    Object.entries(metrics).map(([metric, score]) => ({
      metric,
      weight: weights[metric] ?? '-',
      score: score === null ? '-' : `${(score * 100).toFixed(0)}%`,
      reason: metricReasons?.[metric]?.join('；') || '-',
      ...(metric === 'tool'
        ? { toolCalls: detail.toolCalls, expectedTools: detail.expectedTools }
        : {}),
      ...(metric === 'facts'
        ? { expectedFacts: detail.expectedFacts, missingFacts: detail.missingFacts }
        : {}),
      ...(metric === 'reference' ? { judgeDimensions: detail.judgeDimensions } : {}),
    }));

  const typeOptions = (meta.data?.types ?? [{ id: 'demo', label: 'Demo 评测', kind: 'demo' }]).map(
    (type) => ({ value: type.id, label: type.label }),
  );
  const selectedTypeKind = (meta.data?.types ?? []).find((type) => type.id === selectedType)?.kind;
  const isPromptfoo = selectedTypeKind === 'promptfoo';
  const isP8 = selectedTypeKind === 'p8';
  // P8 评测集只接受 P8 Agent；对话评测集接受 SSE / AG-UI 对话 Agent；单轮 LLM 暂不参与评测
  const agentOptions = (agents.data ?? [])
    .filter((agent) => {
      const kind = agent.config.kind ?? 'chat';
      if (isP8) return kind === 'p8';
      return kind !== 'llm' && kind !== 'p8';
    })
    .map((agent) => ({ value: agent.id, label: agent.name }));
  const agentRequired = () => ({
    required: isPromptfoo || isP8,
    message: isP8 ? '发起 P8 评测需要选择 P8 类型的 Agent' : '发起 Promptfoo 评测需要选择 Agent',
  });

  const active = detail.data ? ['queued', 'running'].includes(detail.data.status) : false;
  const analysisData = analysis.data?.available ? analysis.data : null;
  const scoreBreakdown =
    scoreCase && analysisData
      ? buildScoreBreakdown(scoreCase, analysisData.analysis.quality.weights)
      : null;
  // 判定弹窗从最新的 analysis 数据派生，保存后自动刷新每次执行的判定状态
  const judgeCase =
    judgeCaseId && analysisData
      ? (analysisData.analysis.cases.find((item) => item.id === judgeCaseId) ?? null)
      : null;
  const strategyTags = strategyModal?.tags ?? [];
  const activeStrategyTag = strategyModal?.activeTag ?? strategyTags[0] ?? null;
  const activeStrategy = strategySettings.data?.strategies.find(
    (item) => item.customerTag === activeStrategyTag,
  );

  // 多次执行直接平铺每次执行，不再展示汇总行；单次执行保留用例行
  const analysisRows: AnalysisRow[] = analysisData
    ? analysisData.analysis.cases.flatMap((caseItem): AnalysisRow[] =>
        caseItem.attempts.length > 1
          ? caseItem.attempts.map((attempt) => ({
              kind: 'attempt' as const,
              key: `${caseItem.id}:${attempt.index}`,
              caseItem,
              attempt,
              verdict: caseItem.verdicts[attempt.index] ?? null,
              actualScript: caseItem.actualScripts[attempt.index] ?? '',
            }))
          : [{ kind: 'case' as const, key: caseItem.id, caseItem }],
      )
    : [];

  /** 文本条件统一提交：运行编号格式非法时提示并保持原筛选不变 */
  const applyTextFilters = () => {
    const seq = parseRunSeq(seqInput);
    if (seqInput.trim() && seq === undefined) {
      message.error('执行编号格式应为 RUN0000001 或数字');
      return;
    }
    const nextCaseId = caseIdInput.trim() || undefined;
    const nextCaseName = caseNameInput.trim() || undefined;
    const unchanged =
      seq === seqFilter &&
      nextCaseId === caseIdFilter &&
      nextCaseName === caseNameFilter &&
      page === 1;
    setSeqFilter(seq);
    setCaseIdFilter(nextCaseId);
    setCaseNameFilter(nextCaseName);
    setPage(1);
    // 条件未变化时 queryKey 不变，显式刷新一次，确保「查询」按钮总会请求后端
    if (unchanged) void runs.refetch();
  };

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          执行记录
        </Typography.Title>
        <Space wrap>
          <Input
            allowClear
            placeholder="执行编号，如 RUN0000001"
            style={{ width: 200 }}
            value={seqInput}
            onChange={(event) => {
              const value = event.target.value;
              setSeqInput(value);
              // 清空输入立即撤销条件，不必再点查询
              if (!value && seqFilter !== undefined) {
                setSeqFilter(undefined);
                setPage(1);
              }
            }}
            onPressEnter={applyTextFilters}
          />
          <Input
            allowClear
            placeholder="用例编号，如 TC-000001"
            style={{ width: 200 }}
            value={caseIdInput}
            onChange={(event) => {
              const value = event.target.value;
              setCaseIdInput(value);
              // 清空输入立即撤销条件，不必再点查询
              if (!value && caseIdFilter) {
                setCaseIdFilter(undefined);
                setPage(1);
              }
            }}
            onPressEnter={applyTextFilters}
          />
          <Input
            allowClear
            placeholder="用例名称"
            style={{ width: 200 }}
            value={caseNameInput}
            onChange={(event) => {
              const value = event.target.value;
              setCaseNameInput(value);
              // 模糊条件清空后立即撤销，避免列表停留在旧结果
              if (!value && caseNameFilter) {
                setCaseNameFilter(undefined);
                setPage(1);
              }
            }}
            onPressEnter={applyTextFilters}
          />
          <Select
            mode="multiple"
            allowClear
            maxTagCount="responsive"
            placeholder="按标签筛选"
            style={{ width: 200 }}
            value={tagFilter}
            onChange={(values: string[]) => {
              setTagFilter(values);
              setPage(1);
            }}
            options={(tagOptions.data ?? []).map((tag) => ({ value: tag, label: tag }))}
          />
          <Select
            allowClear
            placeholder="按标记筛选"
            style={{ width: 140 }}
            value={markFilter}
            onChange={(value: RunMark | undefined) => {
              setMarkFilter(value);
              setPage(1);
            }}
            options={markOptions}
          />
          <Select
            allowClear
            placeholder="按状态筛选"
            style={{ width: 150 }}
            value={status}
            onChange={(value: string | undefined) => {
              setStatus(value);
              setPage(1);
            }}
            options={Object.entries(statusMeta).map(([value, meta]) => ({
              value,
              label: meta.label,
            }))}
          />
          <Select
            allowClear
            placeholder="通过/失败"
            style={{ width: 130 }}
            value={verdictFilter}
            onChange={(value: 'pass' | 'fail' | undefined) => {
              setVerdictFilter(value);
              setPage(1);
            }}
            options={[
              { value: 'pass', label: '通过' },
              { value: 'fail', label: '失败' },
            ]}
          />
          <Button onClick={applyTextFilters}>查询</Button>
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
        pagination={false}
        // 增加用例编号 / 名称 / 输入后列宽超过页面，横向滚动放在表格内部
        scroll={{ x: 1700 }}
      />
      <PaginationBar
        page={page}
        pageSize={pageSize}
        pageSizes={[10, 20, 50, 100]}
        total={runs.data?.total ?? 0}
        onChange={(nextPage, nextPageSize) => {
          setPage(nextPage);
          setPageSize(nextPageSize);
        }}
      />

      <Modal
        title="发起评测"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        footer={
          <ModalFooter
            confirmText="开始"
            onCancel={() => setCreateOpen(false)}
            onConfirm={() => form.submit()}
            confirmLoading={createRun.isPending}
          />
        }
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'demo', repeat: 1 }}
          onFinish={(values) => {
            const kind = (meta.data?.types ?? []).find((type) => type.id === values.type)?.kind;
            if ((kind === 'promptfoo' || kind === 'p8') && !values.agentId) {
              message.error(
                kind === 'p8'
                  ? '发起 P8 评测需要选择 P8 类型的 Agent'
                  : '发起 Promptfoo 评测需要选择 Agent',
              );
              return;
            }
            createRun.mutate(values);
          }}
        >
          <Form.Item name="type" label="评测类型" rules={[{ required: true }]}>
            <Select
              options={typeOptions}
              onChange={() => {
                form.setFieldValue('agentId', undefined);
              }}
            />
          </Form.Item>
          <Form.Item name="agentId" label="被测 Agent" rules={[agentRequired]}>
            <Select
              options={agentOptions}
              allowClear
              placeholder={isP8 ? '选择 P8 Agent' : '选择 Agent（Promptfoo 评测必选）'}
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
        onClose={() => {
          setSelectedId(null);
          setScoreCase(null);
          setJudgeCaseId(null);
          setStreamsOpen(false);
          setStrategyModal(null);
        }}
        width={1100}
        title={`运行详情 ${detail.data ? formatRunNumber(detail.data.seq) : ''}`}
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
            {detailInputs ? (
              <Space wrap size="small" align="center">
                <Typography.Text strong>输入</Typography.Text>
                <Tag
                  color="blue"
                  style={{
                    whiteSpace: 'normal',
                    wordBreak: 'break-word',
                    height: 'auto',
                    lineHeight: 1.6,
                    marginInlineEnd: 0,
                  }}
                >
                  {detailInputs}
                </Tag>
              </Space>
            ) : null}
            <Space wrap size="small" align="center">
              <Typography.Text strong>标签</Typography.Text>
              {detail.data.tags.length ? (
                detail.data.tags.map((tag) => (
                  <Tag
                    key={tag}
                    color="blue"
                    style={{ cursor: 'pointer' }}
                    onClick={() => setStrategyModal({ tags: [tag], activeTag: tag })}
                  >
                    {tag}
                  </Tag>
                ))
              ) : (
                <Typography.Text type="secondary">-</Typography.Text>
              )}
            </Space>
            {detail.data.error ? (
              <Typography.Text type="danger">{detail.data.error}</Typography.Text>
            ) : null}
            {detail.data.verdictSummary ? (
              <Space size="small" wrap>
                <Tag color="success">人工通过 {detail.data.verdictSummary.passed}</Tag>
                <Tag color="error">人工失败 {detail.data.verdictSummary.failed}</Tag>
                <Tag>
                  已判 {detail.data.verdictSummary.judged}/{detail.data.verdictSummary.total} 次
                </Tag>
              </Space>
            ) : ['queued', 'running'].includes(detail.data.status) ? null : (
              <Tag>待人工判定</Tag>
            )}
            {p8Result.data ? <P8ResultPanel key={detail.data.id} result={p8Result.data} /> : null}
            {analysisData ? (
              <Space direction="vertical" style={{ width: '100%' }} size="small">
                <Space wrap align="center">
                  <Typography.Text strong>评分分析</Typography.Text>
                  <Tag color="blue">质量分 {formatScore(analysisData.analysis.summary.score)}</Tag>
                  <Tag>断言通过率 {formatPassRate(analysisData.analysis.summary.passRate)}</Tag>
                  <Tag>断言 passK {formatPassRate(analysisData.analysis.summary.passKRate)}</Tag>
                  <Tag>断言 flaky {analysisData.analysis.summary.flakyCases}</Tag>
                  <Button
                    size="small"
                    color="purple"
                    variant="solid"
                    loading={setBaseline.isPending}
                    onClick={() => setBaseline.mutate(selectedId!)}
                  >
                    设为基线
                  </Button>
                  {detail.data.engine === 'promptfoo' ? (
                    <Button
                      size="small"
                      color="purple"
                      variant="solid"
                      onClick={() => setStreamsOpen(true)}
                    >
                      请求与流式输出详情
                    </Button>
                  ) : null}
                </Space>
                {Object.keys(analysisData.analysis.quality.weights).length ? (
                  <Typography.Text type="secondary">
                    权重：
                    {Object.entries(analysisData.analysis.quality.weights)
                      .map(([name, weight]) => `${name} ${weight}`)
                      .join(' / ')}
                    ；用例分 = Σ(维度分 × 权重) / Σ权重，总分为用例分平均
                  </Typography.Text>
                ) : null}
                <Table<AnalysisRow>
                  key={detail.data.id}
                  size="small"
                  tableLayout="fixed"
                  rowKey={(row) => row.key}
                  columns={analysisColumns}
                  dataSource={analysisRows}
                  pagination={{
                    pageSize: 20,
                    showSizeChanger: true,
                    pageSizeOptions: [10, 20, 50, 100],
                    hideOnSinglePage: true,
                  }}
                  expandable={{
                    // 维度明细跟随行：单次执行看用例维度，多次执行看该次的维度
                    expandedRowRender: (row) => {
                      const weights = analysisData.analysis.quality.weights;
                      const metrics =
                        row.kind === 'attempt' ? row.attempt.metrics : row.caseItem.metrics;
                      const reasons =
                        row.kind === 'attempt'
                          ? row.attempt.metricReasons
                          : row.caseItem.metricReasons;
                      const toolCalls =
                        row.kind === 'attempt' ? row.attempt.toolCalls : row.caseItem.toolCalls;
                      const expectedTools =
                        row.kind === 'attempt'
                          ? row.attempt.expectedTools
                          : row.caseItem.expectedTools;
                      const expectedFacts =
                        row.kind === 'attempt'
                          ? row.attempt.expectedFacts
                          : row.caseItem.expectedFacts;
                      const missingFacts =
                        row.kind === 'attempt'
                          ? row.attempt.missingFacts
                          : row.caseItem.missingFacts;
                      const judgeDimensions =
                        row.kind === 'attempt'
                          ? row.attempt.judgeDimensions
                          : row.caseItem.judgeDimensions;
                      return (
                        <Table<MetricDetail>
                          size="small"
                          rowKey="metric"
                          columns={metricColumns}
                          dataSource={metricRows(metrics, reasons, weights, {
                            toolCalls,
                            expectedTools,
                            expectedFacts,
                            missingFacts,
                            judgeDimensions,
                          })}
                          pagination={false}
                        />
                      );
                    },
                  }}
                />
                {analysisData.comparison ? (
                  <>
                    <Space wrap align="center">
                      <Typography.Text strong>基线对比</Typography.Text>
                      <Tag color="error">回归 {analysisData.comparison.counts.regressed}</Tag>
                      <Tag color="success">修好 {analysisData.comparison.counts.fixed}</Tag>
                      <Tag color="blue">新增 {analysisData.comparison.counts.new}</Tag>
                      <Tag>缺失 {analysisData.comparison.counts.missing}</Tag>
                      <Typography.Text type="secondary">
                        Δ质量分{' '}
                        {analysisData.comparison.qualityDelta === null
                          ? '-'
                          : (analysisData.comparison.qualityDelta * 100).toFixed(0)}
                      </Typography.Text>
                    </Space>
                    <Table<BaselineDiff>
                      size="small"
                      rowKey="id"
                      columns={diffColumns}
                      dataSource={analysisData.comparison.diffs}
                      pagination={false}
                    />
                  </>
                ) : null}
              </Space>
            ) : null}
            <Modal
              title={`得分计算 · ${scoreCase?.id ?? ''}`}
              open={Boolean(scoreCase)}
              onCancel={() => setScoreCase(null)}
              width={960}
              footer={
                <ModalFooter cancelText="关闭" confirmText="" onCancel={() => setScoreCase(null)} />
              }
            >
              {!scoreBreakdown ? null : scoreBreakdown.names.length === 0 ? (
                <Typography.Text type="secondary">指标还没加载完，请稍后再试。</Typography.Text>
              ) : (
                <Space direction="vertical" style={{ width: '100%' }} size="middle">
                  <div>
                    <Typography.Text strong>公式</Typography.Text>
                    <pre className="cell">{`${scoreCase?.id ?? ''}\n${scoreBreakdown.formula}`}</pre>
                  </div>
                  <div>
                    <Typography.Text strong>明细</Typography.Text>
                    <Table<ScoreBreakdownRow>
                      size="small"
                      rowKey="name"
                      pagination={false}
                      dataSource={scoreBreakdown.rows}
                      columns={[
                        {
                          title: '维度',
                          dataIndex: 'name',
                          width: 220,
                          render: (value: string) => metricLabel(value),
                        },
                        {
                          title: '维度得分',
                          dataIndex: 'dimension',
                          width: 100,
                          render: (value: number | null) => formatPoints(value),
                        },
                        {
                          title: '权重',
                          dataIndex: 'weight',
                          width: 80,
                          render: (value: number) => `${value}%`,
                        },
                        {
                          title: '计入总分',
                          dataIndex: 'contribution',
                          width: 100,
                          // 维度缺失（如用例选择「无」不做工具调用评测）时不计入总分，明确标注不涉及
                          render: (value: number | null) =>
                            value === null ? (
                              <Typography.Text type="secondary">不涉及</Typography.Text>
                            ) : (
                              formatPoints(value)
                            ),
                        },
                        {
                          title: '原因',
                          dataIndex: 'reason',
                          render: (value: string) => (
                            <div style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                              {renderReasonText(value)}
                            </div>
                          ),
                        },
                      ]}
                      summary={() => (
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0}>合计</Table.Summary.Cell>
                          <Table.Summary.Cell index={1} />
                          <Table.Summary.Cell index={2}>
                            {formatPoints(scoreBreakdown.weightSum)}%
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={3}>
                            {formatPoints(scoreBreakdown.total)}
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={4} />
                        </Table.Summary.Row>
                      )}
                    />
                  </div>
                  {scoreBreakdown.weightSum !== 100 ? (
                    <Typography.Text type="secondary">
                      有维度缺失，已按剩余权重归一化。
                    </Typography.Text>
                  ) : null}
                </Space>
              )}
            </Modal>
            <Modal
              title={`人工判定 · ${judgeCase?.id ?? ''}`}
              open={Boolean(judgeCase)}
              onCancel={() => setJudgeCaseId(null)}
              width={1360}
              footer={
                <ModalFooter
                  cancelText="关闭"
                  confirmText=""
                  onCancel={() => setJudgeCaseId(null)}
                />
              }
            >
              {!judgeCase ? null : judgeCase.actualScripts.length === 0 ? (
                <Typography.Text type="secondary">该运行没有可判定的执行结果。</Typography.Text>
              ) : (
                <Space direction="vertical" style={{ width: '100%' }} size="large">
                  {judgeCase.actualScripts.map((actual, index) => {
                    const verdict = judgeCase.verdicts[index] ?? null;
                    // 评分明细按本次执行统计；无 attempts 的历史数据回退用例级
                    const attempt = judgeCase.attempts[index] ?? judgeCase;
                    const breakdown = buildScoreBreakdown(
                      attempt,
                      analysisData?.analysis.quality.weights ?? {},
                    );
                    return (
                      <div key={index} style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ marginBottom: 8 }}>
                            <Typography.Text strong>第 {index + 1} 次</Typography.Text>
                            {verdict ? null : (
                              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                                未判定，不计入通过率
                              </Typography.Text>
                            )}
                          </div>
                          {judgeCase.expectedScript ? (
                            <ScriptDiff expected={judgeCase.expectedScript} actual={actual} />
                          ) : (
                            <pre className="cell">{actual || '（无输出）'}</pre>
                          )}
                        </div>
                        <div style={{ width: 480, flexShrink: 0 }}>
                          <Card
                            size="small"
                            title="评分明细"
                            extra={
                              judgeCase.tags?.length ? (
                                <Space size={4} wrap>
                                  {judgeCase.tags.map((tag) => (
                                    <Tag
                                      key={tag}
                                      color="blue"
                                      style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                                      onClick={() =>
                                        setStrategyModal({ tags: judgeCase.tags, activeTag: tag })
                                      }
                                    >
                                      {tag}
                                    </Tag>
                                  ))}
                                </Space>
                              ) : null
                            }
                          >
                            <Table<ScoreBreakdownRow>
                              size="small"
                              rowKey="name"
                              pagination={false}
                              dataSource={breakdown.rows}
                              columns={[
                                {
                                  title: '维度',
                                  dataIndex: 'name',
                                  width: 150,
                                  render: (value: string) => (
                                    <div>
                                      <Typography.Text strong>{value}</Typography.Text>
                                      {METRIC_LABELS[value] ? (
                                        <Typography.Text
                                          type="secondary"
                                          style={{ display: 'block', fontSize: 12 }}
                                        >
                                          {METRIC_LABELS[value]}
                                        </Typography.Text>
                                      ) : null}
                                    </div>
                                  ),
                                },
                                {
                                  title: '权重',
                                  dataIndex: 'weight',
                                  width: 56,
                                  render: (value: number) => `${value}%`,
                                },
                                {
                                  title: '得分',
                                  dataIndex: 'dimension',
                                  width: 64,
                                  render: (value: number | null) =>
                                    value === null ? (
                                      <Typography.Text type="secondary">不涉及</Typography.Text>
                                    ) : (
                                      formatPoints(value)
                                    ),
                                },
                                {
                                  title: '说明',
                                  dataIndex: 'reason',
                                  render: (value: string, record: ScoreBreakdownRow) => {
                                    // 维度不涉及（如未配置工具/事实评测）时不展示具体说明；
                                    // 但工具不涉及却实际调用了工具时，备注实际调用情况便于人工判定
                                    if (record.dimension === null) {
                                      if (record.name === 'tool' && attempt.toolCalls?.length) {
                                        return (
                                          <Typography.Text type="warning">
                                            实际调用到工具：{attempt.toolCalls.join('、')}
                                          </Typography.Text>
                                        );
                                      }
                                      return '-';
                                    }
                                    // tool/facts 的渲染器会自行拼接已调用工具 / 命中事实，
                                    // 这里取原始原因，避免复用 breakdown.reason 时重复追加
                                    const rawReason =
                                      attempt.metricReasons?.[record.name]?.join('；') || '-';
                                    return (
                                      <div
                                        style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}
                                      >
                                        {record.name === 'tool'
                                          ? renderToolMetricReason({
                                              reason: rawReason,
                                              toolCalls: attempt.toolCalls,
                                              expectedTools: attempt.expectedTools,
                                            })
                                          : record.name === 'facts'
                                            ? renderFactsMetricReason({
                                                reason: rawReason,
                                                expectedFacts: attempt.expectedFacts,
                                                missingFacts: attempt.missingFacts,
                                              })
                                            : renderReasonText(value)}
                                      </div>
                                    );
                                  },
                                },
                              ]}
                            />
                            <JudgeDimensionsNote dimensions={attempt.judgeDimensions} />
                          </Card>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 8,
                            flexShrink: 0,
                          }}
                        >
                          <Button
                            size="small"
                            disabled={setVerdict.isPending}
                            style={{
                              background: '#722ed1',
                              borderColor: '#722ed1',
                              color: '#fff',
                              fontWeight: verdict === 'pass' ? 600 : 400,
                              boxShadow:
                                verdict === 'pass'
                                  ? '0 0 0 2px rgba(114, 46, 209, 0.3)'
                                  : undefined,
                            }}
                            onClick={() =>
                              setVerdict.mutate({
                                caseId: judgeCase.id,
                                runIndex: index,
                                verdict: 'pass',
                              })
                            }
                          >
                            通过
                          </Button>
                          <Button
                            size="small"
                            disabled={setVerdict.isPending}
                            style={{
                              background: '#fff1f0',
                              borderColor: '#ffa39e',
                              color: '#cf1322',
                              fontWeight: verdict === 'fail' ? 600 : 400,
                              boxShadow:
                                verdict === 'fail' ? '0 0 0 2px rgba(255, 77, 79, 0.3)' : undefined,
                            }}
                            onClick={() =>
                              setVerdict.mutate({
                                caseId: judgeCase.id,
                                runIndex: index,
                                verdict: 'fail',
                              })
                            }
                          >
                            失败
                          </Button>
                          {verdict ? (
                            <Button
                              size="small"
                              type="link"
                              disabled={setVerdict.isPending}
                              onClick={() =>
                                setVerdict.mutate({
                                  caseId: judgeCase.id,
                                  runIndex: index,
                                  verdict: null,
                                })
                              }
                            >
                              清除
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </Space>
              )}
            </Modal>
            <Modal
              title="请求与流式输出详情"
              open={streamsOpen}
              onCancel={() => setStreamsOpen(false)}
              width={1080}
              footer={
                <ModalFooter
                  cancelText="关闭"
                  confirmText=""
                  onCancel={() => setStreamsOpen(false)}
                />
              }
            >
              {streams.isLoading ? (
                <Spin />
              ) : streams.isError ? (
                <Typography.Text type="danger">
                  加载失败：{streams.error?.message ?? '未知错误'}
                </Typography.Text>
              ) : !streams.data?.items.length ? (
                <Typography.Text type="secondary">
                  该运行没有记录请求 / 流式输出（历史运行或非对话评测）。
                </Typography.Text>
              ) : (
                <Tabs
                  items={streams.data.items.map((item) => ({
                    key: `${item.caseId}:${item.attemptIndex}`,
                    label: `${item.caseId}${
                      item.attemptIndex > 0 ? ` · 第 ${item.attemptIndex + 1} 次` : ''
                    }`,
                    children: (
                      <Space direction="vertical" style={{ width: '100%' }} size="middle">
                        <div>
                          <Typography.Text strong>请求</Typography.Text>
                          <Typography.Text strong style={{ marginLeft: 8 }}>
                            {item.responseStatus !== null ? `HTTP ${item.responseStatus}` : ''}{' '}
                            {item.url ?? ''}
                          </Typography.Text>
                          <pre className="cell">{JSON.stringify(item.request, null, 2)}</pre>
                        </div>
                        <div>
                          <Typography.Text strong>流式输出</Typography.Text>
                          {item.truncated ? (
                            <Tag color="warning" style={{ marginLeft: 8 }}>
                              已截断
                            </Tag>
                          ) : null}
                          <pre className="cell" style={{ maxHeight: 480, overflow: 'auto' }}>
                            {item.stream || '（无记录）'}
                          </pre>
                        </div>
                      </Space>
                    ),
                  }))}
                />
              )}
            </Modal>
            <Modal
              title="策略配置"
              open={Boolean(strategyModal)}
              onCancel={() => setStrategyModal(null)}
              width={720}
              zIndex={1200}
              footer={
                <ModalFooter
                  cancelText="关闭"
                  confirmText=""
                  onCancel={() => setStrategyModal(null)}
                />
              }
            >
              {!strategyModal ? null : strategyTags.length === 0 ? (
                <Typography.Text type="secondary">该用例没有标签。</Typography.Text>
              ) : (
                <Space direction="vertical" style={{ width: '100%' }} size="middle">
                  <Space wrap size="small" align="center">
                    <Typography.Text strong>标签</Typography.Text>
                    {strategyTags.map((tag) => (
                      <Tag
                        key={tag}
                        color={tag === activeStrategyTag ? 'blue' : 'default'}
                        style={{ cursor: 'pointer' }}
                        onClick={() => setStrategyModal({ tags: strategyTags, activeTag: tag })}
                      >
                        {tag}
                      </Tag>
                    ))}
                  </Space>
                  {strategySettings.isLoading ? (
                    <Spin />
                  ) : strategySettings.isError ? (
                    <Typography.Text type="danger">
                      加载策略配置失败：{strategySettings.error?.message ?? '未知错误'}
                    </Typography.Text>
                  ) : !activeStrategy ? (
                    <Typography.Text type="secondary">
                      「{activeStrategyTag ?? '-'}」未配置关联策略
                    </Typography.Text>
                  ) : (
                    <>
                      <Typography.Text strong>
                        关联策略：{activeStrategy.customerTag}
                      </Typography.Text>
                      <Table
                        size="small"
                        rowKey="name"
                        pagination={false}
                        dataSource={activeStrategy.indicators}
                        columns={[
                          { title: '指标名称', dataIndex: 'name', width: 180 },
                          {
                            title: '指标内容',
                            dataIndex: 'value',
                            render: (value: string) => (
                              <div style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>
                                {value || '-'}
                              </div>
                            ),
                          },
                        ]}
                      />
                    </>
                  )}
                </Space>
              )}
            </Modal>
          </Space>
        )}
      </Drawer>
    </>
  );
}
