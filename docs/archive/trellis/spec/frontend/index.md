> Historical reference only. This document no longer imposes development workflow or product requirements; see the repository Total PRD.

# Frontend Development Guidelines

> Best practices for frontend development in this project.

---

## Overview

The operator UI is a React 19 and Vite workspace at `apps/web`. It consumes
tenant-scoped JSON APIs from `apps/api` and never receives plaintext stored
secrets or raw provider payloads.

---

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Directory Structure](directory-structure.md) | Module organization and file layout | Active |
| [Component Guidelines](component-guidelines.md) | Component patterns, props, composition | Active |
| [Hook Guidelines](hook-guidelines.md) | Custom hooks and data fetching | Active |
| [State Management](state-management.md) | Local and server state | Active |
| [Quality Guidelines](quality-guidelines.md) | Testing and responsive requirements | Active |
| [Type Safety](type-safety.md) | API and component type patterns | Active |
| [Phase 6C Operations Dashboard](phase-6c-operations-dashboard.md) | Cross-layer dashboard contracts | Active |

---

**Language**: All documentation should be written in **English**.
