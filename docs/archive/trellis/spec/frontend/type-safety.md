> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Type Safety

> Type safety patterns in this project.

---

## Overview

The frontend uses strict TypeScript. `types.ts` contains only safe dashboard
response shapes; backend secrets and raw payload types are intentionally absent.

---

## Type Organization

Cross-view records live in `types.ts`. API request types are declared beside
the method in `api.ts`. Props and local action unions stay beside components.

---

## Validation

Fastify validates dashboard requests. The frontend treats non-2xx responses as
`ApiError` and never casts an error envelope to a success record.

---

## Common Patterns

Use `Page<T>` for collection endpoints and `Resource<T>` for server reads.
Use literal unions for runtime modes, approval states, and release states.

### Localization Contracts

Derive translation keys from the canonical English catalog and require every
locale to satisfy that complete key map. This makes missing or misspelled
static keys a TypeScript error instead of rendering an internal key to the
operator.

```typescript
export const en = { 'nav.overview': 'Overview' } as const;
export type TranslationKey = keyof typeof en;

export const zh = {
  'nav.overview': '概览',
} satisfies Readonly<Record<TranslationKey, string>>;
```

Values supplied by APIs are not translation keys. When translating a dynamic
status, use a guarded lookup and fall back to the original value:

```typescript
const label = translateDynamic(`status.${normalized}`) ?? value;
```

Never display a synthesized key such as `status.${value}` as the fallback.

---

## Forbidden Patterns

Do not use `any`, broad `Record<string, any>`, or non-null assertions for API
records. A type assertion is acceptable only at a tested JSON boundary where
the server contract is authoritative.
