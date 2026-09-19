// 产品角色与权限(见 docs/product-interaction-boundary-adjustments.md §3、§3.4、§12)。
//
// 角色是**身份**,权限是**操作能力**,两者分离:
// - 角色由 OIDC 声明显式授予(operator / supervisor / admin);
// - 权限由角色派生,也可被显式授予;
// - **Admin 身份不自动获得业务审批权**(§3.3、§5.3),因此 `aftersales.approve`
//   不出现在 admin 的角色派生权限中。
// - 同一个人可以兼任角色,但每个角色都必须显式授予(§3.4)。

export type OperatorRole = 'operator' | 'supervisor' | 'admin';

export const OPERATOR_ROLES: readonly OperatorRole[] = Object.freeze([
  'operator',
  'supervisor',
  'admin',
]);

/**
 * 权限串。沿用既有代码中的字符串,避免无谓改名;新增项用于补齐服务端鉴权。
 */
export type OperatorPermission =
  // 任务处理(客服 / 主管)
  | 'work_items.read'
  | 'work_items.manage'
  // 主管在权限内改派负责人(§3.2、§11.4)
  | 'work_items.reassign'
  // 业务方案
  | 'aftersales.propose'
  | 'aftersales.approve'
  // 沟通(§4)
  | 'conversation.reply.send'
  | 'conversation.control'
  // 平台接入与凭证(§3.3)
  | 'connections.manage'
  // 运行设置与维护(§3.3)
  | 'system.settings.manage'
  // 后台批量导入政策、知识与基础数据(§3.4)
  | 'policy.import'
  | 'policy.publish'
  // 模型连接
  | 'model.config.manage'
  // 发布与技术操作
  | 'releases.manage'
  | 'tools.dry_run'
  // 只读视图
  | 'overview.read'
  | 'traces.read';

export const OPERATOR_PERMISSIONS: readonly OperatorPermission[] = Object.freeze([
  'work_items.read',
  'work_items.manage',
  'work_items.reassign',
  'aftersales.propose',
  'aftersales.approve',
  'conversation.reply.send',
  'conversation.control',
  'connections.manage',
  'system.settings.manage',
  'policy.import',
  'policy.publish',
  'model.config.manage',
  'releases.manage',
  'tools.dry_run',
  'overview.read',
  'traces.read',
]);

/**
 * 角色 → 权限。三者的差别必须由服务端校验落实,不能仅隐藏前端菜单(§3)。
 *
 * 注意 admin 不含 `aftersales.approve`、`conversation.reply.send`、
 * `conversation.control`:管理员不因身份获得业务操作权,也不默认接触客户会话(§3.3)。
 * admin 也不含 `traces.read` —— 排障所需业务数据须单独授权并留痕(§3.3、§3.4)。
 */
export const ROLE_PERMISSIONS: Readonly<
  Record<OperatorRole, readonly OperatorPermission[]>
> = Object.freeze({
  operator: Object.freeze<OperatorPermission[]>([
    'work_items.read',
    'work_items.manage',
    'aftersales.propose',
    'aftersales.approve',
    'conversation.reply.send',
    'conversation.control',
    'overview.read',
    'traces.read',
  ]),
  supervisor: Object.freeze<OperatorPermission[]>([
    'work_items.read',
    'work_items.manage',
    'work_items.reassign',
    'aftersales.propose',
    'aftersales.approve',
    'conversation.reply.send',
    'conversation.control',
    'overview.read',
    'traces.read',
  ]),
  admin: Object.freeze<OperatorPermission[]>([
    'connections.manage',
    'system.settings.manage',
    'policy.import',
    'policy.publish',
    'model.config.manage',
    'releases.manage',
    'tools.dry_run',
    // Admin 默认只有系统运行概览,不含业务任务详情与客户会话。
    'overview.read',
  ]),
});

/**
 * 过渡期别名。回复路径的审批已移除(§4.1),旧权限串按新能力解释,
 * 使已发放的会话在角色改造后不会立即失效。
 */
const LEGACY_PERMISSION_ALIASES: Readonly<Record<string, OperatorPermission>> =
  Object.freeze({
    'conversation.reply.approve': 'conversation.reply.send',
  });

export interface OperatorGrants {
  /** 已知角色名(按 OPERATOR_ROLES 顺序去重)。 */
  roles: OperatorRole[];
  /** 生效权限:角色派生 ∪ 显式授予(已归一化别名)。 */
  permissions: OperatorPermission[];
  /** 声明中出现但既不是角色也不是权限的值,保留以便排障。 */
  unrecognized: string[];
}

/**
 * 由声明值解析角色与权限。
 *
 * 既接受角色名(operator / supervisor / admin),也接受显式权限串 —— 后者用于
 * "必须显式授予相应权限"的场景(§3.4),以及存量部署中直接下发权限串的兼容。
 */
export function resolveOperatorGrants(
  claimValues: readonly string[],
): OperatorGrants {
  const roles: OperatorRole[] = [];
  const permissions = new Set<OperatorPermission>();
  const unrecognized: string[] = [];
  for (const raw of claimValues) {
    const value = raw.trim();
    if (value.length === 0) continue;
    if ((OPERATOR_ROLES as readonly string[]).includes(value)) {
      const role = value as OperatorRole;
      if (!roles.includes(role)) roles.push(role);
      for (const permission of ROLE_PERMISSIONS[role])
        permissions.add(permission);
      continue;
    }
    const normalized = LEGACY_PERMISSION_ALIASES[value] ?? value;
    if ((OPERATOR_PERMISSIONS as readonly string[]).includes(normalized)) {
      permissions.add(normalized as OperatorPermission);
      continue;
    }
    if (!unrecognized.includes(value)) unrecognized.push(value);
  }
  roles.sort(
    (a, b) => OPERATOR_ROLES.indexOf(a) - OPERATOR_ROLES.indexOf(b),
  );
  return {
    roles,
    permissions: OPERATOR_PERMISSIONS.filter((p) => permissions.has(p)),
    unrecognized,
  };
}

/** 权限集合。 */
export function permissionSet(
  permissions: readonly OperatorPermission[],
): ReadonlySet<OperatorPermission> {
  return new Set(permissions);
}

export function hasPermission(
  permissions: readonly OperatorPermission[],
  required: OperatorPermission,
): boolean {
  return permissions.includes(required);
}

/**
 * 工作区入口(§3.1–§3.3、§12)。
 * 三个角色是协作关系,不是每个任务必须依次经过的步骤。
 */
export type WorkbenchEntry = 'my_work' | 'team_queue' | 'system_admin';

const WORKBENCH_BY_ROLE: Readonly<Record<OperatorRole, WorkbenchEntry>> =
  Object.freeze({
    operator: 'my_work',
    supervisor: 'team_queue',
    admin: 'system_admin',
  });

/**
 * 该账号可进入的工作区,按默认优先级排序。
 *
 * 客服默认进入"我的工作";只担任主管的账号进入"团队待办";
 * 只担任 Admin 的账号进入"系统管理"。多角色账号可切换,但只能切换到已授权工作区
 * —— 切换入口不扩大权限(§3.4)。
 */
export function workbenchesForRoles(
  roles: readonly OperatorRole[],
): WorkbenchEntry[] {
  const order: WorkbenchEntry[] = ['my_work', 'team_queue', 'system_admin'];
  const available = new Set(roles.map((role) => WORKBENCH_BY_ROLE[role]));
  return order.filter((entry) => available.has(entry));
}

export function defaultWorkbench(
  roles: readonly OperatorRole[],
): WorkbenchEntry | null {
  return workbenchesForRoles(roles)[0] ?? null;
}
