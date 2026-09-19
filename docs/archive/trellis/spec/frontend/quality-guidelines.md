> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Quality Guidelines

> Code quality standards for frontend development.

---

## Overview

Every dashboard change must pass TypeScript project references, Vitest,
production Vite build, and Playwright at desktop and mobile widths.

---

## Forbidden Patterns

- Unconfirmed public replies or release transitions.
- Secret plaintext in responses, placeholders, logs, screenshots, or state.
- Viewport-width font scaling or controls that cause horizontal overflow.
- Raw SVG icons when Lucide provides the icon.

---

## Required Patterns

- Loading, empty, error, stale, and unavailable states for server reads.
- Stable dimensions for nav, tables, status badges, and icon buttons.
- Responsive validation at 1440px desktop and a Chromium mobile device.

---

## Testing Requirements

Vitest covers render, mutation confirmation, and failure states. Playwright
covers primary operator workflows and asserts no horizontal viewport overflow.
API route tests verify confirmation schemas and command translation.
Locale changes must pass `npm run test:web:locales`, which checks that English
and Simplified Chinese dictionaries expose the same keys and placeholder
tokens, plus a browser or component test proving the selected language persists
across reloads.

Tests render components through the same required context providers as the
production entry point. Localization changes additionally cover the visible
language switch, persisted preference, document `lang` attribute, catalog
parity through TypeScript, and fallback behavior for unknown dynamic statuses.

---

## Code Review Checklist

Check tenant scoping, confirmation boundaries, secret redaction, mobile
overflow, keyboard-accessible controls, API error states, and production build
output.
