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
  delete process.env.EVAL_SCRIPT_FIELDS;
});

describe('chat-stream provider', () => {
  it('识别 data.type：只拼接 answer 的 delta，忽略 thinking，默认不发送 mode', async () => {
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
        request: { conversationId: true },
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
    // 不再内置 mode，未配置自定义字段时不发送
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

  it('自定义请求字段与 message 同级写入，message 优先，备注不下发', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response('event: chunk\ndata: {"content":"好"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({
      id: 'chat-test',
      config: {
        ...BASE_CONFIG,
        request: {
          extraBody: { inherited: 'keep' },
          customFields: [
            { field: 'team_id', value: '42', remark: '团队' },
            { field: 'empty', value: '' },
            { field: 'message', value: '被覆盖' },
            { field: '   ', value: 'skip' },
          ],
        },
      },
    });
    await provider.callApi('真实问题');

    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
    expect(body).toEqual({ inherited: 'keep', team_id: '42', empty: '', message: '真实问题' });
  });

  it('自定义字段值以 { 或 [ 开头时按 JSON 解析，解析失败或普通值保持字符串', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response('event: chunk\ndata: {"content":"好"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({
      id: 'chat-test',
      config: {
        ...BASE_CONFIG,
        request: {
          customFields: [
            { field: 'tags', value: '[]' },
            { field: 'pairs', value: '  [1, {"a": true}]  ' },
            { field: 'filter', value: '{"status":"open","ids":[1,2]}' },
            { field: 'broken', value: '{not json}' },
            { field: 'brokenArray', value: '[1,' },
            { field: 'plain', value: 'hello' },
            { field: 'quoted', value: '"text"' },
            { field: 'empty', value: '' },
          ],
        },
      },
    });
    await provider.callApi('问题');

    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
    expect(body).toEqual({
      tags: [],
      pairs: [1, { a: true }],
      filter: { status: 'open', ids: [1, 2] },
      broken: '{not json}',
      brokenArray: '[1,',
      plain: 'hello',
      quoted: '"text"',
      empty: '',
      message: '问题',
    });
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

  it('delta 中的 JSON 按配置字段顺序拼接话术，原文存入 metadata.rawOutput', async () => {
    process.env.EVAL_SCRIPT_FIELDS = JSON.stringify([
      { field: 'coll1', remark: '第一段' },
      { field: 'coll2' },
      { field: 'coll3' },
    ]);
    const payload = JSON.stringify({
      custid: '1234',
      name: '1234',
      coll1: '第一段，',
      coll2: '第二段，',
      coll3: '第三段。',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        typedStream([
          { delta: '先分析一下 {"ignore":true}', id: 'master_agent:text', type: 'thinking' },
          { delta: payload.slice(0, 20), id: 'answer:text', type: 'answer' },
          { delta: payload.slice(20), id: 'answer:text', type: 'answer' },
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: BASE_CONFIG });
    const result = await provider.callApi('问题');

    expect(result.output).toBe('第一段，第二段，第三段。');
    expect(result.metadata.rawOutput).toBe(payload);
    expect(result.metadata.scriptExtract).toEqual({
      configured: true,
      fields: ['coll1', 'coll2', 'coll3'],
      extracted: true,
      missingFields: [],
    });
  });

  it('支持 4 个以上字段、JSON 前后说明文字与对象形态的 delta', async () => {
    process.env.EVAL_SCRIPT_FIELDS = JSON.stringify([
      { field: 'coll1' },
      { field: 'coll2' },
      { field: 'coll3' },
      { field: 'coll4' },
      { field: 'coll5' },
    ]);
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        typedStream([
          { delta: '说明文字\n```json\n', type: 'answer' },
          {
            delta: { coll5: '五', coll4: '四', coll3: '三', coll2: '二', coll1: '一' },
            type: 'answer',
          },
          { delta: '\n```\n结束', type: 'answer' },
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: BASE_CONFIG });
    const result = await provider.callApi('问题');

    expect(result.output).toBe('一二三四五');
  });

  it('多个 JSON 对象时优先取包含配置字段的对象，字段缺失按空串跳过', async () => {
    process.env.EVAL_SCRIPT_FIELDS = JSON.stringify([
      { field: 'coll1' },
      { field: 'coll2' },
      { field: 'coll3' },
    ]);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          typedStream([
            { delta: '{"other":1}\n{"coll2":"第二段","coll1":"第一段"}', type: 'answer' },
          ]),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: BASE_CONFIG });
    const result = await provider.callApi('问题');

    expect(result.output).toBe('第一段第二段');
    expect(result.metadata.scriptExtract.missingFields).toEqual(['coll3']);
  });

  it('提取不到 JSON 时回退原文并记录原因', async () => {
    process.env.EVAL_SCRIPT_FIELDS = JSON.stringify([{ field: 'coll1' }]);
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response('event: chunk\ndata: {"content":"普通文本回复"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new ChatStreamProvider({ id: 'chat-test', config: BASE_CONFIG });
    const result = await provider.callApi('问题');

    expect(result.output).toBe('普通文本回复');
    expect(result.metadata.scriptExtract).toMatchObject({
      configured: true,
      extracted: false,
      error: '未找到可解析的 JSON',
    });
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
