> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Chatwoot Delivery Idempotency Research

## Question

Can the current Chatwoot application message API safely de-duplicate approval
retries using the AgentOps `idempotency_key`?

## Primary Sources

* Chatwoot application API, Create New Message:
  https://developers.chatwoot.com/api-reference/messages/create-new-message
* Chatwoot application API, Get Messages:
  https://developers.chatwoot.com/api-reference/messages/get-messages
* Chatwoot upstream message controller:
  https://github.com/chatwoot/chatwoot/blob/develop/app/controllers/api/v1/accounts/conversations/messages_controller.rb

## Findings

* The documented create-message request accepts content, message type,
  privacy, content type, content attributes, and campaign ID. It does not
  define an idempotency header or request field.
* AgentOps currently keeps its idempotency key only in PostgreSQL/audit data;
  the Chatwoot request body contains `agentops_delivery_id` but not the
  application idempotency key.
* In the approval path, the delivery-attempt row and terminal approval action
  share one PostgreSQL transaction. If Chatwoot succeeds and the following
  COMMIT fails, both local records roll back, so a same-key retry is not
  de-duplicated locally.
* Chatwoot's get-messages API exposes `content_attributes`, which could support
  a future reconciliation protocol, but that would require stable markers,
  pagination, ambiguity handling, and tests; it is not an existing guarantee.

## Feasible Approaches

### A. Accurate residual-risk contract (selected for this task)

Keep the existing row lock, remove the false provider-side idempotency claim,
and require reconciliation before retry after an ambiguous commit failure.
This is the smallest safe correction and matches the existing approved spec.

### B. Synchronous read-before-retry reconciliation

Write a stable marker into `content_attributes`, query Chatwoot messages before
retry, and reuse the discovered provider message. This reduces duplicates but
needs pagination and explicit handling for stale/missing reads.

### C. Durable outbox plus reconciliation worker

Commit an approval delivery intent, deliver asynchronously, and reconcile a
stable marker after ambiguous responses. This is the strongest architecture
but requires a migration, worker flow, operational recovery, and UX changes.

## Repository Mapping

Approach A is appropriate for the current security/quality hardening merge.
Approach C should be a separate task if the product requires a stronger
delivery guarantee than the currently accepted synchronous residual.

