const {
  resolveAgentConfig,
  resolveToken,
  invalidateToken,
  authHeaders,
  apiUrl,
  createStreamRecorder,
  fetchWithContext,
} = require('./_client');
const { runJudge, findStrategy, readCaseTags, resolveCustomerStrategy } = require('./judge');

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
      fetchWithContext(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...authHeaders(token),
            ...(cfg.headers || {}),
          },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(cfg.timeoutMs),
        },
        'AG-UI 接口',
      );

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

    // LLM judge：按用例里的 expected_script + 产品策略 + 按用例标签匹配的客户策略打分
    // 保留原有触发条件（工具结果里的 context.strategy），用例标签命中策略配置时也触发
    const expected = (context && context.vars && context.vars.expected_script) || '';
    const strategy = findStrategy(toolResults);
    const caseTags = readCaseTags(context);
    const customerStrategy = resolveCustomerStrategy(caseTags);
    let judge = null;
    if (expected && (strategy !== null || customerStrategy !== null)) {
      judge = await runJudge({
        expected,
        actual: script,
        strategy: strategy ?? {},
        caseTags,
        fallbackBaseUrl: cfg.baseUrl,
      });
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
