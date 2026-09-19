> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 实施入口

当前 M1-A 开发连接配置和通用引用边界。原有 ConversationContext 为内部管道派生状态，新的平台上下文采用 PlatformConversationContext，避免覆盖旧消费者；升级 ConversationPlatformPort 时保留 platform/capabilities 兼容面。

先完成可独立测试的持久化管理面与端口，再切在线流量。真实提供商尚未确定，已经向用户异步询问 Shopify/Bridge。

M1-A 已实现并进行提交检查，证据见 verification.md。迁移 19 是新增连接管理面，尚未替换旧 Chatwoot 在线链路。新连接的凭证名按租户命名空间隔离；允许列表必须显式设置。

M1-A 已提交 d2461da；M1-B 会话适配器库已实现并验证。M1 任务保留 in_progress；M1-C 在线迁移尚未实施。详见 verification.md 和新增 integrations specs。
