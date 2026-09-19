> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 首个业务连接器测试选型：Shopify 与 ERPNext

**2026-09-08 决议：用户已选定 Shopify；暂无开发测试店，先完成原生适配器和本地契约测试。下文保留原始比较依据。**

核对日期：2026-09-07。状态：选型建议与待验证清单，尚未开通账号、连接真实 API 或完成沙箱验收。ERP 是一类软件；本次选 ERPNext 作为可自建 ERP 的具体比较对象，不能推广为所有商业 ERP 的接口条件。

## 1. 建议与适用前提

**当前先用 Shopify Dev Store 验证“破损商品退货申请”主链路；ERPNext 可作为后续第二种业务适配。** 这是针对当前项目阶段的判断：目标是让 Chatwoot → 订单/物流查询 → 人工审批 → 外部待审核申请 → 查回/回写形成可核验作品，不是先搭建完整 ERP。此判断基于以下官方环境和接口能力，未做开发工时对照实验。

| 比较项 | Shopify Dev Store | ERPNext 自建测试环境 | 对本项目的影响 |
|---|---|---|---|
| 环境准备 | 官方提供开发测试店，可用测试支付生成订单 | 官方 Docker 提供演示及完整开发/部署方案，需准备运行环境和业务数据 | 没有现成 ERP 时，Shopify 更适合作为启动候选；有现成商家 ERP 沙箱则重新比较 |
| 业务对象 | 订单、履约及待审核退货请求，贴合当前电商场景 | 订单、交付、发票、Issue 等对象；需要选择符合待审核申请语义的承载对象 | 两边都要适配，ERPNext 不能把库存/账务退货直接当申请 |
| 最小外部写入 | returnRequest 可产生 REQUESTED 退货记录 | 可设计 Issue 扩展或专门售后申请 DocType，但需增加订单行/数量/状态约束 | Shopify 有更贴近首个退货场景的原生动作；ERPNext 的灵活性需要额外配置/开发 |
| 恢复与故障测试 | 本系统可注入响应丢失、暂停轮询等故障；无法控制 SaaS 内部事务 | 自有环境更便于制造服务停机、延迟和自定义唯一约束 | 稳定故障矩阵先用 Stub/代理，真实厂商测试单列；不能据自建唯一约束宣称所有 ERP 原生幂等 |
| 材料/字段扩展 | 原生申请输入有字段限制，材料承载需单独决定 | 可设计专用字段与权限，但不等于开箱即用的标准售后流程 | 商家要求材料必须在外部审核台可读时，先验证此项，不能为了选 Shopify 降低要求 |
| 后续价值 | 证明能适配真实电商 SaaS、GraphQL、权限与外部记录 | 验证第二种 REST/DocType 映射和可自托管业务 | 先完成一个，再用差异验证端口是否解耦 |

环境依据：[Shopify Dev stores](https://shopify.dev/docs/apps/build/stores/development-stores)、[官方 Frappe Docker](https://github.com/frappe/frappe_docker)。业务语义依据：[Shopify returnRequest](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnRequest)、[ERPNext Issue](https://docs.frappe.io/erpnext/issue)、[Frappe REST API](https://docs.frappe.io/framework/user/en/api/rest)。表中的接入工作量和先后顺序是基于这些条件的项目判断。

## 2. Shopify 可以测什么

Dev Store 是独立的开发测试环境，可由具备权限的 Partner/开发者创建，使用 Bogus 或支付提供商测试模式下单。它不能处理真实交易或转为生产店。这里的“真实接口”指请求 Shopify 服务并查到其持久化订单/申请记录；测试订单仍是测试数据，不等于真实消费者交易。[开发店能力和限制](https://shopify.dev/docs/apps/build/stores/development-stores)

returnRequest 创建等待商家决定的退货请求，返回 REQUESTED；需要相应 returns 写 scope。候选场景因此命名为“破损商品退货申请（待商家审核）”，客户诉求与商家规则必须允许退货。不能用 returnCreate 替代，它面向已经批准的退货；本系统不再调用批准、退款或出库能力。[待审核请求](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnRequest)、[已批准退货创建](https://shopify.dev/docs/api/admin-graphql/latest/mutations/returnCreate)

仅安装于开发店的应用访问开发客户数据时，仍需在后台选择实际使用的数据及字段；官方说明无需为这种开发店用途提交客户数据审核。实施时验证 token、scopes、应用类型和实际返回字段，不能把选中权限等同于所有字段均可读取。[客户数据开发访问](https://shopify.dev/docs/apps/launch/protected-customer-data)

## 3. Shopify Profile 必须补齐的映射

本次查询的 GraphQL 文档 latest 标为 2026-07。实施时固定版本并保存 schema/样本，不能让线上连接自动跟随 latest。

| 通用要求 | 原生映射与待验证点 | 准入结果 |
|---|---|---|
| 客户/订单授权 | 服务端可信客户绑定 → Shopify customer/order 引用，订单号只作线索；作用域内查询后校验归属 | 未验证不给订单详情，不能用联系人邮箱直接授权 |
| 一个订单商品行及数量 | 订单行映射到 fulfillmentLineItemId，处理部分履约与可申请量；reason_code 映射到该 API 版本原因定义 | ID 与原因来自实际查询/配置，不猜 SKU、GID 或原因编号 |
| 破损描述 | customerNote 上限 300 字符；需保留更长原始材料于本系统并展示规范化后的最终提交内容 | 超长须重拟可用文本并让运营审核，不能批准后静默截断 |
| 图片材料 | ReturnRequestInput/LineItemInput 未列出图片附件输入；选 external_attachment / authenticated_reference / internal_review_record 的哪一种，必须另验证承载与权限 | 本系统审核留证仅在商家规则明确允许时可用；外部必须收图而无能力则场景不准入 |
| 稳定请求键 | 已查的 mutation/input 未给出可据此承诺的幂等键契约；先按 idempotency=none 设计，本地保存逻辑键 | 收到 Return ID 时绑定并查回；丢响应时仅有相似申请不自动判成功，也不自动重新创建 |
| 外部副作用 | 仅提交待审核退货申请，省略费用字段；查回状态、商品与数量，核查无退款/库存/批准动作 | 必须留下实际请求和后台记录证据；HTTP 200 中的 userErrors 正常处理 |
| 物流 | 把源系统能提供的履约/运单/状态映射到 ShipmentSnapshot，记录获取时间、缺失值和测试数据来源 | 不将手工设置的测试物流状态包装成真实承运商轨迹；独立承运商接入仍是后续能力 |

字段依据：[ReturnRequestInput](https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ReturnRequestInput)、[ReturnRequestLineItemInput](https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ReturnRequestLineItemInput)。这些页面没提供某能力，不代表整个 Shopify 平台绝不存在其他实现；它意味着本适配器在证明之前不得宣称支持。材料映射与提交恢复是 M2/M3 的优先技术验证项。

## 4. ERPNext 更适合的情况

如果已有商家 ERPNext 测试站、确定的售后申请对象和集成负责人，直接连接它可能更省准备工作；如果目标变成自建待审核流程、保存自定义申请字段、完整控制故障环境，也可以优先 ERPNext。Frappe 为 DocType 提供 REST 访问，仍需实现本项目的订单归属、唯一请求键、权限和状态约束，不能开放任意 DocType 写入给模型。[REST 接口](https://docs.frappe.io/framework/user/en/api/rest)

ERPNext 的 Sales Return 使用退货 Delivery Note 或 Sales Invoice/Credit Note 等业务单据，可能改变库存或账务，不能直接映射本期 submit_for_review。候选是扩展 Issue 或建立专门的售后申请对象；这属于待设计方案，不能宣称 Issue 天然具有订单行、售后资格和审批语义。[Sales Return](https://docs.frappe.io/erpnext/sales-return)、[Issue](https://docs.frappe.io/erpnext/issue)

官方 Docker 仓库的 pwd.yml 是短期演示环境，不能安装自定义应用；若方案涉及自定义应用，应选择完整开发/部署方式并记录版本和依赖。自建 ERP 也只是测试环境，是否更容易运维/调试应在实际配置后评价。[官方部署区分](https://github.com/frappe/frappe_docker)

## 5. 建议测试顺序与完成证据

1. **能力验证**：确认可用 Dev Store、API/权限、客户映射、履约商品行、待审核退货和材料模式；先验证最难的字段/恢复缺口，再做完整 UI。若不满足准入，记录缺口并比较具体 ERP 对象，不把未知项默认通过。
2. **只读链路**：Chatwoot 测试联系人绑定测试客户；查询订单、包裹与已有退货，逐字段对照外部后台。仅查询任务不得产生申请。
3. **首次真实写入**：在测试店准备已履约且可申请的订单行，经本系统人工审核后调用 returnRequest，保存请求、Return ID、REQUESTED 状态和独立查回结果，回复原会话。履约/测试支付的准备属于测试数据搭建，不是授予在线 Agent 的工具。
4. **人工接续**：先补资料，再接管；要求 Agent 补查、修改方案、仅执行一次、单次回复，验证停止点与当前会话控制权。
5. **故障恢复**：在可控测试代理/客户端注入丢响应、消息失败、暂停回调等情况。明确标注注入方式与真实厂商能力；无幂等且结果不明时应展示人工待核对，不能要求系统强行自动成功。
6. **10 组闭环与边界案例**：按[验收矩阵](../acceptance.md)保留独立订单/申请/会话引用；分别统计真实沙箱成功、否定用例、Stub 故障用例，不编写商业提效结论。

首测完成的作品集表述可以是“接通指定 Shopify 测试店，在人工审批后创建并查回退货申请，结果回写 Chatwoot，具备未知结果核对与接管恢复规则”。只有实际实现并留下证据后才能使用该完成式表述；本次交付仍是 PRD 和选型建议。
