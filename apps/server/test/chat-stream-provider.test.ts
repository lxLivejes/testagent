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
