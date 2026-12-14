# Completed phases

## Phase 0: Repository setup

Built the repository scaffold from the setup instructions: `AGENTS.md` with section 10 filled in, `CLAUDE.md` containing `@AGENTS.md`, `README.md`, `ARCHITECTURE.md`, the planning files in `docs/`, the documentation templates, `package.json` with placeholder scripts, `.gitignore`, and `user-scripts/` with install, build, test and run helpers for macOS, Linux and Windows.

Key decisions made during setup:

- The repository documents the target design but contains no runtime code, so `ARCHITECTURE.md` marks the module map as planned rather than present.
- The default test command is `node --test`, which exits successfully with no test files, so the gates stay honest while the suite is empty.
- Lint, format, type check and build are recorded as open decisions (D-001 to D-003) rather than guessed, because each one adds a dependency that the user has to approve.

Deferred to later phases: the plugin source itself, the package metadata needed for distribution, the license file (D-008), and the bundle packaging.

## Phase 1: Proxy core

Built the proxy core in six reviewed parts on `phase-1-proxy-core`, with no runtime or development dependencies:

1. Plugin skeleton and listener configuration: `src/config.js` validates a concrete IPv4 or IPv6 address, the port range, wildcard rejection, TLS pair shape and duplicate endpoints; `src/index.js` registers one Cordis effect, starts every listener transactionally and disposes them without hanging on open connections.
2. Cookie bootstrap: `src/cookie.js` exchanges the Host's tokenised login URL once, caches the owner cookie, shares one refresh across concurrent callers, replaces any client cookie and retries a replayable `401` exactly once.
3. HTTP proxy: `src/proxy.js` dials the fixed loopback origin, rewrites `Host` and a present `Origin`, drops hop-by-hop headers, streams bodies and event streams without buffering, and maps failures to short token-free statuses.
4. WebSocket upgrade relay: `src/upgrade.js` runs on each listener's own `upgrade` event, authorises the handshake through the cookie session without replay, restores the handshake headers, preserves the `101`, subprotocol and `head` bytes, relays raw bytes without frame parsing, and tears both sockets down exactly once. The review found two real defects before commit (an unhandled client reset on refusal paths and a client FIN during cookie resolution that leaked the origin socket); both are fixed and recorded as B-004 and B-005.
5. Native TLS listeners: `src/index.js` reads and validates the certificate and key once at activation, names the offending file on missing, empty, unreadable, malformed or mismatched material, and never falls back to HTTP. The read-once guarantee is proved by rotating and deleting the files under a live listener.
6. End-to-end verification: `test/e2e.test.mjs` is opt-in, skips with a clear reason without `DSH_PORTAL_E2E_ORIGIN` and `DSH_PORTAL_E2E_TOKEN`, and against a real Host checks the GUI index, a session created and listed over the unary RPC channel, and a seven-second Ping-backed `$events` mux connection. The README section gives the exact steps and the security caveat.

Key decisions:

- D-001: plain ESM JavaScript with JSDoc types and no build step.
- D-004: an empty configuration starts nothing and requires at least one listener.
- D-006: no runtime dependencies; `package.json` still has none.
- TLS material is held in memory from one read and never re-read; a certificate rotation therefore needs a Host reload.
- The upgrade relay uses the cookie session's `authorize` seam rather than `execute`, because a socket cannot be replayed.

Verification outcome:

- Default suite: `npm test` runs 88 tests, 87 pass, 1 skip (the opt-in end-to-end check, with a reason naming the missing environment variables), 0 fail, in about 0.6 seconds.
- Real Host: on macOS with Node 26.12.1 and the installed DSH 0.2.2-rc.5, a disposable `DSH_HOME` was started with `dsh web --host 127.0.0.1 --port 0 --no-open`. With `DSH_PORTAL_E2E_ORIGIN` and the launch token in the environment, `npm test` ran 91 tests, 91 pass, 0 skipped, in about 7.2 seconds. The GUI index contained the root element and `__DSH_BOOT__`, `session/create` returned a session that `session/list` confirmed, and the mux delivered the `$events` `ready` item and stayed connected through a seven-second Ping window. The token never appeared in the log; the disposable Host was stopped and its profile directory removed. A reviewer repeated the real path against a separate disposable Host with the same result.
- `npm run lint`, `npm run format` and `npm run typecheck` remain documented placeholders (D-002, D-003, D-001); `git diff --check` is clean.
- Real-browser confirmation of the GUI beyond the index check was not repeated in this phase; the opt-in check proves the transport paths the GUI needs, and the README describes the manual browser check.

Carried-forward coverage gaps (not open bugs): the cookie exchange branches for an invalid origin, an unsupported scheme and a throwing `authenticatedUrl` were checked by hand but have no tests; the response-direction hop-by-hop header drop is implemented but only the request direction is asserted; the unreadable TLS key case shares a tested code path but is not tested separately; and the dot-segment, backslash and `OPTIONS *` normalisation described in E-020 is accepted by design without a dedicated test. B-001, B-002 and B-003 remain the only open low-severity defects.

Deferred: packaging and the D-005 drop-in versus bundle choice (Phase 2), bind retry, a status surface, a source-address allowlist and the DSH compatibility probe (Phase 3), lint and format tooling (D-002, D-003), and the license file (D-008). Open low-severity items B-001, B-002 and B-003 remain as recorded in `docs/bugs.md`.

## Phase 2: Packaging and installation

Built on `phase-2-packaging` in three reviewed parts and retired. The plugin now installs as a DSH bundle, keeps the documented manual `insert:` row, has a real Biome lint and format gate, the MIT license and package metadata, and no longer carries the three open low-severity bugs. No runtime dependencies were added.

1. Biome, licence and package metadata: Biome 2.6.10 is pinned as the only development dependency. `npm run lint` is `biome check .`, `npm run format` writes and `npm run format:check` is the non-mutating gate; the configuration covers `src/`, `test/`, the JSON configuration, the root Markdown and `docs/` except the append-only `docs/completed_plan.md`. `package-lock.json` is owned by npm and is outside the gate. The MIT `LICENSE` names Lucas Holik, 2026, and `package.json` carries the license, author and repository metadata. The README development section and the project specifics in `AGENTS.md` were updated. One `useConst` warning at `test/e2e.test.mjs:408` remains visible because that merged test may not be edited without the user's approval; warnings do not fail the gate.
2. Bundle packaging, installation and the drop-in row: version 0.1.0 declares `dsh.bundle.patch`, exports for the entry, locale, icon, patch and manifest, a `files` list and `engines.dsh` `>=0.2.2-rc.5 <0.3.0` (D-007). `cordis.patch.yml` inserts one `dsh-portal` row with `listeners: []` (D-004). `locale/en.json`, an original `icon.svg`, `docs/DETAIL.md` and `docs/preview.svg` provide the plugin manager card. `test/package.test.mjs` guards the manifest, exports, packed file list, patch, locale, icon, detail and preview without a YAML parser. The README replaces the incorrect id-only example with the install command, the by-id override, the manual `insert:` row, the bundled `dsh` path and the `/usr/local/bin/dsh` option.
3. B-001, B-002 and B-003: each regression test was written first and confirmed failing. A NUL byte in an IPv6 zone now raises a `ConfigError` naming `listeners[n].address` before any listener is registered; `proxy-connection` is in the shared hop-by-hop set for the HTTP and upgrade paths; and the cookie exchange deadline now bounds the response body drain and the `401` discard without discarding the cached cookie. The five new tests are recorded in `docs/bugs.md`.

Key decisions:

- D-002 and D-003: Biome is the single lint and format tool, pinned and development-only.
- D-005: the bundle is the installable shape and the manual `insert:` row remains the development and manual path; the row has no plugin manager card.
- D-007: `engines.dsh` declares the narrow tested range; the activation probe remains Phase 3.
- D-008: MIT, copyright Lucas Holik, 2026.
- D-006 holds: `dependencies` is empty and the default suite needs no DSH, internet or Biome install.

Install evidence (macOS, Node 26.12.1, DSH 0.2.2-rc.5, disposable `DSH_HOME=/tmp/dsh-portal-phase2`):

- `dsh --profile phase2 --from-default-profile web --dump-config` initialised a disposable profile from the shipped web template.
- `dsh plugin --profile phase2 add /Users/lucas/Dev/dsh-portal` exited 0; `$DSH_HOME/profiles/phase2/package.json` listed `dsh-portal` in `dsh.profile.bundles` after `@deepseek-ai/dsh-base` and `@deepseek-ai/dsh-web-app`.
- `dsh --profile phase2 --dump-config` showed the `# == dsh-portal` layer with `listeners: []`; an id-targeted override in the profile's `cordis.patch.yml` produced `# == dsh-portal, patched by ...` with the configured listener.
- Booting with `dsh --profile phase2 --host 127.0.0.1 --port 0 --no-open` and requesting the configured portal listener returned HTTP 200 with `id="root"` and one `__DSH_BOOT__` marker. The boot token was never printed, recorded or committed. The Host was stopped and the disposable profile removed. A reviewer repeated the install and boot against a separate disposable profile with the same result, and confirmed that the empty row binds only the Host web listener.
- A temporary `--patch` overlay outside the repository showed the manual `insert:` row in `--dump-config`; a relative inserted path resolved beside the overlay, matching the README. The overlay was deleted.
- `npm pack --dry-run` listed 13 files including the entry, patch, locale, icon, detail and preview. The icon and preview rendered at 36x36 and 640x300. The plugin manager card itself could not be rendered without browser control, so its visual display remains unverified; the installed metadata, exports and resources were checked.

Verification outcome:

- Default suite: `npm test` runs 101 tests, 100 pass, 0 fail, 1 skip (the opt-in end-to-end check, with the missing environment variables named), in about 0.6 seconds.
- `npm run lint` passes over 28 files with the one documented `useConst` warning; `npm run format:check` is non-mutating; `npm run typecheck` remains the D-001 placeholder; `git diff --check` is clean.
- B-001, B-002 and B-003 are fixed with their regression tests recorded in `docs/bugs.md`; `docs/edge_cases.md` marks E-016 and E-018 handled.
- Deferred to Phase 3: bind retry, the status surface, the source-address allowlist and the DSH compatibility probe. Phase 4 remains publishing, continuous integration, the compatibility matrix and the full security guidance. The plugin manager card's visual rendering and dark-theme preview remain unverified without browser control.

Post-retirement follow-up (approved by the user on 2026-12-12): `let payload` in `test/e2e.test.mjs` became `const payload`, clearing the one documented `useConst` warning. `npm run lint` is now warning-free over 28 files; all 101 tests still pass.

## Phase 3: Hardening

Built on `phase-3-hardening` in three reviewed parts, with the client panel reviewed through a required UI/UX pass. The plugin now recovers a listener that cannot bind, reports every listener's state in the existing GUI, restricts clients by source address, and fails activation with a named error when the Host contract changes. No runtime dependency was added; `net.BlockList` is a Node built-in.

1. Listener supervision, retry, self-proxy rejection and compatibility probe: new `src/listener.js` owns each listener's state (`starting`, `listening`, `retrying`, `failed`, `closed`), builds a fresh server per attempt and retries only `EADDRINUSE`, `EADDRNOTAVAIL`, `ENETDOWN`, `ENETUNREACH` and `EACCES` with indefinite exponential back-off from 1 s to a 30 s cap, resetting on success (D-011). New `src/compat.js` probes `ctx.webServer.getOrigin` and `ctx.connection.authenticatedUrl` before any effect and names the missing contract and tested DSH range without ever logging the tokenised URL (D-007). TLS material is read and validated once before the effect and reused across retries; a listener that targets the captured origin is refused with a `ConfigError` naming `listeners[n]`; disposal clears every timer, server and upgraded socket. Committed as `8159731`.
2. Source-address allowlist: new `src/allowlist.js` parses per-listener IPv4 and IPv6 literals and CIDRs with `net.BlockList`, normalises an IPv4-mapped remote to IPv4, keeps rules strictly per family so a broad IPv6 rule cannot admit an IPv4 client, and fails closed on a missing remote address (D-012). `src/config.js` rejects hostnames, zones, bad prefixes and an empty array with the field named. HTTP and upgrade paths both answer a short `403` before the proxy or origin sees the request; an omitted list keeps the previous allow-all behaviour. New `src/denied-sockets.js` tracks a denied upgrade socket so disposal destroys one a half-open peer still holds. The review found and fixed a socket leak on disposal and a cross-family matching hole before commit. Committed as `10967fa`.
3. Read-only status and allowlist panel: the Host registers an exact `/api/dsh-portal/status` route on the existing `/api` Fetch bridge when the seam exists (D-013), inside the listener effect and unregistered on disposal; the payload is the token-free supervisor snapshot including each configured `allow`. New `src/client.js` is a classic browser script that registers a lazy factory with id `dsh-portal` and a Portal listeners tab in `settings.plugins.tab`, renders each listener's target, state, last error (labelled as recovered when the listener is serving again) and allowlist with host theme tokens and the client locale, polls every five seconds while rendered, pauses while the tab is hidden, aborts a hung read, retains the last good snapshot with a stale note, and never writes DOM outside its component. The manifest gains `dsh.client` (`platform: web`, `immediately: true`, client locale and settings-plugins inject) and a `./client` export. The required UI/UX review found eight issues (recovered listener shown red, snapshot blanked by one failed read, weak refresh feedback, sub-threshold 12 px label contrast, hidden-tab polling, an unproven locale seat and copy), all fixed before commit. The third implementation attempt was rejected only because the panel's time assertion was not locale-portable; with the user's authorisation one test-only follow-up froze the clock and asserted the full lines, and was approved. Committed as `4f5350c` (code), `a50672a` (panel documentation and the locale-portable test fix) and the phase retirement commit.

Key decisions:

- D-011: indefinite exponential back-off, base 1 s, cap 30 s, reset on success, retrying only the five recoverable errno codes; other errors fail that listener only.
- D-012: a per-listener `allow` array of IPv4 or IPv6 literals and CIDRs, omitted means allow all, an empty array is a configuration error, and the socket remote address is used, never a forwarding header.
- D-010 C: the status surface is the read-only client panel; structured logs remain the fallback; there is no agent tool and no custom app.
- D-013: the panel reads an exact Fetch route on the existing `/api` bridge, polls while visible and retains the last snapshot; no dependency, codegen or new transport.
- D-006 holds: no runtime dependency, and the default suite needs no DSH, internet, browser or real tailnet.

Real Host evidence (macOS, Node 26.12.1, installed DSH 0.2.2-rc.5, disposable `DSH_HOME=/tmp/dsh-portal-phase3`, removed afterwards):

- `dsh --profile phase3 --from-default-profile web --dump-config` initialised a disposable profile; `dsh plugin --profile phase3 add /Users/lucas/Dev/dsh-portal` linked the checkout; an id-targeted override configured `127.0.0.1:3199`.
- With another process holding 3199, booting the Host and reading `/api/dsh-portal/status` after exchanging the launch token for the owner cookie returned `{"listeners":[{"address":"127.0.0.1","port":3199,"state":"retrying","lastError":{"code":"EADDRINUSE","message":"listen EADDRINUSE: address already in use 127.0.0.1:3199"}}]}` with `cache-control: no-store`.
- After the blocker was stopped the snapshot moved to `listening`, and a request through the listener returned the GUI (HTTP 200, `id="root"` and one `__DSH_BOOT__`).
- With `allow: ["127.0.0.1"]` the snapshot carried `"allow":["127.0.0.1"]`, an allowed request returned HTTP 200 and a spoofed `X-Forwarded-For` was ignored. A denied-source request could not be originated in this environment without adding a loopback alias; the denial paths are covered by the test suite.
- The Host page's module list included `dsh-portal/client.js` and the served bundle contained the module loader, the id and the `settings.plugins.tab` registration, so the installed client half is wired into the real GUI. The launch token was never printed, recorded or committed, and the disposable profile and logs were removed. The panel's rendered appearance, 390 px layout and light/dark themes were not checked in a browser, because no browser control is available; the visual check is reported unverified.

Verification outcome:

- Default suite: `npm test` runs 172 tests, 171 pass, 0 fail, 1 opt-in end-to-end skip with the missing environment variables named. The suite also passes under `LC_ALL=th_TH.UTF-8`, `fi_FI.UTF-8` and `ar_EG.UTF-8`.
- `npm run lint` is clean over 39 files, `npm run format:check` over 38, `npm run typecheck` remains the D-001 placeholder, and `git diff --check` is clean.
- B-006 (recovered listener shown broken, snapshot blanked by a failed read) and B-007 (locale-dependent time assertion) are fixed with their regression tests. E-024 to E-032 record the allowlist and panel edge cases as handled.
- Deferred to Phase 4: publishing, continuous integration, the DSH compatibility matrix and the full security guidance including tailnet ACL examples. The panel's visual rendering remains unverified, an origin that changes while the plugin is active is reported but not repaired (E-003), a healthy loopback listener with no `tailscale serve` front cannot be distinguished from a reachable one (E-014), an untrusted HTTPS origin remains unsupported (E-017), and a client abort during the cookie bootstrap (E-019) is still open.
