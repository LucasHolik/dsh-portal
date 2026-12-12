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
