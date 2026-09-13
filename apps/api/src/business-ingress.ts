import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { verifyChatwootSignature } from "@opensupport/chatwoot";
import {
  BusinessError,
  object,
  type SupportEvent,
  type WorkflowExecutor,
  type WorkflowService,
} from "@opensupport/business-runtime";
import type { CanonicalMessage, ExternalRef } from "@opensupport/shared";

export interface BusinessIngressDependencies {
  flow: WorkflowService;
  executor: WorkflowExecutor;
  resolveSecret(ref: string, tenant: string): string | Promise<string>;
}
const uuid =
  "^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$";

/** Native account webhook / Agent Bot envelopes share one scoped durable inbox. */
export async function registerBusinessIngress(
  app: FastifyInstance,
  deps: BusinessIngressDependencies,
) {
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_r, body, done) => done(null, body),
  );
  app.setErrorHandler((error, _r, reply) => {
    const known = error instanceof BusinessError;
    const status = known
      ? error.statusCode
      : (error as { validation?: unknown }).validation
        ? 400
        : 503;
    void reply
      .status(status)
      .send({
        error: {
          code: known
            ? error.code
            : status === 400
              ? "invalid_schema"
              : "dependency_unavailable",
        },
      });
  });
  app.post<{
    Params: { tenantId: string; connectionId: string };
    Body: string;
  }>(
    "/api/v1/ingress/chatwoot/:tenantId/:connectionId",
    {
      bodyLimit: 1_000_000,
      schema: {
        params: {
          type: "object",
          required: ["tenantId", "connectionId"],
          additionalProperties: false,
          properties: {
            tenantId: { type: "string", pattern: uuid },
            connectionId: { type: "string", pattern: uuid },
          },
        },
        body: { type: "string", minLength: 2, maxLength: 1_000_000 },
      },
    },
    async (r, reply) => {
      const { tenantId: tenant, connectionId: connection } = r.params;
      const c = (
        await deps.flow.db.pool.query<IngressConnection>(
          "SELECT tenant_id,id,connector_key,status,external_account_id,webhook_secret_ref,config FROM integration_connections WHERE tenant_id=$1 AND id=$2",
          [tenant, connection],
        )
      ).rows[0];
      if (!c || c.connector_key !== "chatwoot")
        throw new BusinessError("connection_not_found", 404);
      if (!["active", "suspended"].includes(c.status))
        throw new BusinessError("connection_inactive", 403);
      const prefix = `env:AGENTOPS_CONNECTOR_${tenant.replaceAll("-", "").toUpperCase()}_`;
      if (!c.webhook_secret_ref?.startsWith(prefix))
        throw new BusinessError("webhook_signature_not_configured", 503);
      let secret: string;
      try {
        secret = await deps.resolveSecret(c.webhook_secret_ref, tenant);
      } catch {
        throw new BusinessError("webhook_secret_unavailable", 503);
      }
      const verified = verifyChatwootSignature({
        headers: r.headers,
        rawBody: r.body,
        secret,
      });
      if (!verified.verified) throw new BusinessError("invalid_signature", 401);
      const stamp = r.headers["x-chatwoot-timestamp"];
      if (
        typeof stamp !== "string" ||
        !/^[0-9]{10}$/u.test(stamp) ||
        Math.abs(Date.now() - Number(stamp) * 1000) > 300_000
      )
        throw new BusinessError("expired_signature", 401);
      const overlap = (
        await deps.flow.db.pool.query(
          `SELECT 1 FROM chatwoot_connections old
        JOIN integration_connections current ON current.tenant_id=old.tenant_id
          AND current.external_account_id=old.account_id::text
          AND regexp_replace(current.base_url,'/+$','')=regexp_replace(old.base_url,'/+$','')
        WHERE current.tenant_id=$1 AND current.id=$2 AND old.is_active
          AND NOT EXISTS (SELECT 1 FROM legacy_connection_bindings b WHERE b.tenant_id=old.tenant_id
            AND b.legacy_connection_id=old.id AND b.connection_id=current.id AND b.handler='business') LIMIT 1`,
          [tenant, connection],
        )
      ).rows[0];
      if (overlap) throw new BusinessError("legacy_switch_required", 409);
      let payload: unknown;
      try {
        payload = JSON.parse(r.body);
      } catch {
        throw new BusinessError("invalid_payload", 400);
      }
      const event = await normalizeSupportEvent(payload, c, async (message) => {
        return deps.executor.ownsMessage(
          {
            tenant_id: tenant,
            connection_id: connection,
            config_version: "ingress",
            store_scope_id: "",
            work_item_id: "ingress",
            trace_id: "ingress",
            request_id: r.id,
            deadline_at: new Date(Date.now() + 5000).toISOString(),
            auth_context_ref: "signed:webhook",
          },
          message,
        );
      });
      if (!event) return reply.status(202).send({ decision: "ignored_event" });
      const delivery = r.headers["x-chatwoot-delivery"];
      event.delivery_ref =
        typeof delivery === "string" && delivery.length <= 256
          ? delivery
          : createHash("sha256").update(r.body).digest("hex");
      const result = await deps.flow.ingest(event);
      return reply.status(202).send(result);
    },
  );
}

export interface IngressConnection {
  tenant_id: string;
  id: string;
  connector_key: string;
  status: string;
  external_account_id: string;
  webhook_secret_ref: string | null;
  config: { inbox_ids: string[]; bot_actor_ids: string[] };
}
export async function normalizeSupportEvent(
  value: unknown,
  c: IngressConnection,
  owns: (message: CanonicalMessage) => Promise<boolean>,
): Promise<SupportEvent | null> {
  const p = object(value),
    name = p.event ?? "message_created";
  if (
    ![
      "message_created",
      "message_updated",
      "conversation_status_changed",
      "conversation_updated",
    ].includes(String(name))
  )
    return null;
  const messageEvent = name === "message_created" || name === "message_updated";
  const m = p.message === undefined ? p : object(p.message);
  const conv = messageEvent ? object(p.conversation ?? m.conversation) : p;
  const account = object(p.account);
  if (id(account.id) !== c.external_account_id)
    throw new BusinessError("scope_mismatch", 403);
  const conversation = id(conv.id),
    inbox = id(conv.inbox_id ?? object(p.inbox ?? {}).id);
  if (!c.config.inbox_ids.includes(inbox))
    throw new BusinessError("scope_mismatch", 403);
  if (m.conversation_id !== undefined && id(m.conversation_id) !== conversation)
    throw new BusinessError("scope_mismatch", 403);
  const sender = object(m.sender ?? {}),
    meta = object(conv.meta ?? {}),
    contact = object(p.contact ?? meta.sender ?? {});
  const incoming = m.message_type === 0 || m.message_type === "incoming";
  const outgoing = m.message_type === 1 || m.message_type === "outgoing";
  // Account webhooks serialize the contact without a type discriminator; the
  // conversation meta sender keeps it, so both locations must be consulted.
  const senderType = String(
    sender.type ?? sender.sender_type ?? contact.type ?? contact.sender_type ?? "",
  ).toLowerCase();
  let actor: SupportEvent["actor"] = !messageEvent
    ? "system"
    : incoming && senderType === "contact"
      ? "customer"
      : outgoing && senderType === "user"
        ? "operator"
        : outgoing && senderType === "agentbot"
          ? "external_bot"
          : "unknown";
  if (messageEvent && typeof m.private !== "boolean")
    throw new BusinessError("visibility_unknown", 400);
  const visibility = m.private === true ? "internal" : "public";
  const ref = (
    kind: ExternalRef["resource_type"],
    external: string,
  ): ExternalRef => ({
    tenant_id: c.tenant_id,
    connection_id: c.id,
    resource_type: kind,
    external_id: external,
  });
  const content =
    m.content === null || m.content === undefined ? "" : m.content;
  if (typeof content !== "string" || content.length > 20000)
    throw new BusinessError("invalid_payload", 400);
  const timestamp = sourceTime(m.updated_at ?? m.created_at ?? conv.updated_at);
  const attrs = object(m.content_attributes ?? {});
  const origin =
    typeof attrs.agentops_origin_ref === "string"
      ? attrs.agentops_origin_ref
      : null;
  const attachments = m.attachments ?? [];
  if (!Array.isArray(attachments) || attachments.length > 10)
    throw new BusinessError("invalid_payload", 400);
  const attachmentRefs = attachments.map((a: unknown) =>
    ref("attachment", id(object(a).id)),
  );
  // Changed-attributes participate in status revision; never use delivery time.
  const revision = createHash("sha256")
    .update(
      JSON.stringify([
        timestamp,
        content,
        m.private,
        m.message_type,
        sender.id,
        senderType,
        attachmentRefs,
        conv.status,
        p.changed_attributes,
      ]),
    )
    .digest("hex");
  const message = ref(
    "message",
    messageEvent
      ? id(m.id)
      : `conversation:${conversation}:${name}:${revision}`,
  );
  if (outgoing && messageEvent) {
    const trustedBot =
      senderType === "agentbot" &&
      c.config.bot_actor_ids.includes(id(sender.id));
    const candidate: CanonicalMessage = {
      message_ref: message,
      conversation_ref: ref("conversation", conversation),
      actor: {
        kind: trustedBot ? "self_agent" : actor,
        ref: sender.id === undefined ? null : ref("agent", id(sender.id)),
      },
      visibility,
      content: { kind: "text", text: content },
      attachment_refs: attachmentRefs,
      created_at: timestamp ?? "1970-01-01T00:00:00.000Z",
      updated_at: timestamp,
      source_revision: revision,
      origin_ref: origin,
      transport_status: "unknown",
    };
    if (await owns(candidate)) actor = "self_agent";
  }
  const contactId =
    actor === "customer"
      ? id(sender.id)
      : contact.id === undefined
        ? null
        : id(contact.id);
  return {
    conversation_ref: ref("conversation", conversation),
    message_ref: message,
    inbox_ref: ref("inbox", inbox),
    contact_ref: contactId ? ref("contact", contactId) : null,
    kind:
      name === "message_created"
        ? "message.created"
        : name === "message_updated"
          ? "message.updated"
          : name === "conversation_status_changed"
            ? "conversation.status_changed"
            : "conversation.assignment_changed",
    actor,
    visibility,
    text: messageEvent ? content : "",
    attachments: attachmentRefs,
    source_revision: revision,
    source_timestamp: timestamp,
    source_status: typeof conv.status === "string" ? conv.status : null,
    delivery_ref: "",
    origin_ref: origin,
    question_ref: null,
  };
}
function id(value: unknown): string {
  if (typeof value === "string" && /^[1-9][0-9]*$/u.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
    return String(value);
  throw new BusinessError("invalid_external_id", 400);
}
function sourceTime(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const n =
    typeof value === "number"
      ? value * 1000
      : typeof value === "string"
        ? Date.parse(value)
        : NaN;
  if (!Number.isFinite(n) || !Number.isFinite(new Date(n).getTime()))
    throw new BusinessError("invalid_timestamp", 400);
  return new Date(n).toISOString();
}
