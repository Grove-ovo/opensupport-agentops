> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 开发启动准备检查

检查日期：2026-09-07。结论：PRD v1.1 足以启动 M1 的详细设计与分批实现；开始新功能代码前，先形成可复现的 Git/数据库基线。本轮已从 `dev` 创建并切换到 `codex/business-system-connector`，保留工作区未提交改动；尚未提交、合并、推送或执行数据库迁移。

## 1. 仓库实测状态

- 当前分支 `codex/business-system-connector`，基于 dev HEAD=e6913516d221f6bf05226b3db1ffff8c8eb6512c。
- 当前只有一个 worktree。PRD 及已有 API、worker、部署修复尚未提交；当前需求任务保持 planning，branch=null，base_branch=dev。
- 本地 dev 与 main 已分叉：dev 独有 54 个提交，main 独有 21 个提交。它们不是可直接快进的同一条历史；main 的独有提交主要是商业介绍/获客文档。
- 已存在 origin，但本次没有 fetch/验证服务器分支；上述差异仅是本地分支比较，不能当作远端最新状态。
- 新建或切换分支不会自动分开现有未提交改动；不能把整个工作区不加区分地纳入新连接器提交。本轮已创建子任务 `09-07-business-connector-baseline` 并绑定该分支，基线修复与连接器新功能仍需分开提交。

## 2. 开工前必须完成的最小工作

| 项目 | 现状 | 完成标准 |
|---|---|---|
| 已有修复整理 | migration 18、API/worker 最低版本与部署检查有关联；另有调试日志和临时脚本 | 确认修复归属、补齐关联入口、单独审阅和提交；调试/临时文件另行判断，不打包进新功能 |
| 数据库基线 | API、worker、生产 Compose 已要求 18；本轮已将 package.json 的 db:migrate 补到 18，并为迁移 18 增加事务边界与版本断言 | 在隔离 PG 中证明可从空库和 17 升到 18，再固定新的开发基线；不占用/覆盖已有 0018 |
| PRD 落入版本控制 | v1.1 主文档、契约和验收在未跟踪任务目录 | 独立文档提交，保留与父任务关系及待开发状态 |
| M1 拆分与技术设计 | 目前按 M1～M4 列里程碑，未建具体实现子任务 | 首批只做连接身份/端口/Chatwoot 解耦，明确数据表迁移、接口、改动包及对应验收，不一次启动 88 项全量实现 |
| 开发分支与任务绑定 | 当前在 dev，任务未绑定新分支 | 从验证后的 dev 创建 codex/connector-foundation，绑定新的 M1 子任务；代码、验收及 PR 均有明确范围 |

数据库入口差异见 package.json 的 db:migrate/db:migrate:node、apps/api/src/config.ts、apps/worker/src/config.ts 和 infra/docker/compose.production.yml。已有 ticket-service.ts 的原始错误文本日志改动要检查脱敏边界后再决定是否提交；本次没有将它作为已验收修复。

## 3. Git 建议顺序（尚未执行）

1. 在当前 `codex/business-system-connector` 分支整理已存在的运行修复；先记录改动清单，保留无关工作。
2. 完成迁移入口与隔离数据库验证，形成一个有明确范围的基线修复提交；PRD 与协议形成独立文档提交。是否纳入他人/其他任务的改动，应先确认归属，不直接 git add 全目录。
3. 将验证后的基线提交整合到 dev，记录提交 SHA。main/dev 的其他差异作为独立整合工作处理，不作为提前合入未经验证内容的理由。
4. 从该 SHA 建立后续连接器实现分支（或继续使用本分支），按 M1 子任务实施；需要并行或保留当前工作区时使用独立 worktree，显式迁入所需且已审阅的文件。

建议分支名使用当前 Codex 环境规定的 codex/ 前缀；仓库历史 feat/* 分支无需因此重命名或删除。本次没有重新绑定 upstream，也没有将本地分支视为已备份到远端。

## 4. M1 可先做、M2/M3 再准备的内容

| 阶段 | 开发内容与前置条件 |
|---|---|
| M1-A 连接基础 | ExternalRef/Connection/RouteBinding、多实例命名空间与迁移；用现有 Chatwoot 和契约样本验证，无需先确定 ERP |
| M1-B 会话适配 | 完整 ConversationPlatformPort、Chatwoot Adapter、上下文与控制权、旧接口兼容；新增行为通过双实例隔离、接管、去重与既有会话回归 |
| M2 真实只读 | 确定首个业务平台和 API 版本；准备测试账号、权限、测试订单/履约行、可信客户映射。Shopify 是当前建议，用户尚未作最终选型 |
| M3 申请提交 | 确定外部待审核对象、材料模式、必填规则、审批角色和结果查回能力；准备真实沙箱写测试证据，之后再实现授权提交 |
| M4 恢复与回写 | 在已知提供商能力上验证超时、回调/轮询、通知失败及人工恢复；独立保存真实沙箱与 Stub 故障结果 |

细化数据库 schema、服务边界和逐任务测试属于实施设计的首批工作；不要求此时继续扩写完整产品范围。默认先沿用既有部署进程和仓储，避免在首批同时引入通用 MCP 或全流程编排平台。

## 5. 已完成检查及限制

- npm run typecheck：通过。
- npm run lint：通过；当前脚本实际是 git diff --check，不代表有完整代码风格静态扫描。
- 部署 preflight 单元测试：3 条通过。
- API/worker 默认测试：首次 33 条通过、2 条因沙箱禁止监听回环端口失败、5 条真实集成用例跳过；允许本机测试服务后，单独重跑这 2 条认证测试均通过。
- 尚未执行全仓 npm test、真实 PostgreSQL/Redis 集成、迁移 18 的空库/升级演练，以及任何真实 Chatwoot/Shopify/ERP 操作。现有基础检查通过不能替代新基线完整验收或 M1 验收；本轮将补做隔离 PG 演练，并把结果写入基线子任务。

当前最先要解决的是“基线修复与分支整理”。完成后即可进入 M1；真实业务平台和账号只阻塞后续 M2/M3，不阻塞通用端口和 Chatwoot 解耦的详细设计。
