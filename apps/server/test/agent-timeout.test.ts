import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfig } from '@testagent/shared';
import { env } from '../src/env';
import { resolveAgentTimeout } from '../src/modules/runs/config';

const originalEnvTimeout = env.AGENT_RESPONSE_TIMEOUT_MS;

/** Agent 配置里的 timeoutMs 可省略：历史配置或未经过 Zod 默认值固化的数据 */
function agentConfig(timeoutMs?: number): AgentConfig {
  return {
    response: { format: 'sse', ...(timeoutMs === undefined ? {} : { timeoutMs }) },
  } as unknown as AgentConfig;
}

afterEach(() => {
  env.AGENT_RESPONSE_TIMEOUT_MS = originalEnvTimeout;
});

describe('Agent 评测超时解析', () => {
  it('环境变量优先于 Agent 配置', () => {
    env.AGENT_RESPONSE_TIMEOUT_MS = 120000;
    expect(resolveAgentTimeout(agentConfig(1000))).toBe(120000);
  });

  it('未设置环境变量时使用 Agent 配置', () => {
    env.AGENT_RESPONSE_TIMEOUT_MS = undefined;
    expect(resolveAgentTimeout(agentConfig(1000))).toBe(1000);
  });

  it('环境变量与 Agent 配置都缺省时回退 180000', () => {
    env.AGENT_RESPONSE_TIMEOUT_MS = undefined;
    expect(resolveAgentTimeout(undefined)).toBe(180000);
    expect(resolveAgentTimeout(agentConfig())).toBe(180000);
  });
});
