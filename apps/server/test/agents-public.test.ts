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
});
