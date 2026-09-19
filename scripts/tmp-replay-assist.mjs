// Round-2 verification: replay each assist conversation's first customer
// message as a NEW message id via signed webhook, 20s apart, so every case
// gets a fresh pipeline run under normal (non-burst) load.
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

const map = JSON.parse(readFileSync('/tmp/pilot120-map.json', 'utf8'));
const rows = map.filter((r) => r.condition === 'assist');
const secret = process.env.WEBHOOK_SECRET;
const tenant = process.env.TENANT_ID;

for (const [index, row] of rows.entries()) {
  const messageId = 91000 + row.conversation_id;
  const body = JSON.stringify({
    event: 'message_created',
    message: {
      id: messageId,
      content: row.first_customer_message,
      message_type: 'incoming',
      private: false,
      conversation: { id: row.conversation_id },
      sender: { id: row.contact_id },
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature =
    'sha256=' +
    createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  const res = await fetch(
    `http://127.0.0.1:18088/api/v1/chatwoot/agent-bot/${tenant}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-chatwoot-timestamp': timestamp,
        'x-chatwoot-signature': signature,
        'x-chatwoot-delivery': `replay2-${row.conversation_id}-${messageId}`,
      },
      body,
    },
  );
  const text = await res.text();
  let decision = text.slice(0, 80);
  try { decision = JSON.parse(text).decision; } catch {}
  console.log(`${index + 1}/60 conv=${row.conversation_id} -> ${decision}`);
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}
console.log('replay complete');
