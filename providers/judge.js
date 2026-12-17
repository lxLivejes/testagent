/**
 * LLM judge 公共实现：AG-UI 与对话 SSE 两个 provider 共用。
 *
 * 业务规则：
 * - 优先直连 OpenAI 兼容接口（JUDGE_API_BASE_URL / JUDGE_API_KEY / JUDGE_MODEL），
 *   未配置时回退外部 {JUDGE_BASE_URL | COLLECTION_BASE_URL | Agent baseUrl}/api/judge；
 * - 系统提示词由运行配置页保存的 EVAL_JUDGE_PROMPT 覆盖，缺失时用内置默认值；
 * - 按四个话术维度（开场白 / 核心施压点 / 还款引导 / 异议应对）评分，综合分取四维平均分；
 * - 客户策略由运行开始时注入的 EVAL_SCRIPT_STRATEGIES 提供，按用例标签（vars.case_tags）匹配；
 * - judge 失败只返回 { error }，不抛出，评测主流程继续，分析阶段据此跳过 reference 维度；
 * - 密钥只从环境变量读取，只进请求头，不写日志 / 请求体 / 运行配置。
 */

const { fetchWithContext } = require('./_client');

/** 默认 judge 提示词；运行配置页保存的自定义值经 EVAL_JUDGE_PROMPT 注入覆盖 */
const JUDGE_SYSTEM_PROMPT = `你是催收话术质量的评审员。输入包含 expected_script（期望话术）、actual（实际话术）、customer_tag（客户标签）、customer_strategy（该客户标签对应的催收策略指标，每项含 name 与 value）、strategy（产品策略，可能为空）。请按以下四个话术维度对 actual 分别打分（0-100）：
- opening：开场白，开场是否合规、清晰，是否包含必要的身份/事由说明；
- pressure_point：核心施压点，是否覆盖策略要求的关键施压点，施压力度是否符合策略；
- repayment_guidance：还款引导，是否给出符合策略的明确、可执行的还款方案；
- objection_handling：异议应对，是否覆盖常见异议，回应是否合理有效。
评分时结合 expected_script 与 customer_strategy 中的催收类型、施压强度、还款引导策略、关键施压点等指标；同时检查是否存在违规、越权或泄露敏感信息（如有请在 reason 中指出）。
综合分 score 取四维平均分（四舍五入）；passed 表示是否达到合格线（>=60）。
只输出一个 JSON 对象，不要输出其他内容：
{"score": 85, "passed": true, "dimensions": {"opening": 80, "pressure_point": 85, "repayment_guidance": 90, "objection_handling": 85}, "reason": "一句话说明"}`;

const JUDGE_DIMENSION_KEYS = [
  'opening',
  'pressure_point',
  'repayment_guidance',
  'objection_handling',
];

function clampScore(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 从模型输出里提取 JSON：容忍 ```json 代码块和前后说明文字 */
function parseJudgeJson(content) {
  const raw = String(content || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('judge 未返回 JSON');
  const data = JSON.parse(candidate.slice(start, end + 1));
  const rawDimensions =
    data.dimensions && typeof data.dimensions === 'object' && !Array.isArray(data.dimensions)
      ? data.dimensions
      : {};
  const dimensions = {};
  for (const [key, value] of Object.entries(rawDimensions)) {
    const score = Number(value);
    if (Number.isFinite(score)) dimensions[key] = clampScore(score);
  }
  const dimensionScores = JUDGE_DIMENSION_KEYS.map((key) => dimensions[key]).filter(
    (value) => typeof value === 'number' && Number.isFinite(value),
  );
  const modelScore = Number(data.score);
  // 四维齐全时综合分固定取等权平均；缺维度时兼容旧格式，回退模型返回的 score（或已有维度均值）
  let score;
  if (dimensionScores.length === JUDGE_DIMENSION_KEYS.length) {
    score = dimensionScores.reduce((sum, value) => sum + value, 0) / dimensionScores.length;
  } else if (Number.isFinite(modelScore)) {
    score = modelScore;
  } else if (dimensionScores.length) {
    score = dimensionScores.reduce((sum, value) => sum + value, 0) / dimensionScores.length;
  } else {
    throw new Error('judge 结果缺少 score');
  }
  const normalizedScore = clampScore(score);
  return {
    score: normalizedScore,
    passed: typeof data.passed === 'boolean' ? data.passed : normalizedScore >= 60,
    dimensions,
    reason: String(data.reason || ''),
  };
}

/** 读取运行开始时注入的客户标签策略配置（EVAL_SCRIPT_STRATEGIES） */
function readScriptStrategies() {
  const raw = process.env.EVAL_SCRIPT_STRATEGIES;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed && parsed.strategies)
        ? parsed.strategies
        : [];
    const strategies = [];
    for (const item of list) {
      const customerTag = typeof item?.customerTag === 'string' ? item.customerTag.trim() : '';
      if (!customerTag) continue;
      const indicators = Array.isArray(item?.indicators)
        ? item.indicators
            .map((indicator) => ({
              name: typeof indicator?.name === 'string' ? indicator.name.trim() : '',
              value: typeof indicator?.value === 'string' ? indicator.value.trim() : '',
            }))
            .filter((indicator) => indicator.name && indicator.value)
        : [];
      strategies.push({ customerTag, indicators });
    }
    return strategies;
  } catch {
    return [];
  }
}

/** 用例标签可能来自 JSON 字符串、数组或逗号分隔字符串，统一解析成去空数组 */
function parseCaseTags(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value !== 'string') return [];
  const raw = value.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof parsed === 'string') return [parsed.trim()].filter(Boolean);
  } catch {
    // 非 JSON 时按逗号分隔回退
  }
  return raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 从 provider context 取用例标签（config.ts 写入 vars.case_tags） */
function readCaseTags(context) {
  const vars = context && typeof context === 'object' ? context.vars : null;
  return parseCaseTags(vars && vars.case_tags);
}

/** 按用例标签顺序找第一条命中 customerTag 的策略 */
function resolveCustomerStrategy(caseTags, strategies = readScriptStrategies()) {
  const tags = Array.isArray(caseTags)
    ? caseTags.map((tag) => String(tag).trim()).filter(Boolean)
    : [];
  for (const tag of tags) {
    const strategy = strategies.find((item) => item.customerTag === tag);
    if (strategy) return strategy;
  }
  return null;
}

/** 组装传给 judge 的输入；客户策略没匹配到时不下发相关字段，保持旧请求形状 */
function buildJudgeInput({ expected, actual, strategy, customer }) {
  const payload = { expected_script: expected, actual, strategy };
  if (customer) {
    payload.customer_tag = customer.customerTag;
    if (customer.indicators.length) payload.customer_strategy = customer.indicators;
  }
  return payload;
}

/** 直连 OpenAI 兼容 /chat/completions；密钥只从环境变量读取，不写日志/请求体 */
async function callOpenAiJudge({
  baseUrl,
  apiKey,
  model,
  expected,
  actual,
  strategy,
  customer,
  timeoutMs,
}) {
  const systemPrompt = (process.env.EVAL_JUDGE_PROMPT || '').trim() || JUDGE_SYSTEM_PROMPT;
  const res = await fetchWithContext(
    `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: JSON.stringify(buildJudgeInput({ expected, actual, strategy, customer })),
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
    'judge 接口',
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`judge ${res.status}: ${text.slice(0, 300)}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`judge 响应不是 JSON: ${text.slice(0, 300)}`);
  }
  const content = json?.choices?.[0]?.message?.content;
  return parseJudgeJson(content);
}

/**
 * 按环境变量选择通路并打分。
 * @param {object} input
 * @param {string} input.expected 期望话术（用例 vars.expected_script）
 * @param {string} input.actual 实际回复正文
 * @param {object} input.strategy 产品策略；SSE 通路取不到时传 {}
 * @param {string[]} [input.caseTags] 用例标签，用于匹配客户策略配置
 * @param {string} [input.fallbackBaseUrl] 未配置 JUDGE_BASE_URL 时回退的外部服务的 baseUrl
 * @returns {Promise<object>} 评分对象或 { error }（不抛出）
 */
async function runJudge({ expected, actual, strategy, caseTags, fallbackBaseUrl }) {
  const judgeApiBase = (process.env.JUDGE_API_BASE_URL || '').replace(/\/+$/, '');
  const judgeApiKey = process.env.JUDGE_API_KEY || '';
  const judgeModel = process.env.JUDGE_MODEL || '';
  const judgeBase = (
    process.env.JUDGE_BASE_URL ||
    process.env.COLLECTION_BASE_URL ||
    fallbackBaseUrl ||
    ''
  ).replace(/\/+$/, '');
  const timeoutMs = Number(process.env.JUDGE_TIMEOUT_MS) || 120000;
  const customer = resolveCustomerStrategy(caseTags || []);
  try {
    if (judgeApiBase && judgeApiKey && judgeModel) {
      return await callOpenAiJudge({
        baseUrl: judgeApiBase,
        apiKey: judgeApiKey,
        model: judgeModel,
        expected,
        actual,
        strategy,
        customer,
        timeoutMs,
      });
    }
    const body = { expected, actual, strategy };
    if (customer) {
      body.customer_tag = customer.customerTag;
      if (customer.indicators.length) body.customer_strategy = customer.indicators;
    }
    const res = await fetchWithContext(
      `${judgeBase}/api/judge`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      },
      'judge 接口',
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      throw new Error((json && json.message) || `judge ${res.status}`);
    }
    return json.data;
  } catch (err) {
    return { error: err.message || String(err) };
  }
}

/**
 * 从工具结果里取产品策略；兼容 AG-UI 的 output 包装与 SSE 直接透传。
 * 找不到返回 null（AG-UI 以此为 judge 触发条件；SSE 没有策略时用 {} 继续打分）。
 */
function findStrategy(toolResults) {
  for (const result of Array.isArray(toolResults) ? toolResults : []) {
    const output = result && typeof result === 'object' ? (result.output ?? result) : null;
    if (output && typeof output === 'object' && output.context && output.context.strategy) {
      return output.context.strategy;
    }
  }
  return null;
}

module.exports = {
  JUDGE_SYSTEM_PROMPT,
  parseJudgeJson,
  callOpenAiJudge,
  runJudge,
  findStrategy,
  readScriptStrategies,
  parseCaseTags,
  readCaseTags,
  resolveCustomerStrategy,
};
