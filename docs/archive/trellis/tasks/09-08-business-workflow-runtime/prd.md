> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 真实业务 PRD 剩余实现

> 2026-09-17 总需求已合并至 [OpenSupport 总 PRD 2.4](../../../../../OpenSupport_AgentOps_Total_PRD.md)。本文保留本任务的历史实施范围与验证背景，不再定义当前总体产品范围；旧“首个系统待选”“仅破损申请／dry-run”等内容按历史解释。新开发以总 PRD 为准，任务状态与历史测试结果不因合并改变。


用户 2026-09-08 明确要求全部实现父 PRD。以父 PRD v1.1 的 P0（FR-01～17、19～21）和 88 条验收为范围；MCP/第二品牌生产适配为 P1，不擅自扩大。已有连接管理和 Chatwoot 端口提交 d2461da/c96d633/7615acd。

## 执行批次

1. 新增持久化会话控制、规范事件、WorkItem、计划、授权、指令、命令/尝试、回执、问题、待办和独立业务 Outbox；单行 CAS 与租约覆盖崩溃，发送中不得重新创建。迁移固定 legacy 路由，已有数据兼容与多实例隔离。
2. 订单/物流/售后通用 DTO 和 REST Bridge；归属验证先于明细；资料和商品行必须明确；只支持提交待审核申请的冻结 Profile。真实模式不注入 Mock。首个商业 ERP 未选定时完成可部署商家 Bridge 契约及故障注入测试。
3. 独立业务审批、人工指令与恢复、限域执行、回调/轮询/人工对账、消息独立恢复、生命周期与任务责任；接到 API/业务 Worker，旧 public_reply 不扩权。
4. 管理页面/处理详情/审批页面接入，显式显示申请、外部确认、通知、异常责任和下一步。补端到端与否定故障测试、迁移/恢复运行手册和逐项验收证据。

## 持久化设计

新增 business-runtime 包承载平台无关状态与 Postgres 服务，core 只依赖统一端口。业务队列与现有监控/评测队列分开，使用 PostgreSQL SKIP LOCKED 轮询的持久化 Outbox，可在 Redis 故障时恢复。载荷复用现有 AES-GCM envelope，AAD 绑定租户/资源身份；队列/普通审计只放引用和哈希。

网络调用不持有数据库事务。queued/prechecking 可按租约恢复；sending/unknown 只做只读对账。核心发送边界和撤回/接管共享会话锁与版本校验。外部不支持原子锁时如实保留竞态边界。

## 验收和 Git

按功能批次提交到 codex/business-system-connector。保留 ticket-service.ts 原有 DEBUG hunk、.trae、用户日志和临时脚本。全部本次源代码提交前类型/lint/相关测试通过，最终完整 npm test 和独立 PG/Redis/HTTP 故障测试。真实商家沙箱的 10 个成功闭环必须有真实凭据和远端记录；没有该条件时保持该验收为待外部验证，绝不冒称完成。

## 2026-09-08 选型更新

用户确定首个业务系统使用 Shopify；尚无开发测试店，先实现固定 2026-07 的原生适配器和本地契约测试。Shopify 采用 returnRequest + 原生 idempotency=none + 本地一次发送持久化记录，丢响应禁止自动重建；不借用 REST Bridge 的原生幂等声明。模型接口确定为 SenseNova / sensenova-6.8-flash-lite；密钥只留本地受限配置，真实调用只做小量连通性验证，不擅自设定未提供的价格/租户预算。
