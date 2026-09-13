import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpLLMProviderAdapter, ProviderAdapterError } from './provider.js';

test('maps OpenAI-compatible requests and usage', async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const adapter = new HttpLLMProviderAdapter(
    { openai: 'https://provider.example/' },
    async (input, init) => {
      requests.push({ url: String(input), init: init ?? {} });
      return Response.json({
        choices: [{ message: { content: '{"reply":"ok"}' } }],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      });
    },
  );

  const result = await adapter.invoke(providerRequest('openai'));

  assert.deepEqual(result, {
    output: '{"reply":"ok"}',
    inputTokens: 12,
    outputTokens: 4,
  });
  assert.equal(
    requests[0]?.url,
    'https://provider.example/v1/chat/completions',
  );
  assert.equal(
    new Headers(requests[0]?.init.headers).get('authorization'),
    'Bearer tenant-key',
  );
  assert.equal(JSON.stringify(requests).includes('prompt text'), true);
});

test('maps Anthropic text blocks and usage', async () => {
  const adapter = new HttpLLMProviderAdapter(
    { anthropic: 'https://anthropic.example' },
    async (_input, init) => {
      assert.equal(new Headers(init?.headers).get('x-api-key'), 'tenant-key');
      return Response.json({
        content: [
          { type: 'text', text: '{"reply":' },
          { type: 'text', text: '"ok"}' },
        ],
        usage: { input_tokens: 9, output_tokens: 3 },
      });
    },
  );

  assert.deepEqual(await adapter.invoke(providerRequest('anthropic')), {
    output: '{"reply":"ok"}',
    inputTokens: 9,
    outputTokens: 3,
  });
});

test('falls back to estimated usage when the gateway omits usage', async () => {
  const adapter = new HttpLLMProviderAdapter(
    { opencode: 'https://gateway.example' },
    async () =>
      Response.json({
        choices: [{ message: { content: '{"reply":"ok"}' } }],
      }),
  );

  const result = await adapter.invoke(providerRequest('opencode'));

  assert.equal(result.output, '{"reply":"ok"}');
  // length/4 heuristic: 'prompt text' (11 chars) -> 3, '{"reply":"ok"}' (14) -> 4
  assert.equal(result.inputTokens, 3);
  assert.equal(result.outputTokens, 4);
});

test('joins array-of-parts message content from gateways', async () => {
  const adapter = new HttpLLMProviderAdapter(
    { opencode: 'https://gateway.example' },
    async () =>
      Response.json({
        choices: [
          {
            message: {
              content: [
                { type: 'text', text: '{"reply":' },
                { type: 'text', text: '"ok"}' },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
  );

  assert.deepEqual(await adapter.invoke(providerRequest('opencode')), {
    output: '{"reply":"ok"}',
    inputTokens: 5,
    outputTokens: 2,
  });
});

test('emits safe structural diagnostics on empty content', async () => {
  const events: Array<Record<string, unknown>> = [];
  const adapter = new HttpLLMProviderAdapter(
    { opencode: 'https://gateway.example' },
    async () => Response.json({ choices: [{ message: { content: '' } }] }),
    (event) => events.push({ ...event }),
  );

  await assert.rejects(
    adapter.invoke(providerRequest('opencode')),
    (error) =>
      error instanceof ProviderAdapterError &&
      error.code === 'invalid_provider_response',
  );
  assert.equal(events.length, 1);
  assert.equal(events[0]?.error_code, 'invalid_provider_response');
  assert.equal(events[0]?.body_snippet, undefined);
});

test('returns stable provider adapter errors', async () => {
  const adapter = new HttpLLMProviderAdapter(
    { openai: 'https://provider.example' },
    async () =>
      new Response('<html>temporarily unavailable</html>', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      }),
  );

  await assert.rejects(
    adapter.invoke(providerRequest('openai')),
    (error) =>
      error instanceof ProviderAdapterError &&
      error.code === 'provider_retryable_error',
  );
});

function providerRequest(provider: string) {
  return {
    provider,
    model: 'test-model',
    apiKey: 'tenant-key',
    prompt: 'prompt text',
    maxOutputTokens: 100,
    signal: new AbortController().signal,
  };
}

test('deepseek requests disable chat-template thinking; other models are untouched', async () => {
  const bodies: unknown[] = [];
  const adapter = new HttpLLMProviderAdapter(
    { sensenova: 'https://token.sensenova.cn' },
    async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({
        choices: [{ message: { content: '{"reply":"ok"}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 3 },
      });
    },
  );
  await adapter.invoke(providerRequest('sensenova'));
  await adapter.invoke({ ...providerRequest('sensenova'), model: 'deepseek-v4-flash' });
  assert.deepEqual(bodies[0] && !(bodies[0] as Record<string, unknown>).chat_template_kwargs, true);
  assert.deepEqual(
    (bodies[1] as Record<string, unknown>).chat_template_kwargs,
    { thinking: false },
  );
});

test('SenseNova API prefix does not duplicate v1', async () => {
  let target = '';
  const adapter = new HttpLLMProviderAdapter(
    { sensenova: 'https://token.sensenova.cn/v1/' },
    async (url) => {
      target = String(url);
      return Response.json({
        choices: [{ message: { content: 'OK' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    },
  );
  await adapter.invoke({
    ...providerRequest('sensenova'),
    model: 'sensenova-6.8-flash-lite',
  });
  assert.equal(target, 'https://token.sensenova.cn/v1/chat/completions');
});

test('reasoning-only truncated completion is never exposed as a reply or log', async () => {
  const events: Readonly<Record<string, unknown>>[] = [];
  const adapter = new HttpLLMProviderAdapter(
    { sensenova: 'https://token.sensenova.cn/v1' },
    async () =>
      Response.json({
        choices: [
          {
            finish_reason: 'length',
            message: {
              role: 'assistant',
              reasoning: 'private model reasoning',
            },
          },
        ],
      }),
    (event) => events.push(event),
  );
  await assert.rejects(
    () => adapter.invoke(providerRequest('sensenova')),
    (error) =>
      error instanceof ProviderAdapterError &&
      error.code === 'provider_output_limit',
  );
  assert.equal(
    JSON.stringify(events).includes('private model reasoning'),
    false,
  );
});
