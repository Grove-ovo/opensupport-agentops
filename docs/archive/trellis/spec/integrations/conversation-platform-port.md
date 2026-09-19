> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Conversation platform port (M1-B adapter batch)

## Scope and production boundary

Shared `ConversationPlatformPort` now defines scoped capabilities, canonical
context/history, send, assignment, explicit status, handoff receipts and bounded
delivery observations. `ChatwootConversationAdapter` implements account API
mapping. Legacy `PlatformCapabilities` remains a compatibility surface and cannot
grant permissions on a new connection.

This library is not installed into the legacy production ticket service yet.
Production wiring requires M1-C's persisted, scoped conversation controls and
`ConversationExecutionCoordinator`. Do not substitute the test coordinator in
production. Without a coordinator the adapter rejects all writes. The registry's
Inbox probe does not certify the adapter's full conversation capabilities.

## Required core coordinator contract

- Durably claim the exact command and idempotency key before `attempt`.
- Check server authorization, mode, generation, ownership epoch and instruction.
- Return saved receipts on replay; do not rerun applied or unknown commands.
- Save the callback receipt before acknowledging; a coordinator failure after a
  possible effect returns `outcome_unknown` from the adapter.
- Prove own messages by saved scoped message ID or command-bound origin AND
  trusted outbound creator. A marker or text hash alone never proves ownership.
- Verify local persisted pause authorization before any handoff side effect.

## Provider mapping and constraints

Connection loader must return current tenant/connection/config-version/status,
allowed inboxes/assignment targets and measured operation profiles. Every call
checks these scopes; writes additionally require `write_enabled`, a write profile
and context-read capability. Re-read the conversation and compare the authorized
snapshot immediately before each write. Core control epochs remain separate from
this external snapshot; no atomic lock over remote human actions is claimed.

Chatwoot numeric IDs remain strings in paths. Reject unsafe numeric JSON IDs;
never round them. Assignment JSON requires safe numeric IDs or rejects the
operation. Canonical message refs include tenant, connection and resource kind.
Read response account/inbox/conversation scope is checked. Message roles include
customer, operator, self agent, other bot, system and unknown; unrecognized roles
are never guessed to be customers. Private visibility must be explicit. Internal
notes stay separate from public history. Attachments expose stable refs, never
signed download URLs.

History before/after cursors use message IDs. Deduplicate ID+revision, cap page
size/response bytes, mark nonempty pages bounded and conservatively expose a next
cursor. A zero-result requested page is complete; no full conversation archive
is claimed. Provider pagination boundaries are checked.

Messages preserve approved content/hash and private flag. A receipt confirms
matching creation only; sent/delivered/read remain separate observations. Public
sends require current `can_reply` and non-resolved status. Assign/status writes
read back confirmation. An unavailable confirmation after POST is unknown, not
safe-to-retry failure. Non-success responses with uncertain effect and timeouts
are unknown; no automatic network retry exists in the adapter.

Handoff is a paused, non-atomic sequence with separate commands and receipts.
Every step retains its authorized snapshot and key. If assignment/status changes
a later step's snapshot, that later step fails closed and handoff is partial.
Core must durably prepare/resume that step using fresh authorization; the adapter
does not silently rebase or retry it. A failed private note never becomes public.

## Test evidence and provider sources

`node --test packages/chatwoot/dist/conversation-adapter.test.js` covers 11 cases
using deterministic HTTP fixtures and a deliberately test-only coordinator.
This proves mapping/denial/error classification, not live deployment capability,
production persistence or support for a second helpdesk brand.

- https://developers.chatwoot.com/api-reference/conversations/conversation-details
- https://developers.chatwoot.com/api-reference/messages/get-messages
- https://developers.chatwoot.com/api-reference/messages/create-new-message
- https://developers.chatwoot.com/api-reference/conversation-assignments/assign-conversation
- https://developers.chatwoot.com/api-reference/conversations/toggle-status

Deployment-version sandbox validation is still required before enabling writes.
