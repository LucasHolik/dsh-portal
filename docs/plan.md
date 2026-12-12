# Phase 3 plan: hardening

## Phase 2 follow-up (approved)

The user approved on 2026-12-12 changing `let payload` to `const payload` in `test/e2e.test.mjs` to clear the one documented `useConst` warning. This is a test-only lint cleanup with no behaviour change. Status: done.

Phase 3 is not planned yet. The next session breaks the Phase 3 scope in [rough_plan.md](rough_plan.md) into parts after comparing it with [ARCHITECTURE.md](../ARCHITECTURE.md) and the open items in [decisions.md](decisions.md), [bugs.md](bugs.md) and [edge_cases.md](edge_cases.md).

Scope to break down, from [rough_plan.md](rough_plan.md):

- Bind failures retry with back-off instead of breaking the Host boot (E-001, E-002).
- A status surface reports listener state (E-003, E-014).
- An optional source-address allowlist for listeners that face the network directly.
- A compatibility probe that degrades instead of crashing when the Host contract changes, including the activation probe required by D-007 (E-017).

Open items to review while planning: E-012 (a listener that points at the proxy itself) and E-019 (a client abort during the cookie bootstrap or `401` refresh).

Status values: `todo`, `in progress`, `done`.
