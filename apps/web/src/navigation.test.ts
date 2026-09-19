import { expect, it } from 'vitest';
import {
  allowedViews,
  navLabelKey,
  resolveLandingView,
  viewForWorkbench,
  NAV_ITEMS,
} from './navigation.js';
import type { OperatorPermission } from './types.js';

/**
 * 角色化导航与落地页(指令 §3.1–§3.3、§12)。
 * 注意:这里只决定入口是否呈现,不是安全边界 —— 越权由服务端拒绝。
 */
const OPERATOR: OperatorPermission[] = [
  'work_items.read',
  'work_items.manage',
  'aftersales.propose',
  'aftersales.approve',
  'conversation.reply.send',
  'conversation.control',
  'overview.read',
  'traces.read',
];

const SUPERVISOR: OperatorPermission[] = [...OPERATOR, 'work_items.reassign'];

const ADMIN: OperatorPermission[] = [
  'connections.manage',
  'system.settings.manage',
  'policy.import',
  'policy.publish',
  'model.config.manage',
  'releases.manage',
  'tools.dry_run',
  'overview.read',
];

it('lands an operator on the work queue with no platform or backend-import entry', () => {
  expect(
    resolveLandingView({ permissions: OPERATOR, default_workbench: 'my_work' }),
  ).toBe('work-items');
  const ids = allowedViews(OPERATOR).map((item) => item.id);
  expect(ids).toContain('work-items');
  expect(ids).toContain('traces');
  // 客服没有平台接入、后台导入、运行参数入口(§3.1、§3.4)。
  expect(ids).not.toContain('settings');
  expect(ids).not.toContain('knowledge');
  expect(ids).not.toContain('releases');
  expect(ids).not.toContain('tools');
});

it('lands a supervisor on the team queue and grants the business approval entry', () => {
  expect(
    resolveLandingView({ permissions: SUPERVISOR, default_workbench: 'team_queue' }),
  ).toBe('work-items');
  const ids = allowedViews(SUPERVISOR).map((item) => item.id);
  expect(ids).toContain('approvals');
  expect(ids).not.toContain('settings');
});

it('lands admin on system administration and grants no business approval entry', () => {
  expect(
    resolveLandingView({ permissions: ADMIN, default_workbench: 'system_admin' }),
  ).toBe('settings');
  const ids = allowedViews(ADMIN).map((item) => item.id);
  expect(ids).toContain('settings');
  // Admin 身份不获得业务审批权,也不默认接触客户会话(§3.3)。
  expect(ids).not.toContain('approvals');
  expect(ids).not.toContain('work-items');
  expect(ids).not.toContain('traces');
});

it('lets a multi-role account switch workbenches but only to granted entries', () => {
  const both = [...SUPERVISOR, ...ADMIN];
  // 默认优先级:我的工作 > 团队待办 > 系统管理。
  expect(
    resolveLandingView({ permissions: both, default_workbench: 'my_work' }),
  ).toBe('work-items');
  const ids = allowedViews(both).map((item) => item.id);
  expect(ids).toContain('work-items');
  expect(ids).toContain('approvals');
  expect(ids).toContain('settings');
});

it('gives an account with no granted permission no workbench instead of a default page', () => {
  expect(resolveLandingView({ permissions: [], default_workbench: null })).toBeNull();
  expect(allowedViews([])).toHaveLength(0);
  // 缺失字段按无权限处理(默认拒绝)。
  expect(allowedViews(undefined)).toHaveLength(0);
});

it('maps each workbench to its landing view and follows the workbench in the queue label', () => {
  expect(viewForWorkbench('my_work')).toBe('work-items');
  expect(viewForWorkbench('team_queue')).toBe('work-items');
  expect(viewForWorkbench('system_admin')).toBe('settings');
  expect(viewForWorkbench(null)).toBe('work-items');

  const queue = NAV_ITEMS.find((item) => item.id === 'work-items')!;
  expect(navLabelKey(queue, 'my_work')).toBe('nav.my_work');
  expect(navLabelKey(queue, 'team_queue')).toBe('nav.team_queue');
  // 未映射的工作区回落到默认标签。
  expect(navLabelKey(queue, 'system_admin')).toBe('nav.my_work');
});

it('declares a permission on every navigation entry', () => {
  for (const item of NAV_ITEMS) {
    expect(item.permission.length).toBeGreaterThan(0);
  }
});
