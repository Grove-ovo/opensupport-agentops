import type {
  BusinessDetail,
  BusinessPlan,
  OperatorPrincipal,
} from './types.js';
export const businessTenant = '10000000-0000-4000-8000-000000000001';
export const businessWorkId = '10000000-0000-4000-8000-000000000002';
export const businessPlanId = '10000000-0000-4000-8000-000000000003';
export const businessPrincipal: OperatorPrincipal = {
  subject: 'fixture-operator',
  display_name: 'Operator',
  email: null,
  roles: ['operator'],
  permissions: [
    'work_items.read',
    'work_items.manage',
    'aftersales.approve',
    'aftersales.propose',
    'conversation.reply.send',
    'conversation.control',
  ],
  workbenches: ['my_work'],
  default_workbench: 'my_work',
  unrecognized_roles: [],
  tenant_ids: [businessTenant],
  admin: false,
};
export const businessPlan: BusinessPlan = {
  id: businessPlanId,
  version: 2,
  kind: 'business_action_plan',
  state: 'pending',
  snapshot_hash: 'a'.repeat(64),
  expires_at: '2099-01-01T00:00:00Z',
  snapshot: {
    target_connection_id: 'shopify-connection',
    store_scope_id: 'shop-1',
    policy_version: 'merchant-review-v1',
    reply_text: null,
    notification_template:
      'Request {{request_number}} was submitted for review.',
    execution_origin: 'autonomous',
    evidence_hashes: {},
    draft: {
      order_id: 'gid://shopify/Order/1001',
      customer_id: 'gid://shopify/Customer/42',
      request_kind: 'return_request',
      description: 'Item arrived cracked.',
      resolution_preference: 'review_only',
      items: [{ order_line_id: 'line-1', quantity: 1 }],
      evidence: [],
    },
  },
};
export const businessDetail: BusinessDetail = {
  work: {
    id: businessWorkId,
    tenant_id: businessTenant,
    kind: 'damage_request',
    state: 'waiting_approval',
    revision: 7,
    conversation_id: '100',
    connection_id: 'chatwoot-connection',
    owner_queue: 'aftersales',
    owner_user: null,
    next_action: 'approve_or_revise',
    reason_code: null,
    due_at: '2099-01-01T00:00:00Z',
    pending_action_kind: 'aftersales_create',
    facts: {
      order_locator: '#1001',
      line_id: 'line-1',
      quantity: 1,
      description: 'Item arrived cracked.',
      request_kind: 'return_request',
    },
  },
  conversation: { mode: 'assist', control: 'bot_active', revision: '2' },
  plans: [businessPlan],
  commands: [],
  questions: [],
  instructions: [],
  tracking: [],
};
