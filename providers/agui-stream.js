const {
  resolveAgentConfig,
  resolveToken,
  invalidateToken,
  authHeaders,
  apiUrl,
  createStreamRecorder,
} = require('./_client');

function parseBlock(block) {
  let event = 'message';
  const data = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  const raw = data.join('\n');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = raw;
  }
  return { event, data: parsed };
}

const SCRIPT_START = '【话术正文】';
const SCRIPT_END = '【话术正文结束】';

/**
 * AG-UI 回复是整段文本（模型分析前言 + 话术）。评测对象是模型最终回复的正文，
 * 因此取 【话术正文】…【话术正文结束】 之间的内容；无标记的 Agent 回退原文。
 * 与 apps/server/src/modules/runs/analysis.ts 的 extractScriptText 保持同一口径。
 */
function extractScriptText(value) {
  const raw = String(value || '').trim();
  const start = raw.indexOf(SCRIPT_START);
  const end = raw.indexOf(SCRIPT_END);
  return start >= 0 && end > start ? raw.slice(start + SCRIPT_START.length, end).trim() : raw;
}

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
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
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
  });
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
 * AG-UI over SSE provider（FinXScope 接入用）。
 *
 * 请求按 AG-UI RunAgentInput 组装：
 *   { threadId, runId, messages, tools, state, context, forwardedProps }
 *
 * 响应按 AG-UI 事件映射：
 *   TEXT_MESSAGE_CONTENT -> 最终回答
 *   TOOL_CALL_*          -> metadata.toolCalls（带参数）
 *   TOOL_CALL_RESULT     -> metadata.toolResults
 *   STEP_* / STATE_*     -> metadata.steps / metadata.state
 *   RUN_ERROR            -> metadata.errors
 */
module.exports = class AguiStreamProvider {
  constructor(options = {}) {
    this.providerId = options.id || 'finxscope-agui';
    this.config = options.config || {};
  }

  id() {
    return this.providerId;
  }

  buildInput(prompt) {
    const extra = (this.config.request && this.config.request.extraBody) || {};
    return {
      threadId: crypto.randomUUID(),
      runId: crypto.randomUUID(),
      state: {},
      messages: [{ id: crypto.randomUUID(), role: 'user', content: prompt }],
      tools: [],
      context: [],
      forwardedProps: {},
      ...extra,
    };
  }

  async callApi(prompt, context) {
    const cfg = resolveAgentConfig(this.config);
    if (!cfg.baseUrl) throw new Error('缺少 Agent 的 baseUrl（或 TESTAGENT_BASE_URL）');

    let token = await resolveToken(cfg);
    const url = apiUrl(cfg.baseUrl, cfg.chatPath || '/agui/run');
    // 请求体只构建一次：401 重登重试时 threadId / runId 保持不变
    const input = this.buildInput(prompt);
    const recorder = createStreamRecorder();

    const request = () =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...authHeaders(token),
          ...(cfg.headers || {}),
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });

    let res = await request();
    if (res.status === 401 && cfg.auth.type === 'login') {
      await res.text().catch(() => {});
      invalidateToken(cfg);
      token = await resolveToken(cfg);
      res = await request();
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`agui ${res.status} (POST ${url}): ${text.slice(0, 300)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let answer = '';
    const calls = new Map();
    const toolResults = [];
    const steps = [];
    const errors = [];
    const eventCounts = {};
    let state = null;
    let messages = null;
    let finished = false;

    const handle = (evt) => {
      const data = evt.data;
      const type = (data && typeof data === 'object' && data.type) || evt.event;
      eventCounts[type] = (eventCounts[type] || 0) + 1;
      if (!data || typeof data !== 'object') return;

      switch (type) {
        case 'TEXT_MESSAGE_CONTENT':
          answer += data.delta ?? data.content ?? '';
          break;
        case 'TOOL_CALL_START': {
          const id = data.toolCallId || data.id || crypto.randomUUID();
          calls.set(id, { id, name: data.toolCallName || data.name || '', args: '' });
          break;
        }
        case 'TOOL_CALL_ARGS': {
          const call = calls.get(data.toolCallId);
          if (call) call.args += data.delta ?? data.args ?? '';
          break;
        }
        case 'TOOL_CALL_RESULT': {
          const call = calls.get(data.toolCallId);
          let output = data.content ?? data.result ?? data.output;
          if (typeof output === 'string') {
            try {
              output = JSON.parse(output);
            } catch {
              // 保持字符串
            }
          }
          toolResults.push({
            id: data.toolCallId || null,
            name: (call && call.name) || data.toolCallName || '',
            output,
          });
          break;
        }
        case 'STEP_STARTED':
          steps.push({ name: data.stepName || data.name || '', status: 'started' });
          break;
        case 'STEP_FINISHED':
          steps.push({ name: data.stepName || data.name || '', status: 'finished' });
          break;
        case 'STATE_SNAPSHOT':
          state = data.snapshot ?? data.state ?? data;
          break;
        case 'MESSAGES_SNAPSHOT':
          messages = data.messages ?? data;
          break;
        case 'RUN_ERROR':
          errors.push({ message: data.message || 'RUN_ERROR' });
          break;
        case 'RUN_FINISHED':
          finished = true;
          break;
        default:
          break;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      recorder.append(chunk);
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const evt = parseBlock(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
        if (evt) handle(evt);
      }
    }

    // 评测对象是模型最终回复的正文：去掉分析前言，完整原文另存 metadata.rawOutput
    const rawAnswer = answer;
    const script = extractScriptText(answer);

    const toolCalls = Array.from(calls.values()).map((call) => {
      let args = call.args;
      try {
        args = args ? JSON.parse(args) : {};
      } catch {
        // 保留原始字符串
      }
      return { ...call, args };
    });

    // LLM judge：按用例里的 expected_script + 产品策略配置，对实际话术打分
    const recommend = toolResults
      .map((r) => r && r.output)
      .find((o) => o && o.context && o.context.strategy);
    let judge = null;
    if (recommend) {
      const expected =
        (context && context.vars && context.vars.expected_script) || recommend.script || '';
      if (expected) {
        const strategy = recommend.context.strategy || {};
        const judgeApiBase = (process.env.JUDGE_API_BASE_URL || '').replace(/\/+$/, '');
        const judgeApiKey = process.env.JUDGE_API_KEY || '';
        const judgeModel = process.env.JUDGE_MODEL || '';
        const judgeBase = (
          process.env.JUDGE_BASE_URL ||
          process.env.COLLECTION_BASE_URL ||
          cfg.baseUrl ||
          ''
        ).replace(/\/+$/, '');
        const judgeTimeoutMs = Number(process.env.JUDGE_TIMEOUT_MS) || 120000;
        try {
          // 优先直连 OpenAI 兼容接口；未配置时回退到外部 judge 服务
          if (judgeApiBase && judgeApiKey && judgeModel) {
            judge = await callOpenAiJudge({
              baseUrl: judgeApiBase,
              apiKey: judgeApiKey,
              model: judgeModel,
              expected,
              actual: script,
              strategy,
              timeoutMs: judgeTimeoutMs,
            });
          } else {
            const jres = await fetch(`${judgeBase}/api/judge`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                expected,
                actual: script,
                strategy,
              }),
              signal: AbortSignal.timeout(judgeTimeoutMs),
            });
            const jjson = await jres.json().catch(() => ({}));
            if (!jres.ok || !jjson.success) {
              throw new Error((jjson && jjson.message) || `judge ${jres.status}`);
            }
            judge = jjson.data;
          }
        } catch (err) {
          judge = { error: err.message || String(err) };
        }
      }
    }

    const stream = recorder.result();
    return {
      output: script,
      metadata: {
        protocol: 'agui',
        script,
        rawOutput: rawAnswer,
        toolCalls,
        toolResults,
        steps,
        state,
        messages,
        errors,
        eventCounts,
        finished,
        judge,
        url,
        request: input,
        responseStatus: res.status,
        stream: stream.text,
        streamTruncated: stream.truncated,
      },
    };
  }
};
