import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CreateRunInputSchema,
  RunMarkSchema,
  SetRunMarkInputSchema,
  SetRunVerdictInputSchema,
} from '@testagent/shared';
import type { AgentConfig } from '@testagent/shared';
import { PaginationQuerySchema } from '../../common/pagination.js';
import { env } from '../../env.js';
import { validation } from '../../errors.js';
import { ok } from '../../http.js';
import { runner } from '../../runner.js';
import { assertCaseSetExists } from '../case-sets/service.js';
import {
  cancelRun,
  createRun,
  deleteRun,
  getRunAnalysis,
  getRunConfig,
  getRunLog,
  getRunResult,
  getRunReview,
  getRunStreams,
  getRunView,
  listRuns,
  setRunVerdict,
  setRunMark,
  toRun,
  type RunCreateInput,
} from './service.js';
import { buildPromptfooConfig } from './config.js';
import { getAgent } from '../agents/service.js';

const ListQuerySchema = PaginationQuerySchema.extend({
  type: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  seq: z.coerce.number().int().positive().optional(),
  // 用例编号精确匹配：返回本次运行涉及该用例的记录
  caseId: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((value) => value || undefined),
  // 用例名称：对运行快照做忽略大小写的包含匹配
  caseName: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((value) => value || undefined),
  // 下拉清空时前端可能传空串，归一化为 undefined
  verdict: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(['pass', 'fail']).optional(),
  ),
  tags: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((value) => value || undefined),
  // 下拉清空时前端可能传空串，归一化为 undefined
  mark: z.preprocess((value) => (value === '' ? undefined : value), RunMarkSchema.optional()),
});

const ParamsSchema = z.object({ id: z.string().min(1) });
const LogQuerySchema = z.object({ tail: z.coerce.number().int().min(0).default(2000) });
const ReviewQuerySchema = z.object({
  numbers: z.string().trim().min(1, 'numbers 必填').max(500, 'numbers 过长'),
});

export function registerRunRoutes(app: FastifyInstance): void {
  app.get('/api/runs', async (request) => {
    const query = ListQuerySchema.parse(request.query);
    return ok(await listRuns(app.db, query));
  });

  // 评审材料（静态路由需在 /:id 之前注册）：供外部按编号拉取 judge 提示词、分数与话术
  app.get('/api/runs/review', async (request) => {
    const { numbers } = ReviewQuerySchema.parse(request.query);
    return ok(await getRunReview(app.db, numbers));
  });

  app.post('/api/runs', async (request, reply) => {
    const input = CreateRunInputSchema.parse(request.body);

    let executor: string;
    let setKind: 'promptfoo' | 'p8' | null = null;
    if (input.type === 'demo') {
      executor = 'demo';
    } else {
      const set = await assertCaseSetExists(app.db, input.type);
      setKind = set.kind as 'promptfoo' | 'p8';
      executor = setKind;
    }

    // 正式评测必须选择 Agent；demo（回滚/排障）保留 Agent 可选
    if (setKind && !input.agentId) {
      throw validation(`agentId 必填：评测集 ${input.type} 需要选择 Agent`);
    }

    let agentConfig: AgentConfig | undefined;
    if (setKind) {
      const agent = await getAgent(app.db, input.agentId as string);
      agentConfig = (agent.config ?? {}) as AgentConfig;
      if (setKind === 'p8' && (agentConfig.kind ?? 'chat') !== 'p8') {
        throw validation('P8 评测集必须选择 P8 类型的 Agent');
      }
      if (setKind === 'promptfoo' && (agentConfig.kind ?? 'chat') === 'p8') {
        throw validation('P8 Agent 只能用于 P8 评测集');
      }
      // 单轮 LLM 的配置与执行链路待定，先拒绝发起，避免生成必然失败的运行
      if (setKind === 'promptfoo' && agentConfig.kind === 'llm') {
        throw validation('单轮 LLM Agent 暂不支持评测');
      }
    }

    const runInput: RunCreateInput = {
      type: input.type,
      executor,
      note: input.note,
      agentId: input.agentId,
      caseIds: input.caseIds,
      repeat: input.repeat,
      // P8 的报告归属与团队作用域固定用服务账号，不再由前端传入
      operator: setKind === 'p8' ? env.PI_API_USERNAME : undefined,
    };
    const row = await createRun(app.db, randomUUID(), runInput);
    if (setKind === 'promptfoo' && agentConfig) {
      // 提前生成配置校验用例/Agent 有效性；失败会在执行阶段再次落库失败状态
      try {
        await buildPromptfooConfig(app.db, {
          suite: input.type,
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

  app.put('/api/runs/:id/mark', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    const input = SetRunMarkInputSchema.parse(request.body);
    return ok(await setRunMark(app.db, id, input.mark));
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

  app.get('/api/runs/:id/streams', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    return ok(await getRunStreams(app.db, id));
  });

  app.delete('/api/runs/:id', async (request) => {
    const { id } = ParamsSchema.parse(request.params);
    await deleteRun(app.db, id);
    return ok({ id });
  });
}
