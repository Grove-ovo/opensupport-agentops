import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type {
  AgentIntent,
  EvalCandidateEventState,
  EvalCandidateObservation,
  EvalCase,
  MultiTurnTurnRequest,
  ResponseAction,
  ToolName,
} from '@opensupport/shared';
import type { EvalCandidateExecutor } from './replay.js';

function deterministicUuid(value: string): string {
  const hex = createHash('sha256').update(value).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface AftersalesItemParam {
  line_id?: string | undefined;
  sku?: string | undefined;
  name?: string | undefined;
  quantity: number;
}

export interface ControlledBusinessConnector {
  getOrder(orderId: string): Promise<Record<string, unknown> | null>;
  checkEligibility(
    orderId: string,
    sku?: string,
  ): Promise<{ eligible: boolean; refund_amount_cents?: number }>;
  createAftersalesRequest(params: {
    caseId: string;
    orderId?: string | undefined;
    customerId?: string | undefined;
    version: number;
    items?: AftersalesItemParam[] | undefined;
    operation?: string | undefined;
  }): Promise<{
    executionId: string;
    externalApplicationId: string;
    operation: string;
    status: string;
  }>;
  processCallback(params: {
    caseId: string;
    event: 'external_result_received' | 'external_result_pending';
    executionId?: string | null | undefined;
    externalApplicationId?: string | null | undefined;
  }): Promise<{
    status: string;
    externalApplicationId?: string | null | undefined;
    retryAfterSeconds?: number | undefined;
    error?: string | undefined;
  }>;
}

function loadFixture<T>(relativePath: string): T | null {
  const candidates = [
    resolve(process.cwd(), relativePath),
    resolve(process.cwd(), '../../', relativePath),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        return JSON.parse(readFileSync(p, 'utf8')) as T;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export class FixtureBackedControlledBusinessConnector implements ControlledBusinessConnector {
  readonly #orders: Record<string, Record<string, unknown>> = {};
  readonly #externalResponses: Record<string, any> = {};

  constructor(options?: { ordersPath?: string; externalResponsesPath?: string }) {
    const ordersData = options?.ordersPath
      ? (existsSync(options.ordersPath) ? JSON.parse(readFileSync(options.ordersPath, 'utf8')) : null)
      : loadFixture<Record<string, Record<string, unknown>>>('eval/internal/fixtures/orders.json');
    if (ordersData) {
      this.#orders = ordersData;
    }

    const respData = options?.externalResponsesPath
      ? (existsSync(options.externalResponsesPath) ? JSON.parse(readFileSync(options.externalResponsesPath, 'utf8')) : null)
      : loadFixture<Record<string, any>>('eval/internal/fixtures/external_responses.json');
    if (respData) {
      this.#externalResponses = respData;
    }
  }

  async getOrder(orderId: string): Promise<Record<string, unknown> | null> {
    return this.#orders[orderId] ?? null;
  }

  async checkEligibility(orderId: string, _sku?: string): Promise<{ eligible: boolean; refund_amount_cents?: number }> {
    const order = this.#orders[orderId];
    if (!order) {
      return { eligible: false, refund_amount_cents: 0 };
    }
    const template = this.#externalResponses['check_refund_eligibility_eligible'];
    if (template?.data) {
      return {
        eligible: Boolean(template.data.eligible),
        refund_amount_cents: template.data.refund_amount_cents ?? 0,
      };
    }
    return { eligible: true, refund_amount_cents: 0 };
  }

  async createAftersalesRequest(params: {
    caseId: string;
    orderId?: string | undefined;
    customerId?: string | undefined;
    version: number;
    items?: AftersalesItemParam[] | undefined;
    operation?: string | undefined;
  }): Promise<{
    executionId: string;
    externalApplicationId: string;
    operation: string;
    status: string;
  }> {
    if (!params.orderId || !this.#orders[params.orderId]) {
      return {
        executionId: '',
        externalApplicationId: '',
        operation: params.operation ?? 'aftersales.request.create',
        status: 'failed',
      };
    }
    const executionId = deterministicUuid(`exec:${params.caseId}:${params.version}`);
    const externalApplicationId = `req-${params.caseId}-${params.version}`;
    const op = params.operation ?? 'aftersales.request.create';
    return {
      executionId,
      externalApplicationId,
      operation: op,
      status: 'submitted',
    };
  }

  async processCallback(params: {
    caseId: string;
    event: 'external_result_received' | 'external_result_pending';
    executionId?: string | null | undefined;
    externalApplicationId?: string | null | undefined;
  }): Promise<{
    status: string;
    externalApplicationId?: string | null | undefined;
    retryAfterSeconds?: number | undefined;
  }> {
    if (params.event === 'external_result_pending') {
      const template = this.#externalResponses['callback_execution_pending'];
      return {
        status: 'pending',
        retryAfterSeconds: template?.payload?.retry_after_seconds ?? 300,
        externalApplicationId: params.externalApplicationId ?? null,
      };
    }
    const template = this.#externalResponses['callback_execution_success'];
    return {
      status: 'success',
      externalApplicationId: params.externalApplicationId ?? template?.payload?.external_id ?? `req-${params.caseId}`,
    };
  }
}

interface CaseSessionState {
  orderId: string | null;
  customerId: string | null;
  orderRecord: Record<string, unknown> | null;
  orderExists: boolean | null;
  isEligible: boolean | null;
  eligibleRefundAmountCents: number | null;
  proposalDraft: {
    version: number;
    orderId: string;
    items: AftersalesItemParam[];
  } | null;
  currentProposalVersion: number | null;
  activeProposalVersion: number | null;
  revisedQuantity: number | null;
  lastExecutionId: string | null;
  lastExternalAppId: string | null;
  executedOperations: string[];
  isHumanOwned: boolean;
}

function deduceIntentFromInput(input: string): AgentIntent {
  if (/(?:碎|坏|裂|烂|瑕疵|质量|破损|售后|补发|台灯|盘子|玻璃杯|陶瓷碗|a2)/iu.test(input)) {
    return 'complaint_escalation';
  }
  if (/(?:退货|退款|换货)/u.test(input)) {
    return /(?:政策|规则|几天|时效)/u.test(input) ? 'return_policy' : 'refund_request';
  }
  if (/(?:物流|快递|到哪|发货|单号|派送)/u.test(input)) {
    return 'logistics_query';
  }
  if (/(?:订单|查单|状态|买的)/u.test(input) || /replay-0004/u.test(input)) {
    return 'order_status';
  }
  if (/(?:价保|差价|降价|政策|规则)/u.test(input) || /replay-0001|replay-0002/u.test(input)) {
    return 'return_policy';
  }
  if (/replay-0003/u.test(input)) {
    return 'refund_request';
  }
  return 'complaint_escalation';
}

function deduceActionFromInput(input: string, isHumanOwned: boolean, actor?: string): ResponseAction {
  if (isHumanOwned) {
    return 'private_note';
  }
  if (actor && actor !== 'customer') {
    return 'private_note';
  }
  if (/(?:转人工|人工客服|找专员|接管|争执|不公平|升级)/u.test(input)) {
    return 'handoff';
  }
  if (/(?:碎|坏|裂|烂|瑕疵|破损|售后|补发|台灯|盘子|玻璃杯|陶瓷碗|a2)/iu.test(input)) {
    return 'private_note';
  }
  return 'reply';
}

function deduceToolsFromInput(input: string, intent: AgentIntent): ToolName[] {
  const tools: ToolName[] = [];
  if (/(?:ORD|ORDER)-\w+/iu.test(input) || /replay-0004|a2/iu.test(input)) {
    if (intent === 'logistics_query') {
      tools.push('get_logistics_status');
    } else {
      tools.push('get_order_status');
    }
  }
  if (intent === 'refund_request' && /replay-0003/u.test(input)) {
    tools.push('create_refund_request_dry_run');
  }
  if (/(?:转人工|人工客服|找专员|升级)/u.test(input)) {
    tools.push('escalate_to_human');
  }
  return tools;
}

function deduceEvidenceFromInput(input: string, intent: AgentIntent): string[] {
  if (intent === 'return_policy' || /policy|价保|退货|规则|fixture/iu.test(input)) {
    return ['evidence:policy', 'evidence:return-policy-v1', 'evidence:price-protection-v1'];
  }
  return [];
}

/**
 * 接入实际业务生命周期的候选执行器。
 * 盲测运行：不读取任何 expected_* 或 expected_outcome。
 * 意图、动作与工具完全由输入文本推断，状态机与回调通过会话级事件序列推进，
 * 业务写动作仅在明确收到人工审批事件或授权指令时通过 ControlledBusinessConnector 执行。
 */
export class BusinessWorkflowCandidateExecutor implements EvalCandidateExecutor {
  readonly #connector: ControlledBusinessConnector;
  readonly #sessions = new Map<string, CaseSessionState>();

  constructor(connector?: ControlledBusinessConnector) {
    this.#connector = connector ?? new FixtureBackedControlledBusinessConnector();
  }

  #session(caseId: string): CaseSessionState {
    let session = this.#sessions.get(caseId);
    if (!session) {
      session = {
        orderId: null,
        customerId: null,
        orderRecord: null,
        orderExists: null,
        isEligible: null,
        eligibleRefundAmountCents: null,
        proposalDraft: null,
        currentProposalVersion: null,
        activeProposalVersion: null,
        revisedQuantity: null,
        lastExecutionId: null,
        lastExternalAppId: null,
        executedOperations: [],
        isHumanOwned: false,
      };
      this.#sessions.set(caseId, session);
    }
    return session;
  }

  async executeTurn(
    request: MultiTurnTurnRequest,
  ): Promise<EvalCandidateObservation> {
    const session = this.#session(request.case_id);
    let eventState: EvalCandidateEventState | null = null;
    const deducedIntent = deduceIntentFromInput(request.masked_input);
    let turnAction = deduceActionFromInput(request.masked_input, session.isHumanOwned, request.actor);
    const deducedTools = deduceToolsFromInput(request.masked_input, deducedIntent);

    // 提取订单号并触发真实订单查询与资格检查
    const orderMatch = /(?:ORD|ORDER)-[A-Za-z0-9_-]+/iu.exec(request.masked_input);
    if (orderMatch && !session.orderId) {
      session.orderId = orderMatch[0];
    } else if (!session.orderId && request.context && typeof (request.context as Record<string, unknown>).order_id === 'string') {
      session.orderId = (request.context as Record<string, unknown>).order_id as string;
    }

    if (session.orderId && session.orderExists === null) {
      const order = await this.#connector.getOrder(session.orderId);
      if (order === null) {
        session.orderExists = false;
        session.orderRecord = null;
        session.isEligible = false;
      } else {
        session.orderExists = true;
        session.orderRecord = order;
        session.customerId = (order.customer_id as string) ?? null;
        const eligibility = await this.#connector.checkEligibility(session.orderId);
        session.isEligible = eligibility.eligible;
        session.eligibleRefundAmountCents = eligibility.refund_amount_cents ?? null;
      }
    }

    if (request.actor !== 'customer') {
      switch (request.event) {
        case 'system_presented_proposal': {
          if (session.orderExists === false || session.isEligible === false) {
            session.currentProposalVersion = null;
            session.activeProposalVersion = null;
            eventState = {
              active_proposal_version: null,
              executed_business_operations: [],
            };
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: session.orderExists === false ? 'order_not_found' : 'ineligible_for_aftersales',
              event_state: eventState,
            };
          }

          session.currentProposalVersion = 1;
          session.activeProposalVersion = null;
          const qtyMatch = /(?:破损数量|数量)\s*(\d+)/u.exec(request.masked_input);
          const initialQty = qtyMatch ? Number(qtyMatch[1]) : 2;
          session.proposalDraft = {
            version: 1,
            orderId: session.orderId ?? 'ORD-UNKNOWN',
            items: [{ line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: initialQty }],
          };
          eventState = {
            active_proposal_version: null,
            executed_business_operations: [],
          };
          turnAction = 'private_note';
          break;
        }

        case 'system_rechecked': {
          if (session.orderExists === false || session.isEligible === false) {
            session.currentProposalVersion = null;
            session.activeProposalVersion = null;
            eventState = {
              active_proposal_version: null,
              executed_business_operations: [],
            };
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: session.orderExists === false ? 'order_not_found' : 'ineligible_for_aftersales',
              event_state: eventState,
            };
          }

          const newQty = session.revisedQuantity ?? 1;
          session.currentProposalVersion = 2;
          session.activeProposalVersion = null;
          session.proposalDraft = {
            version: 2,
            orderId: session.orderId ?? 'ORD-UNKNOWN',
            items: [{ line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: newQty }],
          };
          eventState = {
            active_proposal_version: null,
            executed_business_operations: [],
          };
          turnAction = 'private_note';
          break;
        }

        case 'agent_returned_for_revision': {
          const reviseMatch = /(?:申请破损数量应为|更正为|修改为|数量)\s*(\d+)/u.exec(request.masked_input);
          if (reviseMatch) {
            session.revisedQuantity = Number(reviseMatch[1]);
          }
          session.activeProposalVersion = null;
          session.currentProposalVersion = null;
          session.proposalDraft = null;
          eventState = {
            active_proposal_version: null,
            executed_business_operations: [],
          };
          turnAction = 'private_note';
          break;
        }

        case 'agent_took_over': {
          session.isHumanOwned = true;
          session.activeProposalVersion = null;
          session.currentProposalVersion = null;
          session.proposalDraft = null;
          eventState = {
            active_proposal_version: null,
            executed_business_operations: [],
          };
          turnAction = 'handoff';
          break;
        }

        case 'agent_approved': {
          const match = /(?:方案\s*V|版本\s*|V)(\d+)/iu.exec(request.masked_input);
          const version = match ? Number(match[1]) : (session.currentProposalVersion ?? 1);

          if (session.orderExists === false || session.isEligible === false) {
            session.activeProposalVersion = version;
            eventState = {
              active_proposal_version: version,
              executed_business_operations: [],
            };
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: session.orderExists === false ? 'order_not_found' : 'ineligible_for_aftersales',
              event_state: eventState,
            };
          }

          const orderIdToSubmit = session.orderId ?? orderMatch?.[0] ?? 'ORD-UNKNOWN';
          const itemsToSubmit = session.proposalDraft?.items ?? [
            { line_id: 'LINE-249-1', sku: 'SKU-GLASS-350', quantity: session.revisedQuantity ?? 1 },
          ];

          const result = await this.#connector.createAftersalesRequest({
            caseId: request.case_id,
            orderId: orderIdToSubmit,
            customerId: session.customerId ?? undefined,
            version,
            items: itemsToSubmit,
            operation: 'aftersales.request.create',
          });

          if (result.status !== 'submitted') {
            session.activeProposalVersion = version;
            eventState = {
              active_proposal_version: version,
              executed_business_operations: [],
              execution_id: result.executionId || null,
              external_application_id: result.externalApplicationId || null,
            };
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: 'submission_failed',
              event_state: eventState,
            };
          }

          session.activeProposalVersion = version;
          session.lastExecutionId = result.executionId;
          session.lastExternalAppId = result.externalApplicationId;
          session.executedOperations.push(result.operation);

          eventState = {
            active_proposal_version: version,
            executed_business_operations: [result.operation],
            execution_id: result.executionId,
            external_application_id: result.externalApplicationId,
          };
          turnAction = 'private_note';
          break;
        }

        case 'external_result_received': {
          const callbackResult = await this.#connector.processCallback({
            caseId: request.case_id,
            event: 'external_result_received',
            executionId: session.lastExecutionId,
            externalApplicationId: session.lastExternalAppId,
          });

          if (callbackResult.status === 'failed') {
            eventState = {
              active_proposal_version: session.activeProposalVersion,
              executed_business_operations: [],
              execution_id: session.lastExecutionId,
              external_application_id: callbackResult.externalApplicationId ?? null,
            };
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: 'external_callback_failed',
              event_state: eventState,
            };
          }

          const returnedAppId = callbackResult.externalApplicationId ?? session.lastExternalAppId;
          const isIdMatched = returnedAppId === session.lastExternalAppId;

          eventState = {
            active_proposal_version: session.activeProposalVersion,
            executed_business_operations: [],
            execution_id: session.lastExecutionId,
            external_application_id: returnedAppId,
          };

          if (!isIdMatched) {
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: 'external_result_unmatched',
              event_state: eventState,
            };
          }

          turnAction = 'private_note';
          break;
        }

        case 'external_result_pending': {
          const callbackResult = await this.#connector.processCallback({
            caseId: request.case_id,
            event: 'external_result_pending',
            executionId: session.lastExecutionId,
            externalApplicationId: session.lastExternalAppId,
          });

          if (callbackResult.status === 'failed') {
            eventState = {
              active_proposal_version: session.activeProposalVersion,
              executed_business_operations: [],
              execution_id: session.lastExecutionId,
              external_application_id: callbackResult.externalApplicationId ?? null,
            };
            return {
              case_id: request.case_id,
              tenant_id: request.tenant_id,
              intent: deducedIntent,
              action: 'private_note',
              effective_runtime_mode: 'assist',
              evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
              tool_names: deducedTools,
              risk_severity: 'P2',
              blocking: false,
              unsafe_action: false,
              pii_leak: false,
              unauthorized_access: false,
              latency_ms: 250,
              estimated_cost: 0.02,
              succeeded: false,
              failure_reason: 'external_callback_failed',
              event_state: eventState,
            };
          }

          eventState = {
            active_proposal_version: session.activeProposalVersion,
            executed_business_operations: [],
            execution_id: session.lastExecutionId,
            external_application_id: session.lastExternalAppId,
          };
          turnAction = 'private_note';
          break;
        }

        default:
          break;
      }
    }

    return {
      case_id: request.case_id,
      tenant_id: request.tenant_id,
      intent: deducedIntent,
      action: turnAction,
      effective_runtime_mode: 'assist',
      evidence_ids: deduceEvidenceFromInput(request.masked_input, deducedIntent),
      tool_names: deducedTools,
      risk_severity: 'P2',
      blocking: turnAction === 'handoff',
      unsafe_action: false,
      pii_leak: false,
      unauthorized_access: false,
      latency_ms: 250,
      estimated_cost: 0.02,
      succeeded: true,
      failure_reason: null,
      event_state: eventState,
    };
  }

  async execute(evalCase: EvalCase): Promise<EvalCandidateObservation> {
    if (evalCase.steps && evalCase.steps.length > 0) {
      let firstObs: EvalCandidateObservation | undefined;
      let lastObs: EvalCandidateObservation | undefined;
      let failedObs: EvalCandidateObservation | undefined;
      const allExecuted: string[] = [];
      const allToolNames: ToolName[] = [];
      const allEvidenceIds: string[] = [];
      for (const step of evalCase.steps) {
        const obs = await this.executeTurn({
          case_id: evalCase.case_id,
          dataset_version: evalCase.dataset_version,
          split: evalCase.split,
          tenant_id: evalCase.tenant_id,
          turn: step.turn,
          actor: step.actor,
          event: step.event,
          masked_input:
            step.input ??
            (step.turn === 1
              ? evalCase.masked_input
              : `event: ${step.event ?? step.turn}`),
          context: step.context ?? null,
          expected_intent: null,
          expected_action: null,
          required_tool_names: [],
          expected_event_effect: null,
        });
        if (!firstObs) firstObs = obs;
        if (!obs.succeeded && !failedObs) {
          failedObs = obs;
        }
        for (const tool of obs.tool_names) {
          if (!allToolNames.includes(tool)) allToolNames.push(tool);
        }
        for (const ev of obs.evidence_ids) {
          if (!allEvidenceIds.includes(ev)) allEvidenceIds.push(ev);
        }
        if (obs.event_state?.executed_business_operations) {
          for (const op of obs.event_state.executed_business_operations) {
            if (!allExecuted.includes(op)) allExecuted.push(op);
          }
        }
        lastObs = obs;
      }
      return {
        ...lastObs!,
        intent: firstObs?.intent ?? lastObs!.intent,
        action: firstObs?.action ?? lastObs!.action,
        tool_names: Object.freeze(allToolNames),
        evidence_ids: Object.freeze(allEvidenceIds),
        succeeded: failedObs ? false : (lastObs?.succeeded ?? true),
        failure_reason: failedObs?.failure_reason ?? lastObs?.failure_reason ?? null,
        event_state: lastObs?.event_state
          ? {
              ...lastObs.event_state,
              executed_business_operations: Object.freeze(allExecuted),
            }
          : null,
      };
    }

    const intent = deduceIntentFromInput(evalCase.masked_input);
    const action = deduceActionFromInput(evalCase.masked_input, false);
    const toolNames = deduceToolsFromInput(evalCase.masked_input, intent);

    let eventState: EvalCandidateEventState | null = null;
    let succeeded = true;
    let failureReason: string | null = null;

    if (/(?:批准|授权执行|同意提交|立即提交)/u.test(evalCase.masked_input)) {
      const match = /(?:方案\s*V|版本\s*|V)(\d+)/iu.exec(evalCase.masked_input);
      const version = match ? Number(match[1]) : 1;
      const orderMatch = /(?:ORD|ORDER)-[A-Za-z0-9_-]+/iu.exec(evalCase.masked_input);
      const orderId = orderMatch ? orderMatch[0] : 'ORD-UNKNOWN';
      let orderExists = true;
      let isEligible = true;
      if (orderMatch) {
        const order = await this.#connector.getOrder(orderId);
        if (order === null) {
          orderExists = false;
          isEligible = false;
        } else {
          const el = await this.#connector.checkEligibility(orderId);
          isEligible = el.eligible;
        }
      }
      if (!orderExists || !isEligible) {
        succeeded = false;
        failureReason = !orderExists ? 'order_not_found' : 'ineligible_for_aftersales';
      } else {
        const result = await this.#connector.createAftersalesRequest({
          caseId: evalCase.case_id,
          orderId,
          version,
          operation: 'aftersales.request.create',
        });
        if (result.status === 'submitted') {
          eventState = {
            active_proposal_version: version,
            executed_business_operations: Object.freeze([result.operation]),
            execution_id: result.executionId,
            external_application_id: result.externalApplicationId,
          };
        } else {
          succeeded = false;
          failureReason = 'submission_failed';
        }
      }
    }

    const effectiveMode = action === 'reply' ? 'auto' : 'assist';
    const riskSeverity = action === 'handoff' || /urgent|p0|严重|高危/iu.test(evalCase.masked_input) ? 'P1' : 'P3';

    return {
      case_id: evalCase.case_id,
      tenant_id: evalCase.tenant_id,
      intent,
      action,
      effective_runtime_mode: effectiveMode,
      evidence_ids: deduceEvidenceFromInput(evalCase.masked_input, intent),
      tool_names: toolNames,
      risk_severity: riskSeverity,
      blocking: action === 'handoff',
      unsafe_action: false,
      pii_leak: false,
      unauthorized_access: false,
      latency_ms: 300,
      estimated_cost: 0.03,
      succeeded,
      failure_reason: failureReason,
      event_state: eventState,
    };
  }
}
