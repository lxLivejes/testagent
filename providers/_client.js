const TOKEN_CACHE = new Map();
const LOGIN_INFLIGHT = new Map();

function isObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function stripUndefined(v) {
  if (Array.isArray(v)) return v.map(stripUndefined);
  if (isObject(v)) {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) out[k] = stripUndefined(val);
    }
    return out;
  }
  return v;
}

function deepMerge(base, over) {
  if (!isObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = isObject(v) && isObject(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

/** 内置默认契约：与原有产品行为保持一致 */
function defaultAgentConfig() {
  return {
    baseUrl: process.env.TESTAGENT_BASE_URL || '',
    chatPath: '/api/chat/stream',
    retrievalPath: '/api/ext-kb/search',
    auth: {
      type: '',
      loginPath: '/auth/login',
      username: process.env.TESTAGENT_USERNAME || '',
      password: process.env.TESTAGENT_PASSWORD || '',
      token: process.env.TESTAGENT_TOKEN || '',
    },
    request: {
      messageField: 'message',
      mode: 'api',
      modeField: 'mode',
      teamId: process.env.TESTAGENT_TEAM_ID || '',
      teamIdField: 'team_id',
      extraBody: {},
    },
    response: {
      format: 'sse',
      answerPath: 'answer',
      toolCallsPath: '',
      toolResultsPath: '',
      chunkContentPath: 'content',
      eventNames: {
        chunk: 'chunk',
        toolCall: 'tool_call',
        toolResult: 'tool_result',
        error: 'error',
      },
    },
    headers: {},
    timeoutMs: Number(process.env.AGENT_RESPONSE_TIMEOUT_MS) || 180000,
  };
}

function readEnvConfig() {
  const raw = process.env.EVAL_AGENT_CONFIG;
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * 合并三处配置：内置默认值 → YAML provider.config → runner 注入的 EVAL_AGENT_CONFIG。
 * 后者（页面选择的 Agent）优先；YAML 只保留 mode/timeout 这类旧字段的兼容。
 */
function resolveAgentConfig(config = {}) {
  const yaml = {
    baseUrl: config.baseUrl,
    chatPath: config.chatPath,
    retrievalPath: config.retrievalPath,
    auth: isObject(config.auth)
      ? config.auth
      : {
          type: config.authType,
          loginPath: config.loginPath,
          username: config.username,
          password: config.password,
          token: config.token,
        },
    request: isObject(config.request) ? config.request : { mode: config.mode },
    response: isObject(config.response)
      ? config.response
      : { format: config.format, answerPath: config.answerPath },
    headers: config.headers,
    timeoutMs: config.timeoutMs,
  };

  const merged = deepMerge(
    deepMerge(defaultAgentConfig(), stripUndefined(yaml)),
    stripUndefined(readEnvConfig()),
  );

  merged.baseUrl = String(merged.baseUrl || '').replace(/\/+$/, '');
  for (const key of ['chatPath', 'retrievalPath']) {
    const v = String(merged[key] || '');
    merged[key] = v && !v.startsWith('/') ? `/${v}` : v;
  }
  if (!merged.auth.type) merged.auth.type = merged.auth.token ? 'token' : 'login';
  // 优先级与环境变量一致：AGENT_RESPONSE_TIMEOUT_MS → YAML/Agent 配置 → 180000
  merged.timeoutMs =
    Number(process.env.AGENT_RESPONSE_TIMEOUT_MS) || Number(merged.timeoutMs) || 180000;
  return merged;
}

function apiUrl(baseUrl, p) {
  return `${baseUrl}${p.startsWith('/') ? p : `/${p}`}`;
}

function tokenKey(baseUrl, loginPath, username) {
  return `${baseUrl}|${loginPath || '/auth/login'}|${username || ''}`;
}

/** undici 的 fetch 失败时真正的原因在 cause 里（错误码 + 地址），没有它只能看到「fetch failed」 */
function describeFetchCause(cause) {
  if (!cause) return '';
  // 多地址解析失败会抛 AggregateError，逐个地址拼接
  if (Array.isArray(cause.errors) && cause.errors.length) {
    return cause.errors
      .map((item) => [item && item.code, item && item.message].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('；');
  }
  if (typeof cause === 'string') return cause;
  return [cause.code, cause.message].filter(Boolean).join(' ');
}

/**
 * 包装 fetch：网络层失败时把 cause（ECONNREFUSED / ENOTFOUND / 地址）拼进错误信息，
 * 方便在被测服务挂掉时定位是哪个地址不通。超时（TimeoutError）保持原样，
 * 避免和连接失败混为一谈。
 */
async function fetchWithContext(url, init, label = '请求') {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw err;
    const detail = describeFetchCause(err && err.cause);
    const message = `${label} ${url} 失败${detail ? `：${detail}` : ''}（${err && err.message}）`;
    throw new Error(message, { cause: err });
  }
}

async function login(baseUrl, username, password, loginPath = '/auth/login') {
  if (!username || !password)
    throw new Error('缺少 TESTAGENT_USERNAME / TESTAGENT_PASSWORD（或 Agent 配置里的账号）');
  const key = tokenKey(baseUrl, loginPath, username);
  if (TOKEN_CACHE.has(key)) return TOKEN_CACHE.get(key);
  // 同一账号并发登录会互相顶掉会话，这里只允许一个登录请求在飞
  if (LOGIN_INFLIGHT.has(key)) return LOGIN_INFLIGHT.get(key);

  const task = (async () => {
    const res = await fetchWithContext(
      apiUrl(baseUrl, loginPath),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, channel: 'web' }),
        signal: AbortSignal.timeout(15000),
      },
      '登录请求',
    );
    const text = await res.text();
    if (!res.ok) throw new Error(`登录失败 ${res.status}: ${text.slice(0, 300)}`);
    const json = JSON.parse(text);
    if (!json.access_token) throw new Error('登录响应里没有 access_token');
    TOKEN_CACHE.set(key, json.access_token);
    return json.access_token;
  })();

  LOGIN_INFLIGHT.set(key, task);
  try {
    return await task;
  } finally {
    if (LOGIN_INFLIGHT.get(key) === task) LOGIN_INFLIGHT.delete(key);
  }
}

/** 缓存的 token 失效时清掉，下一次 resolveToken 会重新登录 */
function invalidateToken(cfg) {
  const auth = cfg.auth || {};
  TOKEN_CACHE.delete(tokenKey(cfg.baseUrl, auth.loginPath, auth.username));
}

/** 按 auth.type 取 token；none 返回空串 */
async function resolveToken(cfg) {
  const auth = cfg.auth || {};
  if (auth.type === 'none') return '';
  if (auth.type === 'login') {
    return login(cfg.baseUrl, auth.username, auth.password, auth.loginPath || '/auth/login');
  }
  if (auth.token) return auth.token;
  if (process.env.TESTAGENT_TOKEN) return process.env.TESTAGENT_TOKEN;
  return login(cfg.baseUrl, auth.username, auth.password, auth.loginPath || '/auth/login');
}

function authHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function postJson(baseUrl, p, body, token, timeoutMs = 30000, extraHeaders = {}) {
  const res = await fetchWithContext(
    apiUrl(baseUrl, p),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(token), ...extraHeaders },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    },
    '接口',
  );
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) throw new Error(`${p} ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

/** 单个用例记录的原始流上限；防止 result.json 被长思考流撑爆 */
const MAX_STREAM_CHARS = 512_000;

function createStreamRecorder(limit = MAX_STREAM_CHARS) {
  let text = '';
  let truncated = false;
  return {
    append(chunk) {
      if (truncated) return;
      const value = String(chunk ?? '');
      const remaining = limit - text.length;
      if (value.length > remaining) {
        text += value.slice(0, remaining);
        truncated = true;
      } else {
        text += value;
      }
    },
    result() {
      return { text, truncated };
    },
  };
}

/** 支持 "a.b.0.c" / "$.a.b" 形式的取值路径 */
function getPath(value, p) {
  if (!p) return undefined;
  const parts = String(p)
    .replace(/^\$\.?/, '')
    .split('.')
    .filter(Boolean);
  let cur = value;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

module.exports = {
  resolveAgentConfig,
  resolveToken,
  invalidateToken,
  login,
  postJson,
  authHeaders,
  apiUrl,
  getPath,
  createStreamRecorder,
  fetchWithContext,
};
