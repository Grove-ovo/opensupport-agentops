# SenseNova provider configuration

- Provider: `sensenova`
- Base URL: `https://token.sensenova.cn/v1`
- Chat Completions endpoint: `https://token.sensenova.cn/v1/chat/completions`
- Model: `sensenova-6.8-flash-lite`

The HTTP adapter accepts either an origin or a `/v1` API prefix without duplicating `/v1`. A provider call with an output limit of 256 tokens returned a nonempty final response on 2026-09-08 (87 input tokens, 99 output tokens). This was a minimal connectivity probe with no customer/order data; it is not a task-quality or production-readiness evaluation.

The model can consume its output allowance on reasoning before producing final message content. The earlier 64-token probe returned `finish_reason: length` and no final content. This must raise `provider_output_limit`, never promote reasoning into a customer reply. Structural diagnostics do not log model reasoning or response-body snippets.

The supplied credential is stored only in the ignored local `secrets/sensenova.local.json`, mode 0600. It must be imported through the existing tenant-scoped encrypted BYOK configuration, not introduced as a global runtime API key. The local file is not a deployed tenant configuration. Add this provider's endpoint to the deployment's provider URL map when enabling that tenant.

The pasted `1M` label was not used as a price, token cap, context length or budget. Tenant pricing and budget configuration still requires actual pricing information; do not invent zero pricing to bypass cost controls.
