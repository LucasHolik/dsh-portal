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
