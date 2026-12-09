import type { FastifyInstance } from 'fastify';
import { JudgePromptSettingsSchema } from '@testagent/shared';
import { ok } from '../../http.js';
import {
  getJudgePromptSettings,
  resetJudgePromptSettings,
  saveJudgePromptSettings,
} from './service.js';

export function registerSettingsRoutes(app: FastifyInstance): void {
  app.get('/api/settings/judge', async () => ok(await getJudgePromptSettings(app.db)));

  app.put('/api/settings/judge', async (request) => {
    const input = JudgePromptSettingsSchema.parse(request.body);
    return ok(await saveJudgePromptSettings(app.db, input));
  });

  app.delete('/api/settings/judge', async () => ok(await resetJudgePromptSettings(app.db)));
}
