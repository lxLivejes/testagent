import type { FastifyInstance } from 'fastify';
import {
  JudgePromptSettingsSchema,
  P8DealConfigSchema,
  ScriptQuerySettingsSchema,
} from '@testagent/shared';
import { ok } from '../../http.js';
import {
  getJudgePromptSettings,
  getP8DealSettings,
  getScriptQuerySettings,
  resetJudgePromptSettings,
  resetP8DealSettings,
  resetScriptQuerySettings,
  saveJudgePromptSettings,
  saveP8DealSettings,
  saveScriptQuerySettings,
} from './service.js';

export function registerSettingsRoutes(app: FastifyInstance): void {
  app.get('/api/settings/judge', async () => ok(await getJudgePromptSettings(app.db)));

  app.put('/api/settings/judge', async (request) => {
    const input = JudgePromptSettingsSchema.parse(request.body);
    return ok(await saveJudgePromptSettings(app.db, input));
  });

  app.delete('/api/settings/judge', async () => ok(await resetJudgePromptSettings(app.db)));

  // P8 话术查询 SQL：保存时按受限语法校验，运行时用于轮询被测库
  app.get('/api/settings/script-query', async () => ok(await getScriptQuerySettings(app.db)));

  app.put('/api/settings/script-query', async (request) => {
    const input = ScriptQuerySettingsSchema.parse(request.body);
    return ok(await saveScriptQuerySettings(app.db, input));
  });

  app.delete('/api/settings/script-query', async () => ok(await resetScriptQuerySettings(app.db)));

  // P8 交易配置：全局单条，P8 运行时自动读取；保存时校验报文 / 模板 / 变量结构
  app.get('/api/settings/p8-deal', async () => ok(await getP8DealSettings(app.db)));

  app.put('/api/settings/p8-deal', async (request) => {
    const input = P8DealConfigSchema.parse(request.body);
    return ok(await saveP8DealSettings(app.db, input));
  });

  app.delete('/api/settings/p8-deal', async () => ok(await resetP8DealSettings(app.db)));
}
