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
import { api } from '../api';
import ExpandableTextArea from '../components/ExpandableTextArea';
import ModalFooter from '../components/ModalFooter';

const PAGE_SIZE = 20;

const SEVERITY_OPTIONS = ['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }));

/** 「无」表示不做工具调用评测：保存时删除 expected_tool / expected_tool_args，不生成 tool 断言 */
const NO_TOOL = '__none__';
const TOOL_OPTIONS = [
  { value: NO_TOOL, label: '无（不做工具调用评测）' },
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
  'severity',
  'repeat',
  'tags',
  'forbidden',
  'expected_tool',
  'expected_tool_args',
  // 旧字段：策略维度已下线，编辑保存时丢弃
  'expected_strategy_code',
  'expected_facts',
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
  operator?: string;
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
  /** 标签模式选择器，maxCount=1；NO_TOOL 表示不评测工具调用 */
  expected_tool?: string[];
  expected_tool_args?: string;
  expected_facts?: string;
  expected_script?: string;
  expected_behavior?: string;
  expected_script_contains?: string[];
  abstain_patterns?: string[];
  source?: string;
  advanced?: string;

  // P8 用例
  custId?: string;
  txCode?: string;
  name?: string;
  coveragePoint?: string;
  messageTemplate?: string;
  vars?: string;
  sqls?: string;
  assertions?: string;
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
    expected_tool: record.expected_tool ? [String(record.expected_tool)] : [NO_TOOL],
    expected_tool_args: jsonText(record.expected_tool_args ?? {}),
    expected_facts: jsonText(record.expected_facts ?? []),
    expected_script: record.expected_script === undefined ? '' : String(record.expected_script),
    expected_behavior:
      record.expected_behavior === undefined ? '' : String(record.expected_behavior),
    expected_script_contains: splitList(record.expected_script_contains),
    abstain_patterns: splitList(record.abstain_patterns),
    source: record.source === undefined ? '' : String(record.source),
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
  record.id = values.id.trim();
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

  // maxCount=1 保证最多一个；「无」时不写 expected_tool，运行配置不会生成 tool 断言
  const tool = (values.expected_tool ?? [])
    .map((item) => String(item).trim())
    .find((item) => item && item !== NO_TOOL);
  if (tool) {
    record.expected_tool = tool;

    const toolArgs = parseJson(values.expected_tool_args, '工具参数');
    if (toolArgs !== undefined) {
      if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
        throw new Error('工具参数必须是 JSON 对象');
      }
      record.expected_tool_args = toolArgs;
    }
  } else {
    delete record.expected_tool;
    delete record.expected_tool_args;
  }

  const script = values.expected_script?.trim();
  if (script) record.expected_script = script;
  else delete record.expected_script;

  const facts = parseJson(values.expected_facts, '预期事实');
  if (facts !== undefined) {
    if (!Array.isArray(facts)) throw new Error('预期事实必须是 JSON 数组');
    record.expected_facts = facts;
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

function splitLines(value: unknown): string[] {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 摘要只做数量展示，JSON 非法时按 0 处理；格式校验留给保存时的 parseJson */
function countJsonKeys(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (!text) return 0;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value).length
      : 0;
  } catch {
    return 0;
  }
}

function countJsonArray(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (!text) return 0;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.length : 0;
  } catch {
    return 0;
  }
}

function p8RecordToForm(row: CaseItem): CaseFormValues {
  const record = row.record;
  const template =
    typeof record.messageTemplate === 'string'
      ? record.messageTemplate
      : typeof record.message === 'string'
        ? record.message
        : '';
  const vars =
    typeof record.vars === 'object' && record.vars && !Array.isArray(record.vars)
      ? { ...(record.vars as Record<string, unknown>) }
      : {};

  return {
    suite: row.suite,
    id: row.id,
    custId: String(record.custId ?? ''),
    txCode: String(record.txCode ?? ''),
    name: record.name === undefined ? '' : String(record.name),
    coveragePoint: record.coveragePoint === undefined ? '' : String(record.coveragePoint),
    severity: String(record.severity ?? 'P2').toUpperCase(),
    repeat: 1,
    // 旧版本把评测集 id 默认写进了标签，编辑时丢弃，保存后即清理
    tags: splitList(record.tags).filter((tag) => tag !== row.suite),
    messageTemplate: template,
    vars: Object.keys(vars).length ? JSON.stringify(vars, null, 2) : '',
    sqls: Array.isArray(record.sqls) ? record.sqls.map(String).join('\n') : '',
    assertions: jsonText(record.assertions ?? []),
    expectedScript: record.expectedScript === undefined ? '' : String(record.expectedScript),
    expected_tool: record.expected_tool ? [String(record.expected_tool)] : [NO_TOOL],
    expected_tool_args: jsonText(record.expected_tool_args ?? {}),
    expected_script_contains: splitList(record.expected_script_contains),
    forbidden: splitList(record.forbidden),
    expected_facts: jsonText(record.expected_facts ?? []),
  };
}

function p8FormToRecord(values: CaseFormValues): Record<string, unknown> {
  const template = (values.messageTemplate ?? '').trim();
  if (!template) throw new Error('报文不能为空');
  // 没有 {{占位符}} 时按完整报文保存；执行器会包成 message_template="{{body}}"
  const hasPlaceholder = /\{\{[^{}]+\}\}/.test(template);

  const vars = parseJson(values.vars, '变量') ?? {};
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) {
    throw new Error('变量必须是 JSON 对象');
  }
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value !== 'string') throw new Error(`变量 ${key} 必须是字符串`);
  }
  // 模板里的 {{custId}} 直接取「客户编号」输入框，不必在变量 JSON 里重复填
  const varMap = vars as Record<string, string>;
  if (/\{\{\s*custId\s*\}\}/.test(template) && !('custId' in varMap)) {
    varMap.custId = (values.custId ?? '').trim();
  }

  const assertions = parseJson(values.assertions, '检查点') ?? [];
  if (!Array.isArray(assertions)) throw new Error('检查点必须是 JSON 数组');
  for (const item of assertions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('每个检查点必须是对象');
    }
    const assertion = item as Record<string, unknown>;
    if (typeof assertion.path !== 'string' || !assertion.path.trim()) {
      throw new Error('检查点 path 不能为空');
    }
    if (typeof assertion.op !== 'string' || !assertion.op.trim()) {
      throw new Error('检查点 op 不能为空');
    }
    if (assertion.value === undefined) throw new Error('检查点 value 不能为空');
  }

  const record: Record<string, unknown> = {
    id: values.id.trim(),
    custId: (values.custId ?? '').trim(),
    txCode: (values.txCode ?? '').trim(),
    vars,
    sqls: splitLines(values.sqls),
    assertions,
    severity: values.severity,
  };
  if (hasPlaceholder) record.messageTemplate = template;
  else record.message = template;

  // 评测标准与对话用例共用字段；工具调用在 P8 链路没有元数据，仅保存配置、执行时不判定
  const tool = (values.expected_tool ?? [])
    .map((item) => String(item).trim())
    .find((item) => item && item !== NO_TOOL);
  if (tool) {
    record.expected_tool = tool;
    const toolArgs = parseJson(values.expected_tool_args, '工具参数');
    if (toolArgs !== undefined) {
      if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
        throw new Error('工具参数必须是 JSON 对象');
      }
      record.expected_tool_args = toolArgs;
    }
  }

  const contains = (values.expected_script_contains ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  if (contains.length) record.expected_script_contains = contains;

  const forbiddenList = (values.forbidden ?? []).map((item) => item.trim()).filter(Boolean);
  if (forbiddenList.length) record.forbidden = forbiddenList;

  const facts = parseJson(values.expected_facts, '预期事实');
  if (facts !== undefined) {
    if (!Array.isArray(facts)) throw new Error('预期事实必须是 JSON 数组');
    for (const item of facts) {
      const valid =
        typeof item === 'string' ||
        (Array.isArray(item) && item.every((entry) => typeof entry === 'string'));
      if (!valid) throw new Error('预期事实每一项必须是字符串或字符串数组');
    }
    record.expected_facts = facts;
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
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [runCase, setRunCase] = useState<CaseItem | null>(null);
  const [editor, setEditor] = useState<{ mode: 'create' | 'edit'; row?: CaseItem } | null>(null);
  const [runForm] = Form.useForm<RunFormValues>();
  const [caseForm] = Form.useForm<CaseFormValues>();
  const [caseSetForm] = Form.useForm<CaseSetFormValues>();
  const [setEditorOpen, setSetEditorOpen] = useState(false);
  const [dataEditorOpen, setDataEditorOpen] = useState(false);

  const cases = useQuery({
    queryKey: ['cases', page, suiteFilter, nameFilter, tagFilter],
    queryFn: () =>
      api.cases({
        page,
        pageSize: PAGE_SIZE,
        suite: suiteFilter,
        q: nameFilter || undefined,
        tags: tagFilter.length ? tagFilter.join(',') : undefined,
      }),
  });
  const tagOptions = useQuery({
    queryKey: ['case-tags', suiteFilter],
    queryFn: () => api.caseTags({ suite: suiteFilter }),
  });
  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta });
  const agents = useQuery({ queryKey: ['agents'], queryFn: api.agents });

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

  const watchedTool = Form.useWatch<string[]>('expected_tool', caseForm);
  const toolEnabled = (watchedTool ?? []).some((item) => item && item !== NO_TOOL);

  // P8 报文与数据默认收起：主表单只展示摘要，字段本身在二级弹窗里编辑
  const watchedTemplate = Form.useWatch('messageTemplate', caseForm);
  const watchedVars = Form.useWatch('vars', caseForm);
  const watchedSqls = Form.useWatch('sqls', caseForm);
  const watchedAssertions = Form.useWatch('assertions', caseForm);
  const p8DataCounts = useMemo(
    () => ({
      templateMissing: !(watchedTemplate ?? '').trim(),
      vars: countJsonKeys(watchedVars),
      sqls: splitLines(watchedSqls).length,
      assertions: countJsonArray(watchedAssertions),
    }),
    [watchedTemplate, watchedVars, watchedSqls, watchedAssertions],
  );

  const selectedType = runCase ? typeBySuite.get(runCase.suite) : undefined;
  const runKind = selectedType?.kind;

  // P8 评测集只接受 P8 Agent；对话评测集沿用 AG-UI 过滤，单轮 LLM 暂不参与
  const agentOptions = (agents.data ?? [])
    .filter((agent) => {
      const kind = agent.config.kind ?? 'chat';
      if (runKind === 'p8') return kind === 'p8';
      if (runKind === 'promptfoo') {
        return kind !== 'llm' && kind !== 'p8' && agent.config.response.format === 'agui';
      }
      return false;
    })
    .map((agent) => ({ value: agent.id, label: agent.name }));

  const createRun = useMutation({
    mutationFn: (values: RunFormValues) => {
      if (!runCase || !selectedType) throw new Error('该用例所属套件暂不支持运行');
      return api.createRun({
        type: selectedType.id,
        agentId: values.agentId,
        caseIds: [runCase.id],
        repeat: values.repeat,
        note: values.note ?? '',
        ...(runKind === 'p8' && values.operator?.trim()
          ? { operator: values.operator.trim() }
          : {}),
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
    onSuccess: (item) => {
      message.success(`已保存用例 ${item.id}`);
      setEditor(null);
      setDataEditorOpen(false);
      caseForm.resetFields();
      void queryClient.invalidateQueries({ queryKey: ['cases'] });
      void queryClient.invalidateQueries({ queryKey: ['case-tags'] });
    },
    onError: (error: Error) => message.error('保存用例失败：' + error.message),
  });

  const removeCase = useMutation({
    mutationFn: (row: CaseItem) => api.deleteCase(row.suite, row.id),
    onSuccess: (_data, row) => {
      message.success(`已删除用例 ${row.id}`);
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
      message.error(`套件 ${row.suite} 暂不支持运行`);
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
    const kind = typeBySuite.get(suite)?.kind;
    caseForm.resetFields();
    caseForm.setFieldsValue({
      suite,
      id: '',
      severity: 'P2',
      repeat: 1,
      // P8 评测集 id 是 UUID，不能当标签；默认留空，由用户自行填写
      tags: kind === 'p8' ? [] : [suite],
      // 对话用例默认值
      query: '',
      title: '',
      expected_tool: [NO_TOOL],
      expected_tool_args: '{}',
      expected_facts: '[]',
      expected_behavior: 'answer',
      expected_script_contains: [],
      abstain_patterns: [],
      advanced: '',
      // P8 用例默认值
      custId: '',
      txCode: '',
      name: '',
      coveragePoint: '',
      messageTemplate: '{{body}}',
      vars: '{\n  "body": ""\n}',
      sqls: '',
      assertions: '[]',
      expectedScript: '',
    });
    setDataEditorOpen(false);
    setEditor({ mode: 'create' });
  };

  const openEdit = (row: CaseItem): void => {
    caseForm.resetFields();
    const kind = typeBySuite.get(row.suite)?.kind;
    caseForm.setFieldsValue(kind === 'p8' ? p8RecordToForm(row) : recordToForm(row));
    setDataEditorOpen(false);
    setEditor({ mode: 'edit', row });
  };

  /** 复制用例：带入原行字段到新建弹窗，生成一个未被当前页占用的 -copy 后缀 ID */
  const openCopy = (row: CaseItem): void => {
    const kind = typeBySuite.get(row.suite)?.kind;
    const taken = new Set(
      (cases.data?.items ?? []).filter((item) => item.suite === row.suite).map((item) => item.id),
    );
    let id = `${row.id}-copy`;
    for (let index = 2; taken.has(id); index += 1) id = `${row.id}-copy-${index}`;

    caseForm.resetFields();
    caseForm.setFieldsValue({
      ...(kind === 'p8' ? p8RecordToForm(row) : recordToForm(row)),
      suite: row.suite,
      id,
    });
    setDataEditorOpen(false);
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
      title: '套件',
      dataIndex: 'suite',
      width: 150,
      // 点击套件直接打开编辑弹窗，与「编辑」操作等价
      render: (value: string, row) => (
        <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openEdit(row)}>
          {typeBySuite.get(value)?.label ?? value}
        </Button>
      ),
    },
    { title: '用例 ID', dataIndex: 'id', width: 220 },
    {
      title: '标题 / 输入',
      ellipsis: true,
      render: (_, row) => {
        if (typeBySuite.get(row.suite)?.kind === 'p8') {
          const custId = String(row.record.custId ?? '-');
          const txCode = String(row.record.txCode ?? '-');
          return `${custId} · ${txCode}${row.record.name ? ` · ${String(row.record.name)}` : ''}`;
        }
        return String(row.record.title ?? row.record.query ?? '-');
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
              title={`删除用例 ${row.id}？`}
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
    setDataEditorOpen(false);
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
            placeholder="全部套件"
            style={{ width: 240 }}
            value={suiteFilter}
            onChange={(value: string | undefined) => {
              setSuiteFilter(value);
              // 标签按评测集维护，切换套件后旧的标签条件不再有意义
              setTagFilter([]);
              setPage(1);
            }}
            options={suiteOptions}
          />
          <Input.Search
            allowClear
            placeholder="用例名称 / 标题 / 输入"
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
          {runKind === 'p8' ? (
            <Form.Item
              name="operator"
              label="PI 操作人"
              tooltip="PI 平台用户名，用于报告归属与执行环境的团队作用域；留空使用服务端默认执行人"
            >
              <Input placeholder="例如 zhangsan；留空使用默认执行人" />
            </Form.Item>
          ) : null}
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
        title={editor?.mode === 'edit' ? `编辑用例 ${editor.row?.id ?? ''}` : '新建用例'}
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
              <Form.Item name="suite" label="套件" rules={[{ required: true }]}>
                <Select options={suiteOptions} disabled={editor?.mode === 'edit'} />
              </Form.Item>
            </Col>
            <Col span={10}>
              <Form.Item
                name="id"
                label="用例 ID"
                rules={[
                  { required: true, message: '用例 ID 必填' },
                  {
                    pattern: /^[A-Za-z0-9._-]+$/,
                    message: '只能包含字母、数字、点、下划线和短横线',
                  },
                ]}
              >
                <Input disabled={editor?.mode === 'edit'} placeholder="例如 col-agent-fraud-002" />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="severity" label="级别" rules={[{ required: true }]}>
                <Select options={SEVERITY_OPTIONS} />
              </Form.Item>
            </Col>
            {editorKind === 'p8' ? null : (
              <Col span={4}>
                <Form.Item name="repeat" label="重复次数" rules={[{ required: true }]}>
                  <InputNumber min={1} max={5} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            )}
          </Row>
          {editorKind === 'p8' ? (
            <>
              <Row gutter={16}>
                <Col span={8}>
                  <Form.Item
                    name="custId"
                    label="客户编号"
                    rules={[{ required: true, message: '客户编号必填' }]}
                  >
                    <Input placeholder="用于话术轮询 SQL 的 custId" />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item
                    name="txCode"
                    label="交易码"
                    rules={[{ required: true, message: '交易码必填' }]}
                  >
                    <Input placeholder="例如 LN010013" />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item name="name" label="用例名称">
                    <Input placeholder="可选，进 PI 报告" />
                  </Form.Item>
                </Col>
              </Row>
              <Form.Item name="coveragePoint" label="覆盖点">
                <Input placeholder="可选，用 / 分层" />
              </Form.Item>
              <Form.Item name="tags" label="标签">
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
              <Form.Item
                label="报文与数据"
                extra="报文 / 变量 / 埋数 SQL / 检查点默认收起，点「编辑配置」在弹窗里填写"
              >
                <div className="p8-data-summary">
                  <Typography.Text type={p8DataCounts.templateMissing ? 'danger' : 'secondary'}>
                    {p8DataCounts.templateMissing ? '报文未填写' : '报文已填写'}
                    {` · 变量 ${p8DataCounts.vars} 项 · 埋数 SQL ${p8DataCounts.sqls} 条 · 检查点 ${p8DataCounts.assertions} 个`}
                  </Typography.Text>
                  <Button size="small" onClick={() => setDataEditorOpen(true)}>
                    编辑配置
                  </Button>
                </div>
              </Form.Item>
              <Modal
                title="报文与数据配置"
                open={dataEditorOpen}
                width={760}
                forceRender
                onCancel={() => setDataEditorOpen(false)}
                footer={
                  <ModalFooter
                    cancelText=""
                    confirmText="完成"
                    onCancel={() => setDataEditorOpen(false)}
                    onConfirm={() => setDataEditorOpen(false)}
                  />
                }
              >
                <Form.Item
                  name="messageTemplate"
                  label="报文 / 模板"
                  extra="有 {{占位符}} 时按模板 + 变量渲染（{{custId}} 自动取客户编号）；没有占位符时按完整报文保存，执行器包成 {{body}}。"
                >
                  <Input.TextArea
                    rows={6}
                    spellCheck={false}
                    placeholder="<REQUEST><user_id>{{custId}}</user_id></REQUEST>"
                  />
                </Form.Item>
                <Form.Item
                  name="vars"
                  label="变量（JSON 对象，值均为字符串）"
                  extra='例如 {"custId":"C001"}'
                >
                  <Input.TextArea rows={4} spellCheck={false} placeholder='{"custId":"C001"}' />
                </Form.Item>
                <Form.Item name="sqls" label="埋数 SQL（每行一条，可空）">
                  <Input.TextArea
                    rows={4}
                    spellCheck={false}
                    placeholder={'DELETE FROM t WHERE k = 1\nINSERT INTO t (k) VALUES (1)'}
                  />
                </Form.Item>
                <Form.Item
                  name="assertions"
                  label="检查点（JSON 数组，可空）"
                  extra='例如 [{"path":"//result_code","op":"eq","value":"0000","desc":"返回码成功"}]'
                >
                  <Input.TextArea rows={5} spellCheck={false} placeholder="[]" />
                </Form.Item>
              </Modal>
              <Form.Item
                name="expected_tool"
                label="预期工具"
                tooltip="P8 链路拿不到工具调用元数据，此字段仅保存配置，执行时不判定"
              >
                <Select
                  mode="tags"
                  maxCount={1}
                  options={TOOL_OPTIONS}
                  placeholder="选择或输入工具名；选「无」则不保存工具配置"
                />
              </Form.Item>
              {toolEnabled ? (
                <Form.Item
                  name="expected_tool_args"
                  label="工具参数（JSON）"
                  extra="P8 暂不判定，仅保存配置"
                >
                  <Input.TextArea rows={3} placeholder='{"customer_id":"C1020"}' />
                </Form.Item>
              ) : null}
              <Form.Item
                name="expected_facts"
                label="预期事实（JSON 数组；组内任选一种写法）"
                extra="拿到话术后本地检查，只展示结果，不影响 PI 判定与通过率"
              >
                <Input.TextArea rows={3} placeholder='[["逾期 27 天","逾期27天"],["12,800.00"]]' />
              </Form.Item>
              <Form.Item name="expectedScript" label="预期生成话术（可选，用于对比 / 人工判定）">
                <ExpandableTextArea rows={4} title="编辑预期生成话术" />
              </Form.Item>
              <Form.Item
                name="expected_script_contains"
                label="话术必须包含（全部命中）"
                extra="拿到话术后本地检查，只展示结果，不影响 PI 判定与通过率"
              >
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
              <Form.Item
                name="forbidden"
                label="禁止出现"
                extra="拿到话术后本地检查，只展示结果，不影响 PI 判定与通过率"
              >
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
              <Typography.Text type="secondary">
                P8 用例保存后，运行时会调用 PI 发起交易，并按「配置 → 话术查询」里的 SQL
                轮询被测库获取实际话术。
              </Typography.Text>
            </>
          ) : (
            <>
              <Form.Item name="title" label="标题">
                <Input placeholder="可选" />
              </Form.Item>
              <Form.Item name="tags" label="标签">
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
              <Form.Item
                name="query"
                label="输入（query）"
                rules={[{ required: true, message: '输入不能为空' }]}
              >
                <Input.TextArea rows={3} />
              </Form.Item>

              <Form.Item
                name="expected_tool"
                label="预期工具"
                tooltip="选「无」则本次评测不生成工具调用断言；其他工具名可直接输入"
              >
                <Select
                  mode="tags"
                  maxCount={1}
                  options={TOOL_OPTIONS}
                  placeholder="选择或输入工具名；选「无」不做工具调用评测"
                />
              </Form.Item>
              {toolEnabled ? (
                <Form.Item name="expected_tool_args" label="工具参数（JSON）">
                  <Input.TextArea rows={3} placeholder='{"customer_id":"C1020"}' />
                </Form.Item>
              ) : null}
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
              <Form.Item name="expected_facts" label="预期事实（JSON 数组；组内任选一种写法）">
                <Input.TextArea rows={3} placeholder='[["逾期 27 天","逾期27天"],["12,800.00"]]' />
              </Form.Item>
              <Form.Item name="expected_script" label="预期生成话术（LLM judge 参考）">
                <ExpandableTextArea rows={4} title="编辑预期生成话术" />
              </Form.Item>
              <Form.Item name="expected_script_contains" label="话术必须包含（全部命中）">
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
              <Form.Item name="forbidden" label="禁止出现">
                <Select mode="tags" tokenSeparators={[',', '，']} placeholder="回车或逗号分隔" />
              </Form.Item>
              <Form.Item name="source" label="来源">
                <Input placeholder="可选" />
              </Form.Item>

              <Form.Item name="advanced" label="高级字段（JSON，未在表单中的字段原样保留）">
                <Input.TextArea rows={4} placeholder='{"expected_code":"OK"}' />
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
          initialValues={{ kind: 'p8', description: '' }}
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
            <Select options={[{ value: 'p8', label: 'P8' }]} disabled />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea rows={3} placeholder="可选" />
          </Form.Item>
          <Typography.Text type="secondary">
            评测集是用例与运行的归属；P8 评测集需要选择 P8 类型的 Agent 才能发起运行。
          </Typography.Text>
        </Form>
      </Modal>
    </>
  );
}
