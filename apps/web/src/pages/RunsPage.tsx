import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  type TableProps,
} from 'antd';
import type {
  BaselineDiff,
  BaselineDiffStatus,
  Run,
  RunAnalysisAttempt,
  RunAnalysisCase,
  RunCaseVerdict,
} from '@testagent/shared';
import { formatRunNumber } from '@testagent/shared';
import { api } from '../api';
import ScriptDiff from '../components/ScriptDiff';

const statusColor: Record<string, string> = {
  queued: 'default',
  running: 'processing',
  succeeded: 'success',
  failed: 'error',
  cancelled: 'warning',
  interrupted: 'warning',
};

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
  strategy: '施压点、还款引导、必须包含、禁止包含是否满足策略配置',
  reference: 'LLM judge 按预期生成话术打分（0–100）',
  evidence: '检索证据',
  filters: '过滤条件',
};

function metricLabel(name: string): string {
  return METRIC_LABELS[name] ? `${name} · ${METRIC_LABELS[name]}` : name;
}

/** 原因列：失败原因 + 未满分维度的评分说明，避免分数 < 100 却没有解释 */
function caseReasonText(row: RunAnalysisCase): string {
  const parts = new Set(row.reasons);
  for (const [metric, score] of Object.entries(row.metrics)) {
    if (typeof score !== 'number' || !Number.isFinite(score) || score >= 1) continue;
    const reason = row.metricReasons?.[metric]?.join('；');
    if (reason) parts.add(`${metric}：${reason}`);
  }
  return parts.size ? Array.from(parts).join('；') : '-';
}

/** 逐次执行的原因：只取本次失败原因与本次未满分维度，避免串到其他执行 */
function attemptReasonText(attempt: RunAnalysisAttempt): string {
  const parts = new Set(attempt.reasons);
  for (const [metric, score] of Object.entries(attempt.metrics)) {
    if (typeof score !== 'number' || !Number.isFinite(score) || score >= 1) continue;
    const reason = attempt.metricReasons?.[metric]?.join('；');
    if (reason) parts.add(`${metric}：${reason}`);
  }
  return parts.size ? Array.from(parts).join('；') : '-';
}

interface ScoreBreakdownRow {
  name: string;
  dimension: number | null;
  weight: number;
  contribution: number | null;
  reason: string;
}

/** 复刻旧项目 openScoreBreakdown：按存在的维度重新归一化后计算 0–100 总分 */
function buildScoreBreakdown(row: RunAnalysisCase, weights: Record<string, number>) {
  const names = Object.keys(weights);
  const available = names.filter((name) => {
    const value = row.metrics[name];
    return typeof value === 'number' && Number.isFinite(value);
  });
  const weightSum = available.reduce((sum, name) => sum + weights[name]!, 0);
  const weightedSum = available.reduce(
    (sum, name) => sum + (row.metrics[name] as number) * weights[name]!,
    0,
  );
  const total = weightSum ? (weightedSum / weightSum) * 100 : null;
  const rows: ScoreBreakdownRow[] = names.map((name) => {
    const has = available.includes(name);
    const value = row.metrics[name] as number | null;
    const weight = weights[name]!;
    return {
      name,
      dimension: has ? (value as number) * 100 : null,
      weight,
      contribution: has ? (((value as number) * weight) / weightSum) * 100 : null,
      reason: row.metricReasons?.[name]?.join('；') || '-',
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

export default function RunsPage() {
  const { message } = AntdApp.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<CreateValues>();
  const selectedType = Form.useWatch('type', form);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string | undefined>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scoreCase, setScoreCase] = useState<RunAnalysisCase | null>(null);
  const [judgeCaseId, setJudgeCaseId] = useState<string | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });
  const runs = useQuery({
    queryKey: ['runs', page, status],
    queryFn: () => api.runs({ page, pageSize: 20, status }),
    refetchInterval: 3000,
  });
  const detail = useQuery({
    queryKey: ['run', selectedId],
    queryFn: () => api.run(selectedId!),
    enabled: Boolean(selectedId),
    refetchInterval: 2000,
  });
  const log = useQuery({
    queryKey: ['run-log', selectedId],
    queryFn: () => api.runLog(selectedId!),
    enabled: Boolean(selectedId),
    refetchInterval: 2000,
  });
  const config = useQuery({
    queryKey: ['run-config', selectedId],
    queryFn: () => api.runConfig(selectedId!),
    enabled: Boolean(selectedId && detail.data?.engine === 'promptfoo'),
    refetchInterval: 2000,
  });
  const analysis = useQuery({
    queryKey: ['run-analysis', selectedId],
    queryFn: () => api.runAnalysis(selectedId!),
    enabled:
      Boolean(selectedId) &&
      detail.data?.engine === 'promptfoo' &&
      ['succeeded', 'failed'].includes(detail.data?.status ?? ''),
    retry: false,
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
      void queryClient.invalidateQueries({ queryKey: ['run-config', selectedId] });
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
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['run-analysis', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['run', selectedId] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (error: Error) => message.error('保存判定失败：' + error.message),
  });

  const columns: TableProps<Run>['columns'] = [
    {
      title: '编号',
      dataIndex: 'seq',
      width: 130,
      render: (value: number, row: Run) => (
        <a onClick={() => setSelectedId(row.id)}>{formatRunNumber(value)}</a>
      ),
    },
    { title: '类型', dataIndex: 'type' },
    {
      title: '状态',
      dataIndex: 'status',
      render: (value: string) => <Tag color={statusColor[value] ?? 'default'}>{value}</Tag>,
    },
    {
      title: '通过/失败',
      dataIndex: 'verdictSummary',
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
    { title: '备注', dataIndex: 'note', ellipsis: true },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      render: (value: string) => new Date(value).toLocaleString('zh-CN'),
    },
  ];

  const analysisColumns: TableProps<RunAnalysisCase>['columns'] = [
    { title: '用例', dataIndex: 'id', ellipsis: true },
    { title: '级别', dataIndex: 'severity', width: 60 },
    {
      title: '断言 passK',
      dataIndex: 'passK',
      width: 90,
      render: (value: boolean) => (
        <Tag color={value ? 'success' : 'error'}>{value ? '是' : '否'}</Tag>
      ),
    },
    {
      title: '断言通过率',
      dataIndex: 'passRate',
      width: 95,
      render: (value: number) => formatPassRate(value),
    },
    {
      title: '分数',
      dataIndex: 'score',
      width: 70,
      render: (value: number | null, row: RunAnalysisCase) =>
        value === null || value === undefined ? (
          '-'
        ) : (
          <Typography.Link
            onClick={() => setScoreCase(row)}
            title="查看得分计算"
            style={{ textDecoration: 'underline', textUnderlineOffset: 2 }}
          >
            {formatPoints(value)}
          </Typography.Link>
        ),
    },
    {
      title: '人工判定',
      dataIndex: 'verdicts',
      width: 150,
      render: (value: RunAnalysisCase['verdicts'] | undefined, row: RunAnalysisCase) => {
        const verdicts = value ?? [];
        const passed = verdicts.filter((item) => item === 'pass').length;
        const failed = verdicts.filter((item) => item === 'fail').length;
        const judged = passed + failed;
        const pending = verdicts.length - judged;
        return (
          <Space size={4} wrap>
            {passed ? <Tag color="success">通过 {passed}</Tag> : null}
            {failed ? <Tag color="error">失败 {failed}</Tag> : null}
            {!judged ? <Tag>待判定</Tag> : pending ? <Tag>待判 {pending}</Tag> : null}
            <Typography.Link onClick={() => setJudgeCaseId(row.id)}>
              {judged ? '改判' : '判定'}
            </Typography.Link>
          </Space>
        );
      },
    },
    {
      title: '原因',
      dataIndex: 'reasons',
      render: (_value: string[], row: RunAnalysisCase) => caseReasonText(row),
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
  }

  const metricColumns: TableProps<MetricDetail>['columns'] = [
    { title: '维度', dataIndex: 'metric', width: 100 },
    { title: '权重', dataIndex: 'weight', width: 70 },
    { title: '得分', dataIndex: 'score', width: 80 },
    { title: '说明', dataIndex: 'reason' },
  ];

  const metricRows = (
    metrics: Record<string, number | null>,
    metricReasons: Record<string, string[]> | undefined,
    weights: Record<string, number>,
  ): MetricDetail[] =>
    Object.entries(metrics).map(([metric, score]) => ({
      metric,
      weight: weights[metric] ?? '-',
      score: score === null ? '-' : `${(score * 100).toFixed(0)}%`,
      reason: metricReasons?.[metric]?.join('；') || '-',
    }));

  /** 逐次行：把用例级的判定与实际输出按 index 挂到每次执行上 */
  interface AttemptView extends RunAnalysisAttempt {
    verdict: RunCaseVerdict | null;
    actualScript: string;
  }

  const attemptColumns = (caseId: string): TableProps<AttemptView>['columns'] => [
    {
      title: '执行',
      dataIndex: 'index',
      width: 80,
      render: (value: number) => `第 ${value + 1} 次`,
    },
    {
      title: '结果',
      dataIndex: 'success',
      width: 80,
      render: (value: boolean, row: AttemptView) =>
        value ? (
          <Tag color="success">通过</Tag>
        ) : row.error ? (
          <Tag color="warning">错误</Tag>
        ) : (
          <Tag color="error">失败</Tag>
        ),
    },
    {
      title: '本次得分',
      dataIndex: 'score',
      width: 90,
      render: (value: number | null) => formatPoints(value),
    },
    {
      title: '人工判定',
      dataIndex: 'verdict',
      width: 110,
      render: (value: RunCaseVerdict | null) => (
        <Space size={4}>
          {value === 'pass' ? (
            <Tag color="success">通过</Tag>
          ) : value === 'fail' ? (
            <Tag color="error">失败</Tag>
          ) : (
            <Tag>未判定</Tag>
          )}
          <Typography.Link onClick={() => setJudgeCaseId(caseId)}>判定</Typography.Link>
        </Space>
      ),
    },
    {
      title: '实际输出',
      dataIndex: 'actualScript',
      width: 220,
      render: (value: string) => (
        <Typography.Text ellipsis={{ tooltip: value || '-' }} style={{ maxWidth: 200 }}>
          {value || '-'}
        </Typography.Text>
      ),
    },
    {
      title: '原因',
      dataIndex: 'reasons',
      render: (_value: string[], row: AttemptView) => attemptReasonText(row),
    },
  ];

  const typeOptions = (meta.data?.types ?? [{ id: 'demo', label: 'Demo 评测', kind: 'demo' }]).map(
    (type) => ({ value: type.id, label: type.label }),
  );
  const selectedTypeKind = (meta.data?.types ?? []).find((type) => type.id === selectedType)?.kind;
  const isPromptfoo = selectedTypeKind === 'promptfoo';
  // 催收话术 suite 只接受 AG-UI Agent，避免选出必然失败的组合；单轮 LLM 配置待定，暂不参与评测
  const isAguiSuite = selectedType === 'collection-agent';
  const agentOptions = (agents.data ?? [])
    .filter(
      (agent) =>
        agent.config.kind !== 'llm' && (!isAguiSuite || agent.config.response.format === 'agui'),
    )
    .map((agent) => ({ value: agent.id, label: agent.name }));
  const agentRequired = () => ({
    required: isPromptfoo,
    message: '发起 Promptfoo 评测需要选择 Agent',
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

  // 执行多次的用例默认展开逐次明细；只在用例/执行次数变化时重置，保留手动收起
  const expandedSignature = analysisData
    ? analysisData.analysis.cases.map((item) => `${item.id}:${item.attempts.length}`).join('|')
    : '';
  const expandedApplied = useRef('');
  const [expandedCases, setExpandedCases] = useState<string[]>([]);
  useEffect(() => {
    if (!analysisData || expandedApplied.current === expandedSignature) return;
    expandedApplied.current = expandedSignature;
    setExpandedCases(
      analysisData.analysis.cases.filter((item) => item.attempts.length > 1).map((item) => item.id),
    );
  }, [analysisData, expandedSignature]);

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          运行中心
        </Typography.Title>
        <Space>
          <Select
            allowClear
            placeholder="按状态筛选"
            style={{ width: 150 }}
            value={status}
            onChange={(value: string | undefined) => {
              setStatus(value);
              setPage(1);
            }}
            options={Object.keys(statusColor).map((value) => ({ value, label: value }))}
          />
          <Button onClick={() => void runs.refetch()}>刷新</Button>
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
        pagination={{
          current: page,
          pageSize: 20,
          total: runs.data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
      />

      <Modal
        title="发起评测"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={createRun.isPending}
        okText="开始"
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'demo', repeat: 1 }}
          onFinish={(values) => {
            const kind = (meta.data?.types ?? []).find((type) => type.id === values.type)?.kind;
            if (kind === 'promptfoo' && !values.agentId) {
              message.error('发起 Promptfoo 评测需要选择 Agent');
              return;
            }
            createRun.mutate(values);
          }}
        >
          <Form.Item name="type" label="评测类型" rules={[{ required: true }]}>
            <Select
              options={typeOptions}
              onChange={() => form.setFieldValue('agentId', undefined)}
            />
          </Form.Item>
          <Form.Item name="agentId" label="被测 Agent" rules={[agentRequired]}>
            <Select
              options={agentOptions}
              allowClear
              placeholder={
                isAguiSuite ? '选择 AG-UI 响应格式的 Agent' : '选择 Agent（Promptfoo 评测必选）'
              }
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
          setExpandedCases([]);
          expandedApplied.current = '';
        }}
        width={900}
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
            <Space wrap>
              <Tag color={statusColor[detail.data.status] ?? 'default'}>{detail.data.status}</Tag>
              <span>{detail.data.type}</span>
              <span>创建于 {new Date(detail.data.createdAt).toLocaleString('zh-CN')}</span>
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
                    loading={setBaseline.isPending}
                    onClick={() => setBaseline.mutate(selectedId!)}
                  >
                    设为基线
                  </Button>
                </Space>
                <Space wrap>
                  {Object.entries(analysisData.analysis.quality.byMetric).map(([name, value]) => (
                    <Tag key={name}>
                      {name} {formatPassRate(value)}
                    </Tag>
                  ))}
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
                <Table<RunAnalysisCase>
                  size="small"
                  rowKey="id"
                  columns={analysisColumns}
                  dataSource={analysisData.analysis.cases}
                  pagination={false}
                  expandable={{
                    expandedRowKeys: expandedCases,
                    onExpandedRowsChange: (keys) => setExpandedCases(keys.map(String)),
                    expandedRowRender: (row) => {
                      const weights = analysisData.analysis.quality.weights;
                      const attemptRows: AttemptView[] = row.attempts.map((attempt) => ({
                        ...attempt,
                        verdict: row.verdicts[attempt.index] ?? null,
                        actualScript: row.actualScripts[attempt.index] ?? '',
                      }));
                      return (
                        <Table<AttemptView>
                          size="small"
                          rowKey={(attempt) => `${row.id}:${attempt.index}`}
                          columns={attemptColumns(row.id)}
                          dataSource={attemptRows}
                          pagination={false}
                          expandable={{
                            // 维度明细按「本次执行」展开，而不是 N 次平均
                            expandedRowRender: (attempt) => (
                              <Table<MetricDetail>
                                size="small"
                                rowKey="metric"
                                columns={metricColumns}
                                dataSource={metricRows(
                                  attempt.metrics,
                                  attempt.metricReasons,
                                  weights,
                                )}
                                pagination={false}
                              />
                            ),
                          }}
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
              footer={<Button onClick={() => setScoreCase(null)}>关闭</Button>}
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
              width={1080}
              footer={<Button onClick={() => setJudgeCaseId(null)}>关闭</Button>}
            >
              {!judgeCase ? null : judgeCase.actualScripts.length === 0 ? (
                <Typography.Text type="secondary">该运行没有可判定的执行结果。</Typography.Text>
              ) : (
                <Space direction="vertical" style={{ width: '100%' }} size="large">
                  {judgeCase.actualScripts.map((actual, index) => {
                    const verdict = judgeCase.verdicts[index] ?? null;
                    return (
                      <div key={index}>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            marginBottom: 8,
                          }}
                        >
                          <div>
                            <Typography.Text strong>第 {index + 1} 次</Typography.Text>
                            {verdict ? null : (
                              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                                未判定，不计入通过率
                              </Typography.Text>
                            )}
                          </div>
                          <Space size="small">
                            <Button
                              size="small"
                              type={verdict === 'pass' ? 'primary' : 'default'}
                              disabled={setVerdict.isPending}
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
                              danger
                              type={verdict === 'fail' ? 'primary' : 'default'}
                              disabled={setVerdict.isPending}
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
                          </Space>
                        </div>
                        {judgeCase.expectedScript ? (
                          <ScriptDiff expected={judgeCase.expectedScript} actual={actual} />
                        ) : (
                          <pre className="cell">{actual || '（无输出）'}</pre>
                        )}
                      </div>
                    );
                  })}
                </Space>
              )}
            </Modal>
            {config.isLoading || !config.data ? (
              <Typography.Text>加载生成配置…</Typography.Text>
            ) : (
              <Space>
                <Typography.Text>生成配置（不含密钥）：</Typography.Text>
                <Button type="link" onClick={() => config.refetch()}>
                  刷新
                </Button>
                <a href={`/api/runs/${encodeURIComponent(selectedId!)}/config`}>查看生成配置</a>
                <a
                  href={`/api/runs/${encodeURIComponent(selectedId!)}/result`}
                  target="_blank"
                  rel="noreferrer"
                >
                  查看原始结果
                </a>
              </Space>
            )}
            <div className="log-view">{log.data || '暂无日志'}</div>
          </Space>
        )}
      </Drawer>
    </>
  );
}
