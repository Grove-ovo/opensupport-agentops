> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Fix Dashboard Localization

## Goal

Complete the in-progress English/Chinese localization of the operator dashboard so every route-level workflow can switch languages without exposing translation keys, while restoring the frontend quality gates before committing the work.

## Requirements

- Provide a typed English/Chinese translation catalog with compile-time locale parity.
- Detect the initial locale from the saved preference or browser language, persist explicit changes, and keep the document `lang` attribute synchronized.
- Localize authentication, shell, shared components, overview, traces, approvals, releases, settings, knowledge-base, and tool-risk workflows.
- Keep operator-entered content, backend payload text, identifiers, error messages, and machine-readable codes unchanged.
- Localize approval action labels consistently in buttons and confirmation dialogs.
- Translate known status values while falling back to the original value for unknown or future statuses.
- Update unit and browser regression coverage for the provider boundary and language switching.

## Acceptance Criteria

- [x] Existing dashboard Vitest coverage renders through the locale provider and passes.
- [x] A Vitest regression proves Chinese switching updates visible navigation, knowledge/tool content, approval confirmation actions, persistence, and the document language.
- [x] A Vitest regression proves unknown status values render as their original value rather than an internal translation key.
- [x] English and Chinese catalogs contain the same statically checked keys.
- [x] No operator-facing static English remains in the localized knowledge-base or tool-risk workflows.
- [x] `npm run test -w @opensupport/web` passes.
- [x] `npm run build -w @opensupport/web` passes.
- [x] Dashboard Playwright coverage passes at its configured desktop and mobile widths.

## Definition of Done

- Unit and browser tests cover the changed behavior.
- TypeScript project references and the production Vite build are green.
- Existing confirmation, tenant-scope, and secret-redaction boundaries remain unchanged.
- The completed implementation is committed using the repository's conventional commit style.

## Technical Approach

- Derive a `TranslationKey` union from the English catalog and require the Chinese catalog to satisfy the same key map.
- Keep `useLocale().t` limited to typed keys; use a guarded lookup for dynamic status values.
- Reuse the existing locale context rather than adding an external internationalization dependency.
- Use one provider-aware test render helper and extend the existing dashboard workflow tests.

## Decision (ADR-lite)

**Context**: The dashboard already has a small local translation context and two catalogs; introducing a third-party localization framework would expand scope without solving the reported regressions.

**Decision**: Harden and complete the existing context-based implementation with typed catalog parity and explicit dynamic-value fallback.

**Consequences**: Static translation keys are checked at compile time, unknown backend statuses remain readable, and future pluralization or additional locales may require a richer message layer.

## Out of Scope

- Backend/API changes.
- Additional languages beyond English and Simplified Chinese.
- Translation of tenant data, policy content, tool descriptions, API error text, identifiers, or machine-readable codes.
- Adding an external localization package.

## Technical Notes

- Relevant standards: `.trellis/spec/frontend/component-guidelines.md`, `quality-guidelines.md`, `type-safety.md`, and `phase-6c-operations-dashboard.md`.
- Existing unfinished localization files are part of this task and will be preserved, completed, and committed together.
- The user explicitly requested completion of all findings from the preceding review and a commit, which confirms this scope.
