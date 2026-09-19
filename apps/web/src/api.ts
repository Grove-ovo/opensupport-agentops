import type {
  ApiFailure,
  AssistCard,
  AuthSession,
  Approval,
  Overview,
  Page,
  PolicyDocument,
  PolicyVersion,
  ReleaseCandidate,
  ReleaseDetail,
  ReplyDraft,
  RequeryRequest,
  RetrievalSmokeTestResult,
  RiskRuleEntry,
  Settings,
  Tenant,
  ToolDryRunResult,
  ToolManifestEntry,
  Trace,
  TraceDetail,
  BusinessWork,
  BusinessDetail,
  BusinessPlan,
} from './types.js';

let csrfToken: string | null = null;

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export const api = {
  manageBusinessTracking:(tenant:string,id:string,body:Record<string,unknown>,key:string)=>
    request<unknown>(businessPath(tenant,id,'/tracking'),{method:'POST',body:JSON.stringify(body),headers:{'idempotency-key':key}}),
  businessEvidenceUrl:(tenant:string,id:string,evidence:string)=>businessPath(tenant,id,`/evidence/${encodeURIComponent(evidence)}`),
  uploadBusinessEvidence:(tenant:string,id:string,mime:string,content:string,key:string)=>
    request<{id:string;sha256:string}>(businessPath(tenant,id,'/evidence'),{method:'POST',body:JSON.stringify({mime,content_base64:content}),headers:{'idempotency-key':key}}),
  workItems:(tenant:string,state='')=>request<BusinessWork[]>(`/api/v1/work-items?${new URLSearchParams({tenant_id:tenant,...(state?{state}:{})})}`),
  workItem:(tenant:string,id:string)=>request<BusinessDetail>(businessPath(tenant,id)),
  businessPlan:(tenant:string,id:string,plan:string)=>request<BusinessPlan>(businessPath(tenant,id,`/plans/${encodeURIComponent(plan)}`)),
  businessAction:(tenant:string,id:string,action:'facts'|'plans'|'control'|'transition'|'instructions'|'mode',body:Record<string,unknown>,key:string)=>
    request<unknown>(businessPath(tenant,id,`/${action}`),{method:action==='facts'?'PATCH':'POST',body:JSON.stringify(body),headers:{'idempotency-key':key}}),
  businessDecision:(tenant:string,id:string,plan:string,input:{expected_plan_version:number;expected_snapshot_hash:string;decision:'approve'|'reject';reason:string},key:string)=>
    request<unknown>(businessPath(tenant,id,`/plans/${encodeURIComponent(plan)}/decision`),{method:'POST',body:JSON.stringify(input),headers:{'idempotency-key':key}}),
  // 回复路径(指令 §4.1、§4.2):辅助卡片是读模型,草稿是唯一发送内容。
  assistCard:(tenant:string,id:string)=>request<AssistCard>(businessPath(tenant,id,'/assist-card')),
  replyDrafts:(tenant:string,id:string)=>request<{active:ReplyDraft|null;drafts:ReplyDraft[]}>(businessPath(tenant,id,'/reply-drafts')),
  saveReplyDraft:(tenant:string,id:string,body:{body:string;expected_draft_version?:number},key:string)=>
    request<{draft:ReplyDraft;work_state:string}>(businessPath(tenant,id,'/reply-drafts'),{method:'POST',body:JSON.stringify(body),headers:{'idempotency-key':key}}),
  sendReplyDraft:(tenant:string,id:string,draft:string,body:{expected_draft_version:number;expected_draft_hash:string},key:string)=>
    request<unknown>(businessPath(tenant,id,`/reply-drafts/${encodeURIComponent(draft)}/send`),{method:'POST',body:JSON.stringify(body),headers:{'idempotency-key':key}}),
  discardReplyDraft:(tenant:string,id:string,draft:string,body:{expected_draft_version:number},key:string)=>
    request<unknown>(businessPath(tenant,id,`/reply-drafts/${encodeURIComponent(draft)}/discard`),{method:'POST',body:JSON.stringify(body),headers:{'idempotency-key':key}}),
  requeries:(tenant:string,id:string)=>request<RequeryRequest[]>(businessPath(tenant,id,'/requeries')),
  requestRequery:(tenant:string,id:string,body:{note:string;focus?:string},key:string)=>
    request<RequeryRequest>(businessPath(tenant,id,'/requeries'),{method:'POST',body:JSON.stringify(body),headers:{'idempotency-key':key}}),
  session: async () => {
    const session = await request<AuthSession>('/api/v1/auth/session');
    csrfToken = session.csrf_token;
    return session;
  },
  logout: async () => {
    await request<void>('/api/v1/auth/logout', { method: 'POST' });
    csrfToken = null;
  },
  tenants: () => request<Page<Tenant>>('/api/v1/tenants?limit=100&offset=0'),
  ready: () =>
    request<{ status: string; checks: Record<string, unknown> }>('/health/ready'),
  overview: (tenantId: string) =>
    request<Overview>(`/api/v1/tenants/${encodeURIComponent(tenantId)}/overview`),
  traces: (tenantId: string, limit = 50, offset = 0) => {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return request<Page<Trace>>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/traces?${params}`,
    );
  },
  trace: (tenantId: string, traceId: string) =>
    request<TraceDetail>(`/api/v1/tenants/${encodeURIComponent(tenantId)}/traces/${encodeURIComponent(traceId)}`),
  approvals: (tenantId: string, state?: Approval['state']) => {
    const params = new URLSearchParams({ limit: '100', offset: '0' });
    if (state) params.set('state', state);
    return request<Page<Approval>>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/approvals?${params}`,
    );
  },
  approvalAction: (
    tenantId: string,
    approvalId: string,
    input: {
      action: 'approve' | 'edit' | 'reject' | 'escalate';
      edited_reply?: string;
      idempotency_key: string;
      confirm: true;
    },
  ) =>
    request<Approval>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/approvals/${encodeURIComponent(approvalId)}/actions`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  releases: (tenantId: string) =>
    request<Page<ReleaseCandidate>>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/release-candidates?limit=100&offset=0`,
    ),
  release: (tenantId: string, candidateId: string) =>
    request<ReleaseDetail>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/releases/${encodeURIComponent(candidateId)}`,
    ),
  releaseTransition: (
    tenantId: string,
    candidateId: string,
    input: {
      action: 'start_evaluation' | 'archive';
      idempotency_key: string;
      confirm: true;
    },
  ) =>
    request<ReleaseDetail>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/releases/${encodeURIComponent(candidateId)}/transitions`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  settings: (tenantId: string) =>
    request<Settings>(`/api/v1/tenants/${encodeURIComponent(tenantId)}/settings`),
  updateTenant: (
    tenantId: string,
    input: {
      display_name: string;
      status: Tenant['status'];
      metadata: Record<string, unknown>;
    },
  ) =>
    request<Tenant>(`/api/v1/tenants/${encodeURIComponent(tenantId)}/settings/tenant`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  updateModel: (tenantId: string, input: Record<string, unknown>) =>
    request<Settings['model_config']>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/settings/model-config`,
      { method: 'PUT', body: JSON.stringify(input) },
    ),
  updateChatwoot: (tenantId: string, input: Record<string, unknown>) =>
    request<Settings['chatwoot']>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/settings/chatwoot`,
      { method: 'PUT', body: JSON.stringify(input) },
    ),
  policyVersions: (tenantId: string) =>
    request<PolicyVersion[]>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/policy-versions`,
    ),
  policyDocuments: (tenantId: string, policyVersionId: string) =>
    request<PolicyDocument[]>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/policy-versions/${encodeURIComponent(policyVersionId)}/documents`,
    ),
  createPolicyVersion: (
    tenantId: string,
    input: {
      name: string;
      store_scope_ids?: string[];
      documents: Array<{
        source_key: string;
        title: string;
        content: string;
      }>;
    },
  ) =>
    request<PolicyVersion>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/policy-versions`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  publishPolicyVersion: (tenantId: string, policyVersionId: string) =>
    request<PolicyVersion>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/policy-versions/${encodeURIComponent(policyVersionId)}/publish`,
      { method: 'PUT' },
    ),
  runRetrievalSmokeTest: (
    tenantId: string,
    input: { query: string; limit?: number },
  ) =>
    request<RetrievalSmokeTestResult[]>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/policy-retrieval-smoke-test`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  toolManifest: (tenantId: string) =>
    request<ToolManifestEntry[]>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/tool-manifest`,
    ),
  riskRules: (tenantId: string) =>
    request<RiskRuleEntry[]>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/risk-rules`,
    ),
  runToolDryRun: (
    tenantId: string,
    input: { tool_name: string; arguments: Record<string, unknown> },
  ) =>
    request<ToolDryRunResult>(
      `/api/v1/tenants/${encodeURIComponent(tenantId)}/tool-dry-run`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
};

function businessPath(tenant:string,id:string,suffix='') {
  return `/api/v1/work-items/${encodeURIComponent(id)}${suffix}?${new URLSearchParams({tenant_id:tenant})}`;
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(isMutation(init.method) && csrfToken
        ? { 'x-csrf-token': csrfToken }
        : {}),
      ...init.headers,
    },
  });
  const body = (await response.json().catch(() => null)) as
    | T
    | ApiFailure
    | null;
  if (!response.ok) {
    const failure = body as ApiFailure | null;
    const error = new ApiError(
      failure?.error.code ?? `http_${response.status}`,
      response.status,
    );
    if (response.status === 401 && url !== '/api/v1/auth/session') {
      csrfToken = null;
      window.dispatchEvent(new Event('agentops:session-expired'));
    }
    throw error;
  }
  return body as T;
}

function isMutation(method: string | undefined): boolean {
  return method !== undefined && !['GET', 'HEAD', 'OPTIONS'].includes(method);
}
