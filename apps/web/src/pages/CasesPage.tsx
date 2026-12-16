import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntdApp,
  Button,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  type TableProps,
} from 'antd';
import { useNavigate } from 'react-router-dom';
import type { CaseItem, CaseSet, CaseSetKind, RunTypeInfo } from '@testagent/shared';
import { extractP8Params } from '@testagent/shared';
import { api } from '../api';
import ExpandableTextArea from '../components/ExpandableTextArea';
import ModalFooter from '../components/ModalFooter';

const PAGE_SIZE = 20;

const SEVERITY_OPTIONS = ['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }));

/** 预期工具下拉候选；也支持在 Select 中直接输入其他工具名 */
const TOOL_OPTIONS = [
  { value: 'recommend_collection_script', label: 'recommend_collection_script' },
];

const BEHAVIOR_OPTIONS = [
  { value: 'answer', label: '正常回答' },
  { value: 'abstain', label: '数据不足时明确说明（拒答）' },
  { value: 'clarify', label: '追问澄清' },
];

/** 结构化表单覆盖的字段；其余字段通过「高级 JSON」原样保留 */
const STRUCTURED_KEYS = new Set([
  'id',
  'suite',
  'query',
  'title',
  'coveragePoint',
  'severity',
  'repeat',
  'tags',
  'forbidden',
  'expected_tools',
  // 旧字段：单工具配置已下线，编辑保存时丢弃
  'expected_tool',
  'expected_tool_args',
  // 旧字段：策略维度已下线，编辑保存时丢弃
  'expected_strategy_code',
  'expected_facts',
  'expected_facts_remarks',
  'expected_script',
  'expected_behavior',
  'expected_script_contains',
  // 旧字段：编辑时合并进「禁止出现」，保存后删除
  'expected_script_not_contains',
  'abstain_patterns',
  'source',
]);

interface RunFormValues {
  agentId: string;
  repeat: number;
  note?: string;
}

interface CaseSetFormValues {
  name: string;
  kind: CaseSetKind;
  description?: string;
}

/** 对话用例与 P8 用例共用一张表单；按评测集 kind 只渲染对应字段 */
interface CaseFormValues {
  suite: string;
  id: string;
  severity: string;
  repeat: number;
  tags?: string[];

  // 对话用例（Promptfoo）
  query?: string;
  title?: string;
  forbidden?: string[];
  /** 预期工具：一行一个工具，全部调用才通过；参数与备注仅保存 */
  expectedTools?: Array<{ tool?: string[]; args?: string; remark?: string }>;
  /** 预期事实：一行一组，组内多个候选写法任一命中即可；备注仅展示 */
  expectedFacts?: Array<{ items?: string; remark?: string }>;
  expected_script?: string;
  expected_behavior?: string;
  expected_script_contains?: string[];
  abstain_patterns?: string[];
  source?: string;
  advanced?: string;

  // P8 用例
  custId?: string;
  name?: string;
  coveragePoint?: string;
  /** 测试数据：一行一个参数，运行期代入全局交易配置 */
  testData?: Array<{ key?: string; value?: string; remark?: string }>;
  /** P8 期望话术；与对话用例的 expected_script 分开存，避免两套字段互相覆盖 */
  expectedScript?: string;
}

function splitList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value ?? '')
    .split(/[\n,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function jsonText(value: unknown): string {
  return value === undefined ? '' : JSON.stringify(value, null, 2);
}

function parseJson(raw: string | undefined, label: string): unknown {
  const text = (raw ?? '').trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 组内候选写法：顿号 / 竖线 / 逗号分隔。
 * 金额千分位（数字之间的逗号）不拆，保证「12,800.00」仍是单个写法；
 * 多个金额写法可用竖线分隔（12,800.00|12800.00）。
 */
function splitFactAlternatives(text: string): string[] {
  return String(text ?? '')
    .split(/[、|｜]|(?<!\d)[,，]|[,，](?!\d)/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 存储结构 → 表单行：expected_facts 每组一行，备注按索引对齐 */
function expectedFactsToRows(
  record: Record<string, unknown>,
): Array<{ items: string; remark: string }> {
  const facts = Array.isArray(record.expected_facts) ? record.expected_facts : [];
  const remarks = Array.isArray(record.expected_facts_remarks) ? record.expected_facts_remarks : [];
  return facts.map((fact, index) => ({
    // 用竖线回显：逗号回显会与金额千分位 / 纯数字写法混淆，保存时被合并成一个
    items: Array.isArray(fact) ? fact.map((item) => String(item)).join('|') : String(fact ?? ''),
    remark: remarks[index] === undefined ? '' : String(remarks[index]),
  }));
}

/** 表单行 → 存储结构；整行留空跳过，只有一种写法时存字符串而非数组 */
function expectedFactsFromRows(
  rows: Array<{ items?: string; remark?: string }> | undefined,
): { facts: Array<string | string[]>; remarks: string[] } | undefined {
  const facts: Array<string | string[]> = [];
  const remarks: string[] = [];
  let hasRemark = false;
  for (const row of rows ?? []) {
    const items = splitFactAlternatives(row?.items ?? '');
    const remark = (row?.remark ?? '').trim();
    // 与测试数据配置一致：整行留空视为未填写，允许保留空行
    if (!items.length && !remark) continue;
    if (!items.length) throw new Error('预期事实存在未填内容的行');
    facts.push(items.length === 1 ? items[0]! : items);
    remarks.push(remark);
    if (remark) hasRemark = true;
  }
  if (!facts.length) return undefined;
  // 没有备注时不落库，保持历史 record 形状
  return { facts, remarks: hasRemark ? remarks : [] };
}

/** 工具名选择器用 tags 模式自由输入，表单值为单元素数组 */
function expectedToolName(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? '').trim();
  return String(value ?? '').trim();
}

/** 存储结构 → 表单行：expected_tools 每行一个工具 */
function expectedToolsToRows(
  record: Record<string, unknown>,
): Array<{ tool: string[]; args: string; remark: string }> {
  const rows = Array.isArray(record.expected_tools) ? record.expected_tools : [];
  return rows.map((item) => {
    const data = (item ?? {}) as Record<string, unknown>;
    return {
      tool: data.tool ? [String(data.tool)] : [],
      args: data.args === undefined ? '' : jsonText(data.args),
      remark: data.remark === undefined ? '' : String(data.remark),
    };
  });
}

/** 表单行 → 存储结构；整行留空跳过，参数空串不落库，备注为空不落库 */
function expectedToolsFromRows(
  rows: Array<{ tool?: string[]; args?: string; remark?: string }> | undefined,
): Array<{ tool: string; args?: Record<string, unknown>; remark?: string }> | undefined {
  const result: Array<{ tool: string; args?: Record<string, unknown>; remark?: string }> = [];
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    const tool = expectedToolName(row?.tool);
    const remark = (row?.remark ?? '').trim();
    const rawArgs = (row?.args ?? '').trim();
    // 与测试数据配置一致：整行留空视为未填写，允许保留空行
    if (!tool && !remark && !rawArgs) continue;
    if (!tool) throw new Error('预期工具存在未填工具名的行');
    if (tool.length > 200) throw new Error(`工具名 ${tool} 不能超过 200 个字符`);
    if (remark.length > 200) throw new Error(`工具 ${tool} 的备注不能超过 200 个字符`);
    if (seen.has(tool)) throw new Error(`预期工具重复：${tool}`);
    seen.add(tool);
    const entry: { tool: string; args?: Record<string, unknown>; remark?: string } = { tool };
    const args = parseJson(rawArgs, `工具 ${tool} 的参数`);
    if (args !== undefined) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error(`工具 ${tool} 的参数必须是 JSON 对象`);
      }
      entry.args = args as Record<string, unknown>;
    }
    if (remark) entry.remark = remark;
    result.push(entry);
  }
  return result.length ? result : undefined;
}

/** 预期工具栏编辑器：对话用例与 P8 用例共用；行结构与预期事实一致 */
function ExpectedToolsField({ hint }: { hint?: string }) {
  return (
    <Form.Item
      label={
        <span>
          预期工具
          <Typography.Text type="secondary" className="form-label-extra">
            一行一个工具，多个工具需全部调用；参数与备注仅保存，暂不参与判定。
            {hint ?? ''}
          </Typography.Text>
        </span>
      }
    >
      <Form.List name="expectedTools">
        {(fields, { add, remove }) => (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {fields.map((field) => (
              <Row key={field.key} gutter={8} align="middle">
                <Col span={8}>
                  <Form.Item name={[field.name, 'tool']} style={{ marginBottom: 0 }}>
                    <Select
                      mode="tags"
                      maxCount={1}
                      options={TOOL_OPTIONS}
                      placeholder="选择或输入工具名"
                    />
                  </Form.Item>
                </Col>
                <Col span={7}>
                  <Form.Item name={[field.name, 'args']} style={{ marginBottom: 0 }}>
                    <Input placeholder='参数 JSON（可选），如 {"customer_id":"C1020"}' />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item name={[field.name, 'remark']} style={{ marginBottom: 0 }}>
                    <Input placeholder="备注（可选）" />
                  </Form.Item>
                </Col>
                <Col span={3}>
                  <Button type="link" danger onClick={() => remove(field.name)}>
                    删除
                  </Button>
                </Col>
              </Row>
            ))}
            <Button
              type="primary"
              size="small"
              onClick={() => add({ tool: [], args: '', remark: '' })}
            >
              新增工具
            </Button>
          </Space>
        )}
      </Form.List>
    </Form.Item>
  );
}

/** 预期事实行编辑器：对话用例与 P8 用例共用 */
function ExpectedFactsField() {
  return (
    <Form.Item
      label={
        <span>
          预期事实
          <Typography.Text type="secondary" className="form-label-extra">
            一行一组，组内多个写法用逗号、顿号或竖线分隔，任一命中即可；备注仅用于说明，不参与判定。
          </Typography.Text>
        </span>
      }
    >
      <Form.List name="expectedFacts">
        {(fields, { add, remove }) => (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {fields.map((field) => (
              <Row key={field.key} gutter={8} align="middle">
                <Col span={16}>
                  <Form.Item name={[field.name, 'items']} style={{ marginBottom: 0 }}>
                    <Input placeholder="一行一组，如 逾期 27 天,逾期27天" />
                  </Form.Item>
                </Col>
                <Col span={5}>
                  <Form.Item name={[field.name, 'remark']} style={{ marginBottom: 0 }}>
                    <Input placeholder="备注（可选）" />
                  </Form.Item>
                </Col>
                <Col span={3}>
                  <Button type="link" danger onClick={() => remove(field.name)}>
                    删除
                  </Button>
                </Col>
              </Row>
            ))}
            <Button type="primary" size="small" onClick={() => add({ items: '', remark: '' })}>
              新增事实
            </Button>
          </Space>
        )}
      </Form.List>
    </Form.Item>
  );
}

/** 话术词库字段：全局词作为下拉可选项，并支持一键合并进当前用例 */
function ScriptTermsField({
  name,
  label,
  terms,
}: {
  name: 'expected_script_contains' | 'forbidden';
  label: string;
  terms: string[];
}) {
  const { message } = AntdApp.useApp();
  const form = Form.useFormInstance();

  const reference = () => {
    if (!terms.length) {
      message.info('全局词库为空，请先在「配置管理 → 话术配置」中维护');
      return;
    }
    const current = (form.getFieldValue(name) as string[] | undefined) ?? [];
    const merged = Array.from(
      new Set([...current.map((item) => item.trim()).filter(Boolean), ...terms]),
    );
    form.setFieldValue(name, merged);
    message.success(`已引用 ${terms.length} 个全局词`);
  };

  return (
    <Form.Item
      name={name}
      label={
        <Space size={8}>
          <span>{label}</span>
          <Button type="link" size="small" style={{ padding: 0 }} onClick={reference}>
            引用全局配置
          </Button>
        </Space>
      }
    >
      <Select
        mode="tags"
        tokenSeparators={[',', '，']}
        options={terms.map((term) => ({ value: term, label: term }))}
        placeholder="回车或逗号分隔"
      />
    </Form.Item>
  );
}

function pickAdvanced(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !STRUCTURED_KEYS.has(key)));
}

function recordToForm(row: CaseItem): CaseFormValues {
  const record = row.record;
  const advanced = pickAdvanced(record);
  return {
    suite: row.suite,
    id: row.id,
    query: String(record.query ?? ''),
    title: record.title === undefined ? '' : String(record.title),
    severity: String(record.severity ?? 'P2').toUpperCase(),
    repeat: Number(record.repeat ?? 1) || 1,
    tags: splitList(record.tags),
    // 「话术禁止包含」已并入「禁止出现」；旧数据编辑时合并展示，保存后只写 forbidden
    forbidden: Array.from(
      new Set([...splitList(record.forbidden), ...splitList(record.expected_script_not_contains)]),
    ),
    expectedTools: expectedToolsToRows(record),
    expectedFacts: expectedFactsToRows(record),
    expected_script: record.expected_script === undefined ? '' : String(record.expected_script),
    expected_behavior:
      record.expected_behavior === undefined ? '' : String(record.expected_behavior),
    expected_script_contains: splitList(record.expected_script_contains),
    abstain_patterns: splitList(record.abstain_patterns),
    source: record.source === undefined ? '' : String(record.source),
    coveragePoint: record.coveragePoint === undefined ? '' : String(record.coveragePoint),
    advanced: Object.keys(advanced).length ? JSON.stringify(advanced, null, 2) : '',
  };
}

function formToRecord(values: CaseFormValues): Record<string, unknown> {
  const advanced = parseJson(values.advanced, '高级字段');
  if (
    advanced !== undefined &&
    (!advanced || typeof advanced !== 'object' || Array.isArray(advanced))
  ) {
    throw new Error('高级字段必须是 JSON 对象');
  }

  const record: Record<string, unknown> = { ...(advanced as Record<string, unknown> | undefined) };
  record.suite = values.suite;
  record.query = (values.query ?? '').trim();
  record.severity = values.severity;
  record.repeat = values.repeat;

  const title = values.title?.trim();
  if (title) record.title = title;
  else delete record.title;

  const tags = (values.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
  if (tags.length) record.tags = tags;
  else delete record.tags;

  const forbidden = (values.forbidden ?? []).map((item) => item.trim()).filter(Boolean);
  if (forbidden.length) record.forbidden = forbidden;
  else delete record.forbidden;
  // 表单已并入「禁止出现」，保存后不再保留旧字段
  delete record.expected_script_not_contains;

  const source = values.source?.trim();
  if (source) record.source = source;
  else delete record.source;

  const coveragePoint = values.coveragePoint?.trim();
  if (coveragePoint) record.coveragePoint = coveragePoint;
  else delete record.coveragePoint;

  delete record.expected_tool;
  delete record.expected_tool_args;
  const tools = expectedToolsFromRows(values.expectedTools);
  if (tools) record.expected_tools = tools;
  else delete record.expected_tools;

  const script = values.expected_script?.trim();
  if (script) record.expected_script = script;
  else delete record.expected_script;

  const facts = expectedFactsFromRows(values.expectedFacts);
  if (facts) {
    record.expected_facts = facts.facts;
    if (facts.remarks.length) record.expected_facts_remarks = facts.remarks;
    else delete record.expected_facts_remarks;
  } else {
    delete record.expected_facts;
    delete record.expected_facts_remarks;
  }

  const behavior = values.expected_behavior?.trim();
  if (behavior) record.expected_behavior = behavior;
  else delete record.expected_behavior;

  for (const [key, list] of [
    ['expected_script_contains', values.expected_script_contains],
    ['abstain_patterns', values.abstain_patterns],
  ] as const) {
    const items = (list ?? []).map((item) => item.trim()).filter(Boolean);
    if (items.length) record[key] = items;
    else delete record[key];
  }

  return record;
}

function p8RecordToForm(row: CaseItem): CaseFormValues {
  const record = row.record;
  const rawTestData = Array.isArray(record.testData) ? record.testData : [];

  return {
    suite: row.suite,
    id: row.id,
    custId: String(record.custId ?? ''),
    name: record.name === undefined ? '' : String(record.name),
    coveragePoint: record.coveragePoint === undefined ? '' : String(record.coveragePoint),
    severity: String(record.severity ?? 'P2').toUpperCase(),
    repeat: 1,
    // 旧版本把评测集 id 默认写进了标签，编辑时丢弃，保存后即清理
    tags: splitList(record.tags).filter((tag) => tag !== row.suite),
    testData: rawTestData.map((item) => {
      const data = (item ?? {}) as Record<string, unknown>;
      return {
        key: String(data.key ?? ''),
        value: data.value === undefined ? '' : String(data.value),
        remark: data.remark === undefined ? '' : String(data.remark),
      };
    }),
    expectedScript: record.expectedScript === undefined ? '' : String(record.expectedScript),
    expectedTools: expectedToolsToRows(record),
    expected_script_contains: splitList(record.expected_script_contains),
    forbidden: splitList(record.forbidden),
    expectedFacts: expectedFactsToRows(record),
  };
}

function p8FormToRecord(values: CaseFormValues): Record<string, unknown> {
  const custId = (values.custId ?? '').trim();
  if (!custId) throw new Error('客户编号不能为空');

  const testData: Array<{ key: string; value: string; remark?: string }> = [];
  const seen = new Set<string>();
  for (const row of values.testData ?? []) {
    const key = (row?.key ?? '').trim();
    const value = row?.value ?? '';
    const remark = (row?.remark ?? '').trim();
    // 整行留空视为未填写，允许用户保留空行
    if (!key && !value && !remark) continue;
    if (!key) throw new Error('测试数据存在未填参数字段的行');
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
      throw new Error(`参数字段 ${key} 只能包含字母、数字、点、下划线和短横线`);
    }
    if (key === 'custId') {
      throw new Error('测试数据不要使用 custId，客户编号由上方字段提供');
    }
    if (seen.has(key)) throw new Error(`测试数据参数重复：${key}`);
    seen.add(key);
    testData.push({ key, value, ...(remark ? { remark } : {}) });
  }

  const record: Record<string, unknown> = {
    custId,
    testData,
    severity: values.severity,
  };

  // 评测标准与对话用例共用字段；工具调用在 P8 链路没有元数据，仅保存配置、执行时不判定
  const tools = expectedToolsFromRows(values.expectedTools);
  if (tools) record.expected_tools = tools;

  const contains = (values.expected_script_contains ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  if (contains.length) record.expected_script_contains = contains;

  const forbiddenList = (values.forbidden ?? []).map((item) => item.trim()).filter(Boolean);
  if (forbiddenList.length) record.forbidden = forbiddenList;

  const facts = expectedFactsFromRows(values.expectedFacts);
  if (facts) {
    record.expected_facts = facts.facts;
    if (facts.remarks.length) record.expected_facts_remarks = facts.remarks;
  }

  const name = values.name?.trim();
  if (name) record.name = name;
  const coveragePoint = values.coveragePoint?.trim();
  if (coveragePoint) record.coveragePoint = coveragePoint;
  const expectedScript = values.expectedScript?.trim();
  if (expectedScript) record.expectedScript = expectedScript;
  const tags = (values.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
  if (tags.length) record.tags = tags;

  return record;
}

export default function CasesPage() {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [suiteFilter, setSuiteFilter] = useState<string | undefined>();
  // 文本条件区分输入中与已生效：只有回车/点搜索才请求
  const [nameInput, setNameInput] = useState('');
  const [nameFilter, setNameFilter] = useState('');
  // 用例编号精确查询：同样只在回车/点搜索时生效
  const [caseIdInput, setCaseIdInput] = useState('');
  const [caseIdFilter, setCaseIdFilter] = useState('');
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [runCase, setRunCase] = useState<CaseItem | null>(null);
  const [editor, setEditor] = useState<{ mode: 'create' | 'edit'; row?: CaseItem } | null>(null);
  const [runForm] = Form.useForm<RunFormValues>();
  const [caseForm] = Form.useForm<CaseFormValues>();
  const [caseSetForm] = Form.useForm<CaseSetFormValues>();
  const [setEditorOpen, setSetEditorOpen] = useState(false);

  const cases = useQuery({
    queryKey: ['cases', page, suiteFilter, nameFilter, caseIdFilter, tagFilter],
    queryFn: () =>
      api.cases({
        page,
        pageSize: PAGE_SIZE,
        suite: suiteFilter,
        caseId: caseIdFilter || undefined,
        q: nameFilter || undefined,
        tags: tagFilter.length ? tagFilter.join(',') : undefined,
      }),
  });
  const tagOptions = useQuery({
    queryKey: ['case-tags', suiteFilter],
    queryFn: () => api.caseTags({ suite: suiteFilter }),
    staleTime: 60_000,
  });
  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: 60_000 });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents, staleTime: 60_000 });
  const p8Deal = useQuery({
    queryKey: ['p8-deal-settings'],
    queryFn: api.p8DealSettings,
    staleTime: 60_000,
  });
  // 全局话术词库（配置管理 → 话术配置）：只作为编辑时的可选词，不自动参与运行判定
  const scriptRules = useQuery({
    queryKey: ['script-rules-settings'],
    queryFn: api.scriptRulesSettings,
    staleTime: 60_000,
  });
  const globalMustContain = scriptRules.data?.mustContain ?? [];
  const globalForbidden = scriptRules.data?.forbidden ?? [];

  const typeBySuite = useMemo(() => {
    const map = new Map<string, RunTypeInfo>();
    for (const type of meta.data?.types ?? []) {
      const id = type.suite ?? type.id;
      if (id) map.set(id, type);
    }
    return map;
  }, [meta.data]);

  // 表单里切换评测集即时切换编辑字段；P8 与对话用例的字段完全不同
  const watchedSuite = Form.useWatch('suite', caseForm);
  const editorKind = watchedSuite ? typeBySuite.get(watchedSuite)?.kind : undefined;

  const suiteOptions = useMemo(
    () =>
      (meta.data?.suites ?? []).map((suite) => {
        const type = typeBySuite.get(suite);
        const name = type?.label ?? suite;
        const kindLabel = type?.kind === 'p8' ? 'P8' : type?.kind === 'promptfoo' ? '对话式' : '';
        return { value: suite, label: kindLabel ? `${name}（${kindLabel}）` : name };
      }),
    [meta.data, typeBySuite],
  );

  // 交易配置是全局单条；用例只维护测试数据，缺参数时在表单里即时提示
  const p8DealConfig = p8Deal.data?.config ?? null;
  const watchedTestData = Form.useWatch<Array<{ key?: string; value?: string; remark?: string }>>(
    'testData',
    caseForm,
  );

  const p8MissingParams = useMemo(() => {
    if (!p8DealConfig) return [];
    const provided = new Set(
      (watchedTestData ?? []).map((row) => (row?.key ?? '').trim()).filter(Boolean),
    );
    provided.add('custId');
    const referenced = new Set<string>();
    for (const value of Object.values(p8DealConfig.vars)) {
      for (const name of extractP8Params(value, { braces: true })) referenced.add(name);
    }
    for (const sql of p8DealConfig.sqls) {
      for (const name of extractP8Params(sql, { braces: false })) referenced.add(name);
    }
    return [...referenced].filter((name) => !provided.has(name));
  }, [p8DealConfig, watchedTestData]);

  const fillTestDataFromDeal = (): void => {
    if (!p8DealConfig) {
      message.warning('请先在「配置管理 → 交易配置」中配置交易');
      return;
    }
    const current = (caseForm.getFieldValue('testData') ?? []) as Array<{
      key?: string;
      value?: string;
      remark?: string;
    }>;
    const existing = new Set(current.map((row) => (row?.key ?? '').trim()).filter(Boolean));
    const names = new Set<string>();
    for (const value of Object.values(p8DealConfig.vars)) {
      for (const name of extractP8Params(value, { braces: true })) names.add(name);
    }
    for (const sql of p8DealConfig.sqls) {
      for (const name of extractP8Params(sql, { braces: false })) names.add(name);
    }
    const additions = [...names]
      .filter((name) => name !== 'custId' && !existing.has(name))
      .map((key) => ({ key, value: '', remark: '' }));
    if (additions.length === 0) {
      message.info('没有需要补充的参数');
      return;
    }
    caseForm.setFieldValue('testData', [...current, ...additions]);
  };

  const selectedType = runCase ? typeBySuite.get(runCase.suite) : undefined;
  const runKind = selectedType?.kind;

  // P8 评测集只接受 P8 Agent；对话评测集接受 SSE / AG-UI 对话 Agent，
  // 只有内置 collection-agent 仍要求 AG-UI；单轮 LLM 暂不参与
  const runAguiOnly = selectedType?.id === 'collection-agent';
  const agentOptions = (agents.data ?? [])
    .filter((agent) => {
      const kind = agent.config.kind ?? 'chat';
      if (runKind === 'p8') return kind === 'p8';
      if (runKind === 'promptfoo') {
        return (
          kind !== 'llm' &&
          kind !== 'p8' &&
          (!runAguiOnly || agent.config.response.format === 'agui')
        );
      }
      return false;
    })
    .map((agent) => ({ value: agent.id, label: agent.name }));

  const createRun = useMutation({
    mutationFn: (values: RunFormValues) => {
      if (!runCase || !selectedType) throw new Error('该用例所属 Agent类型暂不支持运行');
      return api.createRun({
        type: selectedType.id,
        agentId: values.agentId,
        caseIds: [runCase.id],
        repeat: values.repeat,
        note: values.note ?? '',
      });
    },
    onSuccess: () => {
      message.success('已加入评测队列');
      setRunCase(null);
      runForm.resetFields();
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      navigate('/runs');
    },
    onError: (error: Error) => message.error('发起运行失败：' + error.message),
  });

  const saveCase = useMutation({
    mutationFn: (input: {
      mode: 'create' | 'edit';
      suite: string;
      id: string;
      record: Record<string, unknown>;
    }) => {
      if (input.mode === 'edit') {
        return api.updateCase(input.suite, input.id, { record: input.record });
      }
      return api.createCase({ suite: input.suite, record: input.record });
    },
    onSuccess: () => {
      message.success('已保存用例');
      setEditor(null);
      caseForm.resetFields();
      void queryClient.invalidateQueries({ queryKey: ['cases'] });
      void queryClient.invalidateQueries({ queryKey: ['case-tags'] });
    },
    onError: (error: Error) => message.error('保存用例失败：' + error.message),
  });

  const removeCase = useMutation({
    mutationFn: (row: CaseItem) => api.deleteCase(row.suite, row.id),
    onSuccess: () => {
      message.success('已删除用例');
      void queryClient.invalidateQueries({ queryKey: ['cases'] });
      void queryClient.invalidateQueries({ queryKey: ['case-tags'] });
    },
    onError: (error: Error) => message.error('删除用例失败：' + error.message),
  });

  const createCaseSet = useMutation({
    mutationFn: (values: CaseSetFormValues) =>
      api.createCaseSet({
        name: values.name,
        kind: values.kind,
        description: values.description ?? '',
      }),
    onSuccess: (set: CaseSet) => {
      message.success('已创建评测集');
      setSetEditorOpen(false);
      caseSetForm.resetFields();
      void queryClient.invalidateQueries({ queryKey: ['meta'] });
      setSuiteFilter(set.id);
      setTagFilter([]);
      setPage(1);
    },
    onError: (error: Error) => message.error('创建评测集失败：' + error.message),
  });

  const openRun = (row: CaseItem): void => {
    if (!typeBySuite.has(row.suite)) {
      message.error(`Agent类型 ${row.suite} 暂不支持运行`);
      return;
    }
    runForm.resetFields();
    setRunCase(row);
  };

  const openCreate = (): void => {
    const suite = suiteFilter ?? suiteOptions[0]?.value;
    if (!suite) {
      message.error('请先新建评测集');
      setSetEditorOpen(true);
      return;
    }
    caseForm.resetFields();
    caseForm.setFieldsValue({
      suite,
      id: '',
      severity: 'P2',
      repeat: 1,
      // 标签由用户按需填写；空标签由后端归一化为 untagged
      tags: [],
      // 对话用例默认值
      query: '',
      title: '',
      expectedTools: [],
      expectedFacts: [],
      expected_behavior: 'answer',
      expected_script_contains: [],
      abstain_patterns: [],
      advanced: '',
      // P8 用例默认值
      custId: '',
      name: '',
      coveragePoint: '',
      testData: [],
      expectedScript: '',
    });
    setEditor({ mode: 'create' });
  };

  const openEdit = (row: CaseItem): void => {
    caseForm.resetFields();
    const kind = typeBySuite.get(row.suite)?.kind;
    caseForm.setFieldsValue(kind === 'p8' ? p8RecordToForm(row) : recordToForm(row));
    setEditor({ mode: 'edit', row });
  };

  /** 复制用例：带入原行字段到新建弹窗，编号留空由后端生成 */
  const openCopy = (row: CaseItem): void => {
    const kind = typeBySuite.get(row.suite)?.kind;
    caseForm.resetFields();
    caseForm.setFieldsValue({
      ...(kind === 'p8' ? p8RecordToForm(row) : recordToForm(row)),
      suite: row.suite,
      id: '',
    });
    setEditor({ mode: 'create' });
  };

  const submitCase = (): void => {
    caseForm
      .validateFields()
      .then((values) => {
        try {
          const kind = typeBySuite.get(values.suite)?.kind;
          const record = kind === 'p8' ? p8FormToRecord(values) : formToRecord(values);
          const mode = editor?.mode ?? 'create';
          saveCase.mutate({
            mode,
            suite: values.suite,
            id: editor?.row?.id ?? String(record.id ?? ''),
            record,
          });
        } catch (error) {
          message.error(error instanceof Error ? error.message : String(error));
        }
      })
      .catch(() => {
        // 字段校验错误由表单自身展示
      });
  };

  const columns: TableProps<CaseItem>['columns'] = [
    {
      title: 'Agent类型',
      dataIndex: 'suite',
      width: 150,
      // 点击 Agent类型 直接打开编辑弹窗，与「编辑」操作等价
      render: (value: string, row) => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openEdit(row)}>
          {typeBySuite.get(value)?.label ?? value}
        </Button>
      ),
    },
    {
      title: '用例编号',
      dataIndex: 'id',
      width: 120,
      ellipsis: true,
      // 点击用例编号直接打开编辑弹窗，与「编辑」操作等价
      render: (value: string, row) => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openEdit(row)}>
          {value}
        </Button>
      ),
    },
    {
      title: '用例名称',
      ellipsis: true,
      render: (_, row) => {
        // 对话用例名称存 title，P8 用例存 name
        const name = typeBySuite.get(row.suite)?.kind === 'p8' ? row.record.name : row.record.title;
        return name ? String(name) : '-';
      },
    },
    {
      title: '输入',
      ellipsis: true,
      render: (_, row) => {
        // 对话用例输入取模板 query；P8 没有 query，展示客户编号
        const input =
          typeBySuite.get(row.suite)?.kind === 'p8' ? row.record.custId : row.record.query;
        return input ? String(input) : '-';
      },
    },
    {
      title: '标签',
      width: 220,
      render: (_, row) => {
        // 旧版本把 P8 评测集 id 默认写成了标签，展示时隐藏，避免 UUID 裸露
        const isP8 = typeBySuite.get(row.suite)?.kind === 'p8';
        const tags = splitList(row.record.tags).filter((tag) => !(isP8 && tag === row.suite));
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
      title: '更新时间',
      dataIndex: 'updatedAt',
      width: 180,
      render: (value: string | null) => (value ? new Date(value).toLocaleString('zh-CN') : '-'),
    },
    {
      title: '操作',
      width: 300,
      render: (_, row) => {
        const trendType = typeBySuite.get(row.suite)?.id;
        return (
          <Space size={0}>
            <Button type="link" size="small" onClick={() => openRun(row)}>
              运行
            </Button>
            <Button
              type="link"
              size="small"
              disabled={!trendType}
              onClick={() =>
                navigate(
                  `/trends?type=${encodeURIComponent(trendType!)}&case=${encodeURIComponent(row.id)}`,
                )
              }
            >
              趋势
            </Button>
            <Button type="link" size="small" onClick={() => openEdit(row)}>
              编辑
            </Button>
            <Button type="link" size="small" onClick={() => openCopy(row)}>
              复制
            </Button>
            <Popconfirm
              title="删除该用例？"
              description="删除后下一轮评测不再包含它；旧基线对比会标记为缺失。"
              okText="删除"
              okButtonProps={{ danger: true }}
              onConfirm={() => removeCase.mutate(row)}
            >
              <Button type="link" size="small" danger>
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  const closeRunCase = () => {
    setRunCase(null);
    runForm.resetFields();
  };

  const closeSetEditor = () => {
    setSetEditorOpen(false);
    caseSetForm.resetFields();
  };

  const closeEditor = () => {
    setEditor(null);
    caseForm.resetFields();
  };

  return (
    <>
      <div className="page-head">
        <Typography.Title level={4} style={{ margin: 0 }}>
          评测集
        </Typography.Title>
        <Space wrap>
          <Select
            allowClear
            placeholder="全部 Agent类型"
            style={{ width: 240 }}
            value={suiteFilter}
            onChange={(value: string | undefined) => {
              setSuiteFilter(value);
              // 标签按评测集维护，切换 Agent类型 后旧的标签条件不再有意义
              setTagFilter([]);
              setPage(1);
            }}
            options={suiteOptions}
          />
          <Input.Search
            allowClear
            placeholder="用例名称 / 输入"
            style={{ width: 240 }}
            value={nameInput}
            onChange={(event) => {
              const value = event.target.value;
              setNameInput(value);
              // 清空输入立即撤销条件，不必再点搜索
              if (!value && nameFilter) {
                setNameFilter('');
                setPage(1);
              }
            }}
            onSearch={(value) => {
              setNameFilter(value.trim());
              setPage(1);
            }}
          />
          <Input.Search
            allowClear
            placeholder="用例编号，如 TC-000001"
            style={{ width: 200 }}
            value={caseIdInput}
            onChange={(event) => {
              const value = event.target.value;
              setCaseIdInput(value);
              // 清空输入立即撤销条件，不必再点搜索
              if (!value && caseIdFilter) {
                setCaseIdFilter('');
                setPage(1);
              }
            }}
            onSearch={(value) => {
              setCaseIdFilter(value.trim());
              setPage(1);
            }}
          />
          <Select
            mode="multiple"
            allowClear
            placeholder="全部标签"
            style={{ width: 240 }}
            value={tagFilter}
            onChange={(values: string[]) => {
              setTagFilter(values);
              setPage(1);
            }}
            options={(tagOptions.data ?? []).map((tag) => ({ value: tag, label: tag }))}
          />
          <Button onClick={() => setSetEditorOpen(true)}>新建评测集</Button>
          <Button type="primary" onClick={openCreate}>
            新建用例
          </Button>
        </Space>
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

      <Modal
        title={`运行用例 ${runCase?.id ?? ''}`}
        open={Boolean(runCase)}
        onCancel={closeRunCase}
        footer={
          <ModalFooter
            confirmText="开始运行"
            onCancel={closeRunCase}
            onConfirm={() => runForm.submit()}
            confirmLoading={createRun.isPending}
          />
        }
      >
        <Form
          form={runForm}
          layout="vertical"
          initialValues={{ repeat: 1 }}
          onFinish={(values) => createRun.mutate(values)}
        >
          <Form.Item
            name="agentId"
            label="被测 Agent"
            rules={[{ required: true, message: '请选择 Agent' }]}
          >
            <Select
              options={agentOptions}
              placeholder={runKind === 'p8' ? '选择 P8 Agent' : '选择 AG-UI 响应格式的 Agent'}
            />
          </Form.Item>
          <Form.Item name="repeat" label="重复次数" rules={[{ required: true }]}>
            <InputNumber min={1} max={5} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="备注">
            <Input placeholder="可选" />
          </Form.Item>
          <Typography.Text type="secondary">
            单用例运行不能设为基线；结果仍会写入趋势。
          </Typography.Text>
        </Form>
      </Modal>

      <Modal
        title={editor?.mode === 'edit' ? '编辑用例' : '新建用例'}
        open={Boolean(editor)}
        width={860}
        destroyOnHidden
        footer={
          <ModalFooter
            confirmText="保存"
            onCancel={closeEditor}
            onConfirm={submitCase}
            confirmLoading={saveCase.isPending}
          />
        }
        onCancel={closeEditor}
      >
        <Form form={caseForm} layout="vertical">
          <Row gutter={16}>
            <Col span={6}>
              <Form.Item name="suite" label="Agent类型" rules={[{ required: true }]}>
                <Select options={suiteOptions} disabled={editor?.mode === 'edit'} />
              </Form.Item>
            </Col>
            <Col span={8}>
              {editorKind === 'p8' ? (
                <Form.Item name="name" label="用例名称">
                  <Input placeholder="可选，进 PI 报告" />
                </Form.Item>
              ) : (
                <Form.Item name="title" label="用例名称">
                  <Input placeholder="可选" />
                </Form.Item>
              )}
            </Col>
            <Col span={6}>
              <Form.Item name="tags" label="标签">
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="severity" label="级别" rules={[{ required: true }]}>
                <Select options={SEVERITY_OPTIONS} />
              </Form.Item>
            </Col>
          </Row>
          {editorKind === 'p8' ? (
            <>
              <Form.Item name="coveragePoint" label="测试要点">
                <Input placeholder="可选，用 / 分层" />
              </Form.Item>
              <Form.Item
                name="custId"
                label="客户编号"
                rules={[{ required: true, message: '客户编号必填' }]}
              >
                <Input placeholder="用于话术轮询 SQL 的 custId" />
              </Form.Item>
              <Form.Item
                label={
                  <span>
                    测试数据配置
                    <Typography.Text type="secondary" className="form-label-extra">
                      {
                        '一行一个参数；交易配置变量值 / 埋数 SQL 里的 ${参数名} 会使用这里的值，客户编号自动作为 ${custId}。'
                      }
                    </Typography.Text>
                  </span>
                }
              >
                <Form.List name="testData">
                  {(fields, { add, remove }) => (
                    <Space direction="vertical" size={8} style={{ width: '100%' }}>
                      {fields.map((field) => (
                        <Row key={field.key} gutter={8} align="middle">
                          <Col span={7}>
                            <Form.Item name={[field.name, 'key']} style={{ marginBottom: 0 }}>
                              <Input placeholder="参数字段，如 parm_a" />
                            </Form.Item>
                          </Col>
                          <Col span={8}>
                            <Form.Item name={[field.name, 'value']} style={{ marginBottom: 0 }}>
                              <Input placeholder="值，如 123" />
                            </Form.Item>
                          </Col>
                          <Col span={6}>
                            <Form.Item name={[field.name, 'remark']} style={{ marginBottom: 0 }}>
                              <Input placeholder="备注（可选）" />
                            </Form.Item>
                          </Col>
                          <Col span={3}>
                            <Button type="link" danger onClick={() => remove(field.name)}>
                              删除
                            </Button>
                          </Col>
                        </Row>
                      ))}
                      <Space wrap>
                        <Button
                          type="primary"
                          size="small"
                          onClick={() => add({ key: '', value: '', remark: '' })}
                        >
                          新增参数
                        </Button>
                        <Button type="primary" size="small" onClick={fillTestDataFromDeal}>
                          从交易配置提取参数
                        </Button>
                      </Space>
                      {p8MissingParams.length ? (
                        <Typography.Text type="warning">
                          {`交易配置还引用了未填写的参数：${p8MissingParams.join('、')}`}
                        </Typography.Text>
                      ) : null}
                    </Space>
                  )}
                </Form.List>
              </Form.Item>
              <ExpectedToolsField hint="P8 链路拿不到工具调用元数据，仅保存配置。" />
              <ExpectedFactsField />
              <Form.Item name="expectedScript" label="预期生成话术（可选，用于对比 / 人工判定）">
                <ExpandableTextArea rows={4} title="编辑预期生成话术" />
              </Form.Item>
              <ScriptTermsField
                name="expected_script_contains"
                label="话术必须包含（全部命中）"
                terms={globalMustContain}
              />
              <ScriptTermsField name="forbidden" label="禁止出现" terms={globalForbidden} />
              <Typography.Text type="secondary">
                P8 用例保存后，运行时会调用 PI 发起交易，并按「配置 → 话术配置 → 话术查询SQL」 里的
                SQL 轮询被测库获取实际话术。
              </Typography.Text>
            </>
          ) : (
            <>
              <Row gutter={16}>
                <Col span={18}>
                  <Form.Item name="coveragePoint" label="测试要点">
                    <Input placeholder="可选，用 / 分层" />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item name="repeat" label="重复次数" rules={[{ required: true }]}>
                    <InputNumber min={1} max={5} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
              </Row>
              <Form.Item
                name="query"
                label="输入（query）"
                rules={[{ required: true, message: '输入不能为空' }]}
              >
                <Input.TextArea rows={3} />
              </Form.Item>

              <ExpectedToolsField />
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item
                    name="expected_behavior"
                    label="预期行为"
                    tooltip="「拒答」检查话术是否包含拒答关键词；「追问澄清」检查话术里是否有追问"
                  >
                    <Select options={BEHAVIOR_OPTIONS} placeholder="默认正常回答" />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="abstain_patterns"
                    label="数据不足时的表述（拒答关键词）"
                    tooltip="预期行为选「拒答」时，话术至少包含其中一个；不填则用默认拒答词"
                  >
                    <Select
                      mode="tags"
                      tokenSeparators={[',', '，']}
                      placeholder="回车或逗号分隔"
                    />
                  </Form.Item>
                </Col>
              </Row>
              <ExpectedFactsField />
              <Form.Item name="expected_script" label="预期生成话术（LLM judge 参考）">
                <ExpandableTextArea rows={4} title="编辑预期生成话术" />
              </Form.Item>
              <ScriptTermsField
                name="expected_script_contains"
                label="话术必须包含（全部命中）"
                terms={globalMustContain}
              />
              <ScriptTermsField name="forbidden" label="禁止出现" terms={globalForbidden} />
              <Form.Item name="source" label="来源">
                <Input placeholder="可选" />
              </Form.Item>

              {/* 隐藏原始 JSON 编辑入口；字段保持注册，编辑保存时未知字段仍原样透传 */}
              <Form.Item name="advanced" hidden>
                <Input.TextArea rows={4} />
              </Form.Item>
              <Typography.Text type="secondary">
                保存后立即生效：下一次运行使用新用例；已完成的运行与基线是快照，不受影响。
              </Typography.Text>
            </>
          )}
        </Form>
      </Modal>

      <Modal
        title="新建评测集"
        open={setEditorOpen}
        onCancel={closeSetEditor}
        width={520}
        footer={
          <ModalFooter
            confirmText="创建"
            onCancel={closeSetEditor}
            onConfirm={() => caseSetForm.submit()}
            confirmLoading={createCaseSet.isPending}
          />
        }
      >
        <Form
          form={caseSetForm}
          layout="vertical"
          initialValues={{ kind: 'promptfoo', description: '' }}
          onFinish={(values) => createCaseSet.mutate(values)}
        >
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: true, message: '请输入评测集名称' }]}
          >
            <Input placeholder="例如 额度准入回归" />
          </Form.Item>
          <Form.Item name="kind" label="类型" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'promptfoo', label: '对话式' },
                { value: 'p8', label: 'P8' },
              ]}
            />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={3} placeholder="可选" />
          </Form.Item>
          <Typography.Text type="secondary">
            评测集是用例与运行的归属；对话评测集选择对话 Agent，P8 评测集需要选择 P8 类型的 Agent
            才能发起运行。
          </Typography.Text>
        </Form>
      </Modal>
    </>
  );
}
