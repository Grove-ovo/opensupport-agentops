// Round-2 assist seeding: policy corpus + rate-limited replay of the 60
// assist assignments (one message every 18s to stay under provider rate
// limits), then update the operator map with the new conversation ids.
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { parseJsonl } from './business-validation-pilot-lib.mjs';

const CHATWOOT_TOKEN = process.env.CHATWOOT_TOKEN;
const PG_PASS = process.env.PG_PASS;
const TENANT_ID = process.env.TENANT_ID;
const client = new pg.Client({
  connectionString: `postgresql://agentops:${PG_PASS}@127.0.0.1:55433/agentops`,
});
await client.connect();

async function api(method, path, data) {
  const res = await fetch(`http://localhost:4000/api/v1${path}`, {
    method,
    headers: {
      api_access_token: CHATWOOT_TOKEN,
      'Content-Type': 'application/json',
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} ${res.status}: ${text.slice(0, 150)}`);
  return text ? JSON.parse(text) : {};
}

// ---- 1. 政策知识库(published 版本,RAG 类意图的证据源) ----
const policyText = [
  '退货政策：自签收之日起 7 天内，商品未使用且包装完好的，可申请无理由退货。定制类商品、贴身衣物及已激活的虚拟商品不支持无理由退货。',
  '退款政策：退货商品验收合格后，退款将在 1-3 个工作日内原路退回支付账户。订单存在未授权支付或支付争议期间，退款申请将被暂停处理。',
  '换货政策：质量问题的商品在 30 天内可申请免费换货，需提供问题照片。运费由商家承担；非质量问题换货运费由买家承担。',
  '发票政策：支持开具增值税普通发票，请在订单完成后 30 天内提供发票抬头、纳税人识别号与接收邮箱。退款完成的订单将随退款自动冲红。',
].join('\n');

let versionId = (
  await client.query(
    `SELECT id FROM policy_versions WHERE tenant_id = $1 AND version = 2`,
    [TENANT_ID],
  )
).rows[0]?.id;
if (versionId === undefined) {
  versionId = (
    await client.query(
      `INSERT INTO policy_versions (tenant_id, version, name, status, content_hash)
       VALUES ($1, 2, 'pilot-rehearsal-policy', 'draft', $2) RETURNING id`,
      [TENANT_ID, createHash('sha256').update(policyText).digest('hex')],
    )
  ).rows[0].id;
  console.log('policy seeded, version', versionId);
} else {
  console.log('policy already present, version', versionId);
}
let docId = (
  await client.query(
    `SELECT id FROM policy_documents WHERE tenant_id = $1 AND policy_version_id = $2 AND source_key = 'rehearsal-return-refund-policy'`,
    [TENANT_ID, versionId],
  )
).rows[0]?.id;
if (docId === undefined) {
  docId = (
    await client.query(
      `INSERT INTO policy_documents (tenant_id, policy_version_id, source_key, title, normalized_content, content_hash)
       VALUES ($1, $2, 'rehearsal-return-refund-policy', '售后退货退款政策', $3, $4) RETURNING id`,
      [TENANT_ID, versionId, policyText, createHash('sha256').update(policyText).digest('hex')],
    )
  ).rows[0].id;
}
const paragraphs = policyText.split('\n');
let offset = 0;
for (const [index, paragraph] of paragraphs.entries()) {
  await client.query(
    `INSERT INTO policy_chunks (tenant_id, policy_version_id, document_id, chunk_index, char_start, char_end, content, content_hash, token_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (tenant_id, document_id, chunk_index) DO NOTHING`,
    [
      TENANT_ID, versionId, docId, index, offset, offset + paragraph.length,
      paragraph, createHash('sha256').update(paragraph).digest('hex'),
      Math.ceil(paragraph.length / 4),
    ],
  );
  offset += paragraph.length + 1;
}
console.log('policy seeded, version', versionId);

// ---- 2. resolve 旧 assist 会话 ----
let resolved = 0;
for (let page = 1; page <= 12; page += 1) {
  const list = await api('GET', `/accounts/1/conversations?status=open&page=${page}`);
  const convs = list.data.payload;
  if (!convs || convs.length === 0) break;
  for (const c of convs) {
    await api('POST', `/accounts/1/conversations/${c.id}/toggle_status`, { status: 'resolved' });
    resolved += 1;
  }
}
console.log('resolved old assist conversations:', resolved);

// ---- 3. 全新播种 60 条 assist 会话,逐条 18s 间隔投递 ----
const cases = parseJsonl(
  await readFile('eval/business_validation_pilot_cases.jsonl', 'utf8'),
  'pilot cases',
);
const caseById = new Map(cases.map((c) => [c.case_id, c]));
const map = JSON.parse(readFileSync('/tmp/pilot120-map.json', 'utf8'));
const assistRows = map.filter((row) => row.condition === 'assist');

const rawDone = JSON.parse(readFileSync('/tmp/pilot120-r2-contacts.json', 'utf8'));
const doneIdentifiers = new Set(Array.isArray(rawDone) ? rawDone : Object.keys(rawDone));
for (const [index, row] of assistRows.entries()) {
  const pilotCase = caseById.get(row.case_id);
  const identifier = `pilotR2-${row.operator_slot}-${row.sequence}`;
  if (doneIdentifiers.has(identifier)) {
    console.log(`skip ${index + 1}/60 (already seeded)`);
    continue;
  }
  let contactId;
  try {
    const contact = await api('POST', '/accounts/1/contacts', {
      name: `R2 ${row.operator_slot} #${row.sequence}`,
      identifier,
    });
    contactId = contact.payload.contact.id;
  } catch (error) {
    if (!/already been taken/.test(String(error))) throw error;
    // 幂等恢复:先前崩溃留下的联系人,取回其 id 并复用会话。
    const search = await api(
      `GET`,
      `/accounts/1/contacts/search?identifier=${encodeURIComponent(identifier)}`,
    );
    contactId = search.payload?.[0]?.id ?? search.data?.payload?.[0]?.id;
    if (contactId === undefined) throw error;
    console.log(`reused existing contact for ${identifier}`);
  }
  const conversation = await api('POST', '/accounts/1/conversations', {
    source_id: identifier,
    inbox_id: 1,
    contact_id: contactId,
  });
  row.account = 1;
  row.conversation_id = conversation.id;
  row.contact_id = contactId;
  for (const message of pilotCase.turns.map((turn) => turn.message)) {
    await api('POST', `/accounts/1/conversations/${conversation.id}/messages`, {
      content: message,
      message_type: 'incoming',
    });
    // 限速:给上游 provider 留出重试与限流恢复窗口,避免播种洪峰。
    await new Promise((resolve) => setTimeout(resolve, 18_000));
  }
  console.log(`seeded ${index + 1}/60 conv=${conversation.id} case=${row.case_id}`);
  doneIdentifiers.add(identifier);
  writeFile('/tmp/pilot120-r2-contacts.json', JSON.stringify([...doneIdentifiers], null, 1)).catch(() => {});
  writeFile('/tmp/pilot120-map.json', JSON.stringify(map, null, 1)).catch(() => {});
}

// OMS 台账同步新 contact id(非 mismatch 案例)
for (const row of assistRows) {
  if (row.ownership_state === 'mismatch') continue;
  for (const orderId of row.order_ids ?? []) {
    await client.query(
      `UPDATE mock_orders SET contact_id = $1 WHERE tenant_id = $2 AND order_id = $3`,
      [String(row.contact_id), TENANT_ID, orderId],
    );
  }
}

// 内容就位后发布(发布后内容不可变)
await client.query(
  `UPDATE policy_versions SET status = 'published', published_at = now()
   WHERE id = $1 AND status = 'draft'`,
  [versionId],
);

await writeFile('/tmp/pilot120-map.json', JSON.stringify(map, null, 1));
console.log('round-2 seeding complete');
await client.end();
