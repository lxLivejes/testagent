/**
 * TestAgent-PI HTTP 客户端。
 *
 * - `p8-exec` / `param-query` 在 PI 侧免鉴权，直接调用即可；
 * - 只有环境列表 `GET /api/envs` 需要登录态：用专用服务账号换取 JWT，内存缓存并在 401 时重登一次；
 * - 登录做 single-flight：同一渠道并发登录会互相踢掉会话，必须避免；
 * - PI 返回的 targetDb 含真实密码，这里只保留 code/name/mode/enabled/targetDbType，绝不透传凭据。
 */

import { env } from '../../env.js';

export interface PiClientConfig {
  baseUrl: string;
  username?: string;
  password?: string;
  /** 静态 token 优先于账号密码 */
  staticToken?: string;
  timeoutMs: number;
  /** p8-exec 单次调用超时；发报文链路可能到 60s，默认 90s */
  p8TimeoutMs?: number;
}

export interface PiEnvironment {
  code: string;
  name: string;
  mode: string;
  enabled: boolean;
  /** 环境没配被测库时为 null；配了则返回驱动类型（mysql / oracle / gaussdb） */
  targetDbType: string | null;
}

export class PiError extends Error {
  readonly statusCode: number | undefined;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'PiError';
    this.statusCode = statusCode;
  }
}

function trimBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref?.();
  return controller.signal;
}

function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const headline =
      typeof record.error === 'string' && record.error.trim()
        ? record.error.trim()
        : typeof record.message === 'string' && record.message.trim()
          ? record.message.trim()
          : '';
    const details = Array.isArray(record.details)
      ? record.details.map((item) => String(item)).filter(Boolean)
      : [];
    if (headline || details.length) {
      // p8-exec 的 400 把逐条校验信息放在 details 里，只回 headline 会让配置问题无从排查
      return details.length ? `${headline || 'PI 参数校验失败'}：${details.join('; ')}` : headline;
    }
  }
  return `PI 请求失败（HTTP ${status}）`;
}

/** 只保留前端需要的字段；targetDb 的密码等连接信息不出这一层 */
function toEnvironment(row: unknown): PiEnvironment | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const record = row as Record<string, unknown>;
  const code = typeof record.code === 'string' ? record.code.trim() : '';
  if (!code) return null;

  let targetDbType: string | null = null;
  const targetDb = record.targetDb;
  if (targetDb && typeof targetDb === 'object' && !Array.isArray(targetDb)) {
    const type = (targetDb as Record<string, unknown>).type;
    targetDbType = typeof type === 'string' && type.trim() ? type.trim() : 'mysql';
  }

  return {
    code,
    name: typeof record.name === 'string' && record.name.trim() ? record.name : code,
    mode: typeof record.mode === 'string' ? record.mode : 'p8_exec',
    enabled: record.enabled !== false,
    targetDbType,
  };
}

export interface P8ExecCaseInput {
  case_no: string;
  name?: string;
  coverage_point?: string;
  vars: Record<string, string>;
  sqls?: string[];
  assertions?: Array<{
    path: string;
    op: string;
    value: unknown;
    desc?: string;
  }>;
}

export interface P8ExecBatchInput {
  env_code: string;
  operator?: string;
  tx_code: string;
  report_name?: string;
  expected_total?: number;
  message_template: string;
  stop_on_error?: boolean;
  cases: P8ExecCaseInput[];
}

export interface P8ExecCaseResult {
  case_no: string;
  success: boolean;
  status?: 'PASSED' | 'FAILED' | 'SKIP' | 'ERROR';
  send_duration_ms?: number;
  send_error?: string;
  /** PI 平台注入报文的流水号（同 trace_id）。模板无流水号标签 / 埋数失败时该键缺省 */
  serial_num?: string | null;
  sqls?: string[];
  db?: unknown;
  assertions?: unknown[];
  detail_url?: string;
  error?: string;
}

export interface P8ExecBatchResult {
  success: boolean;
  total: number;
  succeeded?: number;
  failed?: number;
  passed?: number;
  skipped?: number;
  assert_failed?: number;
  errored?: number;
  not_run?: number;
  tx_code?: string;
  report?: unknown;
  results: P8ExecCaseResult[];
}

export interface ParamQueryItem {
  table: string;
  where: Record<string, string | number | boolean | null>;
  select_col: string[];
}

export interface ParamQueryResult {
  table: string;
  select_col: string[];
  row_count: number;
  rows: Record<string, unknown>[];
  error?: string;
}

export interface ParamQueryResponse {
  success: boolean;
  results: ParamQueryResult[];
}

export interface PiClient {
  listEnvironments(): Promise<PiEnvironment[]>;
  /** 批量接口；P8 运行时每次只传一条，但保留批量形状方便以后整集提交 */
  p8ExecBatch(
    input: P8ExecBatchInput,
    options?: { timeoutMs?: number },
  ): Promise<P8ExecBatchResult>;
  /** 只读查被测库；免鉴权，话术轮询使用 */
  paramQuery(
    input: { env_code: string; operator?: string; queries: ParamQueryItem[] },
    options?: { timeoutMs?: number },
  ): Promise<ParamQueryResponse>;
}

export function createPiClient(config: PiClientConfig, fetchImpl: typeof fetch = fetch): PiClient {
  const baseUrl = trimBaseUrl(config.baseUrl);
  let token: { value: string; expiresAt: number } | null = null;
  let loginPromise: Promise<string> | null = null;

  async function login(): Promise<string> {
    if (loginPromise) return loginPromise;

    loginPromise = (async () => {
      if (config.staticToken) {
        token = { value: config.staticToken, expiresAt: Number.MAX_SAFE_INTEGER };
        return config.staticToken;
      }
      if (!config.username || !config.password) {
        throw new PiError('PI 未配置服务账号（PI_API_USERNAME / PI_API_PASSWORD）');
      }

      const res = await fetchImpl(endpoint(baseUrl, '/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: config.username, password: config.password }),
        signal: timeoutSignal(config.timeoutMs),
      });
      const body = (await res.json().catch(() => null)) as {
        access_token?: unknown;
        expires_in?: unknown;
      } | null;
      if (!res.ok || !body || typeof body.access_token !== 'string') {
        throw new PiError(errorMessage(body, res.status), res.status);
      }

      // 提前 60 秒过期，避免请求发出途中 token 失效
      const expiresIn = Number(body.expires_in);
      const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 0;
      token = {
        value: body.access_token,
        expiresAt: Date.now() + Math.max(0, ttl - 60_000),
      };
      return body.access_token;
    })().finally(() => {
      loginPromise = null;
    });

    return loginPromise;
  }

  async function getToken(): Promise<string> {
    if (token && token.expiresAt > Date.now()) return token.value;
    return login();
  }

  async function authedGet(path: string): Promise<Response> {
    const request = async (): Promise<Response> => {
      const current = await getToken();
      return fetchImpl(endpoint(baseUrl, path), {
        method: 'GET',
        headers: { Authorization: `Bearer ${current}` },
        signal: timeoutSignal(config.timeoutMs),
      });
    };

    let res = await request();
    if (res.status === 401) {
      // 会话被顶掉 / 过期：清掉缓存重登一次，仍失败则交给调用方
      token = null;
      res = await request();
    }
    return res;
  }

  return {
    async p8ExecBatch(
      input: P8ExecBatchInput,
      options: { timeoutMs?: number } = {},
    ): Promise<P8ExecBatchResult> {
      // p8-exec 免鉴权，和 param-query 一样直接 POST；不能带登录 token，避免依赖会话
      const res = await fetchImpl(endpoint(baseUrl, '/api/p8-exec'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: timeoutSignal(options.timeoutMs ?? config.p8TimeoutMs ?? 90_000),
      });
      const body = (await res.json().catch(() => null)) as P8ExecBatchResult | null;
      if (!res.ok || !body || !Array.isArray(body.results)) {
        throw new PiError(errorMessage(body, res.status), res.status);
      }
      return body;
    },

    async paramQuery(
      input: { env_code: string; operator?: string; queries: ParamQueryItem[] },
      options: { timeoutMs?: number } = {},
    ): Promise<ParamQueryResponse> {
      const res = await fetchImpl(endpoint(baseUrl, '/api/param-query'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: timeoutSignal(options.timeoutMs ?? config.timeoutMs),
      });
      const body = (await res.json().catch(() => null)) as ParamQueryResponse | null;
      if (!res.ok || !body || !Array.isArray(body.results)) {
        throw new PiError(errorMessage(body, res.status), res.status);
      }
      return body;
    },

    async listEnvironments(): Promise<PiEnvironment[]> {
      const res = await authedGet('/api/envs?mode=p8_exec&enabled=true');
      const body = (await res.json().catch(() => null)) as {
        success?: unknown;
        data?: unknown;
      } | null;
      if (!res.ok || !body || body.success !== true || !Array.isArray(body.data)) {
        throw new PiError(errorMessage(body, res.status), res.status);
      }
      return body.data
        .map(toEnvironment)
        .filter((item): item is PiEnvironment => item !== null && item.enabled);
    },
  };
}

export function piConfigFromEnv(): PiClientConfig | null {
  // p8-exec / param-query 免鉴权，只要 base URL 就能用；环境列表会在 login() 时要求账号
  if (!env.PI_API_BASE_URL) return null;
  return {
    baseUrl: env.PI_API_BASE_URL,
    username: env.PI_API_USERNAME,
    password: env.PI_API_PASSWORD,
    staticToken: env.PI_API_TOKEN,
    timeoutMs: env.PI_HTTP_TIMEOUT_MS,
    p8TimeoutMs: env.PI_P8_TIMEOUT_MS,
  };
}

let singleton: PiClient | null | undefined;

/** 惰性创建；未配置时返回 null，由路由层转成 503 */
export function getPiClient(): PiClient | null {
  if (singleton === undefined) {
    const config = piConfigFromEnv();
    singleton = config ? createPiClient(config) : null;
  }
  return singleton;
}

/** 测试用：替换/清空单例，避免测试之间互相污染 */
export function setPiClientForTests(client: PiClient | null): void {
  singleton = client;
}
