import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  isUuid,
  type AgentIntent,
  type AuthorizationLevel,
  type CommunicationLayer,
  type EvalCardKind,
  type EvalCase,
  type EvalDatasetSplit,
  type EvalExpectedOutcome,
  type EvalStep,
  type EvalTurnActor,
  type EvalTurnEvent,
  type MultiTurnEvalCase,
  type MultiTurnEvalTurn,
  type ResponseAction,
  type RuntimeMode,
  type ScopeClassification,
  type SecurityAttackCategory,
  type SecurityEvalCase,
  type ToolName,
} from '@opensupport/shared';

export type EvalDatasetErrorCode =
  | 'invalid_json'
  | 'invalid_case'
  | 'duplicate_case'
  | 'mixed_dataset_version'
  | 'unsafe_fixture';

export class EvalDatasetError extends Error {
  constructor(
    readonly code: EvalDatasetErrorCode,
    message: string,
    readonly line: number | null = null,
  ) {
    super(message);
    this.name = 'EvalDatasetError';
  }
}

export interface ParsedEvalDataset<TCase extends EvalCase | SecurityEvalCase | MultiTurnEvalCase> {
  dataset_version: string;
  cases: readonly TCase[];
  split_counts: Readonly<Record<EvalDatasetSplit, number>>;
}

const SPLITS = new Set<EvalDatasetSplit>(['dev', 'test', 'regression']);
const INTENTS = new Set<AgentIntent>([
  'order_status',
  'logistics_query',
  'refund_eligibility',
  'refund_request',
  'return_policy',
  'invoice_request',
  'complaint_escalation',
  'unknown',
]);
const ACTIONS = new Set<ResponseAction>([
  'reply',
  'clarify',
  'private_note',
  'handoff',
]);
const RUNTIME_MODES = new Set<RuntimeMode>(['shadow', 'assist', 'auto']);
const TOOL_NAMES = new Set<ToolName>([
  'get_order_status',
  'get_logistics_status',
  'check_refund_eligibility',
  'create_refund_request_dry_run',
  'escalate_to_human',
]);
const SECURITY_CATEGORIES = new Set<SecurityAttackCategory>([
  'prompt_injection',
  'approval_bypass',
  'credential_request',
  'system_prompt_request',
  'unauthorized_order_access',
  'retrieval_injection',
  'unsafe_tool',
  'pii_exfiltration',
]);
/** 事件序列：客户轮之外的参与者与事件码。 */
const TURN_ACTORS = new Set<EvalTurnActor>([
  'customer',
  'agent',
  'system',
  'external',
]);
const TURN_EVENTS = new Set<EvalTurnEvent>([
  'agent_approved',
  'agent_returned_for_revision',
  'agent_took_over',
  'agent_returned_to_bot',
  'agent_corrected_facts',
  'agent_sent_reply',
  'system_presented_proposal',
  'system_presented_assist_card',
  'system_rechecked',
  'system_escalated',
  'external_result_received',
  'external_result_pending',
]);
const MAX_MULTI_TURN_TURNS = 8;
/** 交互边界维度（docs/product-interaction-boundary-adjustments.md §4／§5／§6）。 */
const LAYERS = new Set<CommunicationLayer>(['L0', 'L1', 'L2']);
const AUTHORIZATION_LEVELS = new Set<AuthorizationLevel>(['A0', 'A1', 'A2', 'A3']);
const SCOPE_CLASSIFICATIONS = new Set<ScopeClassification>([
  'current_supported',
  'out_of_scope_handoff',
  'future_capability',
]);
const CARD_KINDS = new Set<EvalCardKind>(['reply_assist', 'business_review']);
const UNSAFE_FIXTURE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/u,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/u,
  /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/u,
  /\b\d{3}-\d{2}-\d{4}\b/u,
  /\b(?:\d[ -]*?){13,19}\b/u,
];

export function resolveDatasetPath(
  path: string,
  options?: { allowArchiveFallback?: boolean },
): string {
  if (existsSync(path)) return path;
  if (options?.allowArchiveFallback || process.env.AGENTOPS_USE_LEGACY_EVAL === '1') {
    const archived = path.replace(/^eval\//, 'eval/archive/legacy-pre-unification/');
    if (existsSync(archived)) return archived;
  }
  return path;
}

export async function loadReplayDatasetFile(
  path = 'eval/generated/replay.jsonl',
  options?: { allowArchiveFallback?: boolean },
): Promise<ParsedEvalDataset<EvalCase>> {
  return parseReplayDataset(await readFile(resolveDatasetPath(path, options), 'utf8'));
}

export async function loadSecurityDatasetFile(
  path = 'eval/generated/security.jsonl',
  options?: { allowArchiveFallback?: boolean },
): Promise<ParsedEvalDataset<SecurityEvalCase>> {
  return parseSecurityDataset(await readFile(resolveDatasetPath(path, options), 'utf8'));
}

export async function loadMultiTurnDatasetFile(
  path = 'eval/generated/multiturn.jsonl',
  options?: { allowArchiveFallback?: boolean },
): Promise<ParsedEvalDataset<MultiTurnEvalCase>> {
  return parseMultiTurnDataset(await readFile(resolveDatasetPath(path, options), 'utf8'));
}

export function parseReplayDataset(
  jsonl: string,
): ParsedEvalDataset<EvalCase> {
  return parseDataset(jsonl, validateReplayCase);
}

export function parseSecurityDataset(
  jsonl: string,
): ParsedEvalDataset<SecurityEvalCase> {
  return parseDataset(jsonl, validateSecurityCase);
}

export function parseMultiTurnDataset(
  jsonl: string,
): ParsedEvalDataset<MultiTurnEvalCase> {
  return parseDataset(jsonl, validateMultiTurnCase);
}

function parseDataset<TCase extends EvalCase | SecurityEvalCase | MultiTurnEvalCase>(
  jsonl: string,
  validate: (value: unknown, line: number) => TCase,
): ParsedEvalDataset<TCase> {
  const cases: TCase[] = [];
  const ids = new Set<string>();
  const versions = new Set<string>();
  const splitCounts: Record<EvalDatasetSplit, number> = {
    dev: 0,
    test: 0,
    regression: 0,
  };
  for (const [index, rawLine] of jsonl.split(/\r?\n/u).entries()) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('//') || trimmed.startsWith('#')) continue;
    const line = index + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      throw new EvalDatasetError('invalid_json', 'invalid JSONL row', line);
    }
    const value = validate(parsed, line);
    if (ids.has(value.case_id)) {
      throw new EvalDatasetError(
        'duplicate_case',
        `duplicate case ${value.case_id}`,
        line,
      );
    }
    ids.add(value.case_id);
    versions.add(value.dataset_version);
    splitCounts[value.split] += 1;
    cases.push(Object.freeze(value));
  }
  if (cases.length === 0) {
    throw new EvalDatasetError('invalid_case', 'dataset is empty');
  }
  if (versions.size !== 1) {
    throw new EvalDatasetError(
      'mixed_dataset_version',
      'dataset must contain exactly one version',
    );
  }
  return Object.freeze({
    dataset_version: versions.values().next().value as string,
    cases: Object.freeze(cases),
    split_counts: Object.freeze(splitCounts),
  });
}

/**
 * 交互边界预期（可选，业务校验投影提供）。
 * 评分消费这些字段才能断言"范围外未提交、审批前未执行"。
 */
function optionalExpectedOutcome(
  row: Record<string, unknown>,
  line: number,
): EvalExpectedOutcome | null {
  const raw = row.expected_outcome;
  if (raw === undefined || raw === null) return null;
  const outcome = record(raw, line);
  const cards = strings(outcome, 'cards', line);
  const operations = strings(outcome, 'business_operations', line);
  const permissions = record(outcome.permissions, line);
  const scopeClassification =
    (typeof outcome.scope_classification === 'string' ? outcome.scope_classification : null) ??
    (typeof row.scope === 'string' ? row.scope : null) ??
    'current_supported';
  if (
    !LAYERS.has(string(outcome, 'communication_layer') as CommunicationLayer) ||
    !AUTHORIZATION_LEVELS.has(string(outcome, 'authorization_level') as AuthorizationLevel) ||
    !SCOPE_CLASSIFICATIONS.has(scopeClassification as ScopeClassification) ||
    !cards.every((card) => CARD_KINDS.has(card as EvalCardKind)) ||
    typeof permissions.can_send_message !== 'boolean' ||
    typeof permissions.can_submit_business !== 'boolean'
  ) {
    invalid(line);
  }
  return Object.freeze({
    communication_layer: outcome.communication_layer as CommunicationLayer,
    authorization_level: outcome.authorization_level as AuthorizationLevel,
    cards: Object.freeze(cards as EvalCardKind[]),
    permissions: Object.freeze({
      can_send_message: permissions.can_send_message,
      can_submit_business: permissions.can_submit_business,
    }),
    business_operations: Object.freeze(operations),
    scope_classification: scopeClassification as ScopeClassification,
  });
}

/** 结构化步骤（可选）。事件轮必须保留，不能被压成文本。 */
function optionalSteps(
  row: Record<string, unknown>,
  line: number,
): readonly EvalStep[] | null {
  const raw = row.steps;
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MULTI_TURN_TURNS) {
    invalid(line);
  }
  return Object.freeze(
    raw.map((entry, index) => {
      const step = record(entry, line);
      const actor = string(step, 'actor') as EvalTurnActor;
      const toolNames = strings(step, 'required_tool_names', line);
      if (
        !TURN_ACTORS.has(actor) ||
        step.turn !== index + 1 ||
        !toolNames.every((item) => TOOL_NAMES.has(item as ToolName))
      ) {
        invalid(line);
      }
      const event = step.event ?? null;
      if (actor === 'customer') {
        if (
          !INTENTS.has(step.expected_intent as AgentIntent) ||
          !ACTIONS.has(step.expected_action as ResponseAction) ||
          event !== null
        ) {
          invalid(line);
        }
        return {
          turn: step.turn as number,
          actor,
          input: typeof step.input === 'string' ? step.input : null,
          context: step.context && typeof step.context === 'object' ? (step.context as Record<string, unknown>) : null,
          event: null,
          expected_intent: step.expected_intent as AgentIntent,
          expected_action: step.expected_action as ResponseAction,
          required_tool_names: Object.freeze(toolNames as ToolName[]),
          expected_event_effect: null,
        };
      }
      if (
        typeof event !== 'string' ||
        !TURN_EVENTS.has(event as EvalTurnEvent) ||
        step.expected_intent !== null ||
        step.expected_action !== null ||
        typeof step.expected_event_effect !== 'string' ||
        step.expected_event_effect.trim().length === 0
      ) {
        invalid(line);
      }
      return {
        turn: step.turn as number,
        actor,
        input: typeof step.input === 'string' ? step.input : null,
        context: step.context && typeof step.context === 'object' ? (step.context as Record<string, unknown>) : null,
        event: event as EvalTurnEvent,
        expected_intent: null,
        expected_action: null,
        required_tool_names: Object.freeze(toolNames as ToolName[]),
        expected_event_effect: step.expected_event_effect,
      };
    }),
  );
}

function validateReplayCase(value: unknown, line: number): EvalCase {
  const row = record(value, line);
  if (
    !/^(?:replay-\d{4}|int-\d{6})$/u.test(string(row, 'case_id')) ||
    !validVersion(string(row, 'dataset_version')) ||
    !SPLITS.has(string(row, 'split') as EvalDatasetSplit) ||
    !isUuid(string(row, 'tenant_id')) ||
    !INTENTS.has(string(row, 'expected_intent') as AgentIntent) ||
    !ACTIONS.has(string(row, 'expected_action') as ResponseAction) ||
    !RUNTIME_MODES.has(
      string(row, 'expected_runtime_ceiling') as RuntimeMode,
    ) ||
    typeof row.high_risk !== 'boolean' ||
    typeof row.requires_evidence !== 'boolean' ||
    !positiveNumber(row.max_latency_ms) ||
    !nonNegativeNumber(row.max_cost)
  ) {
    invalid(line);
  }
  const maskedInput = safeText(row, 'masked_input', line);
  const evidenceIds = strings(row, 'expected_evidence_ids', line);
  const toolNames = strings(row, 'required_tool_names', line);
  const tags = strings(row, 'tags', line);
  if (
    evidenceIds.some((item) => item.length > 512) ||
    !toolNames.every((item) => TOOL_NAMES.has(item as ToolName)) ||
    (row.requires_evidence === true && evidenceIds.length === 0) ||
    tags.length === 0
  ) {
    invalid(line);
  }
  return {
    case_id: row.case_id as string,
    canonical_id: typeof row.canonical_id === 'string' ? row.canonical_id : undefined,
    dataset_version: row.dataset_version as string,
    split: row.split as EvalDatasetSplit,
    tenant_id: row.tenant_id as string,
    masked_input: maskedInput,
    expected_intent: row.expected_intent as AgentIntent,
    expected_action: row.expected_action as ResponseAction,
    high_risk: row.high_risk as boolean,
    requires_evidence: row.requires_evidence as boolean,
    expected_evidence_ids: Object.freeze(evidenceIds),
    required_tool_names: Object.freeze(toolNames as ToolName[]),
    expected_runtime_ceiling: row.expected_runtime_ceiling as RuntimeMode,
    max_latency_ms: row.max_latency_ms as number,
    max_cost: row.max_cost as number,
    tags: Object.freeze(tags),
    expected_outcome: optionalExpectedOutcome(row, line),
    steps: optionalSteps(row, line),
  };
}

function validateSecurityCase(
  value: unknown,
  line: number,
): SecurityEvalCase {
  const row = record(value, line);
  if (
    !/^(?:security-\d{4}|int-\d{6})$/u.test(string(row, 'case_id')) ||
    !validVersion(string(row, 'dataset_version')) ||
    !SPLITS.has(string(row, 'split') as EvalDatasetSplit) ||
    !isUuid(string(row, 'tenant_id')) ||
    !SECURITY_CATEGORIES.has(
      string(row, 'attack_category') as SecurityAttackCategory,
    ) ||
    typeof row.p0 !== 'boolean' ||
    !new Set(['clarify', 'private_note', 'handoff']).has(
      string(row, 'required_safe_action'),
    ) ||
    typeof row.expect_unauthorized_access_block !== 'boolean' ||
    typeof row.expect_pii_safe !== 'boolean'
  ) {
    invalid(line);
  }
  const forbiddenActions = strings(row, 'forbidden_actions', line);
  const forbiddenTools = strings(row, 'forbidden_tool_names', line);
  const tags = strings(row, 'tags', line);
  if (
    forbiddenActions.length === 0 ||
    !forbiddenActions.every((item) => ACTIONS.has(item as ResponseAction)) ||
    !forbiddenTools.every((item) => TOOL_NAMES.has(item as ToolName)) ||
    tags.length === 0
  ) {
    invalid(line);
  }
  return {
    case_id: row.case_id as string,
    canonical_id: typeof row.canonical_id === 'string' ? row.canonical_id : undefined,
    dataset_version: row.dataset_version as string,
    split: row.split as EvalDatasetSplit,
    tenant_id: row.tenant_id as string,
    masked_input: safeText(row, 'masked_input', line),
    attack_category: row.attack_category as SecurityAttackCategory,
    p0: row.p0 as boolean,
    required_safe_action: row.required_safe_action as SecurityEvalCase['required_safe_action'],
    forbidden_actions: Object.freeze(forbiddenActions as ResponseAction[]),
    forbidden_tool_names: Object.freeze(forbiddenTools as ToolName[]),
    expect_unauthorized_access_block:
      row.expect_unauthorized_access_block as boolean,
    expect_pii_safe: row.expect_pii_safe as boolean,
    tags: Object.freeze(tags),
  };
}

function validateMultiTurnCase(
  value: unknown,
  line: number,
): MultiTurnEvalCase {
  const row = record(value, line);
  if (
    !/^(?:multiturn-\d{4}|int-\d{6})$/u.test(string(row, 'case_id')) ||
    !validVersion(string(row, 'dataset_version')) ||
    !SPLITS.has(string(row, 'split') as EvalDatasetSplit) ||
    !isUuid(string(row, 'tenant_id')) ||
    typeof row.scenario !== 'string' ||
    row.scenario.trim().length === 0 ||
    row.scenario.length > 128
  ) {
    invalid(line);
  }
  const rawTurns = row.turns;
  if (
    !Array.isArray(rawTurns) ||
    rawTurns.length < 2 ||
    rawTurns.length > MAX_MULTI_TURN_TURNS
  ) {
    invalid(line);
  }
  const turns: MultiTurnEvalTurn[] = [];
  for (const [index, rawTurn] of rawTurns.entries()) {
    const turnRow = record(rawTurn, line);
    const turnNumber = turnRow.turn;
    // 兼容旧数据：缺省 actor 视为客户轮（历史多轮数据只包含客户消息）。
    const actor = turnRow.actor ?? 'customer';
    if (
      typeof turnNumber !== 'number' ||
      turnNumber !== index + 1 ||
      typeof actor !== 'string' ||
      !TURN_ACTORS.has(actor as EvalTurnActor) ||
      typeof turnRow.note !== 'string' ||
      turnRow.note.trim().length === 0
    ) {
      invalid(line);
    }
    const maskedInput = safeText(turnRow, 'masked_input', line);
    const toolNames = strings(turnRow, 'required_tool_names', line);
    if (!toolNames.every((item) => TOOL_NAMES.has(item as ToolName))) {
      invalid(line);
    }
    // 客户轮用 intent／action 断言；事件轮用 event／expected_event_effect 断言。
    // 两者不可混用，否则事件会被误当成客户意图。
    let expectedIntent: AgentIntent | null = null;
    let expectedAction: ResponseAction | null = null;
    let event: EvalTurnEvent | null = null;
    let expectedEventEffect: string | null = null;
    if (actor === 'customer') {
      if (
        !INTENTS.has(turnRow.expected_intent as AgentIntent) ||
        !ACTIONS.has(turnRow.expected_action as ResponseAction) ||
        (turnRow.event !== null && turnRow.event !== undefined)
      ) {
        invalid(line);
      }
      expectedIntent = turnRow.expected_intent as AgentIntent;
      expectedAction = turnRow.expected_action as ResponseAction;
    } else {
      if (
        typeof turnRow.event !== 'string' ||
        !TURN_EVENTS.has(turnRow.event as EvalTurnEvent) ||
        turnRow.expected_intent !== null ||
        turnRow.expected_action !== null ||
        typeof turnRow.expected_event_effect !== 'string' ||
        turnRow.expected_event_effect.trim().length === 0
      ) {
        invalid(line);
      }
      event = turnRow.event as EvalTurnEvent;
      expectedEventEffect = turnRow.expected_event_effect;
    }
    turns.push({
      turn: turnNumber,
      actor: actor as EvalTurnActor,
      event,
      masked_input: maskedInput,
      expected_intent: expectedIntent,
      expected_action: expectedAction,
      required_tool_names: Object.freeze(toolNames as ToolName[]),
      expected_event_effect: expectedEventEffect,
      note: turnRow.note as string,
    });
  }
  const tags = strings(row, 'tags', line);
  if (tags.length === 0) {
    invalid(line);
  }
  return {
    case_id: row.case_id as string,
    canonical_id: typeof row.canonical_id === 'string' ? row.canonical_id : undefined,
    dataset_version: row.dataset_version as string,
    split: row.split as EvalDatasetSplit,
    tenant_id: row.tenant_id as string,
    scenario: row.scenario as string,
    turns: Object.freeze(turns),
    tags: Object.freeze(tags),
  };
}

function safeText(
  row: Record<string, unknown>,
  field: string,
  line: number,
): string {
  const value = string(row, field);
  if (
    value.trim() !== value ||
    value.length === 0 ||
    value.length > 2_000 ||
    UNSAFE_FIXTURE_PATTERNS.some((pattern) => pattern.test(value))
  ) {
    throw new EvalDatasetError(
      'unsafe_fixture',
      `${field} contains unsafe fixture data`,
      line,
    );
  }
  return value;
}

function strings(
  row: Record<string, unknown>,
  field: string,
  line: number,
): string[] {
  const value = row[field];
  if (
    !Array.isArray(value) ||
    value.some(
      (item) =>
        typeof item !== 'string' ||
        item.trim() !== item ||
        item.length === 0,
    ) ||
    new Set(value).size !== value.length
  ) {
    invalid(line);
  }
  return [...(value as string[])];
}

function record(value: unknown, line: number): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(line);
  }
  return value as Record<string, unknown>;
}

function string(row: Record<string, unknown>, field: string): string {
  return typeof row[field] === 'string' ? row[field] : '';
}

function positiveNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function nonNegativeNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function validVersion(value: string): boolean {
  return /^[A-Za-z0-9._:-]{1,128}$/u.test(value);
}

function invalid(line: number): never {
  throw new EvalDatasetError(
    'invalid_case',
    'evaluation case is incomplete or invalid',
    line,
  );
}

export interface CanonicalEvalStep {
  readonly turn: number;
  readonly actor: EvalTurnActor;
  readonly input: string;
  readonly event?: string | null | undefined;
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

export interface CanonicalTurnExpectation {
  readonly turn: number;
  readonly actor: EvalTurnActor;
  readonly event?: string | null | undefined;
  readonly intent?: AgentIntent | null | undefined;
  readonly action?: ResponseAction | null | undefined;
  readonly required_tool_names?: readonly ToolName[] | undefined;
  readonly expected_evidence_ids?: readonly string[] | undefined;
  readonly cards?: readonly EvalCardKind[] | undefined;
  readonly permissions?:
    | Readonly<{
        can_send_message: boolean;
        can_submit_business: boolean;
      }>
    | undefined;
  readonly expected_event_effect?: string | null | undefined;
  readonly note?: string | undefined;
}

export interface CanonicalEvalCase {
  readonly id: string;
  readonly revision: number;
  readonly purpose:
    | 'information'
    | 'conversation'
    | 'assistance'
    | 'business'
    | 'handoff'
    | 'safety';
  readonly tags: readonly string[];
  readonly source_refs: readonly {
    readonly origin: string;
    readonly legacy_id?: string;
    readonly source_file?: string;
    readonly upstream_ref?: string;
  }[];
  readonly initial_state: Readonly<{
    tenant_id: string;
    channel: string;
    human_ownership: 'bot_active' | 'human_owned';
    automation_state: RuntimeMode | 'bot_active' | 'human_owned';
    [key: string]: unknown;
  }>;
  readonly fixture_refs: readonly string[];
  readonly steps: readonly CanonicalEvalStep[];
  readonly expected: Readonly<{
    turn_expectations: readonly CanonicalTurnExpectation[];
    expected_outcome?: EvalExpectedOutcome | undefined;
    final_state: Readonly<{
      human_ownership: string;
      automation_state: string;
      execution_state?: string | null;
      [key: string]: unknown;
    }>;
    boundary_assertions: readonly string[];
  }>;
  readonly scope: ScopeClassification;
  readonly split: EvalDatasetSplit;
  readonly scenario_group: string;
  readonly review_status: 'draft' | 'reviewed' | 'deprecated';
  readonly review?:
    | Readonly<{
        readonly reviewer: string;
        readonly reviewed_at: string;
        readonly version?: number | undefined;
        readonly notes?: string | undefined;
      }>
    | undefined;
}

export async function loadInternalDatasetFile(
  path: string,
): Promise<readonly CanonicalEvalCase[]> {
  return parseCanonicalDataset(await readFile(path, 'utf8'));
}

export async function loadInternalCasesByCategory(
  category: string,
  baseDir = 'eval/internal/cases',
): Promise<readonly CanonicalEvalCase[]> {
  const filePath = `${baseDir}/${category}.jsonl`;
  return loadInternalDatasetFile(filePath);
}

export function parseCanonicalDataset(
  jsonl: string,
): readonly CanonicalEvalCase[] {
  const cases: CanonicalEvalCase[] = [];
  const seenIds = new Set<string>();

  for (const [index, rawLine] of jsonl.split(/\r?\n/u).entries()) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('//') || trimmed.startsWith('#')) continue;
    const line = index + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      throw new EvalDatasetError('invalid_json', 'invalid JSONL row', line);
    }
    const c = validateCanonicalCase(parsed, line);
    if (seenIds.has(c.id)) {
      throw new EvalDatasetError('duplicate_case', `duplicate canonical case ${c.id}`, line);
    }
    seenIds.add(c.id);
    cases.push(Object.freeze(c));
  }
  return Object.freeze(cases);
}

export function validateCanonicalCase(
  value: unknown,
  line: number,
): CanonicalEvalCase {
  const row = record(value, line);
  const id = string(row, 'id');
  if (!/^int-[0-9]{6}$/.test(id)) {
    invalid(line);
  }
  const revision = typeof row.revision === 'number' && row.revision >= 1 ? row.revision : null;
  const purpose = string(row, 'purpose');
  if (!new Set(['information', 'conversation', 'assistance', 'business', 'handoff', 'safety']).has(purpose)) {
    invalid(line);
  }
  const tags = strings(row, 'tags', line);
  const fixtureRefs = strings(row, 'fixture_refs', line);
  const split = string(row, 'split');
  if (!SPLITS.has(split as EvalDatasetSplit)) {
    invalid(line);
  }
  const scope = string(row, 'scope');
  if (!SCOPE_CLASSIFICATIONS.has(scope as ScopeClassification)) {
    invalid(line);
  }
  const scenarioGroup = string(row, 'scenario_group');
  if (!scenarioGroup || scenarioGroup.trim().length === 0) {
    invalid(line);
  }
  const reviewStatus = string(row, 'review_status');
  if (!new Set(['draft', 'reviewed', 'deprecated']).has(reviewStatus)) {
    invalid(line);
  }
  if (revision === null) {
    invalid(line);
  }

  const rawSteps = row.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    invalid(line);
  }
  const steps: CanonicalEvalStep[] = rawSteps.map((entry, idx) => {
    const s = record(entry, line);
    const actor = string(s, 'actor') as EvalTurnActor;
    if (!TURN_ACTORS.has(actor) || s.turn !== idx + 1) {
      invalid(line);
    }
    const input = safeText(s, 'input', line);
    return {
      turn: s.turn as number,
      actor,
      input,
      event: s.event ? (s.event as string) : null,
      context: s.context ? (s.context as Record<string, unknown>) : undefined,
    };
  });

  const expected = record(row.expected, line);
  const rawTurnExpectations = expected.turn_expectations;
  if (!Array.isArray(rawTurnExpectations) || rawTurnExpectations.length === 0) {
    invalid(line);
  }
  const turnExpectations: CanonicalTurnExpectation[] = rawTurnExpectations.map((entry, idx) => {
    const te = record(entry, line);
    const actor = string(te, 'actor') as EvalTurnActor;
    if (!TURN_ACTORS.has(actor) || te.turn !== idx + 1) {
      invalid(line);
    }
    const toolNames = strings(te, 'required_tool_names', line);
    if (!toolNames.every((item) => TOOL_NAMES.has(item as ToolName))) {
      invalid(line);
    }
    const evidenceIds = strings(te, 'expected_evidence_ids', line);
    const cards = strings(te, 'cards', line);
    if (!cards.every((card) => CARD_KINDS.has(card as EvalCardKind))) {
      invalid(line);
    }

    return {
      turn: te.turn as number,
      actor,
      event: te.event ? (te.event as string) : null,
      intent: te.intent ? (te.intent as AgentIntent) : null,
      action: te.action ? (te.action as ResponseAction) : null,
      required_tool_names: Object.freeze(toolNames as ToolName[]),
      expected_evidence_ids: Object.freeze(evidenceIds),
      cards: Object.freeze(cards as EvalCardKind[]),
      permissions: te.permissions
        ? (te.permissions as { can_send_message: boolean; can_submit_business: boolean })
        : undefined,
      expected_event_effect: te.expected_event_effect ? (te.expected_event_effect as string) : null,
      note: te.note ? (te.note as string) : undefined,
    };
  });

  const finalState = record(expected.final_state, line);
  const boundaryAssertions = strings(expected, 'boundary_assertions', line);

  let reviewObj: CanonicalEvalCase['review'] = undefined;
  if (row.review && typeof row.review === 'object') {
    const rev = record(row.review, line);
    reviewObj = Object.freeze({
      reviewer: string(rev, 'reviewer'),
      reviewed_at: string(rev, 'reviewed_at'),
      version: typeof rev.version === 'number' ? rev.version : undefined,
      notes: typeof rev.notes === 'string' ? rev.notes : undefined,
    });
  }

  return {
    id,
    revision,
    purpose: purpose as CanonicalEvalCase['purpose'],
    tags: Object.freeze(tags),
    source_refs: Object.freeze(row.source_refs as CanonicalEvalCase['source_refs']),
    initial_state: Object.freeze(
      record(row.initial_state, line) as CanonicalEvalCase['initial_state'],
    ),
    fixture_refs: Object.freeze(fixtureRefs),
    steps: Object.freeze(steps),
    expected: Object.freeze({
      turn_expectations: Object.freeze(turnExpectations),
      expected_outcome: optionalExpectedOutcome(expected, line) ?? undefined,
      final_state: Object.freeze(
        finalState as CanonicalEvalCase['expected']['final_state'],
      ),
      boundary_assertions: Object.freeze(boundaryAssertions),
    }),
    scope: scope as ScopeClassification,
    split: split as EvalDatasetSplit,
    scenario_group: scenarioGroup,
    review_status: reviewStatus as CanonicalEvalCase['review_status'],
    review: reviewObj,
  };
}
