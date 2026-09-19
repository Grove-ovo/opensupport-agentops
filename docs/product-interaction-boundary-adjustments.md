# Product Interaction & Boundary — Moved

本文件已于 2026-09-17 合并至 [OpenSupport 总 PRD 2.4](../OpenSupport_AgentOps_Total_PRD.md)，**不再单独维护需求**。后续调整直接修改总 PRD；此路径仅保留兼容入口。

- [角色与交互](../OpenSupport_AgentOps_Total_PRD.md#sec-3)
- [逐模块业务图](../OpenSupport_AgentOps_Total_PRD.md#sec-15)
- [客户记忆](../OpenSupport_AgentOps_Total_PRD.md#sec-17)
- [交付矩阵与运行规则](../OpenSupport_AgentOps_Total_PRD.md#sec-18)

[查看合并前历史快照](archive/prd/2026-09-17/product-interaction-boundary-adjustments.md)。历史内容仅供追溯，不代表现版本需求或验收结果。

## 旧章节跳转

保留旧链接锚点，仅用于跳转；本页不保存独立需求正文。

| 原章节 | 当前入口 |
| --- | --- |
| <a id="1-本次调整的目标与范围"></a>1. 本次调整的目标与范围 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-1) |
| <a id="2-核心对象与系统职责"></a>2. 核心对象与系统职责 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-2) |
| <a id="3-角色与界面"></a>3. 角色与界面 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-3) |
| <a id="31-客服operator"></a>3.1 客服／Operator | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-3-1) |
| <a id="32-主管supervisor"></a>3.2 主管／Supervisor | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-3-2) |
| <a id="33-管理员admin"></a>3.3 管理员／Admin | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-3-3) |
| <a id="34-页面与权限边界"></a>3.4 页面与权限边界 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-3-4) |
| <a id="35-人工工作台"></a>3.5 人工工作台 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-3-5) |
| <a id="4-沟通权限l0l1l2-三层处理"></a>4. 沟通权限：L0／L1／L2 三层处理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-4) |
| <a id="41-l1-的本次交互收敛"></a>4.1 L1 的本次交互收敛 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-4-1) |
| <a id="42-辅助资料有误时的处理"></a>4.2 辅助资料有误时的处理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-4-2) |
| <a id="43-同一任务内组织两类卡片"></a>4.3 同一任务内组织两类卡片 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-4-3) |
| <a id="5-业务动作授权独立于沟通层级"></a>5. 业务动作授权独立于沟通层级 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-5) |
| <a id="51-超权限方案的定义"></a>5.1 超权限方案的定义 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-5-1) |
| <a id="52-超权限信息不足与能力缺失分别处理"></a>5.2 超权限、信息不足与能力缺失分别处理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-5-2) |
| <a id="53-本期审批路径与授权范围"></a>5.3 本期审批路径与授权范围 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-5-3) |
| <a id="6-业务审核卡片"></a>6. 业务审核卡片 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-6) |
| <a id="61-卡片要回答的问题"></a>6.1 卡片要回答的问题 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-6-1) |
| <a id="62-退回原因"></a>6.2 退回原因 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-6-2) |
| <a id="7-业务方案反馈重新拟案与修订上限"></a>7. 业务方案反馈、重新拟案与修订上限 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-7) |
| <a id="71-重新拟案"></a>7.1 重新拟案 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-7-1) |
| <a id="72-有限修订"></a>7.2 有限修订 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-7-2) |
| <a id="8-人工提醒接手与状态标记"></a>8. 人工提醒、接手与状态标记 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-8) |
| <a id="81-先在本系统提醒再进入原会话"></a>8.1 先在本系统提醒，再进入原会话 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-8-1) |
| <a id="82-状态与关系"></a>8.2 状态与关系 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-8-2) |
| <a id="83-接手范围"></a>8.3 接手范围 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-8-3) |
| <a id="9-执行核验与消息反馈"></a>9. 执行、核验与消息反馈 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-9) |
| <a id="91-对客表述必须对应真实进度"></a>9.1 对客表述必须对应真实进度 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-9-1) |
| <a id="92-外部信号与成功确认"></a>9.2 外部信号与成功确认 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-9-2) |
| <a id="10-外部连接与交付边界"></a>10. 外部连接与交付边界 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-10) |
| <a id="101-统一接入关系"></a>10.1 统一接入关系 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-10-1) |
| <a id="102-内部操作与-adapter-的职责"></a>10.2 内部操作与 Adapter 的职责 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-10-2) |
| <a id="103-admin-的预置连接接入流程"></a>10.3 Admin 的预置连接接入流程 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-10-3) |
| <a id="104-交付范围"></a>10.4 交付范围 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-10-4) |
| <a id="11-case-生命周期与协同规则"></a>11. Case 生命周期与协同规则 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-11) |
| <a id="111-case-建立更新与关联"></a>11.1 Case 建立、更新与关联 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-11-1) |
| <a id="112-状态按职责分别保存"></a>11.2 状态按职责分别保存 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-11-2) |
| <a id="113-会话回复权与档次变化"></a>11.3 会话回复权与档次变化 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-11-3) |
| <a id="114-多人操作与待核对问题"></a>11.4 多人操作与待核对问题 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-11-4) |
| <a id="12-三个角色的端到端流程"></a>12. 三个角色的端到端流程 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-12) |
| <a id="121-客服处理需要人的回复与业务待办"></a>12.1 客服：处理需要人的回复与业务待办 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-12-1) |
| <a id="122-主管处理超权限方案及团队例外"></a>12.2 主管：处理超权限方案及团队例外 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-12-2) |
| <a id="123-admin完成接入准备数据并维护运行"></a>12.3 Admin：完成接入、准备数据并维护运行 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-12-3) |
| <a id="13-后续实现对齐的检查点"></a>13. 后续实现对齐的检查点 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-13) |
| <a id="14-历史-prd-合并与规则优先级"></a>14. 历史 PRD 合并与规则优先级 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-14) |
| <a id="141-来源与覆盖"></a>14.1 来源与覆盖 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-14-1) |
| <a id="142-已被本次决定替代的内容"></a>14.2 已被本次决定替代的内容 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-14-2) |
| <a id="15-分层分模块业务图"></a>15. 分层、分模块业务图 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15) |
| <a id="151-角色入口与各自工作流程"></a>15.1 角色入口与各自工作流程 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-1) |
| <a id="152-事件接入与防重复处理"></a>15.2 事件接入与防重复处理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-2) |
| <a id="153-上下文组装与业务分流"></a>15.3 上下文组装与业务分流 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-3) |
| <a id="154-case-创建变更与结束"></a>15.4 Case 创建、变更与结束 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-4) |
| <a id="155-身份核验与真实资料查询"></a>15.5 身份核验与真实资料查询 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-5) |
| <a id="156-资料上传政策知识与客户证据分别处理"></a>15.6 资料上传：政策知识与客户证据分别处理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-6) |
| <a id="157-rag-检索与证据门控"></a>15.7 RAG 检索与证据门控 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-7) |
| <a id="158-模型调用配置成本控制与-api-provider-层"></a>15.8 模型调用、配置、成本控制与 API Provider 层 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-8) |
| <a id="1581-api-provider-层已有实现的明确归属"></a>15.8.1 API Provider 层：已有实现的明确归属 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-8-1) |
| <a id="159-沟通分档与-l1-两区交互"></a>15.9 沟通分档与 L1 两区交互 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-9) |
| <a id="1510-业务方案客服审批与主管升级"></a>15.10 业务方案、客服审批与主管升级 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-10) |
| <a id="1511-退货业务原因不等于处理动作"></a>15.11 退货业务：原因不等于处理动作 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-11) |
| <a id="1512-换货业务原商品替换商品与差价"></a>15.12 换货业务：原商品、替换商品与差价 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-12) |
| <a id="1513-退款业务金额核验与资金结果"></a>15.13 退款业务：金额核验与资金结果 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-13) |
| <a id="1514-持久化执行回执核验与故障恢复"></a>15.14 持久化执行、回执核验与故障恢复 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-14) |
| <a id="1515-对客回复内部备注与会话状态回写"></a>15.15 对客回复、内部备注与会话状态回写 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-15) |
| <a id="1516-l2-提醒人工接手与完成恢复"></a>15.16 L2 提醒、人工接手与完成恢复 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-16) |
| <a id="1517-等待客户按渠道策略提醒与关闭"></a>15.17 等待客户：按渠道策略提醒与关闭 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-17) |
| <a id="1518-integrations平台适配与连接管理"></a>15.18 Integrations：平台适配与连接管理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-18) |
| <a id="1519-安全门控发布前运行中执行前分别检查"></a>15.19 安全门控：发布前、运行中、执行前分别检查 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-19) |
| <a id="1520-处理记录监控与异常责任"></a>15.20 处理记录、监控与异常责任 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-20) |
| <a id="1521-版本评测发布与回滚"></a>15.21 版本评测、发布与回滚 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-15-21) |
| <a id="16-本轮合并后的验收与剩余决策"></a>16. 本轮合并后的验收与剩余决策 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-16) |
| <a id="161-有边界的交付检查"></a>16.1 有边界的交付检查 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-16-1) |
| <a id="162-规则归属沿用成熟电商流程ai-效果待用例验证"></a>16.2 规则归属：沿用成熟电商流程，AI 效果待用例验证 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-16-2) |
| <a id="163-后续里程碑"></a>16.3 后续里程碑 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-16-3) |
| <a id="17-轻量客户记忆模块更新清单2026-09-17"></a>17. 轻量客户记忆模块更新清单（2026-09-17） | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17) |
| <a id="171-定位实现路线与范围"></a>17.1 定位、实现路线与范围 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-1) |
| <a id="172-信息类型与事实边界"></a>17.2 信息类型与事实边界 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-2) |
| <a id="173-身份映射与存储契约"></a>17.3 身份映射与存储契约 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-3) |
| <a id="174-读取与上下文组装"></a>17.4 读取与上下文组装 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-4) |
| <a id="175-写入更新与后台处理"></a>17.5 写入、更新与后台处理 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-5) |
| <a id="176-人工补充与角色交互"></a>17.6 人工补充与角色交互 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-6) |
| <a id="177-模块接入与实现边界"></a>17.7 模块接入与实现边界 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-7) |
| <a id="178-独立部署与团队共享"></a>17.8 独立部署与团队共享 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-8) |
| <a id="179-待实现与验收清单"></a>17.9 待实现与验收清单 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-17-9) |
| <a id="18-交付口径追溯与流程收敛2026-09-17"></a>18. 交付口径、追溯与流程收敛（2026-09-17） | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18) |
| <a id="181-唯一交付状态矩阵"></a>18.1 唯一交付状态矩阵 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-1) |
| <a id="182-追溯契约的提供方式"></a>18.2 追溯契约的提供方式 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-2) |
| <a id="183-业务终点与后续责任"></a>18.3 业务终点与后续责任 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-3) |
| <a id="184-渠道等待策略"></a>18.4 渠道等待策略 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-4) |
| <a id="185-双入口的唯一处理责任与迁移"></a>18.5 双入口的唯一处理责任与迁移 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-5) |
| <a id="186-本次修正的待验证项"></a>18.6 本次修正的待验证项 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-6) |
| <a id="187-记忆更正对正在处理任务的影响"></a>18.7 记忆更正对正在处理任务的影响 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-7) |
| <a id="188-无人领取与逾期人工待办"></a>18.8 无人领取与逾期人工待办 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-8) |
| <a id="189-身份绑定失效与错误关联"></a>18.9 身份绑定失效与错误关联 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-9) |
| <a id="1810-三项补充的验收与需求基线"></a>18.10 三项补充的验收与需求基线 | [总 PRD](../OpenSupport_AgentOps_Total_PRD.md#sec-18-10) |
