> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# M1：连接基础与会话端口

用户已授权执行真实业务链路 PRD 并管理 Git。本任务在 codex/business-system-connector 上分批提交，基础为已提交的迁移 18。总需求见父任务 PRD v1.1 和三个 contracts 附件。

## 实施批次

1. 通用 ExternalRef、OperationProfile、Connection/RouteBinding/IdentityBinding 类型和作用域验证；持久化连接、路由、身份和审计，受 OIDC/CSRF 保护的管理员 API。写能力默认关闭，配置 CAS、拒绝越权/歧义/主体变更。
2. 完整 ConversationPlatformPort 和 Chatwoot Adapter（上下文、私有/公开消息、分配、显式状态、分步 handoff、查回）；平台字段在适配器内处理。超时歧义不得盲目重发，内部备注不得公开降级。
3. 迁移在线旧入口到固定 legacy connection，连接维度去重/控制权/回执，人工接管不因 reopen 自动恢复；持久化事件任务取代仅进程内后台执行。每批各自验证并提交。

## 验收与边界

- AC-CON-01/02/03/05/06/07/08 和 AC-CHAT-01～14 的 M1 部分逐项记录证据；未实现部分不能以契约测试冒充在线链路。
- ExternalRef 保留不透明字符串；每次跨边界验证 tenant/connection/resource type。
- 新连接 draft；validate 仅只读；activate 不隐含业务写；权限启用以冻结 Profile 为上限。
- 路由目标在同租户且能力匹配，只有一个生效目标，不选第一个。身份绑定具有验证证据、期限、撤销，不以 contact/customer 同号认领。
- 数据库测试使用独立容器，迁移重复执行，API 测匿名/跨租户/CSRF/CAS，端口测试双实例、角色/分页/unknown receipt。
- M2 首个真实提供商与凭证、M3 业务审批、M4 恢复回写属于后续批次；不提前启用未经验收的真实业务写。

## Git

在当前功能分支使用明确路径暂存；不纳入 ticket-service.ts 既有原始错误日志 WIP、.trae、临时脚本与他人日志。若必须修改同一文件，提交仅包含本次受测 hunk。用户当前授权涵盖实施过程中的本地提交，不推送、不合并 dev/main。
