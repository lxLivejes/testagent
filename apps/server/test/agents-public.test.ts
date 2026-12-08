import { describe, expect, it } from 'vitest';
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
  });
});
