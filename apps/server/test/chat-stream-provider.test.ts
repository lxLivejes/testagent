import { afterEach, describe, expect, it, vi } from 'vitest';
import providerModule from '../../../providers/chat-stream.js';

const ChatStreamProvider =
  (providerModule as unknown as { default?: unknown }).default ?? providerModule;

const BASE_CONFIG = {
  baseUrl: 'http://agent.local',
  chatPath: '/api/chat/stream',
  auth: { type: 'none' },
  response: { format: 'sse' },
};

/** 部分接口不在事件之间加空行，每行一条完整 data JSON */
function typedStream(events: unknown[], blank = false): string {
  return events.map((event) => `data:${JSON.stringify(event)}${blank ? '\n\n' : '\n'}`).join('');
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.EVAL_AGENT_CONFIG;
});

describe('chat-stream provider', () => {
  it('识别 data.type：只拼接 answer 的 delta，忽略 thinking，且 mode 留空不发送', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        typedStream([
          {
            delta: '[master_agent] 先想一想',
            id: 'master_agent:text',
            type: 'thinking',
            done: false,
          },
          { delta: '你好！', id: 'master_agent:text', type: 'thinking', done: false },
          {
            delta: '\n_one_Agent 调用工具: list_files\n',
            id: 'one_agent:tool:call_1',
            type: 'thinking',
            done: false,
          },
          {
            delta: '[one_agent 调用工具: load_skill_through_path]',
            id: 'one_agent:tool:call_2',
            type: 'thinking',
            done: false,
          },
          { delta: '你好，', id: 'answer:text', type: 'answer', done: false },
          { delta: '我是助手。', id: 'answer:text', type: 'answer', done: true },
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({
      id: 'chat-test',
      config: {
        ...BASE_CONFIG,
        request: { mode: '', conversationId: true },
      },
    });
    const result = await provider.callApi('你好');

    expect(result.output).toBe('你好，我是助手。');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://agent.local/api/chat/stream');
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
    expect(body.message).toBe('你好');
    // mode=api 会改变目标接口的回答风格，留空时必须不发送
    expect(body).not.toHaveProperty('mode');
    expect(String(body.conversationId)).toMatch(/^[0-9a-f-]{36}$/);

    // thinking 文本里的工具调用转成 metadata.toolCalls（流里没有参数）
    expect(result.metadata.toolCalls).toEqual([
      { id: 'one_agent:tool:call_1', name: 'list_files', args: {} },
      { id: 'one_agent:tool:call_2', name: 'load_skill_through_path', args: {} },
    ]);
    // 请求体与原始流写入 metadata，供运行详情回看
    expect(result.metadata.url).toBe('http://agent.local/api/chat/stream');
    expect(result.metadata.request).toMatchObject({ message: '你好' });
    expect(result.metadata.responseStatus).toBe(200);
    expect(result.metadata.stream).toContain('调用工具: list_files');
    expect(result.metadata.streamTruncated).toBe(false);
  });

  it('兼容标准 SSE：event: chunk + content 仍按原口径拼接', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          'event: chunk\ndata: {"content":"你好"}\n\nevent: chunk\ndata: {"content":"世界"}\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: BASE_CONFIG });
    const result = await provider.callApi('问题');

    expect(result.output).toBe('你好世界');
  });
});

describe('chat-stream provider 网络错误', () => {
  /** undici 的 fetch 失败时，真实原因（错误码 + 地址）只在 cause 里 */
  function fetchFailed(message: string, code: string): TypeError {
    const cause = Object.assign(new Error(message), { code });
    return Object.assign(new TypeError('fetch failed'), { cause });
  }

  it('对话接口不可达时，错误信息带上 URL 与 cause 地址', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(fetchFailed('connect ECONNREFUSED 10.0.0.1:8080', 'ECONNREFUSED')),
    );

    const provider = new ChatStreamProvider({ id: 'chat-test', config: BASE_CONFIG });

    await expect(provider.callApi('你好')).rejects.toThrow(
      /对话接口 http:\/\/agent\.local\/api\/chat\/stream 失败：ECONNREFUSED connect ECONNREFUSED 10\.0\.0\.1:8080（fetch failed）/,
    );
  });

  it('登录接口不可达时，错误信息带上登录地址与 cause', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(fetchFailed('connect ECONNREFUSED 10.0.0.2:8080', 'ECONNREFUSED')),
    );

    const provider = new ChatStreamProvider({
      id: 'chat-test',
      config: {
        baseUrl: 'http://login-down.local',
        chatPath: '/api/chat/stream',
        auth: { type: 'login', username: 'tester', password: 'secret' },
        response: { format: 'sse' },
      },
    });

    await expect(provider.callApi('你好')).rejects.toThrow(
      /登录请求 http:\/\/login-down\.local\/auth\/login 失败：ECONNREFUSED connect ECONNREFUSED 10\.0\.0\.2:8080（fetch failed）/,
    );
  });
});
