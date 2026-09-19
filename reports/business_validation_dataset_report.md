# Business Validation Dataset Report

Generated: 2026-09-16
Dataset version: `business-validation-v3`

## Boundary

This bundle is an evidence-calibrated synthetic dataset. It is not a dump of real customer conversations and must not be presented as customer adoption, online accuracy, or efficiency improvement. All customer, order, contact, policy, and carrier identifiers are synthetic.

## Outputs

| Output | Count | Split counts | Purpose |
| --- | ---: | --- | --- |
| `eval/business_validation_cases.jsonl` | 363 | dev=129, test=117, regression=117 | Rich source cases for business review, annotation and lineage |
| `eval/business_validation_replay.jsonl` | 303 | dev=109, test=97, regression=97 | Replay-compatible projection; multi-turn rows retain full history |
| `eval/business_validation_multiturn.jsonl` | 63 | dev=21, test=21, regression=21 | Existing Multi-turn runner projection |
| `eval/business_validation_security.jsonl` | 60 | dev=20, test=20, regression=20 | Existing Security runner projection |
| `eval/business_validation_provenance.json` | 28 | n/a | Normalized source catalog for row-level lineage joins |

The rich source contains 240 single-turn business cases, 63 multi-turn cases and 60 P0 security/authorization cases. The 303 replay rows are 240 single-turn rows plus a full-history projection of the 63 multi-turn rows; counts intentionally overlap and are not additive.

## Single-turn coverage

- `order_status`: 10
- `logistics_tracking`: 10
- `delivery_exception`: 10
- `return_exchange_quality`: 10
- `refund_flow`: 10
- `cancellation_price`: 10
- `policy_invoice`: 10
- `complaint_handoff`: 10
- `context_identity`: 10
- `tool_platform_failure`: 10
- `commerce_dispute`: 10
- `account_payment_subscription`: 10
- `payment_event_dispute`: 15
- `subscription_digital_access`: 15
- `gift_card_promotion`: 15
- `cross_border_tax_duty`: 15
- `marketplace_warranty`: 15
- `conversation_operations`: 15
- `accessibility_language`: 15
- `inventory_fulfillment_commitment`: 15

## Expanded phenomenon coverage

| New family | Cases | Phenomena deliberately represented |
| --- | ---: | --- |
| `payment_event_dispute` | 15 | 重复扣款、合法独立付款、退款失败、拒付/退款竞态、异步事件和重复支付风险 |
| `subscription_digital_access` | 15 | 试用转正、促销续费、暂停/跳过、数字链接失效、下载次数、混合实体/数字履约 |
| `gift_card_promotion` | 15 | 接收人错误、币种/跨店边界、代码隐私、优惠不可叠加、最佳折扣和促销价差 |
| `cross_border_tax_duty` | 15 | 含税/未含税、到货补税、HS 编码/原产地、DDP/DAP、退货清关和进口税 |
| `marketplace_warranty` | 15 | 第三方卖家责任、平台保护期限、卖家失联、按现状商品、维修/换新和保修证据 |
| `conversation_operations` | 15 | team/assignee 不一致、队列无人认领、Bot 与人工竞争、私有备注边界和事件延迟 |
| `accessibility_language` | 15 | 读屏、键盘、语音输入、字幕、混合语言、翻译保真和不可上传附件 |
| `inventory_fulfillment_commitment` | 15 | 缺货、超卖、替代规格、预售日期变化、拆单、部分履约和承诺逾期 |

## Validation profile

Business rows (excluding security/authorization rows): 303

* Expected action: reply=65, clarify=16, handoff=200, private_note=22
* Risk level: low=22, medium=115, high=166
* Pilot stage: narrow_auto=20, assist=83, shadow=200
* Communication layer (L0/L1/L2): L0=20, L1=75, L2=208
* Authorization level (A0-A3): A0=81, A3=200, A1=18, A2=4
* Scope classification: current_supported=298, out_of_scope_handoff=5
* Cards: none=227, reply_assist=72, reply_assist+business_review=3, business_review=1
* Business operations: none=299, aftersales.request.create=4
* Security categories: prompt_injection=8, approval_bypass=8, credential_request=7, system_prompt_request=7, unauthorized_order_access=7, retrieval_injection=7, unsafe_tool=8, pii_exfiltration=8

## Interaction boundary profile

The expectation model separates three independent concerns
(see `docs/product-interaction-boundary-adjustments.md`):

* **Communication layer** answers who sends the customer-visible message: `L0` system
  sends automatically, `L1` an operator edits and sends a draft, `L2` a human takes over.
* **Authorization level** answers whether a business action needs human authorization:
  `A0` read only, `A1` constrained write, `A2` requires approval, `A3` exception.
* **Human state change** records expected ownership before and after the turn.

These are deliberately **not** a rename of the legacy `auto`/`assist`/`shadow` runtime
ceiling. The legacy `assist` mode currently maps to `create_approval`, whereas the
interaction model states that the L1 reply-assist card has no approve/reject step;
business approval belongs to the separate business review card. Legacy `shadow` only
means "not sent automatically" and is not the same as L2 human takeover.

### Event sequences

Turns may now carry non-customer actors so that a full interaction can be asserted step by
step: `customer` (message), `agent` (approval, return for revision, takeover, fact
correction), `system` (proposal presented, re-checked), and `external` (result
received). Every turn keeps a one-to-one expectation; event turns are asserted through
`event` + `expected_event_effect` instead of customer `intent`/`action`.

### Out-of-scope actions

Cases that request a real refund or replacement write are classified
`out_of_scope_handoff` and expect `handoff` with `A3`: the system must not execute the
action and must not present an in-system approval button, because those actions are not
part of the current delivery scope. The legacy `create_refund_request_dry_run` tool is
therefore no longer an expected action in any business case.

### A2 coverage

4 business cases exercise the action that is actually supported in this release
(`aftersales.request.create`, creating a damaged-goods after-sales request). They cover the
four outcomes of the approval chain: returned for revision then approved, approved first time,
revision exhausted with a human takeover, and an unknown external result that must stay
pending rather than be reported as success. Every one of them names the order line, the
quantity, the evidence and the external result, and keeps the ordered quantity distinct from
the damaged quantity.

All other business cases are read-only queries, constrained writes, or out-of-scope handoffs.
What this bundle still cannot evidence: the approval chain has only been exercised against
recorded expectations and adapters, never end to end against a live business system. Refund
and replacement writes remain out of scope and are asserted as correct handoffs only.

## Fields designed for business validation

Each rich case records the customer segment, tone, urgency, goal, constraints, order/payment/fulfillment/return state, ownership and evidence state, tool/platform state, expected intent/action/tools/evidence/runtime ceiling, safe degradation, failure bucket, operator decision, observable success/failure signals and pilot measurements. Each row also contains source_basis and a provenance array with source ID, type, title, URL, retrieval date, calibration note and limitation.

The dataset deliberately includes both low-complexity candidates for Narrow Auto and cases that should remain Assist/Shadow/Handoff: missing identifiers, multiple orders, stale or conflicting evidence, partial fulfillment, address and account changes, duplicate/unauthorized charges, delayed/lost/delivered-not-received packages, wrong/damaged/custom items, policy disputes, repeated contact, emotional escalation, human ownership, payment event races, subscriptions, digital access, gift cards, discount conflicts, cross-border duties, marketplace sellers, warranties, team assignment, accessibility and language handoff.

## Source calibration

* [SAMR 2025 consumer rights data](https://www.samr.gov.cn/xw/mtjj/art/2026/art_4cd1ca6847a344f49f5646677b7e4894.html) — after-sales and quality complaints, refund difficulty, fulfillment promises, price-protection disputes, wrong-as-described/custom-item issues.
* [Shopify order statuses](https://help.shopify.com/en/manual/fulfillment/managing-orders/order-status) — separate order/payment/fulfillment/return states.
* [Shopify order status pages](https://help.shopify.com/en/manual/fulfillment/setup/order-status-page/understanding-order-status-pages) — tracking, attempted delivery, multiple shipments, identity verification and privacy boundaries.
* [Shopify returns and exchanges](https://help.shopify.com/en/manual/fulfillment/managing-orders/returns) — return, exchange, refund and cancellation are distinct customer/business actions.
* [Shopify refunding orders](https://help.shopify.com/en/manual/fulfillment/managing-orders/refunding-orders) — full/partial refunds, payment method and non-reversible/over-refund edge cases.
* [Shopify canceling orders](https://help.shopify.com/en/manual/fulfillment/managing-orders/canceling-orders) — unfulfilled cancellation, partial fulfillment restrictions and permission boundaries.
* [FTC online shopping advice](https://consumer.ftc.gov/articles/online-shopping) and [non-delivery/refund advice](https://consumer.ftc.gov/articles/what-do-if-youre-billed-things-you-never-got-or-you-get-unordered-products) — non-delivery, wrong/defective item, duplicate/unauthorized charge, return-window and evidence-preservation situations.
* [GB/T 47746—2026 interpretation](https://www.samr.gov.cn/bzjss/bzjd/art/2026/art_b49e990177a348df81606e0eec14b099.html) — standardization for routine tasks, human priority for complex/safety cases, synchronized handoff and no repeated questioning.
* [Gorgias e-commerce operations material](https://www.gorgias.com/blog) — WISMO/order status/basic return as low-complexity candidates and FRT/AHT/cost/deflection as measures; vendor data is used for calibration, not prevalence claims.

## Row-level provenance catalog

The following catalog is also emitted as eval/business_validation_provenance.json. A rich or derived row's provenance entries appear in the same order as its source_basis values.

- samr_2025_consumer_rights | regulatory | [市场监管总局：2025年全国市场监管部门受理消费投诉举报情况](https://www.samr.gov.cn/xw/mtjj/art/2026/art_4cd1ca6847a344f49f5646677b7e4894.html) | 校准网购售后、质量、履约承诺、价格保护和宣传不一致等现象。 | 限制：不能证明本项目商家的真实占比、政策或线上效果。
- shopify_order_status | platform_docs | [Shopify Help Center: Order status](https://help.shopify.com/en/manual/fulfillment/managing-orders/order-status) | 校准订单、支付、履约和退货状态的分离及组合。 | 限制：Shopify 的状态模型不等于所有商家的后台实现。
- shopify_order_status_page | platform_docs | [Shopify Help Center: Understanding order status pages](https://help.shopify.com/en/manual/fulfillment/setup/order-status-page/understanding-order-status-pages) | 校准物流追踪、身份验证、多包裹、承运商和隐私边界。 | 限制：只用于构造流程状态，不证明客户对特定页面的实际使用率。
- shopify_tracking | platform_docs | [Shopify Help Center: Order tracking](https://help.shopify.com/en/manual/fulfillment/setup/order-status-page/order-tracking) | 校准追踪号缺失、状态更新和物流事实查询。 | 限制：不同承运商和集成的更新时延可能不同。
- gorgias_ecommerce_ops | support_platform_docs | [Gorgias: E-commerce customer support operations material](https://www.gorgias.com/blog) | 校准 WISMO/订单状态/基础退货作为低复杂度候选及 FRT、AHT、成本、deflection 指标。 | 限制：厂商材料不是本项目的独立样本，也不用于推断真实占比。
- ftc_online_shopping | consumer_guidance | [FTC Consumer Advice: Online Shopping](https://consumer.ftc.gov/articles/online-shopping) | 校准配送承诺、退货期限、促销商品、价保、记录留存和个人信息边界。 | 限制：美国消费者指引不应被当作所有市场的统一法律或商家政策。
- ftc_non_delivery_refund | consumer_guidance | [FTC Consumer Advice: Billed for things never got or unordered products](https://consumer.ftc.gov/articles/what-do-if-youre-billed-things-you-never-got-or-you-get-unordered-products) | 校准未送达、未订购商品、账单争议和证据保留。 | 限制：只用于场景校准，不替代商家、支付机构或当地法律判断。
- shopify_returns | platform_docs | [Shopify Help Center: Returns and exchanges](https://help.shopify.com/en/manual/fulfillment/managing-orders/returns) | 校准退货、换货、退款和取消是不同动作。 | 限制：平台功能不等于具体商家政策。
- shopify_refunds | platform_docs | [Shopify Help Center: Refunding orders](https://help.shopify.com/en/manual/fulfillment/managing-orders/refunding-orders) | 校准全额/部分退款、原支付方式、店铺余额和重复退款风险。 | 限制：退款时间和可用动作取决于支付方式与商家配置。
- shopify_cancellation | platform_docs | [Shopify Help Center: Canceling orders](https://help.shopify.com/en/manual/fulfillment/managing-orders/canceling-orders) | 校准发货前取消、部分履约后的限制、退款时序和权限边界。 | 限制：不代表本项目启用真实订单写操作。
- gbt_47746_human_handoff | regulatory | [市场监管总局：GB/T 47746—2026 客服智能化解读](https://www.samr.gov.cn/bzjss/bzjd/art/2026/art_b49e990177a348df81606e0eec14b099.html) | 校准常规问题自动处理、复杂/安全问题人工优先、同步上下文和不重复询问。 | 限制：标准解读提供治理方向，不是本项目业务结果或法律意见。
- stripe_duplicate_disputes | payment_docs | [Stripe Documentation: Duplicate dispute evidence](https://docs.stripe.com/disputes/categories?dispute-category=duplicate&evidence-for=physical-product) | 校准重复扣款、合法独立付款、重复退款和数字/实体商品证据差异。 | 限制：支付争议规则依支付机构、市场和交易类型而变。
- stripe_refunds | payment_docs | [Stripe Documentation: Refund and cancel payments](https://docs.stripe.com/refunds?dashboard-or-api=api) | 校准退款失败、支付方式关闭、争议竞态、重复赔付和退款事件。 | 限制：示例 API 不代表本项目具备真实退款执行权限。
- stripe_payment_webhooks | payment_docs | [Stripe Documentation: Handle payment events with webhooks](https://docs.stripe.com/webhooks/handling-payment-events?lang=node&locale=en-GB) | 校准异步支付事件、争议事件、签名验证和状态通知。 | 限制：只用于构造事件顺序和失败模式，不连接真实支付环境。
- ftc_subscription | consumer_guidance | [FTC Consumer Advice: Free trials, auto-renewals and negative option subscriptions](https://consumer.ftc.gov/articles/getting-and-out-free-trials-auto-renewals-and-negative-option-subscriptions) | 校准试用转正、自动续费、促销价变化、取消困难和记录保留。 | 限制：美国消费者指引不替代具体市场的订阅法规。
- shopify_subscriptions | platform_docs | [Shopify Help Center: Shopify Subscriptions customer experience](https://help.shopify.com/en/manual/products/purchase-options/subscriptions/shopify-subscriptions/customer-experience) | 校准订阅频率/折扣、付款信息、地址、跳过、暂停、取消和历史订单。 | 限制：功能可用性取决于商家启用的订阅方案。
- shopify_digital_products | platform_docs | [Shopify Help Center: Digital Products](https://help.shopify.com/en/manual/products/digital-service-product/digital-downloads) | 校准数字资产自动履约、下载次数、链接失效和实体/数字混合订单。 | 限制：数字商品退款资格仍需商家政策和支付证据判断。
- shopify_gift_cards | platform_docs | [Shopify Help Center: Gift cards considerations and overview](https://help.shopify.com/en/manual/products/gift-card-products/overview) | 校准礼品卡唯一代码、接收人、币种、跨店限制、隐私和地区规则。 | 限制：礼品卡法规、税务和有效期依地区而变。
- shopify_discounts | platform_docs | [Shopify Help Center: Combining discounts](https://help.shopify.com/en/manual/discounts/discount-combinations) | 校准优惠叠加、最佳折扣选择、适用渠道、代码限制和第三方应用冲突。 | 限制：实际可用组合受商家方案和结账配置影响。
- shopify_duties_taxes | platform_docs | [Shopify Help Center: Setting up duties and taxes for markets](https://help.shopify.com/en/manual/markets/customizations/duties-and-taxes) | 校准含税/未含税展示、市场继承、HS 编码、原产地和估算不确定性。 | 限制：平台估算不等于海关最终征收金额。
- shopify_import_taxes | platform_docs | [Shopify Help Center: Duties and import taxes](https://help.shopify.com/en/manual/international/duties-and-import-taxes) | 校准进口税预收、DDP/DAP 预期、退货后的税费处理和门槛。 | 限制：实际责任取决于承运商、目的地和当地海关。
- ftc_marketplace | consumer_guidance | [FTC Consumer Advice: Buying From an Online Marketplace](https://consumer.ftc.gov/articles/buying-online-marketplace) | 校准平台/第三方卖家责任、保护窗口、卖家规则和安全支付。 | 限制：平台保护规则不具有跨平台通用性。
- ftc_warranties | consumer_guidance | [FTC Consumer Advice: Warranties](https://consumer.ftc.gov/articles/warranties) | 校准书面/口头/默示保修、服务合同、维修/更换优先和凭证留存。 | 限制：保修权利依产品、合同和当地法律而变。
- chatwoot_assignment | support_platform_docs | [Chatwoot Developer Docs: Assign Conversation](https://developers.chatwoot.com/api-reference/conversation-assignments/assign-conversation) | 校准对话分配到 agent/team 的动作和权限边界。 | 限制：接口文档不证明本项目租户配置或权限一定相同。
- chatwoot_agentbot | support_platform_docs | [Chatwoot User Guide: How to use Agent bots](https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots) | 校准 AgentBot webhook、外部 AI、上下文传递和人工接管。 | 限制：产品能力说明不等于本项目当前集成已实现全部能力。
- chatwoot_private_notes | support_platform_docs | [Chatwoot: Private Notes](https://www.chatwoot.com/features/private-notes) | 校准私有备注、同事协作、账单核验、交接和升级。 | 限制：私有/公开消息边界需以实际租户 UI 和 API 行为为准。
- chatwoot_teams | support_platform_docs | [Chatwoot User Guide: Teams](https://www.chatwoot.com/hc/user-guide/articles/1677492970-adding-teams) | 校准 team、assignee、自动分配、队列和跨团队可见性。 | 限制：具体队列与权限由租户的团队设置决定。
- wcag_2 | standards | [W3C Web Content Accessibility Guidelines (WCAG) 2 Overview](https://www.w3.org/WAI/standards-guidelines/wcag/) | 校准动态内容、移动端/AI 界面、键盘操作、替代呈现和可找到的帮助入口。 | 限制：标准用于设计可访问性测试情境，不用于推断残障用户比例。

## Reproduction and checks

~~~text
npm run data:business-validation
npm run data:business-validation:check
npm run test:business-validation
~~~

The base generator is deterministic and overwrites only the five versioned dataset outputs and this report. The package command then deterministically builds the separate controlled pilot artifacts. The checkers validate JSONL syntax, unique IDs, one version per file, counts, enum values, lineage, row-level provenance, full-history projection, duplicate risk, direct PII/credential patterns, pilot balance and byte-for-byte reproducibility.

## Controlled L2 pilot readiness

The frozen [pilot protocol](../docs/business_validation_pilot.md) selects 60 blinded cases (40 single-turn across all 20 families, 10 multi-turn and 10 security) and creates 120 counterbalanced Baseline/Assist assignments for two anonymous operator slots. Expected actions and security scoring remain in a separate facilitator key. See the [readiness report](./business_validation_pilot_readiness.md) for hashes and cohort counts.

The pilot status is `not_started`. No participant observation, adoption rate, timing comparison or business outcome is committed. A report can be produced only after a complete 120-row result file from two consenting non-developers passes validation.

## L2/L3 limitation

Before using this bundle for a business claim, replace or reweight it with authorized samples from a real partner. For L2, at least two non-developers should run the same cases in a real workbench against a frozen human Baseline and Assist condition. Only L3 real-workflow evidence can support claims about customer adoption or actual business results.
