/**
 * 产品说明（对话式评测）。
 *
 * 静态说明页：用一张流程图讲清对话 Agent（kind=chat → Promptfoo）从配置到结果的完整链路。
 * 内容与后端实现保持一致，涉及以下位置，行为变化时同步本页：
 * - Agent 配置字段：apps/web/src/components/AgentConfigPanel.tsx
 * - 用例字段与断言：apps/server/src/modules/runs/config.ts
 * - 质量分权重：apps/server/src/modules/runs/analysis.ts（QUALITY_WEIGHTS），
 *   可在「配置管理 → 权重配置」中覆盖（app_settings key eval.weights）；运行完成时快照进 runs.analysis
 * 页面不请求接口，纯展示，因此不走 TanStack Query。
 */
import { ArrowDownOutlined } from '@ant-design/icons';
import { Card, Table, Tag, theme, Typography } from 'antd';
import type { CSSProperties, ReactNode } from 'react';

const { Text } = Typography;

interface FlowNodeProps {
  no: string;
  title: string;
  children: ReactNode;
  accent?: boolean;
  style?: CSSProperties;
}

function StepBadge({ no }: { no: string }) {
  const { token } = theme.useToken();
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: '0 0 auto',
        width: 22,
        height: 22,
        borderRadius: '50%',
        background: token.colorPrimary,
        color: '#fff',
        fontSize: 12,
        fontWeight: 600,
      }}
    >
      {no}
    </span>
  );
}

function FlowNode({ no, title, children, accent = false, style }: FlowNodeProps) {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        width: '100%',
        padding: '12px 16px',
        border: `1px solid ${accent ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
        borderRadius: 10,
        background: accent ? token.colorPrimaryBg : token.colorBgContainer,
        ...style,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <StepBadge no={no} />
        <Text strong>{title}</Text>
      </div>
      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {children}
      </div>
    </div>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <Text type="secondary" style={{ fontSize: 13, lineHeight: 1.7 }}>
      {children}
    </Text>
  );
}

const ARROW_COLOR = '#722ed1';

/** 箭头连接线：竖线 + 箭头，label 用于标注分支语义 */
function Arrow({ label }: { label?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      {label ? (
        <Text type="secondary" style={{ fontSize: 12, marginBottom: 2 }}>
          {label}
        </Text>
      ) : null}
      <div style={{ width: 2, height: 14, background: ARROW_COLOR }} />
      <ArrowDownOutlined style={{ fontSize: 10, color: ARROW_COLOR, marginTop: -3 }} />
    </div>
  );
}

/** 两个并列节点汇聚成一条向下的线 */
function MergeArrow() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
      <div
        style={{
          width: '50%',
          height: 10,
          boxSizing: 'border-box',
          borderTop: `2px solid ${ARROW_COLOR}`,
          borderLeft: `2px solid ${ARROW_COLOR}`,
          borderRight: `2px solid ${ARROW_COLOR}`,
          borderRadius: '8px 8px 0 0',
        }}
      />
      <div style={{ width: 2, height: 10, background: ARROW_COLOR }} />
      <ArrowDownOutlined style={{ fontSize: 10, color: ARROW_COLOR, marginTop: -3 }} />
    </div>
  );
}

function BranchRow({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>{children}</div>;
}

/** 节点内的分流选项：代表按配置走的不同解析分支 */
function BranchChip({ label, desc }: { label: string; desc: string }) {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        flex: '1 1 130px',
        padding: '6px 10px',
        border: `1px dashed ${token.colorBorder}`,
        borderRadius: 8,
        background: token.colorFillQuaternary,
      }}
    >
      <Text strong style={{ fontSize: 12 }}>
        {label}
      </Text>
      <div>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {desc}
        </Text>
      </div>
    </div>
  );
}

/** 异常/降级路径用虚线框，和主流程区分 */
function Note({ children }: { children: ReactNode }) {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        marginTop: 4,
        padding: '4px 8px',
        border: `1px dashed ${token.colorWarningBorder}`,
        borderRadius: 6,
        background: token.colorWarningBg,
      }}
    >
      <Text style={{ fontSize: 12 }}>{children}</Text>
    </div>
  );
}

function FlowChart() {
  return (
    <div
      style={{
        maxWidth: 760,
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
      }}
    >
      <div
        style={{
          display: 'flex',
          gap: 12,
          width: '100%',
          flexWrap: 'wrap',
          alignItems: 'stretch',
        }}
      >
        <FlowNode no="1" title="Agent 配置" style={{ flex: '1 1 300px' }}>
          <Line>
            新建「对话 API」Agent：<Text code>Base URL</Text> + 对话路径（默认{' '}
            <Text code>/api/chat/stream</Text>）。
          </Line>
          <Line>响应格式 SSE / JSON / AG-UI（工具断言需 AG-UI）。</Line>
        </FlowNode>
        <FlowNode no="2" title="评测集与用例" style={{ flex: '1 1 300px' }}>
          <Line>评测集类型选「对话式」；评测集是用例与运行的归属。</Line>
          <Line>
            用例 = <Text code>query</Text>（必填）+ 评测字段：预期工具及参数、关键事实、必须包含、
            禁止出现、预期行为、预期话术。
          </Line>
          <Line>用例重复次数 1–5；话术词库在「配置管理 → 话术配置」维护，可一键引用。</Line>
        </FlowNode>
      </div>

      <MergeArrow />

      <FlowNode no="3" title="发起运行" accent>
        <Line>执行记录 →「发起评测」：选评测集、被测 Agent、重复次数（1–5）、备注。</Line>
        <Line>创建后立即返回，后台队列执行；也可在评测集页对单条用例直接运行。</Line>
      </FlowNode>

      <Arrow />

      <FlowNode no="4" title="队列调度">
        <Line>
          <Text code>RUNNER_CONCURRENCY</Text>：同时执行的运行数（默认 5）。
        </Line>
        <Line>
          <Text code>EVAL_CASES_CONCURRENCY</Text>：单运行内用例并行度（默认 1，即逐条串行）。
        </Line>
        <Line>运行状态轮询查看：排队 → 执行中 → 成功 / 失败 / 已取消。</Line>
      </FlowNode>

      <Arrow />

      <FlowNode no="5" title="调用对话接口">
        <Line>
          POST <Text code>Base URL + 对话路径</Text>，请求体带用例输入、可选自定义请求字段（与
          message 同级）与 conversationId；单次默认 180 秒超时（
          <Text code>AGENT_RESPONSE_TIMEOUT_MS</Text> 可覆盖）。
        </Line>
        <Line>按 Agent 的响应格式分流：</Line>
        <BranchRow>
          <BranchChip label="SSE" desc="拼接事件流回答" />
          <BranchChip label="JSON" desc="读取 answer 字段" />
          <BranchChip label="AG-UI" desc="带工具调用与结果" />
        </BranchRow>
      </FlowNode>

      <Arrow />

      <FlowNode no="6" title="提取话术正文">
        <Line>
          对话 API 若在「配置管理 → 话术配置 → 话术字段配置」配置了字段，会先从 delta / answer
          文本提取 JSON，再按字段顺序拼接成话术；未配置或提取不到 JSON 时沿用原文。
        </Line>
        <Line>
          取 <Text code>【话术正文】…【话术正文结束】</Text> 之间的内容作为评测对象。
        </Line>
        <Line>无标记时回退全文；断言与 LLM judge 只读这段话术正文。</Line>
        <Line>完整原文存 metadata.rawOutput，供人工核对。</Line>
      </FlowNode>

      <Arrow />

      <FlowNode no="7" title="评测依据">
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text strong style={{ fontSize: 13 }}>
                确定性断言
              </Text>
              <Tag>tool</Tag>
              <Tag>facts</Tag>
              <Tag>boundary</Tag>
            </div>
            <Line>
              <Text code>tool</Text>：调用了预期工具且参数一致。
            </Line>
            <Line>
              <Text code>facts</Text>：每组事实命中任一表述即可；数字忽略空格与千分位。
            </Line>
            <Line>
              <Text code>boundary</Text>：禁用词、必须包含、拒答 / 澄清口径、非空回答。
            </Line>
          </div>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Text strong style={{ fontSize: 13 }}>
                LLM judge
              </Text>
              <Tag>reference</Tag>
            </div>
            <Line>
              填写预期话术后，judge 按开场白 / 核心施压点 / 还款引导 / 异议应对四维打分（0–100），
              综合分为四维平均分，≥60 视为合格。
            </Line>
            <Line>
              按用例标签匹配「话术配置 →
              策略配置」中的客户策略指标，作为四维评分依据；可增删改指标名称与内容。
            </Line>
            <Line>提示词可在「配置管理 → 提示词配置」修改。</Line>
            <Note>judge 失败 → 该维度跳过，不按 0 分计。</Note>
          </div>
        </div>
      </FlowNode>

      <Arrow />

      <FlowNode no="8" title="判定与打分">
        <Line>
          单次通过：确定性断言（tool / facts / boundary）全部通过；reference
          只参与打分，不影响是否通过。
        </Line>
        <Line>质量分：各维度按权重加权平均 ×100；未配置维度按剩余权重归一化，不按 0 分拉低。</Line>
        <Line>
          repeat &gt; 1 时：全部轮次通过 → <Tag color="green">passK</Tag>；部分通过 →{' '}
          <Tag color="orange">flaky</Tag>。
        </Line>
      </FlowNode>

      <Arrow />

      <FlowNode no="9" title="结果落库与查看">
        <Line>执行记录：逐次得分、各维度原因、预期 vs 实际话术、运行日志与运行配置。</Line>
        <Line>人工判定独立于自动结果；运行级标记：候选 / 待定。</Line>
        <Line>整评测集运行成功后设为基线；趋势页按时间查看通过率与质量分变化。</Line>
      </FlowNode>
    </div>
  );
}

interface WeightRow {
  key: string;
  dimension: string;
  metric: string;
  /** 内置默认权重；当前生效值可在「配置管理 → 权重配置」覆盖 */
  weight: number;
  rule: string;
}

const WEIGHT_ROWS: WeightRow[] = [
  {
    key: 'tool',
    dimension: '工具调用',
    metric: 'tool',
    weight: 5,
    rule: '调用了预期工具且参数一致；未配置预期工具则不计入',
  },
  {
    key: 'facts',
    dimension: '关键事实',
    metric: 'facts',
    weight: 25,
    rule: '每组事实命中任一表述即可；未配置不计入',
  },
  {
    key: 'boundary',
    dimension: '边界',
    metric: 'boundary',
    weight: 10,
    rule: '禁用词、必须包含、拒答 / 澄清口径、非空回答',
  },
  {
    key: 'reference',
    dimension: '参考话术',
    metric: 'reference',
    weight: 25,
    rule: 'LLM judge 按开场白 / 核心施压点 / 还款引导 / 异议应对四维打分取平均（0–100）',
  },
];

export default function DocsPage() {
  return (
    <div style={{ maxWidth: 920, margin: '0 auto' }}>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        产品说明
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
        对话式 Agent 评测：从配置、执行到打分落库的一条链路。
      </Typography.Paragraph>

      <Card size="small" title="评测流程" style={{ marginTop: 16 }}>
        <FlowChart />
      </Card>

      <Card size="small" title="输出结果打分" style={{ marginTop: 16 }}>
        <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
          <li>通过率 = 通过次数 / 总次数；质量分 = 已产生分数用例的均值。</li>
          <li>未配置的维度按剩余权重归一化，不按 0 分拉低质量分。</li>
          <li>运行摘要另含 P95 延迟、token 消耗与失败原因；人工通过率单独统计。</li>
          <li>
            下表为内置默认权重，可在「配置管理 →
            权重配置」覆盖；保存后只影响新运行，运行完成时会快照当时的权重，历史运行详情不随配置变化。
          </li>
        </ul>
        <Table<WeightRow>
          style={{ marginTop: 12 }}
          size="small"
          rowKey="key"
          pagination={false}
          dataSource={WEIGHT_ROWS}
          columns={[
            { title: '维度', dataIndex: 'dimension', width: 110 },
            {
              title: '标识',
              dataIndex: 'metric',
              width: 110,
              render: (value: string) => <Text code>{value}</Text>,
            },
            {
              title: '权重',
              dataIndex: 'weight',
              width: 80,
              render: (value: number) => <Tag color="blue">{value}</Tag>,
            },
            { title: '判定方式', dataIndex: 'rule' },
          ]}
        />
      </Card>
    </div>
  );
}
