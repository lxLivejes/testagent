const {
  resolveAgentConfig,
  resolveToken,
  invalidateToken,
  authHeaders,
  apiUrl,
  getPath,
  createStreamRecorder,
  fetchWithContext,
} = require('./_client');
const { runJudge, findStrategy, readCaseTags } = require('./judge');

/**
 * 用例带 expected_script 时调用共用 judge（与 AG-UI 同一套打分口径）。
 * SSE 接口通常不暴露产品策略，取不到时传空对象；客户策略按用例标签匹配。
 */
async function judgeAnswer(context, toolResults, actual, baseUrl) {
  const expected = context && context.vars && context.vars.expected_script;
  if (!expected) return null;
  return runJudge({
    expected,
    actual,
    strategy: findStrategy(toolResults) || {},
    caseTags: readCaseTags(context),
    fallbackBaseUrl: baseUrl,
  });
}

/**
 * 有些接口不在事件之间加空行，而是每行一条完整的 `data: {...}`。
 * 当前缓冲里的 data 行能解析成 JSON 时，就认为上一条事件已结束。
 */
function isCompleteJson(lines) {
  if (!lines.length) return false;
  try {
    JSON.parse(lines.join('\n'));
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取运行开始时注入的话术字段配置（EVAL_SCRIPT_FIELDS）。
 * 字段顺序即话术拼接顺序；环境缺失或结构不对时返回空数组，沿用原文口径。
 */
function readScriptFields() {
  const raw = process.env.EVAL_SCRIPT_FIELDS;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const fields = [];
    for (const item of parsed) {
      const name =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object' && typeof item.field === 'string'
            ? item.field
            : '';
      const field = name.trim();
      if (field && !fields.includes(field)) fields.push(field);
    }
    return fields;
  } catch {
    return [];
  }
}

/** 从 start 位置的 '{' 找配对的 '}'，跳过字符串与转义字符，避免花括号误判 */
function findJsonEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 提取文本里所有可解析的 JSON 对象（容忍代码块与前后说明文字） */
function extractJsonObjects(text) {
  const objects = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf('{', i);
    if (start < 0) break;
    const end = findJsonEnd(text, start);
    if (end < 0) {
      i = start + 1;
      continue;
    }
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        objects.push(parsed);
        i = end + 1;
        continue;
      }
    } catch {
      // 当前范围不是合法 JSON（可能是说明文字里的花括号），继续找内部的
    }
    i = start + 1;
  }
  return objects;
}

/**
 * 从累积回答文本里提取 JSON，按配置字段顺序拼接话术（不额外加分隔符）。
 * 多个 JSON 时优先取包含配置字段的对象；字段缺失按空串跳过并记录。
 */
function extractScriptByFields(rawOutput, fields) {
  const objects = extractJsonObjects(rawOutput);
  if (!objects.length) return { ok: false, error: '未找到可解析的 JSON' };
  const hasAnyField = (obj) =>
    fields.some((field) => Object.prototype.hasOwnProperty.call(obj, field));
  const obj = objects.find(hasAnyField) ?? objects[0];
  const missingFields = [];
  const script = fields
    .map((field) => {
      const value = obj[field];
      if (value === undefined || value === null) {
        missingFields.push(field);
        return '';
      }
      return typeof value === 'string' ? value : String(value);
    })
    .join('');
  return { ok: true, script, missingFields };
}

/**
 * 对话 API 输出后处理：
 * - 未配置字段：保持原行为，原文即 output；
 * - 已配置字段：提取 JSON 并按字段拼接，原始回答与提取状态写入 metadata；
 * - 提取不到 JSON 时回退原文，避免解析失败导致用例直接空输出。
 */
function finalizeScriptOutput(rawOutput, fields) {
  const raw = String(rawOutput ?? '');
  if (!fields.length) return { output: raw, metadata: {} };
  const extracted = extractScriptByFields(raw, fields);
  if (!extracted.ok) {
    return {
      output: raw,
      metadata: {
        rawOutput: raw,
        scriptExtract: { configured: true, fields, extracted: false, error: extracted.error },
      },
    };
  }
  return {
    output: extracted.script,
    metadata: {
      rawOutput: raw,
      scriptExtract: {
        configured: true,
        fields,
        extracted: true,
        missingFields: extracted.missingFields,
      },
    },
  };
}

/**
 * 对话接口 provider（可配置）。
 *
 * 默认契约（不配置时）：
 *   POST {baseUrl}/api/chat/stream  { message, team_id? }
 *   SSE: event: chunk / tool_call / tool_result / error
 *   答案 = chunk 事件 data.content 的拼接
 *
 * 可通过 Agent 配置改：路径、鉴权、请求字段、响应格式（sse/json）、
 * 事件名、答案/工具调用字段；支持一次性 JSON 接口。
 *
 * 部分接口把工具调用混在 thinking 文本里（id 含 :tool:，delta 形如
 * 「调用工具: list_files」），这里一并解析进 metadata.toolCalls（只有工具名）。
 * 请求体与原始流写入 metadata，供运行详情回看。
 */
/**
 * 自定义请求字段值：以 { 或 [ 开头的字符串尝试按 JSON 解析为对象/数组；
 * 解析失败或其余值保持原字符串，避免改变 '42' 之类既有字段的类型。
 */
function parseCustomFieldValue(value) {
  if (typeof value !== 'string') return value ?? '';
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

module.exports = class ChatStreamProvider {
  constructor(options = {}) {
    this.providerId = options.id || 'testagent-chat';
    this.config = options.config || {};
  }

  id() {
    return this.providerId;
  }

  buildBody(prompt, cfg) {
    const req = cfg.request || {};
    const body = { ...(req.extraBody || {}) };
    // 自定义请求字段与 message 同级写入顶层；空字段名跳过，备注不下发
    for (const item of req.customFields || []) {
      const field = typeof item?.field === 'string' ? item.field.trim() : '';
      if (!field) continue;
      body[field] = parseCustomFieldValue(item?.value);
    }
    // message 最后写入：与自定义字段重名时以 message 为准
    body[req.messageField || 'message'] = prompt;
    if (req.teamId && req.teamIdField) body[req.teamIdField] = req.teamId;
    // 每个用例独立会话，避免上下文串味
    if (req.conversationId) {
      body[req.conversationIdField || 'conversationId'] = crypto.randomUUID();
    }
    return body;
  }

  async callApi(prompt, context) {
    const cfg = resolveAgentConfig(this.config);
    if (!cfg.baseUrl) throw new Error('缺少 Agent 的 baseUrl（或 TESTAGENT_BASE_URL）');
    const scriptFields = readScriptFields();

    let token = await resolveToken(cfg);
    const url = apiUrl(cfg.baseUrl, cfg.chatPath || '/api/chat/stream');
    const format = cfg.response.format === 'json' ? 'json' : 'sse';
    // 请求体只构建一次：401 重登重试时 conversationId 等字段保持不变
    const body = this.buildBody(prompt, cfg);
    const recorder = createStreamRecorder();

    const request = () =>
      fetchWithContext(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: format === 'json' ? 'application/json' : 'text/event-stream',
            ...authHeaders(token),
            ...(cfg.headers || {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(cfg.timeoutMs),
        },
        '对话接口',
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
      throw new Error(`chat ${res.status} (POST ${url}): ${text.slice(0, 300)}`);
    }

    if (format === 'json') {
      const text = await res.text();
      recorder.append(text);
      const stream = recorder.result();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`对话接口返回的不是 JSON: ${text.slice(0, 300)}`);
      }
      const answer = getPath(json, cfg.response.answerPath);
      const toolCalls = getPath(json, cfg.response.toolCallsPath);
      const toolResults = getPath(json, cfg.response.toolResultsPath);
      const finalized = finalizeScriptOutput(
        answer === undefined || answer === null ? '' : String(answer),
        scriptFields,
      );
      const judge = await judgeAnswer(
        context,
        Array.isArray(toolResults) ? toolResults : [],
        finalized.output,
        cfg.baseUrl,
      );
      return {
        output: finalized.output,
        metadata: {
          format,
          answerPath: cfg.response.answerPath,
          toolCalls: Array.isArray(toolCalls) ? toolCalls : [],
          toolResults: Array.isArray(toolResults) ? toolResults : [],
          errors: [],
          judge,
          ...finalized.metadata,
          raw: answer === undefined ? json : undefined,
          url,
          request: body,
          responseStatus: res.status,
          stream: stream.text,
          streamTruncated: stream.truncated,
        },
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const names = cfg.response.eventNames || {};
    const chunkEvent = names.chunk || 'chunk';
    const toolCallEvent = names.toolCall || 'tool_call';
    const toolResultEvent = names.toolResult || 'tool_result';
    const errorEvent = names.error || 'error';

    let buf = '';
    let answer = '';
    const toolCalls = [];
    const toolResults = [];
    const errors = [];
    const toolTexts = new Map();
    let eventName = 'message';
    let dataLines = [];

    const handle = (evt) => {
      // 部分接口把事件类型放在 data.type（如 thinking / answer），优先于 SSE event 行
      const type =
        evt.data && typeof evt.data === 'object' && typeof evt.data.type === 'string'
          ? evt.data.type
          : evt.event;
      if (type === chunkEvent || type === 'answer') {
        const content =
          getPath(evt.data, cfg.response.chunkContentPath || 'content') ??
          getPath(evt.data, 'delta') ??
          getPath(evt.data, 'text') ??
          (typeof evt.data === 'string' ? evt.data : undefined);
        if (content !== undefined && content !== null) {
          // delta 直接是 JSON 对象时转成字符串，后续按文本统一提取 JSON
          answer +=
            typeof content === 'string'
              ? content
              : typeof content === 'object'
                ? JSON.stringify(content)
                : String(content);
        }
      } else if (type === toolCallEvent) toolCalls.push(evt.data);
      else if (type === toolResultEvent) toolResults.push(evt.data);
      else if (type === errorEvent) errors.push(evt.data);

      // 工具调用没有独立事件时混在 thinking 文本里：id 含 :tool:，delta 带工具名
      if (type === 'thinking' && evt.data && typeof evt.data === 'object') {
        const id = typeof evt.data.id === 'string' ? evt.data.id : '';
        if (id.includes(':tool:')) {
          const delta = String(evt.data.delta ?? evt.data.content ?? '');
          toolTexts.set(id, (toolTexts.get(id) ?? '') + delta);
        }
      }
    };

    const dispatch = () => {
      if (!dataLines.length) {
        eventName = 'message';
        return;
      }
      const raw = dataLines.join('\n');
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        data = raw;
      }
      handle({ event: eventName, data });
      eventName = 'message';
      dataLines = [];
    };

    const processLine = (line) => {
      if (line === '') {
        dispatch();
        return;
      }
      if (line.startsWith('event:')) {
        if (isCompleteJson(dataLines)) dispatch();
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        if (isCompleteJson(dataLines)) dispatch();
        dataLines.push(line.slice(5).trimStart());
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      recorder.append(chunk);
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        processLine(buf.slice(0, idx).replace(/\r$/, ''));
        buf = buf.slice(idx + 1);
      }
    }
    if (buf) processLine(buf.replace(/\r$/, ''));
    dispatch();

    // thinking 文本里的工具调用按 id 去重，参数在流里没有，留空
    const seenTools = new Set(toolCalls.map((call) => call && call.name).filter(Boolean));
    for (const [id, text] of toolTexts) {
      const match = text.match(/调用工具[:：]\s*([A-Za-z0-9_.-]+)/);
      if (match && !seenTools.has(match[1])) {
        seenTools.add(match[1]);
        toolCalls.push({ id, name: match[1], args: {} });
      }
    }

    const finalized = finalizeScriptOutput(answer, scriptFields);
    const judge = await judgeAnswer(context, toolResults, finalized.output, cfg.baseUrl);
    const stream = recorder.result();
    return {
      output: finalized.output,
      metadata: {
        format,
        toolCalls,
        toolResults,
        errors,
        judge,
        ...finalized.metadata,
        url,
        request: body,
        responseStatus: res.status,
        stream: stream.text,
        streamTruncated: stream.truncated,
      },
    };
  }
};
