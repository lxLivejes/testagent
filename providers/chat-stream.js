const {
  resolveAgentConfig,
  resolveToken,
  invalidateToken,
  authHeaders,
  apiUrl,
  getPath,
} = require('./_client');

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
 * 对话接口 provider（可配置）。
 *
 * 默认契约（不配置时）：
 *   POST {baseUrl}/api/chat/stream  { message, mode, team_id? }
 *   SSE: event: chunk / tool_call / tool_result / error
 *   答案 = chunk 事件 data.content 的拼接
 *
 * 可通过 Agent 配置改：路径、鉴权、请求字段、响应格式（sse/json）、
 * 事件名、答案/工具调用字段；支持一次性 JSON 接口。
 */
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
    body[req.messageField || 'message'] = prompt;
    if (req.mode && req.modeField) body[req.modeField] = req.mode;
    if (req.teamId && req.teamIdField) body[req.teamIdField] = req.teamId;
    // 每个用例独立会话，避免上下文串味
    if (req.conversationId) {
      body[req.conversationIdField || 'conversationId'] = crypto.randomUUID();
    }
    return body;
  }

  async callApi(prompt) {
    const cfg = resolveAgentConfig(this.config);
    if (!cfg.baseUrl) throw new Error('缺少 Agent 的 baseUrl（或 TESTAGENT_BASE_URL）');

    let token = await resolveToken(cfg);
    const url = apiUrl(cfg.baseUrl, cfg.chatPath || '/api/chat/stream');
    const format = cfg.response.format === 'json' ? 'json' : 'sse';

    const request = () =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: format === 'json' ? 'application/json' : 'text/event-stream',
          ...authHeaders(token),
          ...(cfg.headers || {}),
        },
        body: JSON.stringify(this.buildBody(prompt, cfg)),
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
      throw new Error(`chat ${res.status} (POST ${url}): ${text.slice(0, 300)}`);
    }

    if (format === 'json') {
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`对话接口返回的不是 JSON: ${text.slice(0, 300)}`);
      }
      const answer = getPath(json, cfg.response.answerPath);
      const toolCalls = getPath(json, cfg.response.toolCallsPath);
      const toolResults = getPath(json, cfg.response.toolResultsPath);
      return {
        output: answer === undefined || answer === null ? '' : String(answer),
        metadata: {
          format,
          answerPath: cfg.response.answerPath,
          toolCalls: Array.isArray(toolCalls) ? toolCalls : [],
          toolResults: Array.isArray(toolResults) ? toolResults : [],
          errors: [],
          raw: answer === undefined ? json : undefined,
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
        if (content !== undefined && content !== null) answer += String(content);
      } else if (type === toolCallEvent) toolCalls.push(evt.data);
      else if (type === toolResultEvent) toolResults.push(evt.data);
      else if (type === errorEvent) errors.push(evt.data);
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
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        processLine(buf.slice(0, idx).replace(/\r$/, ''));
        buf = buf.slice(idx + 1);
      }
    }
    if (buf) processLine(buf.replace(/\r$/, ''));
    dispatch();

    return {
      output: answer,
      metadata: { format, toolCalls, toolResults, errors },
    };
  }
};
