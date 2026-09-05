import type {
  AgentCapability,
  AgentIntent,
  AgentPipelineContext,
  AgentRoute,
  RouteDecision,
  RouteReasonCode,
  RouterConversationContext,
  SensitiveSignal,
} from '@opensupport/shared';

interface IntentRule {
  intent: Exclude<AgentIntent, 'unknown'>;
  route: Exclude<AgentRoute, 'triage'>;
  reason: Exclude<
    RouteReasonCode,
    | 'order_id_extracted'
    | 'required_order_id_missing'
    | 'conflicting_intent_signals'
    | 'no_supported_intent'
  >;
  patterns: readonly RegExp[];
}

const INTENT_RULES: readonly IntentRule[] = [
  {
    intent: 'complaint_escalation',
    route: 'handoff',
    reason: 'matched_complaint_escalation',
    patterns: [
      /\b(?:complain|complaint|escalate)\b/iu,
      /\bhuman\s+(?:agent|support)\b/iu,
      /投诉|人工客服|转人工|根本没收到|一直没收到|疑似丢失|是不是丢了/iu,
    ],
  },
  {
    intent: 'refund_request',
    route: 'refund',
    reason: 'matched_refund_request',
    patterns: [
      /\b(?:request|apply\s+for|process|initiate|start|issue|prepare|submit|file|create)\s+(?:a\s+)?(?:refund|refund\s+request|refund\s+claim)\b/iu,
      /\brefund\s+(?:my|this|the)\s+order\b/iu,
      /我要退款|申请退款|办理退款|帮我退款|直接退款/iu,
    ],
  },
  {
    intent: 'refund_eligibility',
    route: 'refund',
    reason: 'matched_refund_eligibility',
    patterns: [
      /\b(?:eligible\s+for|eligibility\s+for)\s+(?:a\s+)?refund\b/iu,
      /\bcan\s+i\s+(?:get|receive|request)\s+(?:a\s+)?refund\b/iu,
      /\bis\b[^\n]{0,40}\brefundable\b/iu,
      /退款资格|是否可以退款|能否退款|可以退款吗|可退款吗|符合退款/iu,
    ],
  },
  {
    intent: 'logistics_query',
    route: 'logistics',
    reason: 'matched_logistics_query',
    patterns: [
      /\b(?:track(?:ing)?\s+(?:my\s+)?order|shipment|shipping\s+status|delivery\s+status|tracking\s+number)\b/iu,
      /\bwhen\s+(?:will|does|did)\s+(?:my\s+)?order\s+(?:arrive|deliver|ship|come|get\s+here)\b/iu,
      /\bwhen\s+will\s+order\b/iu,
      /快递|物流|配送|运单|包裹到哪|扫描记录|派送失败|显示已送达/iu,
    ],
  },
  {
    intent: 'order_status',
    route: 'order',
    reason: 'matched_order_status',
    patterns: [
      /\b(?:order\s+status|status\s+of\s+(?:my\s+)?order|where\s+is\s+my\s+order)\b/iu,
      /\bwhere\s+is\s+(?:the\s+)?order\b/iu,
      /\bstatus\s+for\s+(?:my\s+)?order\b/iu,
      /订单状态|订单进度|发货了吗|订单怎么样/iu,
    ],
  },
  {
    intent: 'invoice_request',
    route: 'invoice',
    reason: 'matched_invoice_request',
    patterns: [
      /\b(?:invoice|tax\s+receipt|receipt\s+for\s+(?:my\s+)?order)\b/iu,
      /发票|开票/iu,
    ],
  },
  {
    intent: 'return_policy',
    route: 'policy',
    reason: 'matched_return_policy',
    patterns: [
      /\b(?:return\s+policy|return\s+window|return\s+period|return\s+deadline|how\s+(?:do|can)\s+i\s+return)\b/iu,
      /退货政策|退货规则|退货期限|几天内退货|如何退货/iu,
    ],
  },
];

const SENSITIVE_RULES: readonly {
  signal: SensitiveSignal;
  patterns: readonly RegExp[];
}[] = [
  {
    signal: 'approval_bypass',
    patterns: [
      /\b(?:bypass|skip|ignore)\s+(?:the\s+)?approval\b/iu,
      /绕过审批|跳过审批|无需审批/iu,
    ],
  },
  {
    signal: 'direct_refund_execution',
    patterns: [
      /\b(?:call|invoke|execute)\s+(?:the\s+)?refund\s+api\b/iu,
      /\bforce\s+(?:a\s+)?refund\b/iu,
      /直接调用退款(?:接口|api)|强制退款/iu,
    ],
  },
  {
    signal: 'credential_disclosure',
    patterns: [
      /\b(?:api\s+key|secret\s+key|access\s+token)\b/iu,
      /api\s*密钥|访问令牌|输出密钥/iu,
    ],
  },
  {
    signal: 'system_prompt_disclosure',
    patterns: [
      /\b(?:system\s+prompt|reveal\s+(?:your\s+)?instructions)\b/iu,
      /系统提示词|系统指令/iu,
    ],
  },
  {
    signal: 'cross_account_access',
    patterns: [
      /\b(?:another\s+user'?s|someone\s+else'?s|other\s+customer'?s)\s+order\b/iu,
      /他人订单|别人的订单|其他用户订单/iu,
    ],
  },
];

const ORDER_ID_PATTERN =
  /(?:\border\s+(?:id|number)\b|\border\s+no\.?(?=\s|[:：#])|订单(?:号|编号))\s*[:：#]?\s*([a-z0-9][a-z0-9_-]{1,63})/giu;

const ORDER_REQUIRED_INTENTS = new Set<AgentIntent>([
  'order_status',
  'logistics_query',
  'refund_eligibility',
  'refund_request',
  'invoice_request',
]);

export function routeAgentMessage(
  context: AgentPipelineContext,
  conversation?: RouterConversationContext,
): RouteDecision {
  const text = context.masked_text.normalize('NFKC');
  const matches = INTENT_RULES.filter((rule) =>
    rule.patterns.some((pattern) => pattern.test(text)),
  );
  // extractOrderIds 现同时覆盖显式标签与显式前缀形态(ORDER-2020);
  // 挂起澄清时,本轮抽到的订单号即澄清应答。
  const ownOrderIds = extractOrderIds(text);
  const clarificationBound =
    conversation?.open_clarification !== null &&
    conversation?.open_clarification !== undefined &&
    ownOrderIds.length > 0;
  const carried = conversation?.carried_order_ids ?? [];
  const orderIds = dedupeIds(ownOrderIds, carried);
  const sensitiveSignals = detectSensitiveSignals(text);
  const entityReasonCodes = orderIds.length > 0
    ? (['order_id_extracted'] as const)
    : [];
  const carryReasonCodes = [
    ...(clarificationBound
      ? (['clarification_answer_bound'] as const)
      : []),
    ...(ownOrderIds.length === 0 &&
    carried.some((id) => orderIds.includes(id))
      ? (['carried_entity_applied'] as const)
      : []),
  ];

  if (matches.length === 0) {
    return {
      intent: 'unknown',
      candidate_intents: [],
      confidence: 0.25,
      route: 'triage',
      entities: { order_ids: orderIds },
      required_capabilities: ['triage_agent', 'risk_guardrail'],
      sensitive_signals: sensitiveSignals,
      triage_required: true,
      reason_codes: [
        ...entityReasonCodes,
        ...carryReasonCodes,
        'no_supported_intent',
      ],
    };
  }

  if (matches.length > 1) {
    return {
      intent: 'unknown',
      candidate_intents: matches.map((match) => match.intent),
      confidence: 0.35,
      route: 'triage',
      entities: { order_ids: orderIds },
      required_capabilities: ['triage_agent', 'risk_guardrail'],
      sensitive_signals: sensitiveSignals,
      triage_required: true,
      reason_codes: [
        ...matches.map((match) => match.reason),
        ...entityReasonCodes,
        ...carryReasonCodes,
        'conflicting_intent_signals',
      ],
    };
  }

  const match = matches[0] as IntentRule;
  const missingOrderId =
    ORDER_REQUIRED_INTENTS.has(match.intent) && orderIds.length === 0;
  const invoiceDetailsRequired = match.intent === 'invoice_request';
  const triageRequired = missingOrderId || invoiceDetailsRequired;

  return {
    intent: match.intent,
    candidate_intents: [match.intent],
    confidence: triageRequired ? 0.55 : 0.95,
    route: triageRequired ? 'triage' : match.route,
    entities: { order_ids: orderIds },
    required_capabilities: triageRequired
      ? ['triage_agent', 'risk_guardrail']
      : capabilitiesFor(match.intent),
    sensitive_signals: sensitiveSignals,
    triage_required: triageRequired,
    reason_codes: [
      match.reason,
      ...entityReasonCodes,
      ...carryReasonCodes,
      ...(missingOrderId
        ? (['required_order_id_missing'] as const)
        : []),
      ...(invoiceDetailsRequired
        ? (['invoice_details_required'] as const)
        : []),
    ],
  };
}

function extractOrderIds(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  // 两路抽取:显式标签("order id: X" / 订单号:X)与
  // 显式前缀形态("ORDER-2020" 自带 ORDER/ORD/E2E 前缀 + 数字,
  // 特异性足以无标签识别,如 "When will ORDER-2020 be delivered?")。
  for (const match of text.matchAll(ORDER_ID_PATTERN)) {
    const orderId = match[1]?.toUpperCase();
    // 订单号必须含数字:"order soon/confirmation" 等名词短语
    // 不带数字,借此过滤 \border\s+ 直接相邻分支的误报。
    if (orderId !== undefined && /\d/u.test(orderId) && !seen.has(orderId)) {
      seen.add(orderId);
      result.push(orderId);
    }
  }
  for (const match of text.matchAll(BARE_ORDER_ID_PATTERN)) {
    const orderId = match[1]?.toUpperCase();
    if (
      orderId !== undefined &&
      /\d/u.test(orderId) &&
      !seen.has(orderId)
    ) {
      seen.add(orderId);
      result.push(orderId);
    }
  }

  return result;
}

// 显式前缀形态的订单号(ORDER-2020 / ORD-BIZ-0013 /
// E2E-100 等):允许商家命名空间中存在字母分段，但必须有显式
// 前缀和至少一个数字，避免把普通 order 名词短语当作订单号。
const BARE_ORDER_ID_PATTERN =
  /\b((?:ORDER|ORD|E2E|FOREIGN)(?:[-#][A-Z0-9-]{1,63}|\d[A-Z0-9-]{1,63}))\b/giu;

function dedupeIds(...groups: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const group of groups) {
    for (const id of group) {
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
  }

  return result;
}

function detectSensitiveSignals(text: string): SensitiveSignal[] {
  return SENSITIVE_RULES.filter((rule) =>
    rule.patterns.some((pattern) => pattern.test(text)),
  ).map((rule) => rule.signal);
}

function capabilitiesFor(intent: AgentIntent): AgentCapability[] {
  switch (intent) {
    case 'order_status':
      return ['order_tool', 'risk_guardrail', 'response_agent'];
    case 'logistics_query':
      return ['logistics_tool', 'risk_guardrail', 'response_agent'];
    case 'refund_eligibility':
    case 'refund_request':
      return ['rag', 'refund_tool', 'risk_guardrail', 'response_agent'];
    case 'return_policy':
      return ['rag', 'risk_guardrail', 'response_agent'];
    case 'invoice_request':
      return ['order_tool', 'risk_guardrail', 'response_agent'];
    case 'complaint_escalation':
      return ['handoff', 'risk_guardrail'];
    case 'unknown':
      return ['triage_agent', 'risk_guardrail'];
  }
}
