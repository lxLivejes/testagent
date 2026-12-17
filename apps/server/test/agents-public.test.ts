import { describe, expect, it } from 'vitest';
import { AgentInputSchema } from '@testagent/shared';
import { toPublicAgent } from '../src/modules/agents/service';

describe('Agent 对外映射', () => {
  it('返回 hasPassword / hasToken，但不回显密码和 token', () => {
    const row = {
      id: 'agent-1',
      name: '本地 Agent',
      config: {
        baseUrl: 'http://127.0.0.1:3000',
        chatPath: '/api/chat/stream',
        retrievalPath: '/api/ext-kb/search',
        auth: {
          type: 'login',
          loginPath: '/auth/login',
          username: 'tester',
          password: 'secret',
          token: 'token-value',
        },
        response: { format: 'sse' },
      },
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
    };

    const pub = toPublicAgent(row as Parameters<typeof toPublicAgent>[0]);
    expect(pub.hasPassword).toBe(true);
    expect(pub.hasToken).toBe(true);
    expect(pub.config.auth).not.toHaveProperty('password');
    expect(pub.config.auth).not.toHaveProperty('token');
    expect(JSON.stringify(pub)).not.toContain('secret');
    expect(JSON.stringify(pub)).not.toContain('token-value');
    // 旧配置没有 kind，对外按对话 API 返回
    expect(pub.config.kind).toBe('chat');
  });
});

describe('Agent 类型校验', () => {
  it('单轮 LLM 允许暂不填 Base URL', () => {
    const input = AgentInputSchema.parse({ name: 'LLM Agent', config: { kind: 'llm' } });
    expect(input.config.kind).toBe('llm');
    expect(input.config.baseUrl).toBeUndefined();
  });

  it('对话 API 必须填 Base URL', () => {
    expect(() => AgentInputSchema.parse({ name: 'Chat Agent', config: { kind: 'chat' } })).toThrow(
      /Base URL/,
    );
  });

  it('自定义请求字段：字段必填且 trim，值允许为空，备注可选', () => {
    const input = AgentInputSchema.parse({
      name: 'Chat Agent',
      config: {
        kind: 'chat',
        baseUrl: 'http://127.0.0.1:3000',
        request: {
          customFields: [
            { field: ' team_id ', value: '42' },
            { field: 'empty', value: '', remark: ' 备注 ' },
          ],
        },
      },
    });
    expect(input.config.request?.customFields).toEqual([
      { field: 'team_id', value: '42' },
      { field: 'empty', value: '', remark: '备注' },
    ]);

    expect(() =>
      AgentInputSchema.parse({
        name: 'Chat Agent',
        config: {
          kind: 'chat',
          baseUrl: 'http://127.0.0.1:3000',
          request: { customFields: [{ field: '  ', value: 'x' }] },
        },
      }),
    ).toThrow(/字段必填/);
  });

  it('P8 Agent 必须选择 PI 执行环境，并带默认轮询参数', () => {
    expect(() => AgentInputSchema.parse({ name: 'P8 Agent', config: { kind: 'p8' } })).toThrow(
      /执行环境/,
    );

    const input = AgentInputSchema.parse({
      name: 'P8 Agent',
      config: { kind: 'p8', p8: { envCode: 'SIT' } },
    });
    expect(input.config.kind).toBe('p8');
    expect(input.config.p8).toEqual({
      envCode: 'SIT',
      verify: { intervalMs: 10_000, timeoutMs: 600_000 },
    });
  });

  it('P8 Agent 可单独配置话术环境，留空表示为 undefined', () => {
    const withScript = AgentInputSchema.parse({
      name: 'P8 Agent',
      config: { kind: 'p8', p8: { envCode: 'SIT', scriptEnvCode: 'SCRIPT' } },
    });
    expect(withScript.config.p8?.scriptEnvCode).toBe('SCRIPT');

    const fallback = AgentInputSchema.parse({
      name: 'P8 Agent',
      config: { kind: 'p8', p8: { envCode: 'SIT', scriptEnvCode: '   ' } },
    });
    expect(fallback.config.p8?.scriptEnvCode).toBeUndefined();
  });

  it('P8 Agent 对外映射保留 kind/envCode，不回显任何连接信息', () => {
    const row = {
      id: 'agent-p8',
      name: 'P8 Agent',
      config: { kind: 'p8', p8: { envCode: 'SIT' }, auth: { type: 'none' } },
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
    };
    const pub = toPublicAgent(row as Parameters<typeof toPublicAgent>[0]);
    expect(pub.config.kind).toBe('p8');
    expect(pub.config.p8?.envCode).toBe('SIT');
    expect(pub.hasPassword).toBe(false);
    expect(pub.hasToken).toBe(false);
  });
});
