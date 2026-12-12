# Phase 3 plan: hardening

Scope: make listener failures recoverable and visible, add an optional source-address allowlist, and probe the Host contract at activation. The status surface is a read-only client panel in the existing Web GUI (D-010), not an agent tool, so the plugin needs no model-facing surface. No runtime dependencies are added. The phase has three parts: retry and the compatibility probe, the allowlist, then the panel. The panel is the largest piece and may need a second session.

Decisions: D-010 (read-only panel), D-011 (retry policy) and D-012 (allowlist shape) are closed in [decisions.md](decisions.md).

Status values: `todo`, `in progress`, `done`.

## Part 1: Listener supervision, retry, self-proxy rejection and compatibility probe

- **Complexity**: standard
- **Goal**: a listener that cannot bind retries with back-off instead of only logging a warning, reports its state, and stops cleanly on disposal; a listener that would proxy to the Host itself is rejected at activation; a changed Host contract fails activation with a clear message.
- **Changes**: new `src/listener.js` with a supervisor that owns each listener's state (`starting`, `listening`, `retrying`, `failed`, `closed`), creates a fresh server per attempt, schedules retries, and exposes a status snapshot. `src/index.js` uses the supervisor, reads TLS material once before the retry loop and reuses it, runs the self-proxy check against the captured origin before any effect, and logs state transitions through `ctx.logger`. New `src/compat.js` probes `ctx.webServer.getOrigin` and `ctx.connection.authenticatedUrl` before any effect: both services and methods must exist, `getOrigin()` must return a valid `http:` or `https:` URL, and `authenticatedUrl(origin)` must return a non-empty string; failures raise a named compatibility error that names the missing contract and the tested DSH range, never the tokenised URL. The config error still wins when the configuration is invalid. The retry delays are internal options so tests can use short values; they are not plugin configuration.
- **Tests**: a held port produces `retrying`, then `listening` once the port is released; a non-retryable error becomes `failed` without crashing the Host; disposal during a retry clears the timer and closes the server; TLS material is read once at activation and a retry never re-reads the files; a listener targeting the captured origin is rejected with a `ConfigError` naming `listeners[n]` and registers no effect; a valid fake context passes the probe, while a missing service, a non-function method, a throwing `getOrigin`, an invalid or unsupported origin, a throwing `authenticatedUrl` and an empty return each fail with the named compatibility error and start no listener; an invalid configuration still reports a `ConfigError`; an `https:` origin is accepted by the probe; logs and the status snapshot name the address, port, state and error code and contain no token or cookie. Add `test/listener.test.mjs`, `test/compat.test.mjs` and new cases in `test/index.test.mjs` and `test/tls.test.mjs`. Do not edit existing tests.
- **Acceptance criteria**: a bind failure no longer leaves a dead listener for the rest of the process; disposal leaves no timer, server or open handle; the Host stays up on every listener failure; the self-proxy check runs before any effect; the read-once TLS guarantee survives retries; a changed Host contract fails activation with a message naming the missing contract; the default suite stays fast and uses no real tailnet or DSH.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: D-011 is closed: indefinite exponential back-off, base 1 s, cap 30 s, reset on success, retrying `EADDRINUSE`, `EADDRNOTAVAIL`, `ENETDOWN`, `ENETUNREACH` and `EACCES`; other errors fail that listener only. The status snapshot is the input to Part 3. The probe runs after configuration validation and before any effect.

## Part 2: Source-address allowlist

- **Complexity**: high (security-sensitive)
- **Goal**: an optional per-listener allowlist that rejects clients whose socket address is outside a configured set of IPv4 or IPv6 addresses and CIDRs, on both the HTTP and upgrade paths, without changing the default allow-all behaviour.
- **Changes**: `src/config.js` validates an optional `allow` array on each listener: each entry is a literal IP or a CIDR, the prefix is in range for the family, hostnames and IPv6 zones are rejected, and an empty array is a `ConfigError` naming `listeners[n].allow[m]`. New `src/allowlist.js` parses the entries with `net.BlockList`, normalises an IPv4-mapped IPv6 remote address to IPv4, and decides whether a socket is allowed; it fails closed when an allowlist is configured and the remote address is missing. `src/index.js` wraps the HTTP and upgrade handlers with the guard; a denied HTTP request gets a short `403`, a denied upgrade gets a raw `403` and the socket closes, and the origin sees no request. A listener without `allow` keeps today's allow-all behaviour. The status snapshot gains each listener's configured allowlist for the panel in Part 3.
- **Tests**: config accepts literals and CIDRs in both families and rejects hostnames, zones, bad prefixes and an empty array with the field name; IPv4 and IPv6 exact and CIDR matches allow; other addresses are denied with no origin request; an IPv4-mapped remote matches an IPv4 rule; the upgrade path returns `403`; a missing remote address fails closed; a listener without `allow` still accepts every client; an existing proxy or upgrade test is not edited. Add `test/allowlist.test.mjs` and new cases in `test/config.test.mjs`, `test/proxy.test.mjs`, `test/upgrade.test.mjs` and `test/index.test.mjs`.
- **Acceptance criteria**: the allowlist is opt-in and per listener; the default behaviour is unchanged; the check uses the socket remote address and never a client-supplied forwarding header; denied clients reach neither the proxy nor the origin; HTTP and upgrade paths both enforce it; no dependency is added because `net.BlockList` is a Node built-in; the README documents the shape, the `403`, the fail-closed rule, the single-device case and the fact that the listener remains the security boundary.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: D-012 is closed: a per-listener `allow` array of IPv4 or IPv6 literals and CIDRs, omitted means allow all, an empty array is a config error. A literal such as `100.101.102.103` allows one device; a CIDR such as `100.64.0.0/10` allows the tailnet range. This is a high-complexity part; only one subagent route exists, so implementers and reviewers inherit the session model. The allowlist is defence in depth, not a replacement for tailnet ACLs. Do not trust `X-Forwarded-For`. Behind `tailscale serve`, the plugin sees `127.0.0.1` for every client, so the allowlist cannot distinguish devices there; the README must say so.

## Part 3: Read-only status and allowlist panel

- **Complexity**: high (client UI and security-sensitive display)
- **Goal**: show each listener's state, last error and configured allowlist in the existing DSH Web GUI, read-only, as part of a normal bundle install with no custom app.
- **Changes**: `package.json` gains a `dsh.client` section (`platform`, `immediately`, `inject`) and a `./client` export; a new client module registers a lazy factory in a slot that allocates space, for example a settings or sidebar panel, and renders the status snapshot and allowlist with host theme tokens and the client locale service. A small Host-to-client data path exposes the status registry from Part 1 and the allowlist from Part 2; use the existing remote or wire-view seam after inspecting it, not a new transport. No `@deepseek-ai/dsh-client-ui-primitives` import, no iframe and no DOM outside the component. The panel is read-only; editing stays in the profile's `cordis.patch.yml`.
- **Tests**: the data path returns the same snapshot as the registry, includes the allowlist, and contains no token, cookie or tokenised URL; the client module registers and disposes cleanly; a manual UI check in a disposable profile confirms that the panel appears, reads correctly in light and dark themes at 390 px, and shows a retrying and a failed listener. If browser control is unavailable, report the visual check unverified. The default suite stays browser-free.
- **Acceptance criteria**: the panel appears after a normal bundle install with no custom app; it is read-only and shows each listener's state, last error and configured allowlist; it uses theme tokens and the client locale; disposal removes the registration; no secret is exposed; the plugin still works when the client module is absent, for example in a headless profile.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: D-010 is closed as C: the panel is the status surface, with structured logs kept as the fallback, and there is no agent tool. The panel is the largest piece and needs a UI review through a subagent per the dsh-doc verification reference. It may need a second session; if so, stop after Part 2 and continue with Part 3 in the next session. The panel is part of the bundle, so installation is unchanged.

## Phase verification

For every part, run `npm test` quietly, `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check`. The default suite must not need DSH, the internet, a browser or a real tailnet; retry tests use injected short delays, and allowlist tests use loopback addresses. No existing test is edited; new cases are added.

After the three parts are approved, run the real Host check on a disposable `DSH_HOME` and disposable profile: install this checkout, configure a listener on a held port, release it and confirm the retry reaches `listening`, open the panel and confirm the state, and configure a loopback allowlist and confirm the panel shows it and an allowed request succeeds. Record the token-free commands and outcome in `docs/completed_plan.md`.

Then update `ARCHITECTURE.md`, `docs/decisions.md`, `docs/bugs.md` and `docs/edge_cases.md`, tick the parts off, commit and push with `Phase 3, part N: <short description>`, open a pull request to `main`, and ask the user for explicit approval to merge. Do not merge it.

## Deferred and open edge cases

- E-019 (a client abort during the cookie bootstrap or `401` refresh) is not in the rough plan for Phase 3; review it for Phase 4.
- E-003 (the Host origin changes while the plugin is active) is reported by the panel but not repaired; the Host restart restarts the plugin.
- E-014 (Tailscale is running but `serve` is not configured) cannot be detected from the listener; the panel and README report the listener state only.
- E-017 (an untrusted HTTPS origin) remains; the probe accepts a valid `https:` origin and the proxy still uses Node's default trust.
- `engines.dsh` stays `>=0.2.2-rc.5 <0.3.0`; widen it only after testing a newer DSH release, with a new decision entry.
