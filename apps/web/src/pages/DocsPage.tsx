/**
 * 产品说明（对话式评测）。
 *
 * 静态说明页：只讲对话 Agent（kind=chat → Promptfoo）的配置、调用、评测依据与打分口径。
 * 内容与后端实现保持一致，涉及以下位置，行为变化时同步本页：
 * - Agent 配置字段：apps/web/src/components/AgentConfigPanel.tsx
 * - 用例字段与断言：apps/server/src/modules/runs/config.ts
 * - 质量分权重：apps/server/src/modules/runs/analysis.ts（QUALITY_WEIGHTS）
 * 页面不请求接口，纯展示，因此不走 TanStack Query。
 */
import { ArrowDownOutlined, ArrowRightOutlined } from '@ant-design/icons';
import { Card, Col, Row, Table, Tag, Typography } from 'antd';
import { Fragment, type ReactNode } from 'react';

interface FlowStep {
  no: string;
  title: string;
  desc: string;
}

/** 三行流程：配置 → 执行 → 评价；每行三步，行间用向下箭头衔接 */
const FLOW_ROWS: FlowStep[][] = [
  [
    { no: '1', title: '配置 Agent', desc: '对话 API · 鉴权 · 响应格式' },
    { no: '2', title: '配置评测集', desc: '对话式评测集 + 用例' },
    { no: '3', title: '创建运行', desc: '选评测集 / Agent / 重复次数' },
  ],
  [
    { no: '4', title: '队列执行', desc: '后台执行用例' },
    { no: '5', title: '调用对话接口', desc: 'SSE / JSON / AG-UI' },
    { no: '6', title: '提取话术正文', desc: '无标记时回退全文' },
  ],
  [
    { no: '7', title: '评测依据', desc: '断言 + LLM judge' },
    { no: '8', title: '结果落库', desc: '通过率 · 质量分 · 日志' },
    { no: '9', title: '查看与对比', desc: '详情 · 基线 · 趋势' },
  ],
];

interface WeightRow {
  key: string;
  dimension: string;
  metric: string;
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
    rule: 'LLM judge 与预期话术的一致性，0–100 分',
  },
];

function FlowBox({ step }: { step: FlowStep }) {
  return (
    <div
      style={{
        flex: '1 1 0',
        minWidth: 0,
        padding: '10px 12px',
        border: '1px solid #f0f0f0',
        borderRadius: 8,
        background: '#fafafa',
      }}
    >
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {step.no}
      </Typography.Text>
      <div style={{ fontWeight: 600, marginTop: 2 }}>{step.title}</div>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {step.desc}
      </Typography.Text>
    </div>
  );
}

function FlowChart() {
  return (
    <div style={{ marginTop: 16 }}>
      {FLOW_ROWS.map((row, rowIndex) => (
        <div key={rowIndex}>
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 8 }}>
            {row.map((step, index) => (
              <Fragment key={step.no}>
                {index > 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', color: '#bfbfbf' }}>
                    <ArrowRightOutlined />
                  </div>
                ) : null}
                <FlowBox step={step} />
              </Fragment>
            ))}
          </div>
          {rowIndex < FLOW_ROWS.length - 1 ? (
            <div style={{ textAlign: 'center', color: '#bfbfbf', padding: '6px 0' }}>
              <ArrowDownOutlined />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** 简洁列表：说明文字用 secondary，字段名用 code 强调 */
function BulletList({ items }: { items: ReactNode[] }) {
  return (
    <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

export default function DocsPage() {
  return (
    <>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        产品说明
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
        对话式 Agent 评测：如何配置、如何调用、评测依据与结果打分口径。
      </Typography.Paragraph>

      <Card size="small" title="评测流程" style={{ marginTop: 16 }}>
        <FlowChart />
      </Card>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} lg={12}>
          <Card size="small" title="① 配置 Agent" style={{ height: '100%' }}>
            <BulletList
              items={[
                <>
                  入口：<Typography.Text code>配置管理 → Agent 配置 → 新建 Agent</Typography.Text>
                  ，类型选「对话 API」。
                </>,
                <>
                  <Typography.Text code>Base URL</Typography.Text> 必填；对话路径默认{' '}
                  <Typography.Text code>/api/chat/stream</Typography.Text>，按被测服务调整。
                </>,
                <>
                  鉴权三选一：无鉴权 / 固定 Token / 账号登录。登录方式自动换取并缓存 token，401
                  时重登一次；密码与 Token 保存后不回显。
                </>,
                <>
                  响应格式：<Tag>SSE</Tag> 按事件流拼接回答；<Tag>JSON</Tag> 读取{' '}
                  <Typography.Text code>answer</Typography.Text> 字段；
                  <Tag>AG-UI</Tag> 支持工具调用与工具结果回传，工具断言依赖该格式。
                </>,
                <>
                  <Typography.Text code>mode</Typography.Text> 留空则不发送；可开启「每次请求生成
                  conversationId」避免用例间共享会话上下文。
                </>,
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="② 配置评测集与用例" style={{ height: '100%' }}>
            <BulletList
              items={[
                <>评测集页 →「新建评测集」，类型选「对话式」；评测集是用例与运行的归属。</>,
                <>
                  新建用例后填写：输入 <Typography.Text code>query</Typography.Text>
                  （必填）、标题、标签、级别 P0–P3、重复次数 1–5。
                </>,
                <>
                  评测字段：预期工具及参数、关键事实（每组任一表述命中即可）、话术必须包含、禁止出现、
                  预期行为（正常回答 / 拒答 / 澄清）、预期生成话术（LLM judge 参考）。
                </>,
                <>
                  全局话术词库在 <Typography.Text code>配置管理 → 话术配置</Typography.Text>{' '}
                  维护，用例编辑时可一键引用。
                </>,
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="③ 创建运行与调用方式" style={{ height: '100%' }}>
            <BulletList
              items={[
                <>
                  执行记录 →「发起评测」：选评测类型（评测集）、被测 Agent、重复次数（1–5）、备注；
                  默认执行评测集下全部用例，也可在评测集页对单条用例直接运行。
                </>,
                <>
                  创建后立即返回，后台队列执行；单运行内用例默认串行（
                  <Typography.Text code>EVAL_CASES_CONCURRENCY</Typography.Text>
                  ），多运行并发由 <Typography.Text code>RUNNER_CONCURRENCY</Typography.Text> 控制。
                </>,
                <>
                  Provider 向 <Typography.Text code>Base URL + 对话路径</Typography.Text> 发
                  POST，请求体带用例输入与可选 mode / conversationId；单次请求默认 180 秒超时（
                  <Typography.Text code>AGENT_RESPONSE_TIMEOUT_MS</Typography.Text> 可覆盖）。
                </>,
                <>
                  评测对象是回答里的{' '}
                  <Typography.Text code>【话术正文】…【话术正文结束】</Typography.Text>
                  ，无标记时用全文；断言与 judge 只看这段，完整原文另存备查。
                </>,
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="④ 评测依据" style={{ height: '100%' }}>
            <BulletList
              items={[
                <>
                  <Typography.Text code>tool</Typography.Text>{' '}
                  工具调用：填了预期工具时，检查是否调用 该工具、参数是否一致。
                </>,
                <>
                  <Typography.Text code>facts</Typography.Text>{' '}
                  关键事实：每组事实命中任一表述即算命中； 数字忽略空格与千分位逗号。
                </>,
                <>
                  <Typography.Text code>boundary</Typography.Text> 边界：出现禁用词、缺少必须包含、
                  拒答 / 澄清口径不符、空回答，均判不通过。
                </>,
                <>
                  <Typography.Text code>reference</Typography.Text> 参考话术：填了预期话术时由 LLM
                  judge 输出 0–100 分与理由（≥60 视为合格）；judge 失败时该维度跳过，不按 0
                  分计。提示词可在 <Typography.Text code>配置管理 → 提示词配置</Typography.Text>{' '}
                  修改。
                </>,
              ]}
            />
          </Card>
        </Col>
      </Row>

      <Card size="small" title="⑤ 输出结果打分" style={{ marginTop: 16 }}>
        <BulletList
          items={[
            '单次判定：所有确定性断言（tool / facts / boundary）通过才算通过；reference 只参与打分，不影响是否通过。',
            '质量分：各维度得分按权重加权平均后 ×100；用例未配置的维度按剩余权重归一化，不按 0 分拉低。',
            '运行汇总：通过率 = 通过次数 / 总次数；质量分 = 已产生分数用例的均值；另含 P95 延迟、token 与失败原因。',
            '重复次数 > 1：全部轮次通过记 passK，部分通过记 flaky；人工判定独立于自动结果。',
          ]}
        />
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
              render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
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

      <Card size="small" title="⑥ 结果去哪看" style={{ marginTop: 16 }}>
        <BulletList
          items={[
            '执行记录：查看逐次得分、各维度原因、预期 vs 实际话术、运行日志与运行配置。',
            '人工判定：在运行详情逐条判「通过 / 不通过」；未判定不计入人工通过率。',
            '基线 / 趋势：整评测集运行成功后设为该类型基线；趋势页按时间查看通过率与质量分变化。',
          ]}
        />
      </Card>
    </>
  );
}
