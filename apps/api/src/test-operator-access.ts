import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify';
import {
  resolveOperatorGrants,
  defaultWorkbench,
  workbenchesForRoles,
  type OperatorPermission,
  type OperatorRole,
} from '@opensupport/shared';
import type { OperatorAccess, OperatorPrincipal } from './contracts.js';
import { OperatorAccessError } from './operator-auth.js';

/**
 * 构造测试用 principal。权限一律由角色派生,避免测试里手写权限列表与产品模型漂移。
 */
export function testPrincipal(
  roles: readonly OperatorRole[],
  tenantIds: readonly string[] = ['*'],
): OperatorPrincipal {
  const grants = resolveOperatorGrants([...roles]);
  return {
    subject: 'oidc:test-operator',
    display_name: 'Test Operator',
    email: 'operator@example.test',
    roles: grants.roles,
    permissions: grants.permissions,
    workbenches: workbenchesForRoles(grants.roles),
    default_workbench: defaultWorkbench(grants.roles),
    unrecognized_roles: grants.unrecognized,
    admin: grants.roles.includes('admin'),
    tenant_ids: tenantIds,
  };
}

/**
 * 构造只持有显式权限(不持有角色)的 principal。
 * 用于验证"必须显式授予相应权限"的路径(§3.4)以及无角色账号被拒绝的情形。
 */
export function principalWithExplicitPermissions(
  permissions: readonly OperatorPermission[],
  tenantIds: readonly string[] = ['*'],
): OperatorPrincipal {
  return {
    subject: 'oidc:test-operator',
    display_name: 'Test Operator',
    email: 'operator@example.test',
    roles: [],
    permissions: [...permissions],
    workbenches: [],
    default_workbench: null,
    unrecognized_roles: [],
    admin: false,
    tenant_ids: tenantIds,
  };
}

export class TestOperatorAccess implements OperatorAccess {
  constructor(
    private readonly identity: OperatorPrincipal = testPrincipal([
      'operator',
      'supervisor',
      'admin',
    ]),
    private readonly authenticated = true,
  ) {}

  register(_app: FastifyInstance): void {}

  async requireSession(
    _request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    if (!this.authenticated) {
      throw new OperatorAccessError('authentication_required', 401);
    }
  }

  async requireCsrf(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    await this.requireSession(request, _reply);
    if (request.headers['x-csrf-token'] !== 'test-csrf') {
      throw new OperatorAccessError('csrf_invalid', 403);
    }
  }

  principal(_request: FastifyRequest): OperatorPrincipal {
    if (!this.authenticated) {
      throw new OperatorAccessError('authentication_required', 401);
    }
    return this.identity;
  }

  assertTenant(
    request: FastifyRequest,
    tenantId: string,
  ): OperatorPrincipal {
    const principal = this.principal(request);
    // 仅测试脚手架:`'*'` 表示覆盖全部租户,便于用例不逐个列举租户 ID。
    // 生产实现(`OidcOperatorAccess.assertTenant`)没有通配分支。
    if (
      !principal.tenant_ids.includes('*') &&
      !principal.tenant_ids.includes(tenantId)
    ) {
      throw new OperatorAccessError('forbidden', 403);
    }
    return principal;
  }

  requirePermission(
    request: FastifyRequest,
    required: OperatorPermission,
  ): OperatorPrincipal {
    const principal = this.principal(request);
    if (!principal.permissions.includes(required)) {
      throw new OperatorAccessError('forbidden', 403);
    }
    return principal;
  }
}
