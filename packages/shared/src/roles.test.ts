import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultWorkbench,
  hasPermission,
  resolveOperatorGrants,
  ROLE_PERMISSIONS,
  workbenchesForRoles,
} from './roles.js';

test('admin identity does not grant business approval or conversation access', () => {
  const admin = resolveOperatorGrants(['admin']);
  assert.deepEqual(admin.roles, ['admin']);
  // 管理员维护角色和配置,不因管理员身份获得业务批准权(§3.3、§5.3)。
  assert.equal(hasPermission(admin.permissions, 'aftersales.approve'), false);
  // 也不默认展示全部客户会话和业务详情。
  assert.equal(hasPermission(admin.permissions, 'conversation.reply.send'), false);
  assert.equal(hasPermission(admin.permissions, 'conversation.control'), false);
  assert.equal(hasPermission(admin.permissions, 'traces.read'), false);
  // 但具备接入、导入、运行设置等技术能力。
  assert.equal(hasPermission(admin.permissions, 'connections.manage'), true);
  assert.equal(hasPermission(admin.permissions, 'policy.import'), true);
  assert.equal(hasPermission(admin.permissions, 'system.settings.manage'), true);
  assert.equal(hasPermission(admin.permissions, 'overview.read'), true);
});

test('operator is the first business approver and supervisor only adds reassignment', () => {
  const operator = resolveOperatorGrants(['operator']);
  assert.equal(hasPermission(operator.permissions, 'aftersales.approve'), true);
  assert.equal(hasPermission(operator.permissions, 'conversation.reply.send'), true);
  assert.equal(hasPermission(operator.permissions, 'work_items.reassign'), false);
  assert.equal(hasPermission(operator.permissions, 'connections.manage'), false);
  assert.equal(hasPermission(operator.permissions, 'policy.import'), false);

  const supervisor = resolveOperatorGrants(['supervisor']);
  assert.equal(hasPermission(supervisor.permissions, 'aftersales.approve'), true);
  // 主管在权限内改派负责人;客服没有改派能力。
  assert.equal(hasPermission(supervisor.permissions, 'work_items.reassign'), true);
  // 主管没有平台接入与后台导入入口。
  assert.equal(hasPermission(supervisor.permissions, 'connections.manage'), false);
  assert.equal(hasPermission(supervisor.permissions, 'policy.import'), false);
});

test('roles may be combined but each must be granted explicitly', () => {
  const both = resolveOperatorGrants(['operator', 'supervisor']);
  assert.deepEqual(both.roles, ['operator', 'supervisor']);
  assert.equal(hasPermission(both.permissions, 'work_items.reassign'), true);

  // 未授予的角色不会带来任何权限。
  const none = resolveOperatorGrants(['viewer']);
  assert.deepEqual(none.roles, []);
  assert.deepEqual(none.permissions, []);
  assert.deepEqual(none.unrecognized, ['viewer']);
});

test('explicit permission grants are honoured and aliases are normalised', () => {
  // 只有角色名 → 派生权限。
  const derived = resolveOperatorGrants(['operator']);
  assert.ok(derived.permissions.includes('traces.read'));

  // 显式授予可补足角色之外的权限(排障所需数据须单独授权并留痕)。
  const explicit = resolveOperatorGrants(['admin', 'traces.read']);
  assert.ok(explicit.permissions.includes('traces.read'));

  // 过渡期别名:旧的回复审批权限按"发送回复"解释,而不是产生审批能力。
  const legacy = resolveOperatorGrants(['conversation.reply.approve']);
  assert.deepEqual(legacy.roles, []);
  assert.deepEqual(legacy.permissions, ['conversation.reply.send']);
  assert.deepEqual(legacy.unrecognized, []);
});

test('workbench entries are scoped to granted roles', () => {
  assert.deepEqual(workbenchesForRoles(['operator']), ['my_work']);
  assert.deepEqual(workbenchesForRoles(['supervisor']), ['team_queue']);
  assert.deepEqual(workbenchesForRoles(['admin']), ['system_admin']);
  assert.deepEqual(workbenchesForRoles([]), []);

  // 多角色账号只能切换到已授权工作区;默认优先"我的工作"。
  assert.deepEqual(workbenchesForRoles(['admin', 'operator']), [
    'my_work',
    'system_admin',
  ]);
  assert.equal(defaultWorkbench(['admin', 'operator']), 'my_work');
  assert.equal(defaultWorkbench(['admin']), 'system_admin');
  assert.equal(defaultWorkbench([]), null);
});

test('every role permission is a declared permission', () => {
  for (const role of ['operator', 'supervisor', 'admin'] as const) {
    for (const permission of ROLE_PERMISSIONS[role]) {
      assert.equal(
        resolveOperatorGrants([permission]).permissions.includes(permission),
        true,
        `${role} declares unknown permission ${permission}`,
      );
    }
  }
});
