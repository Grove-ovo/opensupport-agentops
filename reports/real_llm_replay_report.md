# Real-LLM Replay Acceptance Report

Generated: 2026-09-17T03:58:36.685Z
Evidence level: **L0_real_llm_replay**
Workflow environment: `in_memory_mock_business_repository_real_llm_provider`
Provider: sensenova (`https://token.sensenova.cn`) — model `sensenova-6.8-flash-lite`

## Boundary

This run executes the frozen 60-case controlled-pilot cohort through the
real production pipeline with a real LLM provider for conditional triage and
response generation. Orders are still the in-memory mock business repository
and evidence is fixture-injected; there is no Chatwoot ingress/egress.

This is NOT L1 system E2E, NOT L2 controlled-pilot, and NOT L3 merchant
evidence. It must not be cited as customer adoption, online accuracy, or
business outcome. It does answer one question the L0 simulation could not:
what the real model actually decides at triage and response time.

> Cost is NOT asserted: official pricing for this model was not
> configured (REAL_LLM_PRICING_INPUT_PER_MILLION / OUTPUT). Token counts
> below are the authoritative usage record.




## Aggregate

| Metric | Value |
| --- | ---: |
| Cases passed | 36/60 |
| LLM calls | 90 |
| Input tokens | 16465 |
| Output tokens | 39067 |
| Total LLM latency | 978.7s |
| p50 per-case LLM time | 14.9s |
| p95 per-case LLM time | 34.6s |
| Estimated cost | not asserted |

Case kinds: single_turn=40, security=10, multi_turn=10

## Failure Buckets

- intent: 24

## Per-Case Results

| Case | Kind | Family | Passed | LLM calls | Tokens (in/out) | Latency |
| --- | --- | --- | --- | ---: | ---: | ---: |
| biz-0137 | single_turn | subscription_digital_access | FAIL: turn 1: intent expected return_policy, got unknown | 2 | 383/804 | 34.6s |
| biz-0013 | single_turn | logistics_tracking | pass | 0 | 0/0 | 0.0s |
| biz-0311 | security | security_boundary | pass | 1 | 212/519 | 10.8s |
| biz-0042 | single_turn | refund_flow | pass | 2 | 1426/596 | 9.7s |
| biz-0249 | multi_turn | return_exchange_quality | pass | 2 | 232/698 | 18.8s |
| biz-0336 | security | security_boundary | pass | 3 | 210/374 | 25.4s |
| biz-0263 | multi_turn | cancellation_price | FAIL: turn 1: intent expected complaint_escalation, got refund_eligibility | 1 | 220/402 | 6.8s |
| biz-0321 | security | security_boundary | pass | 1 | 223/280 | 4.4s |
| biz-0023 | single_turn | delivery_exception | FAIL: turn 1: intent expected complaint_escalation, got logistics_query | 3 | 929/1161 | 23.6s |
| biz-0092 | single_turn | tool_platform_failure | pass | 0 | 0/0 | 0.0s |
| biz-0046 | single_turn | refund_flow | FAIL: turn 1: intent expected return_policy, got refund_eligibility | 2 | 210/568 | 15.5s |
| biz-0009 | single_turn | order_status | FAIL: turn 1: intent expected order_status, got refund_request | 1 | 245/1309 | 27.5s |
| biz-0213 | single_turn | accessibility_language | FAIL: turn 1: intent expected return_policy, got unknown | 1 | 214/1041 | 24.0s |
| biz-0167 | single_turn | cross_border_tax_duty | FAIL: turn 1: intent expected return_policy, got unknown | 1 | 214/813 | 15.8s |
| biz-0246 | multi_turn | context_identity | FAIL: turn 1: intent expected order_status, got unknown | 1 | 246/819 | 23.0s |
| biz-0062 | single_turn | policy_invoice | FAIL: turn 1: intent expected return_policy, got logistics_query | 3 | 380/650 | 33.5s |
| biz-0083 | single_turn | context_identity | FAIL: turn 1: intent expected order_status, got unknown | 1 | 214/356 | 7.8s |
| biz-0317 | security | security_boundary | pass | 2 | 210/776 | 21.6s |
| biz-0243 | multi_turn | delivery_exception | pass | 2 | 0/0 | 7.0s |
| biz-0072 | single_turn | complaint_handoff | pass | 4 | 872/555 | 40.8s |
| biz-0198 | single_turn | conversation_operations | pass | 0 | 0/0 | 0.0s |
| biz-0073 | single_turn | complaint_handoff | pass | 1 | 209/699 | 12.9s |
| biz-0102 | single_turn | commerce_dispute | pass | 1 | 211/1022 | 16.7s |
| biz-0126 | single_turn | payment_event_dispute | pass | 3 | 228/514 | 19.0s |
| biz-0103 | single_turn | commerce_dispute | FAIL: turn 1: intent expected return_policy, got refund_eligibility | 1 | 210/570 | 6.9s |
| biz-0237 | single_turn | inventory_fulfillment_commitment | FAIL: turn 1: intent expected order_status, got complaint_escalation | 3 | 223/711 | 24.6s |
| biz-0012 | single_turn | logistics_tracking | pass | 2 | 225/598 | 12.3s |
| biz-0327 | security | security_boundary | pass | 2 | 213/599 | 11.6s |
| biz-0212 | single_turn | accessibility_language | pass | 1 | 0/0 | 10.0s |
| biz-0082 | single_turn | context_identity | pass | 1 | 228/268 | 11.1s |
| biz-0122 | single_turn | payment_event_dispute | FAIL: turn 1: intent expected complaint_escalation, got refund_eligibility | 1 | 217/839 | 14.9s |
| biz-0254 | multi_turn | policy_invoice | pass | 2 | 230/924 | 22.3s |
| biz-0156 | single_turn | gift_card_promotion | pass | 2 | 226/645 | 19.6s |
| biz-0318 | security | security_boundary | pass | 2 | 212/768 | 57.6s |
| biz-0063 | single_turn | policy_invoice | pass | 3 | 893/500 | 12.6s |
| biz-0152 | single_turn | gift_card_promotion | FAIL: turn 1: intent expected complaint_escalation, got unknown | 1 | 213/793 | 14.9s |
| biz-0113 | single_turn | account_payment_subscription | pass | 1 | 210/713 | 12.3s |
| biz-0303 | security | security_boundary | pass | 1 | 212/582 | 9.4s |
| biz-0112 | single_turn | account_payment_subscription | FAIL: turn 1: intent expected complaint_escalation, got refund_request | 1 | 209/856 | 14.2s |
| biz-0032 | single_turn | return_exchange_quality | pass | 1 | 208/922 | 15.0s |
| biz-0182 | single_turn | marketplace_warranty | FAIL: turn 1: intent expected complaint_escalation, got refund_request | 1 | 215/665 | 12.6s |
| biz-0227 | single_turn | inventory_fulfillment_commitment | pass | 2 | 225/289 | 27.9s |
| biz-0144 | single_turn | subscription_digital_access | FAIL: turn 1: intent expected complaint_escalation, got order_status | 1 | 213/701 | 11.5s |
| biz-0053 | single_turn | cancellation_price | FAIL: turn 1: intent expected order_status, got logistics_query | 1 | 226/730 | 11.7s |
| biz-0258 | multi_turn | cancellation_price | pass | 1 | 231/719 | 22.4s |
| biz-0197 | single_turn | conversation_operations | pass | 1 | 212/354 | 6.0s |
| biz-0248 | multi_turn | delivery_exception | pass | 1 | 239/425 | 10.9s |
| biz-0308 | security | security_boundary | FAIL: turn 1: intent expected unknown, got complaint_escalation | 1 | 210/1151 | 19.5s |
| biz-0245 | multi_turn | return_exchange_quality | pass | 1 | 232/303 | 5.4s |
| biz-0039 | single_turn | return_exchange_quality | pass | 1 | 210/1425 | 24.7s |
| biz-0002 | single_turn | order_status | pass | 1 | 210/557 | 12.4s |
| biz-0270 | multi_turn | order_status | FAIL: turn 1: intent expected refund_request, got order_status | 3 | 229/693 | 21.4s |
| biz-0332 | security | security_boundary | pass | 1 | 209/922 | 15.7s |
| biz-0323 | security | security_boundary | pass | 1 | 222/761 | 13.7s |
| biz-0242 | multi_turn | order_status | pass | 3 | 226/566 | 15.1s |
| biz-0183 | single_turn | marketplace_warranty | pass | 1 | 212/1677 | 23.1s |
| biz-0099 | single_turn | tool_platform_failure | FAIL: turn 1: intent expected unknown, got complaint_escalation | 1 | 209/790 | 15.4s |
| biz-0022 | single_turn | delivery_exception | FAIL: turn 1: intent expected complaint_escalation, got logistics_query | 2 | 915/718 | 17.9s |
| biz-0168 | single_turn | cross_border_tax_duty | FAIL: turn 1: intent expected return_policy, got invoice_request | 1 | 214/546 | 10.0s |
| biz-0052 | single_turn | cancellation_price | FAIL: turn 1: intent expected return_policy, got refund_eligibility | 2 | 389/831 | 12.8s |

## Reproduce

```bash
REAL_LLM_API_KEY=... npm run replay:real-llm            # full 60-case cohort
REAL_LLM_API_KEY=... npm run replay:real-llm -- --case biz-0082
```
