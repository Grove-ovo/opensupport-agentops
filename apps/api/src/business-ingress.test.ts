import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import Fastify from "fastify";
import { createBusinessWorkflow } from "@opensupport/business-runtime";
import { createTenantModelConfig } from "@opensupport/model-config";
import {
  normalizeSupportEvent,
  registerBusinessIngress,
  type IngressConnection,
} from "./business-ingress.js";
import {
  createBusinessClassifier,
  parseBusinessProposals,
} from "./business-classifier.js";
import { createPostgresPool } from "./database.js";
import { ProductionE2ERepository } from "./e2e-repository.js";

const c: IngressConnection = {
  tenant_id: randomUUID(),
  id: randomUUID(),
  connector_key: "chatwoot",
  status: "active",
  external_account_id: "1",
  webhook_secret_ref: null,
  config: { inbox_ids: ["2"], bot_actor_ids: ["99"] },
};
const payload = () => ({
  event: "message_created",
  id: "90071992547409931234",
  account: { id: 1 },
  conversation: {
    id: 3,
    inbox_id: 2,
    status: "open",
    meta: { sender: { id: 4 } },
  },
  sender: { id: 4, type: "contact" },
  content: "商品破损，请查询 #1001",
  private: false,
  message_type: "incoming",
  created_at: 1700000000,
  content_attributes: {},
  attachments: [],
});
test("native normalization retains opaque IDs, stable revisions and attachment refs without URLs", async () => {
  const p = {
    ...payload(),
    attachments: [
      { id: "5", data_url: "https://private.example/image?token=secret" },
    ],
  };
  const first = await normalizeSupportEvent(p, c, async () => false);
  assert.equal(first?.message_ref.external_id, p.id);
  assert.equal(first?.actor, "customer");
  assert.equal(first?.attachments[0]?.external_id, "5");
  assert.ok(!JSON.stringify(first).includes("secret"));
  assert.deepEqual(
    first,
    await normalizeSupportEvent(
      { ...p, delivery_id: "different" },
      c,
      async () => false,
    ),
  );
  await assert.rejects(
    normalizeSupportEvent(
      { ...p, id: Number.MAX_SAFE_INTEGER + 1 },
      c,
      async () => false,
    ),
  );
  await assert.rejects(
    normalizeSupportEvent({ ...p, account: { id: 2 } }, c, async () => false),
  );
  await assert.rejects(
    normalizeSupportEvent({ ...p, private: undefined }, c, async () => false),
  );
});
test("account webhook contacts without sender.type fall back to conversation meta sender", async () => {
  // Real account webhooks serialize the contact sender without a type
  // discriminator; conversation.meta.sender keeps it.
  const p = {
    ...payload(),
    sender: { id: 4, email: "customer@example.test" },
    conversation: {
      ...payload().conversation,
      meta: { sender: { id: 4, type: "contact" } },
    },
  };
  const event = await normalizeSupportEvent(p, c, async () => false);
  assert.equal(event?.actor, "customer");
  // An untyped sender plus an untyped meta sender still never becomes customer.
  const untyped = {
    ...p,
    conversation: { ...p.conversation, meta: { sender: { id: 4 } } },
  };
  assert.equal(
    (await normalizeSupportEvent(untyped, c, async () => false))?.actor,
    "unknown",
  );
});
test("self markers and configured bot IDs require persisted command proof; unknown actors never become customers", async () => {
  const p = {
    ...payload(),
    message_type: "outgoing",
    sender: { id: 99, type: "agentbot" },
    content_attributes: {
      agentops_generated: true,
      agentops_origin_ref: "forged",
    },
  };
  assert.equal(
    (await normalizeSupportEvent(p, c, async () => false))?.actor,
    "external_bot",
  );
  assert.equal(
    (await normalizeSupportEvent(p, c, async () => true))?.actor,
    "self_agent",
  );
  assert.equal(
    (
      await normalizeSupportEvent(
        { ...payload(), sender: { id: 4, type: "unknown" } },
        c,
        async () => true,
      )
    )?.actor,
    "unknown",
  );
  assert.equal(
    (
      await normalizeSupportEvent(
        { ...payload(), sender: { id: 4, type: "user" } },
        c,
        async () => true,
      )
    )?.actor,
    "unknown",
  );
});
test("classifier rejects foreign task links and model-supplied authority or business identifiers", () => {
  const proposal = {
    kind: "damage_request",
    intent: "new",
    issue_key: "damage",
    facts: { description: "broken" },
  };
  assert.equal(
    parseBusinessProposals(JSON.stringify({ proposals: [proposal] }), [])[0]
      ?.kind,
    "damage_request",
  );
  for (const input of [
    { ...proposal, facts: { order_id: "forged" } },
    { ...proposal, facts: { evidence_ids: ["forged"] } },
    { ...proposal, approved: true },
    { ...proposal, intent: "withdraw" },
    { ...proposal, work_item_id: randomUUID() },
  ])
    assert.throws(() => parseBusinessProposals({ proposals: [input] }, []));
});

const integration =
  process.env.AGENTOPS_RUN_INTEGRATION === "1" ? test : test.skip;
integration(
  "legacy lookup freezes a unique account and never follows a newly added or replacement account",
  async (t) => {
    const pool = createPostgresPool(process.env.DATABASE_URL!);
    t.after(() => pool.end());
    const tenant = randomUUID(),
      ambiguous = randomUUID();
    for (const id of [tenant, ambiguous])
      await pool.query(
        "INSERT INTO tenants(id,slug,display_name) VALUES($1::uuid,$1::text,$2)",
        [id, "Legacy binding fixture"],
      );
    const add = async (id: string, account: number) =>
      (
        await pool.query(
          "INSERT INTO chatwoot_connections(tenant_id,base_url,account_id) VALUES($1,'https://chat.example.test',$2) RETURNING id",
          [id, account],
        )
      ).rows[0].id;
    const first = await add(tenant, 1),
      repo = new ProductionE2ERepository(pool);
    assert.equal((await repo.getChatwootConnection(tenant))?.id, first);
    await add(tenant, 2);
    assert.equal((await repo.getChatwootConnection(tenant))?.id, first);
    await pool.query(
      "UPDATE chatwoot_connections SET is_active=false WHERE id=$1",
      [first],
    );
    assert.equal(await repo.getChatwootConnection(tenant), null);
    await add(ambiguous, 1);
    await add(ambiguous, 2);
    assert.equal(await repo.getChatwootConnection(ambiguous), null);
  },
);
integration(
  "signed native ingress, durable dedupe, tenant BYOK masking/logs and persisted human takeover",
  async (t) => {
    const pool = createPostgresPool(process.env.DATABASE_URL!);
    t.after(() => pool.end());
    const tenant = randomUUID(),
      connection = randomUUID(),
      key = Buffer.alloc(32, 7),
      secret = "fixture-signing-key";
    await pool.query(
      "INSERT INTO tenants(id,slug,display_name) VALUES($1::uuid,$1::text,$2)",
      [tenant, "Native ingress fixture"],
    );
    const ref = `env:AGENTOPS_CONNECTOR_${tenant.replaceAll("-", "").toUpperCase()}_HOOK`;
    await pool.query(
      `INSERT INTO integration_connections(id,tenant_id,connector_key,environment,external_instance_id,external_account_id,scope_namespace,display_name,base_url,credential_ref,webhook_secret_ref,config,status,owner_queue)
    VALUES($1,$2,'chatwoot','sandbox','fixture','1','account','Fixture','https://chat.example.test',$3,$3,$4,'active','support')`,
      [connection, tenant, ref, JSON.stringify(c.config)],
    );
    const model = createTenantModelConfig(
      {
        tenantId: tenant,
        version: 1,
        provider: "openai",
        fastModel: "fixture",
        strongModel: "fixture",
        embeddingModel: "fixture",
        fallbackModel: "fixture",
        timeoutMs: 5000,
        maxCostPerTicket: 1,
        dailyBudget: 10,
        budgetCurrency: "USD",
        apiKey: "fixture-provider-key",
      },
      { masterKey: key, keyId: "test" },
    );
    await pool.query(
      `INSERT INTO tenant_model_configs(id,tenant_id,version,provider,fast_model,strong_model,embedding_model,fallback_model,timeout_ms,max_cost_per_ticket,daily_budget,budget_currency,encrypted_api_key_ref,is_active,config_fingerprint)
    VALUES($1,$2,1,'openai','fixture','fixture','fixture','fixture',5000,1,10,'USD',$3,true,$4)`,
      [model.id, tenant, model.encrypted_api_key_ref, model.config_fingerprint],
    );
    let calls = 0;
    const prompts: string[] = [];
    const classifier = createBusinessClassifier({
      pool,
      masterKey: `base64url:${key.toString("base64url")}`,
      deadlineMs: 5000,
      pricing: { fixture: { inputCostPerMillion: 1, outputCostPerMillion: 1 } },
      provider: {
        async invoke(request) {
          calls++;
          prompts.push(request.prompt);
          assert.equal(request.apiKey, "fixture-provider-key");
          return {
            output: {
              proposals: [
                {
                  kind: "damage_request",
                  intent: "new",
                  issue_key: "damage",
                  facts: { description: "破损" },
                },
              ],
            },
            inputTokens: 100,
            outputTokens: 30,
          };
        },
      },
    });
    const runtime = createBusinessWorkflow({
      pool,
      masterKey: key,
      keyId: "test",
      urlPolicy: { allowlist: ["chat.example.test"], requireHttps: true },
      resolveSecret: () => secret,
      classify: classifier,
    });
    const app = Fastify();
    t.after(() => app.close());
    await app.register(async (scope) =>
      registerBusinessIngress(scope, {
        ...runtime,
        resolveSecret: () => secret,
      }),
    );
    const url = `/api/v1/ingress/chatwoot/${tenant}/${connection}`;
    const send = (
      body: unknown,
      patch: Record<string, string> = {},
      target = url,
    ) => {
      const raw = JSON.stringify(body),
        stamp = String(Math.floor(Date.now() / 1000));
      return app.inject({
        method: "POST",
        url: target,
        payload: raw,
        headers: {
          "content-type": "application/json",
          "x-chatwoot-timestamp": stamp,
          "x-chatwoot-signature": `sha256=${createHmac("sha256", secret).update(`${stamp}.${raw}`).digest("hex")}`,
          ...patch,
        },
      });
    };
    assert.equal(
      (await send(payload(), { "x-chatwoot-signature": "forged" })).statusCode,
      401,
    );
    const stale = "1700000000",
      raw = JSON.stringify(payload());
    assert.equal(
      (
        await send(payload(), {
          "x-chatwoot-timestamp": stale,
          "x-chatwoot-signature": `sha256=${createHmac("sha256", secret).update(`${stale}.${raw}`).digest("hex")}`,
        })
      ).statusCode,
      401,
    );
    assert.equal(
      (await send(payload(), {}, url.replace(tenant, randomUUID()))).statusCode,
      404,
    );
    const p = {
      ...payload(),
      content: "商品破损，我的邮箱 private@example.com",
    };
    const first = await send(p);
    assert.equal(first.statusCode, 202);
    assert.equal(calls, 0);
    assert.equal(
      (await send(p, { "x-chatwoot-delivery": "retry" })).json().decision,
      "duplicate",
    );
    const eventId = first.json().event_id;
    await pool.query(
      "UPDATE business_conversations SET mode='assist' WHERE tenant_id=$1",
      [tenant],
    );
    await runtime.flow.processEvent(tenant, eventId);
    await runtime.flow.processEvent(tenant, eventId);
    assert.equal(calls, 1);
    assert.ok(!prompts.join("").includes("private@example.com"));
    assert.equal((await runtime.flow.list(tenant))[0]?.kind, "damage_request");
    const logs = await pool.query(
      "SELECT * FROM llm_call_logs WHERE tenant_id=$1",
      [tenant],
    );
    assert.equal(logs.rows.length, 1);
    assert.ok(!JSON.stringify(logs.rows).includes("private@example.com"));
    const external = {
      ...payload(),
      id: "6",
      message_type: "outgoing",
      sender: { id: 99, type: "agentbot" },
      content_attributes: { agentops_generated: true },
    };
    assert.equal((await send(external)).statusCode, 202);
    assert.equal(
      (
        await pool.query(
          "SELECT control FROM business_conversations WHERE tenant_id=$1",
          [tenant],
        )
      ).rows[0].control,
      "paused",
    );
    assert.equal(
      (await send({ ...external, id: "7", sender: { id: 8, type: "user" } }))
        .statusCode,
      202,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT control FROM business_conversations WHERE tenant_id=$1",
          [tenant],
        )
      ).rows[0].control,
      "human_owned",
    );
    assert.equal(
      (
        await send({
          event: "conversation_status_changed",
          id: 3,
          account: { id: 1 },
          inbox_id: 2,
          status: "open",
          updated_at: 1700000010,
        })
      ).statusCode,
      202,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT control FROM business_conversations WHERE tenant_id=$1",
          [tenant],
        )
      ).rows[0].control,
      "human_owned",
    );
    assert.equal((await send({ ...payload(), id: "8" })).statusCode, 202);
    const latest = (
      await pool.query(
        "SELECT id FROM business_events WHERE tenant_id=$1 AND external_message_id='8'",
        [tenant],
      )
    ).rows[0].id;
    await runtime.flow.processEvent(tenant, latest);
    assert.equal(calls, 1);
  },
);
