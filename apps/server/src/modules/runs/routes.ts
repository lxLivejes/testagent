import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateRunInputSchema, SetRunVerdictInputSchema } from '@testagent/shared';
import type { AgentConfig } from '@testagent/shared';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { validation } from '../../errors.js';
import { ok } from '../../http.js';
import { runner } from '../../runner.js';
import {
  cancelRun,
  createRun,
  deleteRun,
  getRunAnalysis,
  getRunConfig,
  getRunLog,
  getRunResult,
  getRunView,
  listRuns,
  setRunVerdict,
  toRun,
  type RunCreateInput,
} from './service.js';
import { buildPromptfooConfig, suiteForType } from './config.js';
import { getAgent } from '../agents/service.js';

const ListQuerySchema = PaginationQuerySchema.extend({
  type: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
});

const ParamsSchema = z.object({ id: z.string().min(1) });
const LogQuerySchema = z.object({ tail: z.coerce.number().int().min(0).default(2000) });

export function registerRunRoutes(app: FastifyInstance): void {
  app.get('/api/runs', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    return ok(await listRuns(app.db, query));
  });

  app.post('/api/runs', async (request, reply) => {
    const input = CreateRunInputSchema.parse(request.body);
    const suite = suiteForType(input.type);
    if (input.type !== 'demo' && !suite) {
      throw validation(`未知评测类型：${input.type}`);
    }
    // Promptfoo 评测必须选择 Agent；demo（回滚/排障）保留 Agent 可选
    if (suite && !input.agentId) {
      throw validation(`agentId 必填：评测类型 ${input.type} 需要选择 Agent`);
    }

    let agentConfig: AgentConfig | undefined;
    if (suite) {
      const agent = await getAgent(app.db, input.agentId as string);
      agentConfig = (agent.config ?? {}) as AgentConfig;
      // 单轮 LLM 的配置与执行链路待定，先拒绝发起，避免生成必然失败的运行
      if (agentConfig.kind === 'llm') {
        throw validation('单轮 LLM Agent 暂不支持评测');
      }
    }

    const runInput: RunCreateInput = {
      type: input.type,
      note: input.note,
      agentId: input.agentId,
      caseIds: input.caseIds,
      repeat: input.repeat,
    };
    const row = await createRun(app.db, randomUUID(), runInput);
    if (suite && agentConfig) {
      // 提前生成配置校验用例/Agent 有效性；失败会在执行阶段再次落库失败状态
      try {
        await buildPromptfooConfig(app.db, {
          suite,
          caseIds: input.caseIds,
          agentConfig,
        });
      } catch {
        // 不重复抛错，交由 runner 落失败状态
      }
    }
    runner.submit(row.id);
    return reply.code(201).send(ok(toRun(row)));
  });

  app.get('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(await getRunView(app.db, id));
  });

  app.put('/api/runs/:id/verdicts', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    const input = SetRunVerdictInputSchema.parse(request.body);
    await setRunVerdict(app.db, id, input);
    return ok(input);
  });

  app.post('/api/runs/:id/cancel', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(toRun(await cancelRun(app.db, id)));
  });

  app.get('/api/runs/:id/log', async (request, reply) => {
    const { id } = ParamsSchema.parse(request.params);
    const { tail } = LogQuerySchema.parse(request.query);
    const text = await getRunLog(app.db, id, tail);
    return reply.type('text/plain; charset=utf-8').send(text);
  });

  app.get('/api/runs/:id/config', async (request, reply) => {
    const { id } = ParamsSchema.parse(request.params);
    const text = await getRunConfig(app.db, id);
    return reply.type('text/plain; charset=utf-8').send(text);
  });

  app.get('/api/runs/:id/result', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(await getRunResult(app.db, id));
  });

  app.get('/api/runs/:id/analysis', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(await getRunAnalysis(app.db, id));
  });

  app.delete('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await deleteRun(app.db, id);
    return ok({ id });
  });
}
