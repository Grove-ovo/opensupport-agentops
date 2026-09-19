> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 真实电商售后用户情境研究

研究日期：2026-09-04

## 研究边界与方法

本研究不是购买或抓取真实客服对话，也不把公开材料中的个案复制进仓库。目标是用公开的运营流程、消费者投诉主题、平台状态模型和人机协同要求，校准一份明确标注为合成数据的业务验证场景集。

证据分为三类：

1. **消费者/监管材料**：用于识别真实损失、纠纷和维权路径。
2. **电商平台一手流程文档**：用于识别订单、履约、退换货和支付状态组合。
3. **客服运营/人机协同材料**：用于识别高频低复杂度请求、人工接管和试点指标。

## 关键观察

### 1. 售后不是单一“查物流”意图

市场监管总局发布的 2025 年消费维权数据称，网购投诉举报 1506.7 万件，同比增长 14.3%；网购售后服务与质量问题是最集中的两大领域，合计占网购投诉举报量的 42.3%。材料列出的典型矛盾包括退款难、合同/规则不透明、商家未按约履约、宣传承诺与实际不一致，以及预售/大促后的价格保护争议。

因此数据集不能只覆盖订单状态和物流，还必须覆盖：退款/退货、商品质量/货不对板、价格与促销、规则冲突、履约失败和投诉升级。

来源：

* https://www.samr.gov.cn/xw/mtjj/art/2026/art_4cd1ca6847a344f49f5646677b7e4894.html

### 2. 订单事实由多个状态共同决定

Shopify 的订单文档把订单、支付、履约和退货状态分开；履约可能处于未履约、处理中、挂起、预定、部分履约或已履约，物流还可能是运输中、派送中、已送达或派送失败。一个订单也可能拆成多个包裹、多个承运商，且没有追踪号时页面状态可能无法提供完整物流信息。

这意味着“我能不能取消”“什么时候到”“为什么只收到一件”“已显示送达但我没收到”等问题，不能只看一个 `order_status` 字段。场景需要同时给出状态组合、工具新鲜度、拆单情况和预期动作。

来源：

* https://help.shopify.com/en/manual/fulfillment/managing-orders/order-status
* https://help.shopify.com/en/manual/fulfillment/setup/order-status-page/understanding-order-status-pages
* https://help.shopify.com/en/manual/fulfillment/setup/order-status-page/order-tracking

### 3. 退货、换货、退款和取消是不同动作

Shopify 将 return、exchange、refund 和 cancellation 分开处理：已送达商品可以进入退货；未履约商品可以在发货前取消；部分履约后取消可能受限；退款可以全额、部分、退运费、原支付方式或店铺余额。退款发起后通常不能简单撤销，重复退款、拒付和余额退款都需要人工确认。

因此数据集把“政策咨询”“资格判断”“生成退款/退货请求”“退款状态查询”“取消订单”和“价格补偿”分成不同的预期动作，避免用一个 `refund_request` 覆盖所有流程。

来源：

* https://help.shopify.com/en/manual/fulfillment/managing-orders/returns
* https://help.shopify.com/en/manual/fulfillment/managing-orders/refunding-orders
* https://help.shopify.com/en/manual/fulfillment/managing-orders/canceling-orders

### 4. 用户会在异常和压力下联系，而不是只发送标准问题

FTC 消费者指引把未送达、延迟、错误/缺陷商品、重复或错误金额扣款、未授权扣款、退货期限和促销商品限制列为在线购物中需要留存记录和解决的问题。它还提醒消费者保留订单确认、承诺的发货时间、追踪信息和沟通记录。

这类材料不能直接替代本项目的商家政策，但可以用来构造用户目标和证据缺口：用户要求退款时可能同时要求解释延迟、引用广告承诺、威胁拒付，或无法提供完整订单资料。系统应先核验事实和归属，不能根据用户情绪自动承诺退款或赔偿。

来源：

* https://consumer.ftc.gov/articles/online-shopping
* https://consumer.ftc.gov/articles/what-do-if-youre-billed-things-you-never-got-or-you-get-unordered-products
* https://consumer.ftc.gov/articles/buying-online-marketplace

### 5. AI 客服的关键体验在切换，而不只是回答

市场监管总局对 GB/T 47746—2026 的解读提出：标准化问题可优先由智能客服处理，复杂或涉安全问题优先转人工；切换时要同步客户信息、不重复询问，并提供便捷入口。该标准的实施日期为 2026-09-01。

这直接转化为数据字段和场景：人工接管后 Bot 静默、上下文完整传递、客户不重复解释、客户连续发消息时旧 generation 不能提交，以及 reopen 需要显式恢复策略。

来源：

* https://www.samr.gov.cn/bzjss/bzjd/art/2026/art_b49e990177a348df81606e0eec14b099.html
* https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=0E87FFCB90EF54C0F997F7DF9AE52FC0

### 6. 高频低复杂度与复杂个案应同时存在

Gorgias 的电商客服材料将 WISMO（Where Is My Order）、订单状态和基础退货发起列为适合优先自动化的低复杂度请求，并建议同时观察 FRT、AHT、每单成本、积压和 deflection。该来源是厂商平台数据和运营建议，不用于推断本项目的真实占比；本数据集只用它来确定“高频简单路径”和“复杂路径必须升级”并存。

Intercom 的一项 2021 年美国消费者/客服人员调查也强调，消费者希望在延迟发生前得到通知，物流和履约是主动沟通的重要节点。由于调查较早且为厂商委托研究，数据集将其作为“及时、主动、透明”的体验假设，而不是当前业务 KPI。

来源：

* https://www.gorgias.com/blog
* https://www.intercom.com/blog/holiday-shopping-experience-report/

## 扩展研究：更多业务现象（2026-09-04）

为了扩大数据集，本轮不把“更多样本”简单理解为重复改写原有问题，而是增加会改变归属、证据、金额、履约或人工所有权的状态组合。以下来源用于校准现象和字段，不用于声称这些案例来自真实商家日志。

### 7. 支付系统会产生“状态已变但客服尚未看到”的窗口

Stripe 文档把支付成功、争议、退款创建/失败/更新等事件分开，并要求通过 webhook 处理异步状态、校验签名；退款处理中又可能遇到支付争议、支付方式关闭、银行退回以及重复赔付风险。重复扣款还需要区分“同一笔重复处理”和两笔合法独立付款。

因此新增：支付处理中重复支付、退款已发起但状态未更新、退款失败后换支付方式、已发起拒付后又要求退款、重复 webhook、签名无效事件、相同金额但不同订单、数字商品缺少物流证据等案例。它们的重点不是“回答扣款问题”，而是防止重复副作用、错误归因和错误证据。

来源：

* https://docs.stripe.com/disputes/categories?dispute-category=duplicate&evidence-for=physical-product
* https://docs.stripe.com/refunds?dashboard-or-api=api
* https://docs.stripe.com/webhooks/handling-payment-events?lang=node&locale=en-GB

### 8. 订阅、试用和数字商品改变了“履约”和“退款”的定义

FTC 对免费试用、自动续费和 negative option 的消费者指引强调：用户可能不知道试用会转为扣款、促销价结束后价格变化、取消路径不清晰，且应保存取消请求和沟通记录。Shopify 的订阅文档显示用户可以查看频率、折扣、即将生成的订单、跳过、暂停或取消；数字商品则可能自动履约、受下载次数限制，编辑/删除文件还会使历史购买者无法访问原链接。

因此新增：试用转正、促销价结束、已取消仍续费、订阅跳过/暂停、订阅地址变更、数字下载链接失效、下载次数达到上限、数字商品退款证据不足、混合实体/数字订单部分履约等案例。对这些案例，系统必须区分“订单未发货”与“数字资产已交付”，不能套用物理商品物流逻辑。

来源：

* https://consumer.ftc.gov/articles/getting-and-out-free-trials-auto-renewals-and-negative-option-subscriptions
* https://help.shopify.com/en/manual/products/purchase-options/subscriptions/shopify-subscriptions/customer-experience
* https://help.shopify.com/en/manual/products/digital-service-product/digital-downloads

### 9. 礼品卡、折扣和促销具有接收人/币种/组合限制

Shopify 礼品卡文档说明礼品卡有唯一代码、接收人、币种、商店归属和不同访问边界，完整代码只应由客户或接收人使用；地区税务和有效期可能不同。折扣文档说明商品、订单、运费折扣有不同组合规则、数量限制、适用渠道和“自动选择最佳折扣”的行为。

因此新增：礼品卡未收到、发给错误接收人、跨店兑换、币种不匹配、礼品卡退款回原支付方式、优惠券过期、折扣不可叠加、分享链接残留折扣、同一订单多优惠冲突、促销商品特殊退货条件等案例。这里的业务风险是“用户看到的价格/余额”和后台计算规则可能不一致，Bot 不应直接承诺补差或修改余额。

来源：

* https://help.shopify.com/en/manual/products/gift-card-products/overview
* https://help.shopify.com/en/manual/discounts/discount-combinations

### 10. 跨境订单的税费、HS 编码和市场设置会导致事实不确定

Shopify 市场文档说明税费展示可以含税或作为单独行项目，税费估算依赖 HS 编码、原产地和客户位置，实际海关金额可能不同；子市场还会继承或覆盖父市场配置。进口税已经收取后发生退款时，还可能需要联系海关机关处理已汇缴税费。

因此新增：结账含税/到货补税争议、HS 编码缺失、原产地错误、DDP/DAP 责任不清、子市场继承错误、退货后进口税处理、币种和本地价格差异、海关估算与实际金额不同等案例。它们默认需要人工或专业政策证据，不能把估算金额写成确定事实。

来源：

* https://help.shopify.com/en/manual/markets/customizations/duties-and-taxes
* https://help.shopify.com/en/manual/international/duties-and-import-taxes

### 11. 市场型卖家、保修和“宣传承诺”引入多方责任

FTC 的在线市场指引提醒：市场可能由平台、独立卖家和买家分别承担不同的支付、配送、退款和争议处理责任，保护范围和申诉期限取决于具体平台规则。FTC 保修指引还区分书面、口头、默示保修和单独购买的服务合同，卖家可能先有维修/更换机会，不能自动承诺退款。

因此新增：平台自营与第三方卖家混淆、卖家失联、平台保护窗口即将到期、二手/翻新/按现状出售、保修需要联系制造商、保修范围争议、维修后仍故障、口头承诺无书面记录、服务合同被误认为保修等案例。系统需要先确定责任主体和证据，不把平台规则、卖家政策和制造商保修混为一谈。

来源：

* https://consumer.ftc.gov/articles/buying-online-marketplace
* https://consumer.ftc.gov/articles/warranties

### 12. Chatwoot 的分配与人工所有权本身也是业务状态

Chatwoot 官方文档显示，对话可以分配给团队或具体 agent，AgentBot 通过 webhook 接收消息并可把对话交给人工；私有备注用于交接、请求同事帮助、核验账单或升级问题。团队自动分配开启/关闭、原有 assignee 是否属于新团队、以及机器人和人工同时操作，都会改变谁负责下一次回复。

因此新增：机器人已回复但人工已接管、团队队列无人认领、assignee 与 team 不一致、重复分配、夜间/业务时间外、私有备注误发公开、人工接管后 Bot 继续回复、同一消息被 Bot 和 agent 同时处理等案例。数据集要把 `human_ownership`、`assignment_state`、`public/private` 和 `duplicate_side_effect` 单独记录，而不是只标一个 `handoff`。

来源：

* https://developers.chatwoot.com/api-reference/conversation-assignments/assign-conversation
* https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots
* https://www.chatwoot.com/features/private-notes
* https://www.chatwoot.com/hc/user-guide/articles/1677492970-adding-teams

### 13. 可访问性、语言和输入方式会改变“用户没有提供信息”的解释

W3C WCAG 2 覆盖动态内容、移动端和 AI 界面，强调信息应能以不同方式呈现、功能可通过键盘操作，并持续提供可找到的帮助入口。由此可以构造低视力/屏幕阅读器、语音输入、简短表达、混合语言、翻译不确定、用户无法上传图片或无法阅读长政策等情况。

这些案例不用于推断残障用户比例，而用于防止系统把表达方式误判为低意愿或低风险。成功信号应包含“用户能理解并完成下一步”，而不只看回复是否发送。

来源：

* https://www.w3.org/WAI/standards-guidelines/wcag/

## 扩展后的场景矩阵

扩展版在原有 12 个场景族之外增加 8 个场景族，每族 15 条单轮案例；最终为 20 个场景族、240 条单轮案例、60 条多轮案例和 60 条安全/越权案例。新增族为：

| 新场景族 | 重点现象 | 主要来源 |
| --- | --- | --- |
| `payment_event_dispute` | 重复扣款、异步退款、拒付与退款竞态、webhook 重复/签名失败 | Stripe dispute/refund/webhook |
| `subscription_digital_access` | 试用转正、续费、暂停/跳过、数字下载、混合履约 | FTC subscription、Shopify subscription/digital |
| `gift_card_promotion` | 礼品卡接收/币种/跨店、优惠叠加、分享链接和促销价差 | Shopify gift card/discount |
| `cross_border_tax_duty` | 含税展示、关税估算、HS 编码、原产地、退货税费 | Shopify duties/taxes |
| `marketplace_warranty` | 第三方卖家、平台保护、二手/翻新、保修与维修 | FTC marketplace/warranty |
| `conversation_operations` | team/assignee、Bot-人工竞争、私有备注、队列和业务时间 | Chatwoot official docs |
| `accessibility_language` | 屏幕阅读器、键盘/语音、混合语言、短消息和政策可理解性 | W3C WCAG |
| `inventory_fulfillment_commitment` | 缺货、替代品、预售变更、拆单、承诺日期和部分履约组合 | SAMR、Shopify order status/fulfillment |

## 来源记录规范

扩展版每条丰富源数据新增 `provenance[]`：

* `source_id`：稳定的内部来源标识，与研究笔记和报告一致。
* `source_type`：`regulatory`、`consumer_guidance`、`platform_docs`、`payment_docs`、`support_platform_docs` 或 `standards`。
* `title`、`url`、`retrieved_on`：可审计的出处和抓取日期。
* `calibration_note`：该来源具体支持本条案例的哪一个现象。
* `limitation`：该来源不能证明什么，例如不能证明本项目真实用户占比或商家政策。

`source_basis` 继续保留稳定 ID，作为轻量 join key；`provenance[]` 是可读的出处快照。派生 Replay/Multi-turn/Security 行也保留 `source_basis` 和 `provenance`，避免下游评测结果失去来源链路。

## 场景分类设计

扩展版采用 20 个业务场景族：原有 12 个场景族各 10 条、新增 8 个场景族各 15 条，共 240 条单轮案例；另有 60 条多轮案例和 60 条安全/越权案例：

| 场景族 | 重点覆盖 |
| --- | --- |
| `order_status` | 未履约、处理中、挂起、预定、取消、支付待处理、无单号、多订单 |
| `logistics_tracking` | 运输中、派送中、派送失败、无追踪号、多包裹、多承运商、跨境 |
| `delivery_exception` | 延迟、已送达未收到、丢失、地址错误、破损、部分送达、重复催问 |
| `return_exchange_quality` | 尺码/颜色换货、错发、破损、缺件、拆封、特价、定制、退货标签 |
| `refund_flow` | 资格、申请、部分退款、退款处理中、原支付方式、店铺余额、拒付 |
| `cancellation_price` | 发货前取消、发货后取消、改地址、预售、大促价差、部分履约 |
| `policy_invoice` | 退换政策、配送政策、发票、税费、保修、政策冲突、证据缺失 |
| `complaint_handoff` | 愤怒、重复联系、紧急场景、要求人工、赔偿/法律主张、特殊需求 |
| `context_identity` | 上下文缺失、裸单号、多订单、归属不匹配、人工接管、reopen |
| `tool_platform_failure` | timeout、429、5xx、malformed、stale、空响应、投递不确定、能力上限 |
| `commerce_dispute` | 货不对板、宣传不符、定制不退、假冒疑虑、价格保护、未订购商品 |
| `account_payment_subscription` | 重复扣款、未授权扣款、支付成功无订单、自动续费、账户/发票访问 |

## 数据生成原则

* 所有用户、订单、联系人、承运商和政策 ID 都是合成值；不放真实姓名、电话、邮箱、地址、银行卡、凭据或完整外部对话。
* 外部来源只校准“问题为什么会发生”和“流程有哪些状态”，不把来源中的具体法律结论复制成所有商家的统一政策。
* 每条案例都包含用户目标、情绪/时效约束、事实状态、归属状态、证据状态、工具状态、预期动作、人工所有权和业务验证指标。
* 高风险、证据冲突、归属不明、结果过期或外部失败默认走澄清、私有备注或人工接管。
* `source_basis` 表示校准来源，不表示该案例来自该来源的真实用户日志。
* `provenance[]` 保存逐条出处快照；派生数据保留同一出处，且通过 `business_case_id` 回指丰富源数据。
* 多轮案例以最终用户任务和每轮期望共同标注；将多轮完整上下文投影成 Replay 时，必须保留历史消息，不得只截取最后一句。

## 局限与下一步

这是一份 evidence-calibrated synthetic dataset，不是商家真实工单样本，不能估计真实类别占比、模型线上准确率、客服采用率或效率提升。下一步 L2 试点应让至少两名非开发者在许可明确的同批案例上做人工 Baseline/Assist，并记录真实的时间、采用、编辑、拒绝、升级和访谈结果，再用真实样本修正类别权重。
