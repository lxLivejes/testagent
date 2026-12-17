import type {
  AgentInput,
  AgentPublic,
  BaselineItem,
  BaselineSnapshot,
  CaseInput,
  CaseItem,
  CaseSet,
  CreateCaseSetInput,
  CreateRunInput,
  UpdateCaseSetInput,
  HealthResponse,
  JudgePromptSettings,
  JudgePromptSettingsInput,
  MetaResponse,
  Paginated,
  P8DealConfigInput,
  P8DealSettings,
  P8RunResultView,
  PiEnvironmentList,
  QualityWeightsSettings,
  QualityWeightsSettingsInput,
  Run,
  RunAnalysisResponse,
  RunStreamsResponse,
  ScriptFieldsInput,
  ScriptFieldsSettings,
  ScriptQuerySettings,
  ScriptQuerySettingsInput,
  ScriptRulesInput,
  ScriptRulesSettings,
  ScriptStrategiesInput,
  ScriptStrategiesSettings,
  SetRunMarkInput,
  SetRunVerdictInput,
  TrendCasesResponse,
  TrendResponse,
} from '@testagent/shared';

type ApiResponse<T> =
  { success: true; data: T } | { success: false; error: string; message: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // 无 body 的 DELETE 不能带 JSON Content-Type，否则 Fastify 会按空 JSON body 返回 400
  const hasBody = init?.body !== undefined;
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  const body = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  if (!res.ok || !body || !body.success) {
    throw new Error(
      body && !body.success ? body.message || body.error : `请求失败（HTTP ${res.status}）`,
    );
  }
  return body.data;
}

async function requestText(path: string): Promise<string> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`请求失败（HTTP ${res.status}）`);
  return res.text();
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),
  meta: () => request<MetaResponse>('/api/meta'),
  piEnvironments: (params: { refresh?: boolean } = {}) =>
    request<PiEnvironmentList>(`/api/pi/environments${params.refresh ? '?refresh=1' : ''}`),
  trends: (params: { days?: number; type?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.days) query.set('days', String(params.days));
    if (params.type) query.set('type', params.type);
    return request<TrendResponse>(`/api/trends?${query.toString()}`);
  },
  trendCases: (params: { suite: string; days?: number }) => {
    const query = new URLSearchParams({ suite: params.suite });
    if (params.days) query.set('days', String(params.days));
    return request<TrendCasesResponse>(`/api/trends/cases?${query.toString()}`);
  },

  runs: (
    params: {
      page?: number;
      pageSize?: number;
      type?: string;
      status?: string;
      seq?: number;
      caseId?: string;
      caseName?: string;
      verdict?: 'pass' | 'fail';
      tags?: string;
      mark?: string;
    } = {},
  ) => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    if (params.type) query.set('type', params.type);
    if (params.status) query.set('status', params.status);
    if (params.seq) query.set('seq', String(params.seq));
    if (params.caseId) query.set('caseId', params.caseId);
    if (params.caseName) query.set('caseName', params.caseName);
    if (params.verdict) query.set('verdict', params.verdict);
    if (params.tags) query.set('tags', params.tags);
    if (params.mark) query.set('mark', params.mark);
    return request<Paginated<Run>>(`/api/runs?${query.toString()}`);
  },
  run: (id: string) => request<Run>(`/api/runs/${encodeURIComponent(id)}`),
  runLog: (id: string) => requestText(`/api/runs/${encodeURIComponent(id)}/log?tail=2000`),
  runConfig: (id: string) => requestText(`/api/runs/${encodeURIComponent(id)}/config`),
  runAnalysis: (id: string) =>
    request<RunAnalysisResponse>(`/api/runs/${encodeURIComponent(id)}/analysis`),
  runStreams: (id: string) =>
    request<RunStreamsResponse>(`/api/runs/${encodeURIComponent(id)}/streams`),
  runResult: (id: string) => request<P8RunResultView>(`/api/runs/${encodeURIComponent(id)}/result`),
  setRunVerdict: (id: string, input: SetRunVerdictInput) =>
    request<SetRunVerdictInput>(`/api/runs/${encodeURIComponent(id)}/verdicts`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  setRunMark: (id: string, input: SetRunMarkInput) =>
    request<Run>(`/api/runs/${encodeURIComponent(id)}/mark`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  setBaseline: (id: string) =>
    request<BaselineSnapshot>(`/api/runs/${encodeURIComponent(id)}/baseline`, {
      method: 'POST',
    }),
  createRun: (input: CreateRunInput) =>
    request<Run>('/api/runs', { method: 'POST', body: JSON.stringify(input) }),
  cancelRun: (id: string) =>
    request<Run>(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteRun: (id: string) =>
    request<{ id: string }>(`/api/runs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  agents: () => request<AgentPublic[]>('/api/agents'),
  createAgent: (input: AgentInput) =>
    request<AgentPublic>('/api/agents', { method: 'POST', body: JSON.stringify(input) }),
  updateAgent: (id: string, input: AgentInput) =>
    request<AgentPublic>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteAgent: (id: string) =>
    request<{ id: string }>(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  judgeSettings: () => request<JudgePromptSettings>('/api/settings/judge'),
  saveJudgeSettings: (input: JudgePromptSettingsInput) =>
    request<JudgePromptSettings>('/api/settings/judge', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetJudgeSettings: () =>
    request<JudgePromptSettings>('/api/settings/judge', { method: 'DELETE' }),

  scriptQuerySettings: () => request<ScriptQuerySettings>('/api/settings/script-query'),
  saveScriptQuerySettings: (input: ScriptQuerySettingsInput) =>
    request<ScriptQuerySettings>('/api/settings/script-query', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetScriptQuerySettings: () =>
    request<ScriptQuerySettings>('/api/settings/script-query', { method: 'DELETE' }),

  scriptRulesSettings: () => request<ScriptRulesSettings>('/api/settings/script-rules'),
  saveScriptRulesSettings: (input: ScriptRulesInput) =>
    request<ScriptRulesSettings>('/api/settings/script-rules', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetScriptRulesSettings: () =>
    request<ScriptRulesSettings>('/api/settings/script-rules', { method: 'DELETE' }),

  scriptFieldsSettings: () => request<ScriptFieldsSettings>('/api/settings/script-fields'),
  saveScriptFieldsSettings: (input: ScriptFieldsInput) =>
    request<ScriptFieldsSettings>('/api/settings/script-fields', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetScriptFieldsSettings: () =>
    request<ScriptFieldsSettings>('/api/settings/script-fields', { method: 'DELETE' }),

  scriptStrategiesSettings: () =>
    request<ScriptStrategiesSettings>('/api/settings/script-strategies'),
  saveScriptStrategiesSettings: (input: ScriptStrategiesInput) =>
    request<ScriptStrategiesSettings>('/api/settings/script-strategies', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetScriptStrategiesSettings: () =>
    request<ScriptStrategiesSettings>('/api/settings/script-strategies', { method: 'DELETE' }),

  p8DealSettings: () => request<P8DealSettings>('/api/settings/p8-deal'),
  saveP8DealSettings: (input: P8DealConfigInput) =>
    request<P8DealSettings>('/api/settings/p8-deal', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetP8DealSettings: () => request<P8DealSettings>('/api/settings/p8-deal', { method: 'DELETE' }),

  weightsSettings: () => request<QualityWeightsSettings>('/api/settings/weights'),
  saveWeightsSettings: (input: QualityWeightsSettingsInput) =>
    request<QualityWeightsSettings>('/api/settings/weights', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  resetWeightsSettings: () =>
    request<QualityWeightsSettings>('/api/settings/weights', { method: 'DELETE' }),

  caseSets: () => request<CaseSet[]>('/api/case-sets'),
  createCaseSet: (input: CreateCaseSetInput) =>
    request<CaseSet>('/api/case-sets', { method: 'POST', body: JSON.stringify(input) }),
  updateCaseSet: (id: string, input: UpdateCaseSetInput) =>
    request<CaseSet>(`/api/case-sets/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  deleteCaseSet: (id: string) =>
    request<{ id: string }>(`/api/case-sets/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  cases: (
    params: {
      page?: number;
      pageSize?: number;
      suite?: string;
      caseId?: string;
      q?: string;
      tags?: string;
    } = {},
  ) => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    if (params.suite) query.set('suite', params.suite);
    if (params.caseId) query.set('caseId', params.caseId);
    if (params.q) query.set('q', params.q);
    if (params.tags) query.set('tags', params.tags);
    return request<Paginated<CaseItem>>(`/api/cases?${query.toString()}`);
  },
  caseTags: (params: { suite?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.suite) query.set('suite', params.suite);
    return request<string[]>(`/api/cases/tags?${query.toString()}`);
  },
  createCase: (input: CaseInput) =>
    request<CaseItem>('/api/cases', { method: 'POST', body: JSON.stringify(input) }),
  updateCase: (suite: string, id: string, input: Pick<CaseInput, 'record'>) =>
    request<CaseItem>(`/api/cases/${encodeURIComponent(suite)}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  deleteCase: (suite: string, id: string) =>
    request<{ suite: string; id: string }>(
      `/api/cases/${encodeURIComponent(suite)}/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  baselines: (params: { page?: number; pageSize?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    return request<Paginated<BaselineItem>>(`/api/baselines?${query.toString()}`);
  },
  baseline: (type: string) => request<BaselineItem>(`/api/baselines/${encodeURIComponent(type)}`),
  deleteBaseline: (type: string) =>
    request<{ type: string }>(`/api/baselines/${encodeURIComponent(type)}`, {
      method: 'DELETE',
    }),
};
