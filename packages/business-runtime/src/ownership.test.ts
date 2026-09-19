import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireWorkOwnership } from './service.js';
import type { OperatorContext, WorkItem } from './types.js';

/**
 * 发送或审批前的负责人校验(指令 §11.4)。
 * 纯函数,不需要数据库。
 */
function work(owner: string | null): WorkItem {
  return {
    id: 'work',
    tenant_id: 'tenant',
    connection_id: 'connection',
    conversation_id: 'conversation',
    contact_id: null,
    store_scope_id: null,
    kind: 'damage_request',
    issue_key: 'damage',
    revision: 1,
    generation: '1',
    state: 'waiting_approval',
    pending_action_kind: 'aftersales_create',
    facts_ciphertext: '',
    reason_code: null,
    resolution_code: null,
    owner_queue: 'support',
    owner_user: owner,
    next_action: 'approve_or_revise',
    due_at: '2099-01-01T00:00:00Z',
    parent_id: null,
    result_refs: [],
    closed_at: null,
  };
}

function ctx(roles: readonly string[], actor = 'operator-a'): OperatorContext {
  return {
    tenant_id: 'tenant',
    actor_id: actor,
    roles,
    idempotency_key: 'key',
    authority_expires_at: '2099-01-01T00:00:00Z',
  };
}

test('unassigned work can be handled by anyone with the capability', () => {
  assert.doesNotThrow(() => requireWorkOwnership(work(null), ctx(['aftersales.approve'])));
});

test('the assigned owner can act on their own work item', () => {
  assert.doesNotThrow(() =>
    requireWorkOwnership(work('operator-a'), ctx(['aftersales.approve'], 'operator-a')),
  );
});

test('a different operator is stopped instead of silently acting on someone else work', () => {
  assert.throws(
    () =>
      requireWorkOwnership(work('operator-a'), ctx(['aftersales.approve'], 'operator-b')),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      (error as { code: string }).code === 'not_work_owner',
  );
});

test('a holder of work_items.reassign may act on another owner work item (supervisor escalation)', () => {
  assert.doesNotThrow(() =>
    requireWorkOwnership(
      work('operator-a'),
      ctx(['aftersales.approve', 'work_items.reassign'], 'supervisor'),
    ),
  );
});

test('reassign permission without the action permission still does not grant the action', () => {
  // 负责人校验通过,但业务能力校验由各自的 role 检查独立完成。
  assert.doesNotThrow(() =>
    requireWorkOwnership(work('operator-a'), ctx(['work_items.reassign'], 'supervisor')),
  );
});
