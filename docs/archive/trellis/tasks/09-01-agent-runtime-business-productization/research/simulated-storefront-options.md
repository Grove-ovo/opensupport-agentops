> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 可控模拟店面选型

## 结论

推荐 Shopify Dev Store 作为 OpenSupport AgentOps 的 L1/L2 模拟店面。它能够用官方测试商品、测试订单和假支付网关形成完整顾客路径，并通过 Shopify Admin API 验证真实的只读订单权限。Medusa 和 WooCommerce 作为无账号或完全本地部署时的备选。

模拟店面只能证明系统集成与受控运营流程。无论界面多真实，都不能替代真实商家、真实自然工单和真实业务结果。

## Option A: Shopify Dev Store（推荐）

官方资料：

- Dev Store：https://shopify.dev/docs/apps/build/stores/development-stores
- Generated Test Data：https://shopify.dev/docs/storefronts/themes/tools/development-stores/generated-data
- Access Scopes：https://shopify.dev/docs/apps/build/authentication-authorization/manage-access-scopes
- Order Query：https://shopify.dev/docs/api/admin-graphql/latest/queries/order

能力：

- 官方受控 Storefront 与 Admin；
- 生成商品、订单和常见商业对象；
- Bogus Gateway 创建测试订单；
- GraphQL Admin API 查询订单、客户与 Fulfillment；
- `read_orders`/`write_orders` 权限分离；
- 可在 Storefront 嵌入 Chatwoot Website Widget，形成完整顾客咨询路径。

限制：

- 仅限开发和测试，不能处理真实交易；
- 带 generated data 的 Store 不能转给真实商户；
- Shopify 生产商店的订单字段涉及 protected customer data，需要在未来真实试点重新确认授权；
- 所有结果只能标记 L1/L2。

## Option B: Medusa DTC Starter

官方资料：

- 安装：https://docs.medusajs.com/learn/installation
- Next.js Starter：https://docs.medusajs.com/resources/nextjs-starter
- Seed Data：https://docs.medusajs.com/learn/fundamentals/custom-cli-scripts/seed-data

能力：

- Node.js backend、Admin Dashboard、Next.js Storefront；
- 完全本地控制数据库、订单、履约和故障；
- 可以定制只读 API，并方便做 timeout/429/5xx 等故障注入；
- 与本项目 TypeScript 技术栈较一致。

限制：

- 需要维护额外 PostgreSQL、后台和 Storefront；
- 业务平台认知度和招聘叙事弱于 Shopify；
- 自建数据仍属于模拟验证。

## Option C: WooCommerce Local Store

官方资料：

- Sample Data：https://woocommerce.com/document/importing-woocommerce-sample-data/
- REST API：https://developer.woocommerce.com/docs/apis/rest-api/
- Orders API：https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/

能力：

- 可导入官方 sample products；
- REST API 可以创建、读取和更新测试订单；
- WordPress/WooCommerce 在中小商家中容易理解；
- 可为未来 WooCommerce 实际商户保留 Adapter 路线。

限制：

- WordPress/PHP/WooCommerce 运维面更宽；
- 官方 sample data 主要是商品，订单场景仍需自行生成；
- 首轮会分散 Agent Runtime 业务验证重点。

## Recommendation For This Repository

```text
Shopify Dev Store
  customer storefront + test orders + fulfillment states
            |
            | GraphQL Admin API / read_orders only
            v
ShopifyReadOnlyBusinessAdapter
            |
            v
OpenSupport AgentOps
            |
            v
Chatwoot private note / approval / reply
```

首轮不创建通用电商抽象层，也不同时实现三个 Adapter。只定义当前 `MockBusinessRepository` 的最小只读 Port，完成 Shopify Adapter 和 Fake Adapter 的合同测试。真实商家出现后，再依据其平台决定是否增加第二 Adapter。

## Evidence Label

- Shopify/Medusa/WooCommerce 模拟店面数据：`工程验证`；
- 非开发者在模拟店面和 Chatwoot 中完成操作：`受控运营试点/阶段结果`；
- 真实商家授权后的自然工单：`实际业务结果`。
