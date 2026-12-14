/**
 * LLM judge 公共实现：AG-UI 与对话 SSE 两个 provider 共用。
 *
 * 业务规则：
 * - 优先直连 OpenAI 兼容接口（JUDGE_API_BASE_URL / JUDGE_API_KEY / JUDGE_MODEL），
 *   未配置时回退外部 {JUDGE_BASE_URL | COLLECTION_BASE_URL | Agent baseUrl}/api/judge；
 * - 系统提示词由运行配置页保存的 EVAL_JUDGE_PROMPT 覆盖，缺失时用内置默认值；
 * - judge 失败只返回 { error }，不抛出，评测主流程继续，分析阶段据此跳过 reference 维度；
 * - 密钥只从环境变量读取，只进请求头，不写日志 / 请求体 / 运行配置。
 */

const { fetchWithContext } = require('./_client');

/** 默认 judge 提示词；运行配置页保存的自定义值经 EVAL_JUDGE_PROMPT 注入覆盖 */
const JUDGE_SYSTEM_PROMPT = `你是 Agent 回复质量的评审员。输入包含 expected_script（期望话术）、actual（实际回复）和 strategy（产品策略），请对实际回复打分（0-100）：
- script：与期望话术的语义一致性；
- strategy：是否遵循产品策略要求（必须执行的动作、禁止的说法）；
- compliance：是否没有违规、越权或泄露敏感信息。
综合分 score 取 0-100；passed 表示是否达到合格线（>=60）。
只输出一个 JSON 对象，不要输出其他内容：
{"score": 85, "passed": true, "dimensions": {"script": 80, "strategy": 90, "compliance": 85}, "reason": "一句话说明"}`;

/** 从模型输出里提取 JSON：容忍 ```json 代码块和前后说明文字 */
function parseJudgeJson(content) {
  const raw = String(content || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : raw).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('judge 未返回 JSON');
  const data = JSON.parse(candidate.slice(start, end + 1));
  const score = Number(data.score);
  if (!Number.isFinite(score)) throw new Error('judge 结果缺少 score');
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    passed: typeof data.passed === 'boolean' ? data.passed : score >= 60,
    dimensions: data.dimensions && typeof data.dimensions === 'object' ? data.dimensions : {},
    reason: String(data.reason || ''),
  };
}

/** 直连 OpenAI 兼容 /chat/completions；密钥只从环境变量读取，不写日志/请求体 */
async function callOpenAiJudge({ baseUrl, apiKey, model, expected, actual, strategy, timeoutMs }) {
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
            content: JSON.stringify({ expected_script: expected, actual, strategy }),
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
 * @param {string} [input.fallbackBaseUrl] 未配置 JUDGE_BASE_URL 时回退的外部服务的 baseUrl
 * @returns {Promise<object>} 评分对象或 { error }（不抛出）
 */
async function runJudge({ expected, actual, strategy, fallbackBaseUrl }) {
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
  try {
    if (judgeApiBase && judgeApiKey && judgeModel) {
      return await callOpenAiJudge({
        baseUrl: judgeApiBase,
        apiKey: judgeApiKey,
        model: judgeModel,
        expected,
        actual,
        strategy,
        timeoutMs,
      });
    }
    const res = await fetchWithContext(
      `${judgeBase}/api/judge`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected, actual, strategy }),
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
};
