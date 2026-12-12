# Phase 3 plan: hardening

Scope: make listener failures recoverable and visible, add an optional source-address allowlist, and probe the Host contract at activation. No runtime dependencies are added. Bind retry, the status surface and the allowlist are the three parts; the compatibility probe shares Part 2 with the status surface. A conditional Part 4 adds the client panel when the status surface is chosen as a GUI panel. The phase fits the three-part session cap with the read-only status tool; choosing the client panel as well needs a second session.

Decisions: D-011 (retry policy) and D-012 (allowlist shape) are closed in [decisions.md](decisions.md). D-010 (status surface) is open; the plan works with the read-only tool, and a conditional Part 4 covers the client panel.

Status values: `todo`, `in progress`, `done`.

## Part 1: Listener supervision, retry and self-proxy rejection

- **Complexity**: standard
- **Goal**: a listener that cannot bind retries with back-off instead of only logging a warning, reports its state, and stops cleanly on disposal; a listener that would proxy to the Host itself is rejected at activation.
- **Changes**: new `src/listener.js` with a supervisor that owns each listener's state (`starting`, `listening`, `retrying`, `failed`, `closed`), creates a fresh server per attempt, schedules retries, and exposes a status snapshot. `src/index.js` uses the supervisor, reads TLS material once before the retry loop and reuses it, runs the self-proxy check against the captured origin before any effect, and logs state transitions through `ctx.logger`. The retry delays are internal options so tests can use short values; they are not plugin configuration.
- **Tests**: a held port produces `retrying`, then `listening` once the port is released; a non-retryable error becomes `failed` without crashing the Host; disposal during a retry clears the timer and closes the server; TLS material is read once at activation and a retry never re-reads the files; a listener targeting the captured origin is rejected with a `ConfigError` naming `listeners[n]` and registers no effect; logs name the address, port, state and error code and contain no token or cookie. Add `test/listener.test.mjs` and new cases in `test/index.test.mjs` and `test/tls.test.mjs`. Do not edit existing tests.
- **Acceptance criteria**: a bind failure no longer leaves a dead listener for the rest of the process; disposal leaves no timer, server or open handle; the Host stays up on every listener failure; the self-proxy check runs before any effect; the read-once TLS guarantee survives retries; the default suite stays fast and uses no real tailnet or DSH.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: D-011 is closed: indefinite exponential back-off, base 1 s, cap 30 s, reset on success, retrying `EADDRINUSE`, `EADDRNOTAVAIL`, `ENETDOWN`, `ENETUNREACH` and `EACCES`; other errors fail that listener only. The status snapshot is the input to Part 2.

## Part 2: Status surface and DSH compatibility probe

- **Complexity**: standard
- **Goal**: report every listener's current state through a read-only status surface that works even when a listener is retrying or failed, and fail activation with a clear message when the Host contract has changed.
- **Changes**: new `src/status.js` for the status snapshot and new `src/tool.js` for a read-only `dsh_portal_status` tool registered on `ctx.tools`. The tool returns each listener's address, port, TLS flag, state, attempt count, last error code and next retry time; it returns no token, cookie or tokenised URL. The tool uses a raw JSON Schema definition and `ctx.tools.register`, so no `@deepseek-ai/dsh-tools` import or runtime dependency is added; register it inside `ctx.inject(['tools'], ...)` so the plugin still activates without the tools service and falls back to logs. New `src/compat.js` probes `ctx.webServer.getOrigin` and `ctx.connection.authenticatedUrl` before any effect: both services and methods must exist, `getOrigin()` must return a valid `http:` or `https:` URL, and `authenticatedUrl(origin)` must return a non-empty string. Failures raise a named compatibility error that names the missing contract and the tested DSH range, never the tokenised URL. The config error still wins when the configuration is invalid.
- **Tests**: the tool registers once, returns all five listener states from a fake supervisor, includes the error code and retry timing, exposes no token or cookie, and is unregistered on disposal; a valid fake context passes the probe; a missing service, a non-function method, a throwing `getOrigin`, an invalid or unsupported origin, a throwing `authenticatedUrl` and an empty return each fail with the named compatibility error and start no listener; an invalid configuration still reports a `ConfigError`; an `https:` origin is accepted by the probe. Add `test/status.test.mjs`, `test/compat.test.mjs` and new cases in `test/index.test.mjs`. Do not edit existing tests.
- **Acceptance criteria**: the status tool is the documented way to inspect listeners from the agent and reports retrying and failed states; it is read-only and leak-free; the probe names the missing Host contract and the tested DSH range; no token or tokenised URL reaches a log, error or tool result; the plugin still works on DSH 0.2.2-rc.5; `engines.dsh` is unchanged.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: D-010 is open. The read-only tool is the default; register it through `ctx.inject(['tools'], ...)` so the plugin still activates without the tools service and falls back to logs. If D-010 chooses the client panel, add Part 4; the panel ships in the same bundle (`dsh.client` and a `./client` export), loads in the existing Web GUI, needs a client module, a slot and a Host-to-client data path, and can display the allowlist. No custom DeepSeek app is needed. E-017 (an untrusted HTTPS origin) remains a limitation: the probe accepts the URL, and the proxy still fails on an untrusted certificate.

## Part 3: Source-address allowlist

- **Complexity**: high (security-sensitive)
- **Goal**: an optional per-listener allowlist that rejects clients whose socket address is outside a configured set of IPv4 or IPv6 addresses and CIDRs, on both the HTTP and upgrade paths, without changing the default allow-all behaviour.
- **Changes**: `src/config.js` validates an optional `allow` array on each listener: each entry is a literal IP or a CIDR, the prefix is in range for the family, hostnames and IPv6 zones are rejected, and an empty array is a `ConfigError` naming `listeners[n].allow[m]`. New `src/allowlist.js` parses the entries with `net.BlockList`, normalises an IPv4-mapped IPv6 remote address to IPv4, and decides whether a socket is allowed; it fails closed when an allowlist is configured and the remote address is missing. `src/index.js` wraps the HTTP and upgrade handlers with the guard; a denied HTTP request gets a short `403`, a denied upgrade gets a raw `403` and the socket closes, and the origin sees no request. A listener without `allow` keeps today's allow-all behaviour.
- **Tests**: config accepts literals and CIDRs in both families and rejects hostnames, zones, bad prefixes and an empty array with the field name; IPv4 and IPv6 exact and CIDR matches allow; other addresses are denied with no origin request; an IPv4-mapped remote matches an IPv4 rule; the upgrade path returns `403`; a missing remote address fails closed; a listener without `allow` still accepts every client; an existing proxy or upgrade test is not edited. Add `test/allowlist.test.mjs` and new cases in `test/config.test.mjs`, `test/proxy.test.mjs`, `test/upgrade.test.mjs` and `test/index.test.mjs`.
- **Acceptance criteria**: the allowlist is opt-in and per listener; the default behaviour is unchanged; the check uses the socket remote address and never a client-supplied forwarding header; denied clients reach neither the proxy nor the origin; HTTP and upgrade paths both enforce it; no dependency is added because `net.BlockList` is a Node built-in; the README documents the shape, the 403, the fail-closed rule and the fact that the listener remains the security boundary.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: D-012 is closed: a per-listener `allow` array of IPv4 or IPv6 literals and CIDRs, omitted means allow all, an empty array is a config error. This is the only high-complexity part; only one subagent route exists, so implementers and reviewers inherit the session model. The allowlist is defence in depth, not a replacement for tailnet ACLs. Do not trust `X-Forwarded-For`. An allowlist on a loopback listener is mostly redundant but allowed. If D-010 chooses the client panel, Part 4 displays the configured allowlist read-only.

## Part 4 (conditional): Read-only status and allowlist panel

- **Complexity**: high
- **Goal**: show listener state and the configured allowlist in the existing DSH Web GUI, read-only, with no custom app.
- **Changes**: `package.json` gains a `dsh.client` section (`platform`, `immediately`, `inject`) and a `./client` export; a new client module registers a lazy factory in a slot that allocates space, for example a settings or sidebar panel, and renders the status snapshot and the allowlist with host theme tokens and the client locale service. A small Host-to-client data path exposes the same status registry and allowlist; use the existing remote or wire-view seam after inspecting it, not a new transport. The Part 2 tool and the panel share `src/status.js`. No `@deepseek-ai/dsh-client-ui-primitives` import, no iframe and no DOM outside the component.
- **Tests**: the data path returns the same snapshot as the tool, includes the allowlist, and contains no token, cookie or tokenised URL; the client module registers and disposes cleanly; a manual UI check in a disposable profile confirms that the panel appears, reads correctly in light and dark themes at 390 px, and shows a retrying and a failed listener. If browser control is unavailable, report the visual check unverified. The default suite stays browser-free.
- **Acceptance criteria**: the panel appears after a normal bundle install with no custom app; it is read-only and shows each listener's state, last error and configured allowlist; it uses theme tokens and the client locale; disposal removes the registration; no secret is exposed.
- **Existing tests affected**: none
- **Status**: todo (only if D-010 chooses the client panel or the tool plus panel)
- **Notes**: D-010 must choose the panel. The panel is the largest piece; it needs a UI review through a subagent per the dsh-doc verification reference. The allowlist display is read-only; editing stays in the profile patch. The phase then has four parts and needs two sessions.

## Phase verification

For every part, run `npm test` quietly, `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check`. The default suite must not need DSH, the internet or a real tailnet; retry tests use injected short delays, and allowlist tests use loopback addresses. No existing test is edited; new cases are added.

After the parts in scope are approved, run the real Host check on a disposable `DSH_HOME` and disposable profile: install this checkout, configure a listener on a held port, release it and confirm the retry reaches `listening`, call `dsh_portal_status` through the agent and confirm the state, and configure a loopback allowlist and confirm an allowed request succeeds. If Part 4 is in scope, open the panel and check the listener state and allowlist. Record the token-free commands and outcome in `docs/completed_plan.md`.

Then update `ARCHITECTURE.md`, `docs/decisions.md`, `docs/bugs.md` and `docs/edge_cases.md`, tick the parts off, commit and push with `Phase 3, part N: <short description>`, open a pull request to `main`, and ask the user for explicit approval to merge. Do not merge it.

## Deferred and open edge cases

- E-019 (a client abort during the cookie bootstrap or `401` refresh) is not in the rough plan for Phase 3; review it for Phase 4.
- E-003 (the Host origin changes while the plugin is active) is reported by the status surface but not repaired; the Host restart restarts the plugin.
- E-014 (Tailscale is running but `serve` is not configured) cannot be detected from the listener; the README and the status surface report the listener state only.
- E-017 (an untrusted HTTPS origin) remains; the probe accepts a valid `https:` origin and the proxy still uses Node's default trust.
- `engines.dsh` stays `>=0.2.2-rc.5 <0.3.0`; widen it only after testing a newer DSH release, with a new decision entry.
