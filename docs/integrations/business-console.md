# Business task console

The **Business tasks / 业务任务** navigation opens the new business-workflow records. It is separate from legacy reply approvals, which still belong to the legacy ticket pipeline.

## Operator path

1. Select a tenant, filter task state and select one of the latest 100 tasks.
2. Review owner/queue, next action, reason, conversation ownership and mode.
3. Enter an action reason. Authorized operators can query fresh business facts, revise customer facts, take over or explicitly resume the conversation.
4. Prepare an aftersales plan or public reply draft. Preparation produces a review version; it is not itself a submission to the merchant system.
5. Load the immutable plan version and review customer, store, order item/quantity, requested resolution, evidence references and result-notification template. Approval requires confirmation and sends the displayed version/hash, never a newly fetched version the operator has not reviewed.
6. Refresh the task to observe command, notification, question and instruction states. Acceptance of an instruction is not displayed as completed ERP execution. Unknown commands expose reconciliation rather than resubmission.
7. Upload a PNG/JPEG evidence file with explicit confirmation. The task stores protected bytes and attaches its reference to current facts, invalidating prior approval. Authorized operators can inspect protected material links in facts and plans.
8. Review the prepared question and its explicit missing fields before sending. The waiting timer starts only after the conversation platform creates the question. Human-owned conversations support a separately approved single reply.
9. Review the original notification text before replacing an unsent failed/suppressed notification. This cannot create another aftersales request. Public and private notifications must both settle before normal submission-task closure.
10. Claim a task and record a handoff acknowledgement before manual handoff closure. External application tracking remains independent, including after task closure; at its seven-day deadline, explicitly continue another seven days or stop polling with a reason. Neither action cancels the merchant's application.

The API remains authoritative for authorization, current identity, scope, epochs and side effects. The browser never sends actor identities or approval flags. It sends session CSRF and a stable idempotency key for each confirmed action, including retries after an error. Stale detail data disables actions. Switching tenants remounts this view and clears the prior tenant's task selection and forms.

## Mode controls

Only configuration managers (`connections.manage`) or administrators can change mode. The mutation compares both task revision and conversation revision. Changes invalidate old plans and grants across the conversation while preserving human/paused control. Auto additionally requires an active runtime-mode configuration. Changing mode does not reopen closed Shadow observations and does not approve accumulated plans.

## Present limitations

This is a task review and bounded operator-control UI, not the complete PRD dashboard. Full connection/profile/route onboarding, general close/reopen/merge and external assignment/status handoff recovery still need finished UI flows. Files have size, MIME/magic and hash checks; full decoding and secure automatic ingestion of remote attachments remain pending. Classification now progresses into readonly queries and pending plans, but production policy retrieval and low-risk Auto delivery still need wiring. The native Shopify material policy requires an explicit merchant decision before enabling writes.

## Verification

- Component tests: exact version/hash confirmation, stable same-key retries, CSRF, role-based controls and stale-state blocking.
- PostgreSQL tests: configuration authority, revision conflict, invalidation of an already approved unsent command, idempotent mode changes and preserved human control.
- Playwright desktop/mobile: actual navigation and review-confirmation workflow, screenshots and viewport overflow checks.
- All displayed fixtures are local test data; none certify live Shopify effects.
