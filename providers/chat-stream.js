const {
  resolveAgentConfig,
  resolveToken,
  invalidateToken,
  authHeaders,
  apiUrl,
  getPath,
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
  try {
    return { event, data: JSON.parse(raw) };
  } catch {
    return { event, data: raw };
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
      throw new Error(`chat ${res.status}: ${text.slice(0, 300)}`);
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

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const evt = parseBlock(buf.slice(0, idx));
        buf = buf.slice(idx + 2);
        if (!evt) continue;
        if (evt.event === chunkEvent) {
          const content = getPath(evt.data, cfg.response.chunkContentPath || 'content');
          if (content !== undefined && content !== null) answer += String(content);
          else if (typeof evt.data === 'string') answer += evt.data;
        } else if (evt.event === toolCallEvent) toolCalls.push(evt.data);
        else if (evt.event === toolResultEvent) toolResults.push(evt.data);
        else if (evt.event === errorEvent) errors.push(evt.data);
      }
    }

    return {
      output: answer,
      metadata: { format, toolCalls, toolResults, errors },
    };
  }
};
