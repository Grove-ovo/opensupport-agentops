import type {
  LLMProviderAdapter,
  LLMProviderRequest,
  LLMProviderResponse,
} from '@opensupport/llm-runtime';

export class HttpLLMProviderAdapter implements LLMProviderAdapter {
  constructor(
    readonly baseUrls: Readonly<Record<string, string>> = {},
    readonly fetcher: typeof fetch = fetch,
    readonly onDiagnostic?: (event: Readonly<Record<string, unknown>>) => void,
  ) {}

  async invoke(request: LLMProviderRequest): Promise<LLMProviderResponse> {
    return request.provider.toLowerCase() === 'anthropic'
      ? this.invokeAnthropic(request)
      : this.invokeOpenAICompatible(request);
  }

  private async invokeOpenAICompatible(
    request: LLMProviderRequest,
  ): Promise<LLMProviderResponse> {
    const baseUrl =
      this.baseUrls[request.provider] ??
      (request.provider === 'openai' ? 'https://api.openai.com' : null);
    if (baseUrl === null) {
      throw new ProviderAdapterError('provider_base_url_missing');
    }
    const response = await this.fetcher(
      providerEndpoint(baseUrl, 'chat/completions'),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${request.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: request.model,
          messages: [{ role: 'user', content: request.prompt }],
          max_tokens: request.maxOutputTokens,
          // DeepSeek reasoning models on SenseNova spend the whole output
          // budget on hidden reasoning (finish_reason=length, empty content);
          // the endpoint accepts the chat-template switch to disable it.
          ...(request.model.includes('deepseek')
            ? { chat_template_kwargs: { thinking: false } }
            : {}),
        }),
        signal: request.signal,
      },
    );
    if (!response.ok) {
      const providerMessage = await extractProviderError(response);
      this.onDiagnostic?.({
        provider: request.provider,
        model: request.model,
        http_status: response.status,
        provider_message: providerMessage ?? null,
      });
      throw new ProviderAdapterError(
        mapProviderStatus(response.status),
        providerMessage,
      );
    }
    const body = await readJson(response);
    const content = readTextContent(
      nested(body, ['choices', 0, 'message', 'content']),
    );
    if (content.length === 0) {
      const finishReason = nested(body, ['choices', 0, 'finish_reason']);
      const code =
        finishReason === 'length'
          ? 'provider_output_limit'
          : 'invalid_provider_response';
      this.onDiagnostic?.({
        provider: request.provider,
        model: request.model,
        error_code: code,
        finish_reason: typeof finishReason === 'string' ? finishReason : null,
      });
      throw new ProviderAdapterError(code);
    }
    return {
      output: content,
      ...readUsage(
        body,
        ['usage', 'prompt_tokens'],
        ['usage', 'completion_tokens'],
        request.prompt,
        content,
      ),
    };
  }

  private async invokeAnthropic(
    request: LLMProviderRequest,
  ): Promise<LLMProviderResponse> {
    const baseUrl = this.baseUrls.anthropic ?? 'https://api.anthropic.com';
    const response = await this.fetcher(providerEndpoint(baseUrl, 'messages'), {
      method: 'POST',
      headers: {
        'x-api-key': request.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: request.model,
        max_tokens: request.maxOutputTokens,
        messages: [{ role: 'user', content: request.prompt }],
      }),
      signal: request.signal,
    });
    if (!response.ok) {
      const providerMessage = await extractProviderError(response);
      this.onDiagnostic?.({
        provider: 'anthropic',
        model: request.model,
        http_status: response.status,
        provider_message: providerMessage ?? null,
      });
      throw new ProviderAdapterError(
        mapProviderStatus(response.status),
        providerMessage,
      );
    }
    const body = await readJson(response);
    const blocks = nested(body, ['content']);
    const content = Array.isArray(blocks)
      ? blocks
          .filter(
            (block): block is { type: 'text'; text: string } =>
              typeof block === 'object' &&
              block !== null &&
              Reflect.get(block, 'type') === 'text' &&
              typeof Reflect.get(block, 'text') === 'string',
          )
          .map((block) => block.text)
          .join('')
      : '';
    if (content.length === 0) {
      const finishReason =
        nested(body, ['stop_reason']) === 'max_tokens'
          ? 'length'
          : nested(body, ['stop_reason']);
      const code =
        finishReason === 'length'
          ? 'provider_output_limit'
          : 'invalid_provider_response';
      this.onDiagnostic?.({
        provider: 'anthropic',
        model: request.model,
        error_code: code,
        finish_reason: typeof finishReason === 'string' ? finishReason : null,
      });
      throw new ProviderAdapterError(code);
    }
    return {
      output: content,
      ...readUsage(
        body,
        ['usage', 'input_tokens'],
        ['usage', 'output_tokens'],
        request.prompt,
        content,
      ),
    };
  }
}

export class ProviderAdapterError extends Error {
  constructor(
    readonly code: string,
    providerMessage?: string,
  ) {
    super(providerMessage ? `${code}: ${providerMessage}` : code);
    this.name = 'ProviderAdapterError';
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderAdapterError('invalid_provider_response');
  }
}

function nested(value: unknown, path: readonly (string | number)[]): unknown {
  let cursor = value;
  for (const segment of path) {
    if (typeof segment === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[segment];
    } else {
      if (
        typeof cursor !== 'object' ||
        cursor === null ||
        Array.isArray(cursor)
      ) {
        return undefined;
      }
      cursor = Reflect.get(cursor, segment);
    }
  }
  return cursor;
}

function mapProviderStatus(status: number): string {
  if (status === 401 || status === 403) return 'provider_auth_failed';
  if (status === 408 || status === 429 || status >= 500) {
    return 'provider_retryable_error';
  }
  return 'provider_rejected';
}

// OpenAI-compatible gateways sometimes return the message content as an
// array of typed parts instead of a plain string.
function readTextContent(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (typeof part === 'object' && part !== null) {
          const text = Reflect.get(part, 'text');
          return typeof text === 'string' ? text : '';
        }
        return '';
      })
      .join('');
  }
  return '';
}

// Some gateways omit usage entirely under load. Fall back to a coarse
// length-based estimate instead of failing an otherwise valid completion.
function readUsage(
  body: unknown,
  inputPath: readonly (string | number)[],
  outputPath: readonly (string | number)[],
  prompt: string,
  content: string,
): { inputTokens: number; outputTokens: number } {
  const reportedInput = nested(body, inputPath);
  const reportedOutput = nested(body, outputPath);
  return {
    inputTokens: isTokenCount(reportedInput)
      ? reportedInput
      : estimateTokensFromText(prompt),
    outputTokens: isTokenCount(reportedOutput)
      ? reportedOutput
      : estimateTokensFromText(content),
  };
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

async function extractProviderError(
  response: Response,
): Promise<string | undefined> {
  try {
    const body = await readJson(response);
    const message =
      nested(body, ['error', 'message']) ??
      nested(body, ['message']) ??
      nested(body, ['error']);
    return typeof message === 'string' ? message.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

export function providerEndpoint(
  baseUrl: string,
  endpoint: 'chat/completions' | 'messages',
): string {
  const url = new URL(baseUrl);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new ProviderAdapterError('provider_base_url_invalid');
  const path = stripTrailingSlash(url.pathname);
  url.pathname = path.endsWith('/' + endpoint)
    ? path
    : (path.endsWith('/v1') ? path : path + '/v1') + '/' + endpoint;
  return url.toString();
}
