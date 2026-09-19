import type { TranslationKey } from './locales/index.js';
import type {
  OperatorPermission,
  OperatorPrincipal,
  ViewName,
  WorkbenchEntry,
} from './types.js';

/**
 * 角色化导航(指令 §3.1–§3.3、§12)。
 *
 * 三个角色的默认首页、导航与可见范围不同:
 * - 客服 → "我的工作",导航为"我的工作"与"处理记录";
 * - 主管 → "团队待办",导航为"业务审批""团队任务""处理概览";
 * - Admin → "系统管理",导航为 Integrations、数据与知识、账号与角色、运行状态。
 *
 * 这里的过滤只决定**入口是否呈现**;越权直接调用接口由服务端拒绝(§3、§3.4)。
 * 因此本模块不得作为安全边界使用。
 */
export interface NavItem {
  id: ViewName;
  labelKey: TranslationKey;
  /** 同一入口在不同工作区下的名称(我的工作 / 团队待办)。 */
  labelByWorkbench?: Partial<Record<WorkbenchEntry, TranslationKey>>;
  /** 呈现该入口所需的权限。 */
  permission: OperatorPermission;
}

export const NAV_ITEMS: readonly NavItem[] = Object.freeze([
  { id: 'work-items', labelKey: 'nav.my_work', labelByWorkbench: {
      my_work: 'nav.my_work',
      team_queue: 'nav.team_queue',
    }, permission: 'work_items.read' },
  { id: 'approvals', labelKey: 'nav.business_approval', permission: 'aftersales.approve' },
  { id: 'traces', labelKey: 'nav.records', permission: 'traces.read' },
  { id: 'overview', labelKey: 'nav.overview', permission: 'overview.read' },
  { id: 'releases', labelKey: 'nav.releases', permission: 'releases.manage' },
  { id: 'knowledge', labelKey: 'nav.knowledge', permission: 'policy.import' },
  { id: 'tools', labelKey: 'nav.tools', permission: 'tools.dry_run' },
  { id: 'settings', labelKey: 'nav.system_admin', permission: 'system.settings.manage' },
]);

/** 工作区 → 默认入口。客服与主管都落在工作队列,Admin 落在系统管理。 */
export function viewForWorkbench(workbench: WorkbenchEntry | null): ViewName {
  switch (workbench) {
    case 'my_work':
    case 'team_queue':
      return 'work-items';
    case 'system_admin':
      return 'settings';
    default:
      return 'work-items';
  }
}

/** 该权限集合可见的入口。缺省或缺失字段一律视为无权限(默认拒绝)。 */
export function allowedViews(
  permissions: readonly OperatorPermission[] | undefined | null,
): NavItem[] {
  if (!Array.isArray(permissions)) return [];
  return NAV_ITEMS.filter((item) => permissions.includes(item.permission));
}

/**
 * 登录后的落地页。
 *
 * 读取账号已授予的角色与范围,进入对应工作区(§12);没有可用入口时返回 null,
 * 由调用方呈现"无可用入口"而不是硬塞一个越权页面。
 */
export function resolveLandingView(
  principal: Pick<OperatorPrincipal, 'permissions'> &
    Partial<Pick<OperatorPrincipal, 'default_workbench'>>,
): ViewName | null {
  const allowed = allowedViews(principal.permissions);
  if (allowed.length === 0) return null;
  const preferred = viewForWorkbench(principal.default_workbench ?? null);
  if (allowed.some((item) => item.id === preferred)) return preferred;
  return allowed[0]!.id;
}

/** 入口名称:work-items 随工作区显示"我的工作"或"团队待办"。 */
export function navLabelKey(
  item: NavItem,
  workbench: WorkbenchEntry | null,
): TranslationKey {
  if (workbench && item.labelByWorkbench?.[workbench]) {
    return item.labelByWorkbench[workbench]!;
  }
  return item.labelKey;
}
