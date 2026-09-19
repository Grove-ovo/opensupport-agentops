> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# 任务交接

当前授权：2026-09-08 用户要求执行 PRD 开发并做好 Git 管理。任务已进入 in_progress，按 M1～M4 分批实现并本地提交；真实外部写仍需能力、审批和沙箱验收。下面保留 PRD 编写时的历史记录。

用户已确认：首个业务系统未选定，先做通用契约；首期场景为破损商品的订单/物流查询、人工审批、创建售后申请与结果回写。MCP 与第二品牌适配器后置。

本次续写已补主 PRD §5.4～5.6 三张规则表：10 条分流规则、12 类人工动作、7 个任务状态与分别记录的结束原因；同步三份协议和 32 个新增验收场景。Shopify Dev Store 为当前首测建议，须限定破损退货申请并验证材料/恢复缺口；不是已选定厂商或已接通功能。

进入实施前必须阅读 `prd.md`、`contracts/system-interaction.md`、`contracts/conversation-platform.md`、`contracts/business-system.md`、`acceptance.md`、`research/design-basis.md` 和 `research/first-business-system.md`。协议附件描述目标；现有 specs 描述已有行为，冲突按 PRD 的显式迁移要求处理并更新规范，不能悄悄改变旧审批权限。

后续按 M1～M4 拆分小任务。选择首个真实提供商及其 API/沙箱是 M2 前置条件；不是本次文档交付的阻塞项。契约测试、真实沙箱和真实人工试点分别记录，不混写验收结论。

本次开始时工作区已有 API/worker/config/部署文件等修改及未跟踪迁移/脚本；均非本任务变更。本次只新增本任务文档与上下文，并在父任务中增加关联与需求入口。

PRD v1.1 交付时的文档验证：21 条功能需求、88 个验收场景；6 个 JSON 示例语法通过，26 个本任务 Markdown 本地链接与所用锚点可解析；implement/check 上下文校验通过（10/8 条）。3 个 Mermaid 代码围栏已检查，未声称渲染验证；文档空白检查通过。当时未运行业务/源码测试，未将任何待开发验收标记通过。

2026-09-07 开发准备续查：新增 `research/development-readiness.md`，记录 dev/main 分叉、未提交改动、迁移 18 与旧 db:migrate 入口不一致、建议分支顺序及 M1 子任务范围。当前已切换到 `codex/business-system-connector`，并创建 `09-07-business-connector-baseline` 子任务；基线修复与分支整理仍未提交/合并/推送，尚未启动连接器源代码实现。类型/空白/部署预检及默认 API/worker 测试已核对；真实 PG/Redis 与完整新基线待本轮隔离验证。

2026-09-08：基线提交 1edeeac、0765c7e，PRD 提交 18b3837。基线子任务已归档至 `../archive/2026-09/09-07-business-connector-baseline/`。当前子任务 `../09-08-connector-foundation/` 实施连接管理和会话端口。M1-A 新增迁移 19；独立 PostgreSQL 完整迁移、重复迁移和连接管理并发集成测试已通过。M2 提供商待确认，不将 HTTP fixture 声称为 ERP 沙箱证据。
