# Rough plan

## Goal

A small, dependable DeepSeek Harness plugin that makes the running Web GUI reachable from the owner's own devices over a private network, with no token in the URL, supporting both plain HTTP listeners and listeners that terminate TLS.

## Phase 0: Repository setup (done)

Documentation, agent instructions, helper scripts and the repository skeleton, so that a fresh session can pick the work up without prior context. Done when `AGENTS.md`, `CLAUDE.md`, `README.md`, `ARCHITECTURE.md`, the planning files and `user-scripts/` are committed on the repository.

## Phase 1: Proxy core (done)

A working plugin that serves the live GUI over configured listeners, with cookie bootstrapping, header rewriting, streaming responses and WebSocket upgrades, tested against a stub origin. Done when a real browser can load and use the GUI through the proxy and the automated suite covers the proxy contract without needing DSH installed.

## Phase 2: Packaging (done)

Two installation shapes: a drop-in loader row for people who do not want another dependency, and a DSH bundle with a manifest, patch, locale and detail page so the plugin appears as a card in the plugin manager. Done when both paths are documented and have been exercised on a clean profile.

## Phase 3: Hardening (done)

Bind failures retry with back-off instead of breaking the Host boot, a status surface reports listener state, an optional source-address allowlist for listeners that face the network directly, and a compatibility probe that degrades instead of crashing when the Host contract changes. Done when each behaviour has a test and the README documents it.

## Phase 4: Release (done)

Publish the package, add continuous integration, document a compatibility matrix against DSH releases, and write the security guidance in full, including tailnet ACL examples. Done when an outside user can install and use it from the README alone.
