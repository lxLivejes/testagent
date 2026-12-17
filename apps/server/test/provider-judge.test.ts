import { afterEach, describe, expect, it, vi } from 'vitest';
import providerModule from '../../../providers/agui-stream.js';
import chatProviderModule from '../../../providers/chat-stream.js';

const AguiStreamProvider =
  (providerModule as unknown as { default?: unknown }).default ?? providerModule;
const ChatStreamProvider =
  (chatProviderModule as unknown as { default?: unknown }).default ?? chatProviderModule;

const AGENT_CONFIG = {
  baseUrl: 'http://agent.local',
  chatPath: '/agui/run',
  auth: { type: 'none' },
  response: { format: 'agui' },
};

const JUDGE_CONTEXT = { vars: { expected_script: '请先确认身份，再提供还款方案' } };

/** 带分析前言与正文标记的 AG-UI 回复；前言里的「减免」是合规声明的否定句 */
function sseBodyWithScript(): string {
  const events = [
    {
      type: 'TEXT_MESSAGE_CONTENT',
      delta:
        '**客户概况**\n全程不涉及任何减免、停催承诺。\n\n**推荐话术**\n【话术正文】\n您好，请尽快全额还款。\n【话术正文结束】',
    },
    {
      type: 'TOOL_CALL_RESULT',
      toolCallId: 't1',
      content: JSON.stringify({ context: { strategy: { mustNotInclude: ['减免'] } } }),
    },
    { type: 'RUN_FINISHED' },
  ];
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

/** 模拟一次 AG-UI 运行：回答 + 带策略的 tool result + 结束事件 */
function sseBody(): string {
  const events = [
    { type: 'TEXT_MESSAGE_CONTENT', delta: '请先确认身份，再提供还款方案。' },
    {
      type: 'TOOL_CALL_RESULT',
      toolCallId: 't1',
      content: JSON.stringify({ context: { strategy: { mustConfirmIdentity: true } } }),
    },
    { type: 'RUN_FINISHED' },
  ];
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

function stubFetch(judgeResponse: string) {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(sseBody(), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    )
    .mockResolvedValueOnce(new Response(judgeResponse, { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** 对话 SSE 事件流；每行一条 data JSON，空行分隔事件 */
function chatSseBody(events: unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of [
    'JUDGE_API_BASE_URL',
    'JUDGE_API_KEY',
    'JUDGE_MODEL',
    'JUDGE_TIMEOUT_MS',
    'JUDGE_BASE_URL',
    'COLLECTION_BASE_URL',
    'EVAL_AGENT_CONFIG',
    'EVAL_JUDGE_PROMPT',
    'EVAL_SCRIPT_STRATEGIES',
  ]) {
    delete process.env[key];
  }
});

describe('agui provider 正文提取', () => {
  it('只评估【话术正文】，分析前言保留在 metadata.rawOutput', async () => {
    process.env.JUDGE_BASE_URL = 'http://judge-service.local';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(sseBodyWithScript(), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { score: 80, passed: true } }), {
          status: 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });
    const result = await provider.callApi('测试问题', JUDGE_CONTEXT);

    // 断言拿到的 output 不含前言，否定句里的禁用词不会误伤
    expect(result.output).toBe('您好，请尽快全额还款。');
    expect(result.metadata.script).toBe('您好，请尽快全额还款。');
    expect(result.metadata.rawOutput).toContain('不涉及任何减免、停催承诺');

    // judge 评估的也是正文，而不是整段模型输出
    const [, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const judgeBody = JSON.parse(String(judgeInit.body)) as { actual: string };
    expect(judgeBody.actual).toBe('您好，请尽快全额还款。');
  });

  it('没有正文标记时回退完整回复', async () => {
    process.env.JUDGE_BASE_URL = 'http://judge-service.local';
    stubFetch(JSON.stringify({ success: true, data: { score: 70, passed: true } }));

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });
    const result = await provider.callApi('测试问题', JUDGE_CONTEXT);

    expect(result.output).toBe('请先确认身份，再提供还款方案。');
    expect(result.metadata.rawOutput).toBe(result.output);
  });
});

describe('agui provider LLM judge', () => {
  it('配置 OpenAI 兼容接口时直连 /chat/completions 并解析评分', async () => {
    process.env.JUDGE_API_BASE_URL = 'https://judge.local/v2/';
    process.env.JUDGE_API_KEY = 'sk-test';
    process.env.JUDGE_MODEL = 'spark-x2.6-4B';

    const fetchMock = stubFetch(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '```json\n{"score": 88, "passed": true, "dimensions": {"script": 90}, "reason": "ok"}\n```',
            },
          },
        ],
      }),
    );

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });
    const result = await provider.callApi('测试问题', JUDGE_CONTEXT);

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://agent.local/agui/run');
    const [judgeUrl, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(String(judgeUrl)).toBe('https://judge.local/v2/chat/completions');
    expect((judgeInit.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    // 密钥只走请求头，不进入请求体
    expect(String(judgeInit.body)).not.toContain('sk-test');
    expect(result.metadata.judge).toEqual({
      score: 88,
      passed: true,
      dimensions: { script: 90 },
      reason: 'ok',
    });
  });

  it('EVAL_JUDGE_PROMPT 覆盖内置系统提示词', async () => {
    process.env.JUDGE_API_BASE_URL = 'https://judge.local/v1';
    process.env.JUDGE_API_KEY = 'sk-test';
    process.env.JUDGE_MODEL = 'judge-model';
    process.env.EVAL_JUDGE_PROMPT = '你是自定义评审员，只输出 JSON。';

    const fetchMock = stubFetch(
      JSON.stringify({ choices: [{ message: { content: '{"score": 90}' } }] }),
    );

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });
    await provider.callApi('测试问题', JUDGE_CONTEXT);

    const [, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(String(judgeInit.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]).toEqual({
      role: 'system',
      content: '你是自定义评审员，只输出 JSON。',
    });
  });

  it('未配置 OpenAI 直连时回退外部 /api/judge', async () => {
    process.env.JUDGE_BASE_URL = 'http://judge-service.local';

    const fetchMock = stubFetch(
      JSON.stringify({ success: true, data: { score: 70, passed: true } }),
    );

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });
    const result = await provider.callApi('测试问题', JUDGE_CONTEXT);

    expect(String(fetchMock.mock.calls[1]?.[0])).toBe('http://judge-service.local/api/judge');
    expect(result.metadata.judge).toEqual({ score: 70, passed: true });
  });
});

describe('chat-stream provider LLM judge', () => {
  const CHAT_CONFIG = {
    baseUrl: 'http://agent.local',
    chatPath: '/api/chat/stream',
    auth: { type: 'none' },
    response: { format: 'sse' },
  };

  it('SSE 通路带 expected_script 时调用共用 judge 并透传产品策略', async () => {
    process.env.JUDGE_API_BASE_URL = 'https://judge.local/v1';
    process.env.JUDGE_API_KEY = 'sk-test';
    process.env.JUDGE_MODEL = 'judge-model';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          chatSseBody([
            { type: 'tool_result', context: { strategy: { mustConfirmIdentity: true } } },
            { type: 'answer', delta: '请先确认身份，再提供还款方案。' },
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"score": 77, "passed": true, "reason": "ok"}' } }],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: CHAT_CONFIG });
    const result = await provider.callApi('测试问题', JUDGE_CONTEXT);

    expect(result.metadata.judge).toEqual({
      score: 77,
      passed: true,
      dimensions: {},
      reason: 'ok',
    });
    const [judgeUrl, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(String(judgeUrl)).toBe('https://judge.local/v1/chat/completions');
    const body = JSON.parse(String(judgeInit.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const payload = JSON.parse(body.messages[1]?.content ?? '{}') as {
      actual: string;
      strategy: unknown;
    };
    expect(payload.actual).toBe('请先确认身份，再提供还款方案。');
    // 工具结果里的 context.strategy 与 AG-UI 同口径透传给 judge
    expect(payload.strategy).toEqual({ mustConfirmIdentity: true });
  });

  it('没有 expected_script 时不调用 judge', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(chatSseBody([{ type: 'answer', delta: '普通回答' }]), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: CHAT_CONFIG });
    const result = await provider.callApi('问题');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.metadata.judge).toBeNull();
  });

  it('四维评分：综合分取四维平均，并按用例标签下发客户策略指标', async () => {
    process.env.JUDGE_API_BASE_URL = 'https://judge.local/v1';
    process.env.JUDGE_API_KEY = 'sk-test';
    process.env.JUDGE_MODEL = 'judge-model';
    process.env.EVAL_SCRIPT_STRATEGIES = JSON.stringify([
      {
        customerTag: '套贷骗贷',
        indicators: [
          { name: '催收类型', value: '电话（适用）、上门（适用）、诉讼（主要）' },
          { name: '施压强度', value: '强硬施压' },
          { name: '还款引导策略', value: '全额还款/法务处置' },
          { name: '关键施压点', value: '征信+法律后果+诉讼' },
        ],
      },
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(chatSseBody([{ type: 'answer', delta: '请尽快全额还款。' }]), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    score: 10,
                    passed: true,
                    dimensions: {
                      opening: 80,
                      pressure_point: 60,
                      repayment_guidance: 90,
                      objection_handling: 70,
                    },
                    reason: '整体合格',
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: CHAT_CONFIG });
    const result = await provider.callApi('问题', {
      vars: {
        expected_script: '请通过官方渠道还款。',
        case_tags: JSON.stringify(['collection-agent', '套贷骗贷']),
      },
    });

    // 四维齐全时忽略模型自报 score，固定取等权平均：(80+60+90+70)/4 = 75
    expect(result.metadata.judge).toEqual({
      score: 75,
      passed: true,
      dimensions: {
        opening: 80,
        pressure_point: 60,
        repayment_guidance: 90,
        objection_handling: 70,
      },
      reason: '整体合格',
    });
    const [, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(String(judgeInit.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const payload = JSON.parse(body.messages[1]?.content ?? '{}') as {
      customer_tag: string;
      customer_strategy: Array<{ name: string; value: string }>;
      strategy: unknown;
    };
    expect(payload.customer_tag).toBe('套贷骗贷');
    expect(payload.customer_strategy).toEqual([
      { name: '催收类型', value: '电话（适用）、上门（适用）、诉讼（主要）' },
      { name: '施压强度', value: '强硬施压' },
      { name: '还款引导策略', value: '全额还款/法务处置' },
      { name: '关键施压点', value: '征信+法律后果+诉讼' },
    ]);
    // SSE 未提供产品策略时仍传空对象，保持旧口径
    expect(payload.strategy).toEqual({});
  });

  it('用例标签未命中策略配置时不下发客户策略字段', async () => {
    process.env.JUDGE_API_BASE_URL = 'https://judge.local/v1';
    process.env.JUDGE_API_KEY = 'sk-test';
    process.env.JUDGE_MODEL = 'judge-model';
    process.env.EVAL_SCRIPT_STRATEGIES = JSON.stringify([
      { customerTag: '套贷骗贷', indicators: [{ name: '施压强度', value: '强硬施压' }] },
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(chatSseBody([{ type: 'answer', delta: '请尽快还款。' }]), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{"score": 66, "reason": "ok"}' } }] }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: CHAT_CONFIG });
    await provider.callApi('问题', {
      vars: {
        expected_script: '请通过官方渠道还款。',
        case_tags: JSON.stringify(['完全失联']),
      },
    });

    const [, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(String(judgeInit.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const payload = JSON.parse(body.messages[1]?.content ?? '{}') as Record<string, unknown>;
    expect(payload).not.toHaveProperty('customer_tag');
    expect(payload).not.toHaveProperty('customer_strategy');
  });
});

describe('agui provider 客户策略匹配', () => {
  it('用例标签命中客户策略时即使工具结果没有策略也触发 judge', async () => {
    process.env.JUDGE_BASE_URL = 'http://judge-service.local';
    process.env.EVAL_SCRIPT_STRATEGIES = JSON.stringify([
      {
        customerTag: '套贷骗贷',
        indicators: [{ name: '施压强度', value: '强硬施压' }],
      },
    ]);
    const sse = [{ type: 'TEXT_MESSAGE_CONTENT', delta: '请尽快还款。' }, { type: 'RUN_FINISHED' }]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join('');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { score: 80, passed: true } }), {
          status: 200,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });
    const result = await provider.callApi('测试问题', {
      vars: {
        expected_script: '期望话术',
        case_tags: JSON.stringify(['套贷骗贷']),
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, judgeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    const body = JSON.parse(String(judgeInit.body)) as {
      customer_tag: string;
      customer_strategy: Array<{ name: string; value: string }>;
      strategy: unknown;
    };
    expect(body.customer_tag).toBe('套贷骗贷');
    expect(body.customer_strategy).toEqual([{ name: '施压强度', value: '强硬施压' }]);
    expect(body.strategy).toEqual({});
    expect(result.metadata.judge).toEqual({ score: 80, passed: true });
  });
});

describe('provider 网络错误原因', () => {
  /** undici 的 fetch 失败时，真实原因（错误码 + 地址）只在 cause 里 */
  function fetchFailed(message: string, code: string): TypeError {
    const cause = Object.assign(new Error(message), { code });
    return Object.assign(new TypeError('fetch failed'), { cause });
  }

  it('AG-UI 接口不可达时，错误信息带上 URL 与 cause 地址', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(fetchFailed('connect ECONNREFUSED 10.0.0.3:9000', 'ECONNREFUSED')),
    );

    const provider = new AguiStreamProvider({ id: 'agui-test', config: AGENT_CONFIG });

    await expect(provider.callApi('问题')).rejects.toThrow(
      /AG-UI 接口 http:\/\/agent\.local\/agui\/run 失败：ECONNREFUSED connect ECONNREFUSED 10\.0\.0\.3:9000（fetch failed）/,
    );
  });

  it('judge 接口不可达时，metadata.judge.error 带上 URL 与 cause 地址', async () => {
    process.env.JUDGE_BASE_URL = 'http://judge-down.local';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(chatSseBody([{ type: 'answer', delta: '请先确认身份。' }]), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
      .mockRejectedValueOnce(fetchFailed('connect ECONNREFUSED 10.0.0.4:7000', 'ECONNREFUSED'));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({
      id: 'chat-test',
      config: {
        baseUrl: 'http://agent.local',
        chatPath: '/api/chat/stream',
        auth: { type: 'none' },
        response: { format: 'sse' },
      },
    });
    const result = await provider.callApi('问题', JUDGE_CONTEXT);

    // judge 失败不抛出，原因写进 metadata 供分析阶段展示
    expect(result.metadata.judge.error).toContain(
      'judge 接口 http://judge-down.local/api/judge 失败：ECONNREFUSED connect ECONNREFUSED 10.0.0.4:7000',
    );
  });
});
