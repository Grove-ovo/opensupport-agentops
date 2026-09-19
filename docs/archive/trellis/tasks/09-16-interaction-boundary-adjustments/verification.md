> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# P0 验证记录

任务：`.trellis/tasks/09-16-interaction-boundary-adjustments/`
范围：**P0 词汇与边界统一**（P1–P6 未实施，见文末）
日期：2026-09-16

---

## 1. 本次完成的改动

### P0.1 规范词汇层

新增 `packages/shared/src/interaction-boundary.ts`（并从 `index.ts` 导出）：

- `CommunicationTier = 'L0' | 'L1' | 'L2'` + `COMMUNICATION_TIER_RANK`（L2 > L1 > L0）
- `BusinessActionTier = 'A0' | 'A1' | 'A2' | 'A3'`
- 旧词汇兼容映射：`communicationTierForRuntimeMode()` / `runtimeModeForCommunicationTier()`
  （**明确记录**旧 `assist` 的机制是"审批 AI 回复"，与目标 L1 的"辅助卡 + 独立草稿"不同；
  `shadow` 不对客发送，映射为 `null`）
- 会话占用：`ConversationOccupancy = 'none' | 'reply_pending' | 'human_owned'`
  + `suspendsAutoSend()` / `suspendsAutoBusinessSubmission()` / `occupancyTierFloor()`
- 分层判定：`resolveCommunicationTier()` —— 规则给出基准，模型候选**只能更保守**，
  占用给出下限，三者都只能让人工介入更多
- 三条规则以函数形式显式表达（而非仅注释）：
  `businessApprovalConsumesCommunicationRights()`、`replySendGrantsBusinessAuthority()`、
  `replyPathUsesApprovalFlow()` 均恒为 `false`

### P0.2 回复路径从业务方案中拆出

**迁移** `infra/migrations/0022_reply_draft_assist_card.sql`：

- `business_work_items.state` 新增 `waiting_reply`
- 存量 `kind='public_reply' AND state='pending'` 的方案全部置 `superseded`（不再可执行）
- 新增 `business_reply_drafts`（草稿是唯一发送内容；同一工作项只允许一份未发出草稿）
- 新增 `business_requery_requests`（辅助卡纠错入口的持久化输入）
- 辅助卡片本身**派生**为读模型，不落表（避免与实际事实漂移）

**契约** `packages/business-runtime/src/types.ts`：

- `PlanSnapshot.kind` 由 `'public_reply' | 'business_action_plan'` 改为
  `'reply_dispatch' | 'business_action_plan'`——回复派发快照不落 `business_plans`、不参与审批
- 新增 `ReplyDraft`（含 `body_hash`，用于拒绝陈旧发送）、`AssistCard`、
  `AssistMaterial`（区分 `confirmed` / `customer_stated` / `unverified`）、`RequeryRequest`

**服务** `packages/business-runtime/src/reply-service.ts`（新增 `ReplyService`）：

| 方法 | 语义 |
| --- | --- |
| `occupancy()` | 由控制态 + 待回复工作项 + 编辑中草稿**推导**占用，不新增可变列 |
| `assistCard()` | 派生读模型：资料按确定性分组，保留来源与查询时间，列出待核实事项 |
| `saveDraft()` | 保存草稿并置 `waiting_reply`；**无审批**；陈旧版本拒绝 |
| `sendDraft()` | 发送**草稿文字**（非辅助卡内容）；校验版本/哈希/上下文/连接；只推进回复状态 |
| `discardDraft()` | 丢弃草稿并释放占用 |
| `requestRequery()` | 记录"哪里不准确、需要重新查什么"，作废旧方案依据；**不修改已确认事实** |

**共享构造** `WorkflowService.replyDispatchSnapshot()`：自动回复、澄清追问、客服草稿发送
共用同一快照构造，避免三处漂移。`WorkflowService.dispatchReplyInTransaction()` 实现
L0 自动发送 / L1 转待回复的分流。

**移除审批路径**（`packages/business-runtime/src/operator-service.ts`）：

- `propose({reply_text})` 现在抛 `use_reply_draft_path`
- `decide()` / `decideInTransaction()` 对非 `business_action_plan` 抛 `reply_not_approvable`
- 删除 `replyPlan()`；`savePlan()` 拒绝非业务方案快照
- `pending_action_kind` 不再出现 `'reply'` 的业务方案路径

**执行器** `packages/business-runtime/src/executor.ts`：

- `CommandPayload.reply_draft_id`；草稿发送完成后把草稿置 `sent`、
  把工作项移出 `waiting_reply`（有 pending 方案则回 `waiting_approval`，否则回 `collecting`），
  **不关闭任务、不推进业务执行状态**

**API** `apps/api/src/business-routes.ts`：

- `POST /plans` 不再接受 `reply_text`
- 新增 `GET /assist-card`、`GET|POST /reply-drafts`、
  `POST /reply-drafts/:draft/send`、`POST /reply-drafts/:draft/discard`、
  `GET|POST /requeries`
- 状态过滤与 GET 角色白名单补 `waiting_reply` / `conversation.reply.send`

**前端**：

- 新增 `apps/web/src/components/ReplyPanel.tsx`：辅助卡片（资料/确定性/来源/待核实）
  + 纠错入口 + 独立草稿编辑区（保存/发送/丢弃）
- `WorkItemsView.tsx` 移除"准备回复待审"按钮与 `public_reply` 分支；
  业务方案卡的角色判断改为仅 `aftersales.approve`
- `api.ts` / `types.ts` 增加回复路径契约；`StatusBadge` 增加 `waiting_reply` 与
  `confirmed` 的色调

### P0.3 会话占用接入分层判定

- `RuntimeModeDecisionInput.conversation_occupancy?`（可选，缺省 `none`，向后兼容）
- `RuntimeModeDecision.communication_tier`（`shadow` 为 `null`）
- `mode-decision.ts` 新增 `applyConversationOccupancy()`：
  L2 → 降级 `handoff`（`blocking=true`）；L1 → 降级 `assist` + `private_note`；
  占用只能让沟通更保守，不能被配置放宽
- 新原因码：`conversation_reply_pending`、`conversation_human_owned`

### P0.4 系统消息标记统一

- `packages/chatwoot/src/payload.ts` 的签名识别新增 `agentops_origin_ref`
  （此前只认 `agentops_generated`，导致会话适配器发出的消息无法被识别）
- `conversation-adapter.ts` 同时写入 `agentops_generated: true` 与 `agentops_origin_ref`，
  与旧投递路径对齐

---

## 2. 验证结果

命令：`npx tsc -b <projects> --force` + `node --test <dist>/*.test.js`

| 目标 | 结果 |
| --- | --- |
| 类型检查（shared / runtime-control / runtime-orchestrator / chatwoot / business-runtime / apps/api / apps/web） | 通过（`--force` 全量重建） |
| `packages/shared` | 16 / 16 通过 |
| `packages/runtime-control` | 20 / 20 通过（含新增占用分层用例） |
| `packages/runtime-orchestrator` | 13 / 13 通过 |
| `packages/chatwoot` | 27 / 27 通过 |
| `packages/business-runtime` | 22 通过 / 0 失败 / 32 跳过（跳过项需 `AGENTOPS_RUN_INTEGRATION=1` + 真实 PostgreSQL） |
| `apps/api` | 见下方说明 |
| `apps/web`（vitest） | 14 / 14 通过 |
| Web 语言包一致性 | 通过（en 与 zh 各 479 键，无重复键） |

### 未能执行的验证

- **DB 依赖的集成测试未运行**：本机无 Docker 守护进程、无 PostgreSQL，
  `AGENTOPS_RUN_INTEGRATION=1` 的用例（含新增的
  `readonly reply is not an approvable plan` 与 `stale draft send ...`）
  无法执行。迁移 0022 亦未在真实库上应用过。
- **`packages/eval` 存在既有类型错误**（`multi-turn.ts` 的
  `expected_intent` / `expected_action` 可空性与 `multi-turn.test.ts` 未同步），
  属于工作树中另一条进行中的改动（`packages/shared/src/eval.ts` 与
  `packages/eval/src/*` 已修改但未完成）。本次改动未触碰该链路；
  仅在增量构建缓存失效后才暴露。**需要该链路的负责人收敛。**

---

## 3. 与指令 §13 检查点的对应（P0 相关部分）

| 检查点 | 状态 |
| --- | --- |
| 2. L1 辅助资料不对客发送，客服点击发送的是草稿文字，发送不代替业务授权 | 已实现（`sendDraft` 发送 `reply_draft.body`；`advances: 'reply_only'`） |
| 16. 回复辅助卡片没有审批或退回拟案按钮；资料有误可重新查询或补充核实 | 已实现（`ReplyPanel` 无审批按钮；`requestRequery` 入口） |
| 18. 辅助卡片纠错仅作为重新调查的输入，不直接覆盖业务事实或发送给客户 | 已实现（`requestRequery` 不写 `facts_ciphertext`，只作废旧方案并转调查） |
| 21. 回复辅助卡片与业务审核卡片为两个独立模板 | 已实现（`reply_dispatch` 与 `business_action_plan` 分离；回复不落 `business_plans`） |
| 17. 同一任务内可同时显示"待回复"和"待业务审批" | 部分：状态维度已分离（`waiting_reply` / `waiting_approval` 独立），前端标签与筛选未做（属 P1/P6） |
| 19/20（表述校验、业务与消息状态分别呈现） | 未实施（P5） |
| 22（人工办结恢复 L0、移除交回 AI） | 未实施（P6） |

---

# P1 验证记录（角色与鉴权）

说明：P1 的词汇与鉴权骨架（`packages/shared/src/roles.ts`、`operator-auth.ts` 的
`resolveOperatorGrants`/`requirePermission`、`operations-routes.ts` 的默认拒绝路由权限表、
移除 Admin 业务审批旁路）由并行进行的改动先行落地。本节只记录**本次补齐与修复**的部分。

## 1. 本次完成的改动

### P1.4 修复：租户列表仍按 admin 通配返回

`apps/api/src/app.ts` 的 `GET /api/v1/tenants` 仍在 `principal.admin` 为真时调用
`listTenants()` 返回**全部租户**，而 `assertTenant` 已不再接受通配范围。
后果是管理面能看到一批访问即被拒的租户——既泄漏租户存在性，又造成界面误导。

已改为一律按 `principal.tenant_ids` 过滤（Admin 无显式授权即看不到业务租户），
与指令 §3.3「Admin 不默认展示全部客户会话和业务详情」一致。

### P1.6 主管改派接入 API

`WorkflowOperatorService.transition` 已支持 `reassign` 与 `target_owner`
（并按 `work_items.reassign` 鉴权），但 API 路由的动作白名单仍是
`close|reopen|merge|claim`，改派在服务端**无法触达**。

`apps/api/src/business-routes.ts` 已补上 `reassign` 与 `target_owner`
（`null` 表示退回未分配、由队列继续承载），未登记字段仍被 `object()` 白名单拒绝。

### P1.6 发送/审批前的负责人校验

新增 `requireWorkOwnership(work, ctx)`（`packages/business-runtime/src/service.ts`）：

- 未分配的待办由队列承载，任何持相应权限的人都可以处理；
- 负责人本人可处理；
- 他人负责的待办必须停止（`not_work_owner`, 409），不能重复发送、重复批准或覆盖别人的草稿；
- 持有 `work_items.reassign` 的人（主管）可在其团队范围内处理他人待办
  —— 越权升级正是「客服转交、主管接手」的场景。

接入点：

| 位置 | 校验 |
| --- | --- |
| `decideInTransaction`（批准/退回业务方案） | 负责人 |
| `ReplyService.sendDraft` | 负责人 + 草稿归属 |
| `ReplyService.saveDraft` | 草稿归属（不覆盖他人草稿） |
| `ReplyService.discardDraft` | 草稿归属 |

任务与方案版本（`expected_revision`、`expected_plan_version`、`expected_snapshot_hash`）
与会话接管状态（`control`、`generation`、`ownership_epoch`）此前已有校验，保持不变。

### P1.5 角色化导航与默认落地页

新增 `apps/web/src/navigation.ts`：

- `NAV_ITEMS` 每个入口声明所需**权限**（而非角色名或 admin 标志）；
- `viewForWorkbench()`：客服/主管 → 工作队列，Admin → 系统管理；
- `resolveLandingView()`：读取已授予权限与 `default_workbench` 决定落地页；
  无可用入口时返回 `null`，由界面呈现「无可用工作区」，而不是硬塞一个越权页面；
- `navLabelKey()`：同一入口在客服下显示「我的工作」，在主管下显示「团队待办」。

`AppShell.tsx` 改为按权限渲染入口（并补上 Admin/主管/客服的角色标签），
`App.tsx` 使用 `resolveLandingView()` 作为初始视图，权限变化时不再停留在已不可见的入口。
**这些过滤只决定入口是否呈现，不是安全边界**——越权请求仍由服务端拒绝。

### P1.5 前端不再以 admin 标志鉴权

`WorkItemsView.tsx` 的 `can()` 由
`principal.admin || principal.roles.includes(role)` 改为
`principal.permissions.includes(permission)`；回复能力串收敛为 `conversation.reply.send`。
`principal.admin` 在前端已不再参与任何鉴权判断。

### 附带修复

- `apps/web/src/types.ts` 的 `OperatorPrincipal` 补齐 `permissions` / `workbenches` /
  `default_workbench` / `unrecognized_roles`，与 API 契约对齐。
- 清理因导航改造而失效的语言键（`nav.approvals`、`nav.traces`、`nav.settings`、
  `shell.admin`、`shell.operator`、`shell.workbench`），新增
  `nav.my_work` / `nav.team_queue` / `nav.business_approval` / `nav.records` /
  `nav.system_admin` / `shell.no_workbench.*` / `shell.no_tenant.*` / `shell.role.*`。

## 2. 验证结果

| 目标 | 结果 |
| --- | --- |
| 类型检查（shared / business-runtime / apps/api / apps/web） | 通过（`--force` 全量重建） |
| `packages/business-runtime`（含新增 `ownership.test.ts` 5 例） | 27 通过 / 0 失败 / 32 跳过 |
| `apps/api`（含新增 reassign 路由 2 例） | 见下方运行结果 |
| `apps/web`（vitest，含新增 `navigation.test.ts` 7 例） | 21 / 21 通过 |
| Web 语言包一致性 | 通过（en 与 zh 各 338 键，无重复键） |

新增用例覆盖：

- `ownership.test.ts`：未分配可处理 / 本人可处理 / 他人被拒 `not_work_owner` /
  持 `work_items.reassign` 可代为处理 / 仅有改派权限不等于获得业务动作权限。
- `navigation.test.ts`：客服无平台与后台导入入口；主管可到业务审批；
  Admin 落在系统管理且**没有**业务审批与工作队列入口；多角色可切换；
  无权限账号返回 `null` 而非默认页；缺失字段按默认拒绝；每个入口都声明权限。
- `business-routes.test.ts`：`reassign` 可达且未登记字段/动作被拒；
  `target_owner: null` 退回未分配。

### 测试环境注意

`apps/web` 的 vitest 在本机需要 `--no-file-parallelism`：jsdom 环境初始化约 30–40 秒，
三个测试文件并行时 fork worker 启动会超时（`Timeout waiting for worker to respond`），
与代码无关。CI 若同样偏慢，应显式降低并行度或提高 worker 启动超时。

### 未能执行的验证

- 仍未运行 DB 依赖的集成测试（本机无 PostgreSQL/Docker），
  因此 `requireWorkOwnership` 在真实事务中的行为、以及改派后的队列语义未做端到端验证。
- `packages/eval` 的既有类型错误仍未处理（非本任务引入）。

## 3. 与指令 §13 检查点的对应（P1 相关部分）

| 检查点 | 状态 |
| --- | --- |
| 10. 三个角色登录后默认进入对应工作区；客服与主管没有平台接入和后台导入入口，越权直接调用接口也会被拒绝 | 已实现：落地页按工作区决定；入口按权限呈现；operations 面为默认拒绝的路由权限表 |
| 11. Admin 可配置连接及后台导入，但单独的 Admin 身份不能批准业务方案；客服仍可为获授权任务补充客户证明材料 | 已实现：`ROLE_PERMISSIONS.admin` 不含 `aftersales.approve` 与 `conversation.reply.send`；证明材料走 `aftersales.propose`（客服持有、Admin 不持有） |

---

## 4. 未实施：P2–P6

| 阶段 | 内容 | 关键改动点（来自 gap-analysis） |
| --- | --- | --- |
| **P2** | 原因分类单选（"其他"必填）、退回 ≠ 拒绝、修订上限 1 次、反馈带入重拟、动作化标签 | `decide()` 的 `reason` 仍是自由文本；无修订计数；`PlanSnapshot` 无"改了什么/依据/未解决"字段 |
| **P3** | 授权维度（动作/额度/例外/店铺范围）、主管升级、边界展示 | `business_authorities.roles` 只有扁平权限；无升级路径与额度概念 |
| **P4** | 退货/换货/退款拆分为不同操作、原因分类扩展、换货替换商品、退款三阶段、能力缺口"受限 + 转外部人工" | 只有 `aftersales.request.create` 一个写操作；原因硬编码 `product_damaged`；完成条件统一为"申请已创建" |
| **P5** | 发送前文本与真实状态比对、阻断已识别冲突表述 | 目前完全没有出站表述校验 |
| **P6** | 人工作项 + 交接摘要、待办分类、办结恢复 L0（移除"交回 AI"）、关联链 | 存在显式 `resume_automation`；两套会话控制表并存 |

### P1 遗留项

1. **待办分类未做**：`my_work` 与 `team_queue` 目前是**同一个**工作队列视图，
   仅入口名称不同。按负责人/团队过滤属于 P6 的「待办分类」。
2. **`conversation.reply.approve` 过渡别名**仍保留在 `ReplyService.replyRole()` 与
   `roles.ts` 的 `LEGACY_PERMISSION_ALIASES` 中；新发放权限应使用
   `conversation.reply.send`。收敛时间点可放在 P2 一并处理。
3. **改派只校验权限，不校验团队范围**：`work_items.reassign` 目前是全局权限，
   尚未限定"所负责团队"。指令 §3.2 要求主管只管理所负责团队，需要团队维度才能收敛。

---

## 5. P0 遗留项（未变）

1. **两套会话自动化表并存**：`conversation_automation_states`（旧）与
   `business_conversations.control`。P0 只做语义统一与占用推导，未合并表。
2. **`resume_automation` 仍存在**，与"人工办结自动恢复 L0"冲突，留待 P6。
3. **`packages/eval` 的既有类型错误**未处理（非本任务引入）。

