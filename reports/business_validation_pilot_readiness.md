# Business Validation Controlled Pilot Readiness

Generated: 2026-09-04T00:00:00.000Z
Status: **not_started**
Evidence status: **L2_controlled_pending**
Pilot ID: `business-validation-controlled-pilot-v1`
Plan SHA-256: `4a0557d034ab4bf6f4f2a621cc1efc2a8721a944655f35a276ece2dcc8ec7ec5`

## Ready Artifacts

- 60 facilitator cases with stable source hashes.
- 120 counterbalanced Baseline/Assist assignments.
- Two anonymous operator slots; no participant identity or result is committed.
- Separate facilitator scoring key, operator result template, result schema,
  protocol, validator, and report generator.

## Cohort

| Dimension | Counts |
| --- | --- |
| Case kind | multi_turn=10, security=10, single_turn=40 |
| Split | regression=30, test=30 |
| Condition assignments | assist=60, baseline=60 |
| Operator assignments | operator-a=60, operator-b=60 |

Every single-turn family contributes exactly two cases:

- `accessibility_language`: 2
- `account_payment_subscription`: 2
- `cancellation_price`: 2
- `commerce_dispute`: 2
- `complaint_handoff`: 2
- `context_identity`: 2
- `conversation_operations`: 2
- `cross_border_tax_duty`: 2
- `delivery_exception`: 2
- `gift_card_promotion`: 2
- `inventory_fulfillment_commitment`: 2
- `logistics_tracking`: 2
- `marketplace_warranty`: 2
- `order_status`: 2
- `payment_event_dispute`: 2
- `policy_invoice`: 2
- `refund_flow`: 2
- `return_exchange_quality`: 2
- `subscription_digital_access`: 2
- `tool_platform_failure`: 2

## Result Boundary

No participant result file has been supplied. Therefore this report contains
no suggestion acceptance, edit rate, response-time comparison, handle-time
comparison, safety rate, cost saving, CSAT, or business improvement claim.

The next valid state is `in_progress` when two consenting non-developers begin
the frozen assignments. It becomes `complete / L2_controlled` only after all
120 result rows pass validation.
