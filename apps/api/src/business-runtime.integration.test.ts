import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPostgresPool } from "./database.js";
import { loadApiConfig } from "./config.js";
import { createRuntimeApp } from "./runtime.js";

const integration =
  process.env.AGENTOPS_RUN_INTEGRATION === "1" ? test : test.skip;
integration(
  "production composition serves scoped ingress and drains the durable queue with clean shutdown",
  async (t) => {
    // Own database: the live worker must never steal other integration jobs.
    const admin = createPostgresPool(process.env.DATABASE_URL!);
    const database = `business_runtime_${randomUUID().replaceAll("-", "")}`;
    await admin.query(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    const pool = createPostgresPool(url.toString());
    const dir = await mkdtemp(join(tmpdir(), "business-runtime-test-"));
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end();
      await rm(dir, { recursive: true, force: true });
    });
    for (const file of (await readdir("infra/migrations"))
      .filter((f) => /^\d+.*\.sql$/u.test(f))
      .sort())
      await pool.query(await readFile(join("infra/migrations", file), "utf8"));
    const oidc = createServer((req, res) => {
      const origin = `http://${req.headers.host}`;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          userinfo_endpoint: `${origin}/userinfo`,
          jwks_uri: `${origin}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
    });
    await new Promise<void>((resolve) => oidc.listen(0, "127.0.0.1", resolve));
    t.after(
      () =>
        new Promise<void>((resolve, reject) =>
          oidc.close((e) => (e ? reject(e) : resolve())),
        ),
    );
    const address = oidc.address();
    assert.ok(address && typeof address !== "string");
    const path = join(dir, "session");
    await writeFile(path, Buffer.alloc(32, 7), { mode: 0o600 });
    const config = loadApiConfig({
      DATABASE_URL: url.toString(),
      REDIS_URL: process.env.REDIS_URL!,
      AGENTOPS_MASTER_KEY: `base64url:${Buffer.alloc(32, 8).toString("base64url")}`,
      AGENTOPS_OIDC_ISSUER: `http://127.0.0.1:${address.port}`,
      AGENTOPS_OIDC_CLIENT_ID: "test",
      AGENTOPS_OIDC_CLIENT_SECRET: "fixture",
      AGENTOPS_OIDC_CALLBACK_URI:
        "https://agentops.example.test/api/v1/auth/callback",
      AGENTOPS_OPERATOR_SESSION_KEY_FILES: path,
    });
    config.logLevel = "silent";
    const tenant = randomUUID(),
      connection = randomUUID(),
      name = `AGENTOPS_CONNECTOR_${tenant.replaceAll("-", "").toUpperCase()}_HOOK`;
    process.env[name] = "fixture-only";
    t.after(() => {
      delete process.env[name];
    });
    await pool.query(
      "INSERT INTO tenants(id,slug,display_name) VALUES($1::uuid,$1::text,$2)",
      [tenant, "Runtime fixture"],
    );
    await pool.query(
      `INSERT INTO integration_connections(id,tenant_id,connector_key,environment,external_instance_id,external_account_id,scope_namespace,display_name,base_url,credential_ref,webhook_secret_ref,config,status,owner_queue)
    VALUES($1,$2,'chatwoot','sandbox','test','1','account','Test','https://chat.example.test',$3,$3,'{"inbox_ids":["2"],"bot_actor_ids":[],"agent_ids":[],"team_ids":[]}','active','support')`,
      [connection, tenant, `env:${name}`],
    );
    const app = await createRuntimeApp(config);
    t.after(() => app.close());
    await app.ready();
    const body = JSON.stringify({
      event: "message_created",
      id: 5,
      account: { id: 1 },
      conversation: { id: 3, inbox_id: 2, status: "open" },
      sender: { id: 4, type: "contact" },
      content: "broken item",
      private: false,
      message_type: "incoming",
      created_at: 1700000000,
    });
    const stamp = String(Math.floor(Date.now() / 1000));
    const result = await app.inject({
      method: "POST",
      url: `/api/v1/ingress/chatwoot/${tenant}/${connection}`,
      payload: body,
      headers: {
        "content-type": "application/json",
        "x-chatwoot-timestamp": stamp,
        "x-chatwoot-signature": `sha256=${createHmac("sha256", "fixture-only").update(`${stamp}.${body}`).digest("hex")}`,
      },
    });
    assert.equal(result.statusCode, 202);
    let state = "";
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      state = (
        await pool.query(
          "SELECT state FROM business_events WHERE tenant_id=$1",
          [tenant],
        )
      ).rows[0]?.state;
      if (state === "processed") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(state, "processed");
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM business_work_items WHERE tenant_id=$1",
          [tenant],
        )
      ).rows[0].count,
      1,
    );
    assert.equal(
      (await app.inject(`/api/v1/work-items?tenant_id=${tenant}`)).statusCode,
      401,
    );
    await app.close();
  },
);
