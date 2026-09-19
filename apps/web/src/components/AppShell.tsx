import {
  Activity,
  BookOpen,
  CheckSquare,
  Gauge,
  Rocket,
  Settings,
  ShieldCheck,
  ShieldQuestion,
  LogOut,
} from 'lucide-react';
import type { OperatorPrincipal, Tenant, ViewName } from '../types.js';
import { allowedViews, navLabelKey } from '../navigation.js';
import { useLocale } from '../locales/index.js';
import { LanguageSwitcher } from './LanguageSwitcher.js';

interface AppShellProps {
  view: ViewName;
  tenants: Tenant[];
  tenantId: string;
  ready: boolean | null;
  principal: OperatorPrincipal;
  children: React.ReactNode;
  onViewChange(view: ViewName): void;
  onTenantChange(tenantId: string): void;
  onLogout(): void;
}

const NAV_ICONS: Readonly<Record<ViewName, typeof Gauge>> = Object.freeze({
  'work-items': CheckSquare,
  approvals: CheckSquare,
  traces: Activity,
  overview: Gauge,
  releases: Rocket,
  knowledge: BookOpen,
  tools: ShieldQuestion,
  settings: Settings,
});

const ROLE_LABEL_KEYS = {
  operator: 'shell.role.operator',
  supervisor: 'shell.role.supervisor',
  admin: 'shell.role.admin',
} as const;

export function AppShell({
  view,
  tenants,
  tenantId,
  ready,
  principal,
  children,
  onViewChange,
  onTenantChange,
  onLogout,
}: AppShellProps) {
  const { t } = useLocale();
  // 入口由**权限**决定,而不是由角色名或 admin 标志决定(指令 §3.4)。
  const items = allowedViews(principal.permissions);
  const workbench = principal.default_workbench;
  const activeItem = items.find((item) => item.id === view);
  const activeLabel = activeItem ? t(navLabelKey(activeItem, workbench)) : '';
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark"><ShieldCheck size={19} /></span>
          <span>{t('brand.name')}</span>
        </div>
        <nav aria-label={t('shell.operations.aria')}>
          {items.map((item) => {
            const Icon = NAV_ICONS[item.id];
            return (
              <button
                key={item.id}
                type="button"
                className={view === item.id ? 'nav-item active' : 'nav-item'}
                onClick={() => onViewChange(item.id)}
              >
                <Icon size={18} />
                <span>{t(navLabelKey(item, workbench))}</span>
              </button>
            );
          })}
        </nav>
        <div className="service-state">
          <span className={`health-dot ${ready === false ? 'down' : ready === null ? 'unknown' : ''}`} />
          <span>{ready === false ? t('shell.runtime.unavailable') : ready === null ? t('shell.runtime.checking') : t('shell.runtime.ready')}</span>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div>
            <span className="eyebrow">{t('shell.eyebrow')}</span>
            <h1>{activeLabel}</h1>
          </div>
          <div className="operator-tools">
            {tenants.length ? (
              <label className="tenant-picker">
                <span>{t('shell.tenant')}</span>
                <select value={tenantId} onChange={(event) => onTenantChange(event.target.value)}>
                  {tenants.map((tenant) => (
                    <option key={tenant.id} value={tenant.id}>{tenant.display_name}</option>
                  ))}
                </select>
              </label>
            ) : null}
            <LanguageSwitcher />
            <div className="operator-identity">
              <strong>{principal.display_name ?? principal.email ?? principal.subject}</strong>
              <span>
                {principal.roles
                  .map((role) => t(ROLE_LABEL_KEYS[role]))
                  .join(' · ')}
              </span>
            </div>
            <button className="icon-button" type="button" onClick={onLogout} aria-label={t('shell.signout')} title={t('shell.signout')}>
              <LogOut size={17} />
            </button>
          </div>
        </header>
        <nav className="mobile-nav" aria-label={t('shell.operations.aria')}>
          {items.map((item) => {
            const Icon = NAV_ICONS[item.id];
            const label = t(navLabelKey(item, workbench));
            return (
              <button
                key={item.id}
                type="button"
                className={view === item.id ? 'active' : ''}
                onClick={() => onViewChange(item.id)}
                aria-label={label}
                title={label}
              >
                <Icon size={18} />
              </button>
            );
          })}
        </nav>
        <main>{children}</main>
      </div>
    </div>
  );
}
