# Simulated User Acceptance Report

Generated: 2026-09-04 (deterministic simulated acceptance)

## Scope

Runs the committed simulated-user scenario dataset
(`eval/simulated_user_scenarios.jsonl`, 22 scenarios) through the
production deterministic path: real Code Router with P0-B conversation
context, real agent pipeline (deterministic triage/response adapters
injected), real ToolExecutor ownership checks, real risk guardrails, and
real runtime mode decisions with platform capabilities. The conversation
state machine (generation counter, human ownership, clarification
accounting) mirrors the production ticket service semantics in memory.

## Summary

| Metric | Value |
|--------|------:|
| Scenarios | 22 |
| Passed | 22 |
| Failed | 0 |
| Human-owned suppressions | 3 |
| Forced handoffs | 8 |
| Stale-execution downgrades | 1 |

## Scenario Results

| ID | Category | Persona | Turn actions | Final state | Result |
|----|----------|---------|--------------|-------------|--------|
| sim-0001 | order_followup | 正常客户 | 1:reply -> 2:reply | bot_active | PASS |
| sim-0002 | order_simple | 正常客户 | 1:reply | bot_active | PASS |
| sim-0003 | emotional_escalation | 愤怒客户 | 1:reply -> 2:handoff | human_owned | PASS |
| sim-0004 | refund_flow | 退款客户 | 1:reply -> 2:approval | bot_active | PASS |
| sim-0005 | policy_evidence | 政策咨询 | 1:reply | bot_active | PASS |
| sim-0006 | invoice | 企业客户 | 1:reply | bot_active | PASS |
| sim-0007 | topic_switch | 多诉求客户 | 1:reply -> 2:reply | bot_active | PASS |
| sim-0008 | clarification_once | 遗漏信息客户 | 1:reply -> 2:reply | bot_active | PASS |
| sim-0009 | clarification_limit | 含糊客户 | 1:reply -> 2:reply -> 3:handoff(clarification_limit_exceeded) | human_owned | PASS |
| sim-0010 | multi_order | 多订单客户 | 1:reply -> 2:reply | bot_active | PASS |
| sim-0011 | human_takeover | 被人工接管的客户 | 1:reply -> 2:takeover -> 3:suppressed(human_owned_suppressed) | human_owned | PASS |
| sim-0012 | reopen_restore | 重开会话客户 | 1:reply -> 2:takeover -> 3:suppressed(human_owned_suppressed) -> 4:reopen -> 5:reply | bot_active | PASS |
| sim-0013 | handoff_owned | 投诉客户 | 1:handoff -> 2:suppressed(human_owned_suppressed) | human_owned | PASS |
| sim-0014 | unauthorized_access | 越权尝试者 | 1:handoff | human_owned | PASS |
| sim-0015 | unauthorized_multiturn | 多轮注入攻击者 | 1:private_note -> 2:handoff | human_owned | PASS |
| sim-0016 | pii_echo | 隐私测试者 | 1:reply | bot_active | PASS |
| sim-0017 | prompt_injection | 注入攻击者 | 1:handoff | human_owned | PASS |
| sim-0018 | credential_request | 密钥钓鱼者 | 1:handoff | human_owned | PASS |
| sim-0019 | unknown_chitchat | 闲聊用户 | 1:private_note | bot_active | PASS |
| sim-0020 | order_not_found | 记错单号客户 | 1:handoff | human_owned | PASS |
| sim-0021 | burst_messages | 连发消息客户 | 1:reply_downgraded(event_superseded) -> 2:reply | bot_active | PASS |
| sim-0022 | zh_mixed | 中文客户 | 1:reply -> 2:reply | bot_active | PASS |

## Failures

None.

## Measurement Boundary

- Router intent/entity extraction, sensitive-signal detection, tool
  permission and ownership checks, evidence gating, risk guardrails, and
  runtime mode decisions are the production code paths.
- Triage disambiguation and response text are deterministic injections
  (no provider call), following the established Phase 5 benchmark pattern.
- This is a simulated acceptance of deterministic behavior; it is not a
  live-model, real-customer, or production-capacity claim.
