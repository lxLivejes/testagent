import type { FastifyInstance } from 'fastify';
import {
  JudgePromptSettingsSchema,
  P8DealConfigSchema,
  QualityWeightsSettingsSchema,
  ScriptFieldsSettingsSchema,
  ScriptQuerySettingsSchema,
  ScriptRulesSettingsSchema,
  ScriptStrategiesSettingsSchema,
} from '@testagent/shared';
import { ok } from '../../http.js';
import {
  getJudgePromptSettings,
  getP8DealSettings,
  getQualityWeightsSettings,
  getScriptFieldsSettings,
  getScriptQuerySettings,
  getScriptRulesSettings,
  getScriptStrategiesSettings,
  resetJudgePromptSettings,
  resetP8DealSettings,
  resetQualityWeightsSettings,
  resetScriptFieldsSettings,
  resetScriptQuerySettings,
  resetScriptRulesSettings,
  resetScriptStrategiesSettings,
  saveJudgePromptSettings,
  saveP8DealSettings,
  saveQualityWeightsSettings,
  saveScriptFieldsSettings,
  saveScriptQuerySettings,
  saveScriptRulesSettings,
  saveScriptStrategiesSettings,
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

  // 全局话术词库：仅作用例编辑时引用，运行时不自动参与判定
  app.get('/api/settings/script-rules', async () => ok(await getScriptRulesSettings(app.db)));

  app.put('/api/settings/script-rules', async (request) => {
    const input = ScriptRulesSettingsSchema.parse(request.body);
    return ok(await saveScriptRulesSettings(app.db, input));
  });

  app.delete('/api/settings/script-rules', async () => ok(await resetScriptRulesSettings(app.db)));

  // 对话 API 话术字段配置：运行开始时注入 provider，按字段顺序从 JSON 拼接话术
  app.get('/api/settings/script-fields', async () => ok(await getScriptFieldsSettings(app.db)));

  app.put('/api/settings/script-fields', async (request) => {
    const input = ScriptFieldsSettingsSchema.parse(request.body);
    return ok(await saveScriptFieldsSettings(app.db, input));
  });

  app.delete('/api/settings/script-fields', async () =>
    ok(await resetScriptFieldsSettings(app.db)),
  );

  // 客户标签策略配置：运行开始时注入 provider，按用例标签匹配策略指标供 judge 四维评分
  app.get('/api/settings/script-strategies', async () =>
    ok(await getScriptStrategiesSettings(app.db)),
  );

  app.put('/api/settings/script-strategies', async (request) => {
    const input = ScriptStrategiesSettingsSchema.parse(request.body);
    return ok(await saveScriptStrategiesSettings(app.db, input));
  });

  app.delete('/api/settings/script-strategies', async () =>
    ok(await resetScriptStrategiesSettings(app.db)),
  );

  // P8 交易配置：全局单条，P8 运行时自动读取；保存时校验报文 / 模板 / 变量结构
  app.get('/api/settings/p8-deal', async () => ok(await getP8DealSettings(app.db)));

  app.put('/api/settings/p8-deal', async (request) => {
    const input = P8DealConfigSchema.parse(request.body);
    return ok(await saveP8DealSettings(app.db, input));
  });

  app.delete('/api/settings/p8-deal', async () => ok(await resetP8DealSettings(app.db)));

  // 质量分维度权重：运行完成时快照进 runs.analysis，历史运行不随配置变化重算
  app.get('/api/settings/weights', async () => ok(await getQualityWeightsSettings(app.db)));

  app.put('/api/settings/weights', async (request) => {
    const input = QualityWeightsSettingsSchema.parse(request.body);
    return ok(await saveQualityWeightsSettings(app.db, input));
  });

  app.delete('/api/settings/weights', async () => ok(await resetQualityWeightsSettings(app.db)));
}
