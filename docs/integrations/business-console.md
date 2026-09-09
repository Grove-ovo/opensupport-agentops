# Business task console

The **Business tasks / 业务任务** navigation opens the new business-workflow records. It is separate from legacy reply approvals, which still belong to the legacy ticket pipeline.

## Operator path

1. Select a tenant, filter task state and select one of the latest 100 tasks.
2. Review owner/queue, next action, reason, conversation ownership and mode.
3. Enter an action reason. Authorized operators can query fresh business facts, revise customer facts, take over or explicitly resume the conversation.
4. Prepare an aftersales plan or public reply draft. Preparation produces a review version; it is not itself a submission to the merchant system.
5. Load the immutable plan version and review customer, store, order item/quantity, requested resolution, evidence references and result-notification template. Approval requires confirmation and sends the displayed version/hash, never a newly fetched version the operator has not reviewed.
6. Refresh the task to observe command, notification, question and instruction states. Acceptance of an instruction is not displayed as completed ERP execution. Unknown commands expose reconciliation rather than resubmission.

The API remains authoritative for authorization, current identity, scope, epochs and side effects. The browser never sends actor identities or approval flags. It sends session CSRF and a stable idempotency key for each confirmed action, including retries after an error. Stale detail data disables actions. Switching tenants remounts this view and clears the prior tenant's task selection and forms.

## Mode controls

Only configuration managers (`connections.manage`) or administrators can change mode. The mutation compares both task revision and conversation revision. Changes invalidate old plans and grants across the conversation while preserving human/paused control. Auto additionally requires an active runtime-mode configuration. Changing mode does not reopen closed Shadow observations and does not approve accumulated plans.

## Present limitations

This is a task review and bounded operator-control UI, not the complete PRD dashboard. Connection/profile/route onboarding, evidence upload and image inspection, customer-question composition, task close/reopen/merge, notification retry and handoff recovery still need finished UI flows. Evidence references can currently be reviewed/edited only after evidence has been stored through the existing API. Automatic plan generation and the full Auto policy flow remain backend work.

## Verification

- Component tests: exact version/hash confirmation, stable same-key retries, CSRF, role-based controls and stale-state blocking.
- PostgreSQL tests: configuration authority, revision conflict, invalidation of an already approved unsent command, idempotent mode changes and preserved human control.
- Playwright desktop/mobile: actual navigation and review-confirmation workflow, screenshots and viewport overflow checks.
- All displayed fixtures are local test data; none certify live Shopify effects.
