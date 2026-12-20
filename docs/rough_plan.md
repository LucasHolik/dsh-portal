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

## Phase 5: DSH 0.2.3 and 0.3.x compatibility (done)

Keep the tested 0.2.2-rc.5 floor while adding the newer Host contract (the tokenised entry URL from `webserver/entry-url`) and the current settings slot (`settings.section`), widen `engines.dsh` and the compatibility matrix, and prepare `0.3.0` for the owner's manual publish. Done when the plugin activates, proxies and shows its read-only panel on 0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2, CI proves the floor and the newest supported release, and the README states the range and every tested version.

## Phase 6: Listener editing and portal presence (done)

Let the owner change the plugin's listener configuration from the Portal listeners settings page through the Host configuration editor, without editing the profile patch by hand, and show beneath the composer in the main chat whether the portal is active. Done when the settings page can add, change and remove listeners, including allowlists and TLS paths, with validation, clear save and restart feedback, safe failure handling and no bypass of the owner authentication or Host/Origin fence; the chat indicator reports the portal state from the shared token-free status route without duplicate polling; the declared compatibility range still holds or a narrower one is approved; the security guide, README, architecture, decisions and tests are updated; and the owner has approved the release version. The owner answered the Phase 6 decisions on 2026-12-15 and chose `0.4.0`. Phase 6 is complete and merged in pull request #8; a follow-up fixed the Compatibility gate, and the owner cut and published `0.4.0` as `d94e235` with tag `v0.4.0` on 2026-12-20.

## Phase 7: Composer status line (done)

At the owner's request of 2026-12-19, reduce the indicator beneath the chat composer to its status light and state label, and let a click reveal the listener count and each listener's address and port from the shared status reading. Done when the interaction is accessible, adds no request or configuration change, reports each state honestly, and the user-facing documentation and tests describe the new presentation.

## Phase 7 follow-up: Listener details popup (done)

At the owner's clarification of 2026-12-19, open the listener count and endpoints in a floating document-level popup anchored above the composer status line, like the context percentage statistics dialog, rather than expanding the details inline below the line. Done when the popup is accessible, dismisses on Escape and outside interaction, replaces the inline disclosure, and adds no request or configuration change.

## Post-release: Document 0.4.0 (done)

Record `0.4.0` as the published release in the README, detail page, release guide, decisions and completed plan, including the post-publish pnpm release-age behaviour and the verified fresh-install evidence. Done when the release documents and their assertions pass all gates; no next phase is planned.
