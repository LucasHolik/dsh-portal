# Edge cases

Statuses: `handled` (with the test that covers it), `not handled`, `needs decision` (with the decision ID). Phase 5 is complete: the plugin supports DSH 0.2.2-rc.5 through 0.3.x, retry, self-proxy rejection, the compatibility probe, the source-address allowlist and the read-only status page are approved. Phase 6 is complete and merged in pull request #8; it adds listener editing, the configuration route and the composer presence indicator. The follow-up installs pinned pnpm in the Compatibility smoke jobs and reports the no-pnpm insert fallback honestly. The Phase 6 entries below record the handled tests and the disposable-Host evidence from Part 4.

## Listener

### E-001. The configured port is already in use

**Situation**: another process holds the port when the Host starts.

**Expected behaviour**: the listener reports a clear error naming the address and port, and either retries with back-off or leaves the Host running without that listener.

**Status**: handled by `retries a held port and reaches listening once it is released` and `backs off exponentially, caps the delay and resets after a success` in `test/listener.test.mjs`, and by `logs a retrying listener, keeps the Host up and recovers without a restart` in `test/index.test.mjs` (Phase 3, Part 1). The first failure still logs one warning and the listener retries indefinitely, capped at 30 s per D-011; a non-retryable error marks only that listener `failed` (`a non-retryable failure marks only that listener as failed`).

### E-002. The address does not exist yet, for example a tailnet address before Tailscale is up

**Situation**: the Host starts before the network interface exists.

**Expected behaviour**: the listener retries instead of failing the Host boot.

**Status**: handled by the same retry path for `EADDRNOTAVAIL`, `ENETDOWN` and `ENETUNREACH` (D-011; Phase 3, Part 1). The listener stays `retrying` at the 30 s cap until the address appears, and the status snapshot keeps the last error so the panel can show why it is down.

### E-003. The Host restarts and picks a different loopback port

**Situation**: the origin the proxy captured at activation no longer exists.

**Expected behaviour**: the proxy discovers the new origin or refuses requests with a clear status instead of hanging.

**Status**: not handled. The captured origin is fixed at activation, so the proxy keeps dialling the old port; the status snapshot reports that the listener is still `listening`, because the bind is unaffected, and the Phase 3 panel reports listener state only. `docs/SECURITY.md` documents the `502`/`503` symptom and the Host-restart remedy.

### E-004. A wildcard address is configured

**Situation**: `address` is `0.0.0.0`, `::` or an equivalent mapped form.

**Expected behaviour**: configuration is rejected, matching the Host web server's own rule.

**Status**: handled by `rejects the wildcard address in every equivalent form` and `rejects bracketed addresses, including the bracketed wildcard` in `test/config.test.mjs` (Phase 1, Part 1).

### E-005. IPv6 literal formatting

**Situation**: a listener or origin is an IPv6 address.

**Expected behaviour**: the URL form carries brackets and the rewritten `Host` header is well formed.

**Status**: handled by `rewrites Host with brackets for an IPv6 loopback origin` in `test/proxy.test.mjs`.

### E-015. The same IPv6 literal is configured with and without a zone suffix

**Situation**: two listeners name the same address on one port, for example `::1` and `::1%lo0`, or `127.0.0.1` and `::ffff:127.0.0.1%lo0`.

**Expected behaviour**: duplicate detection ignores the zone and normalises the mapped form, so the configuration is rejected instead of leaving a listener unbound with `EADDRINUSE`. The trade-off is that two link-local listeners naming the same address on genuinely different interfaces are also rejected, which fails in the safe direction.

**Status**: handled by `rejects an IPv6 listener whose zone differs on the same port` and `rejects a zoned v4-mapped IPv6 listener that duplicates IPv4 on the same port` in `test/config.test.mjs`.

### E-016. A NUL byte appears in an IPv6 zone

**Situation**: the configured zone contains a NUL byte.

**Expected behaviour**: configuration is rejected with an error naming the field.

**Status**: handled by `rejects a NUL byte in an IPv6 zone suffix` in `test/config.test.mjs` and `rejects a NUL byte in an IPv6 zone before registering an effect` in `test/index.test.mjs` (Phase 2, Part 3). The zone check refuses the NUL byte before any listener is registered, so activation fails with a `ConfigError` naming the address field.

## Allowlist

### E-024. A client outside the listener's allowlist connects

**Situation**: a client reaches a listener whose `allow` list does not contain its source address, over HTTP or as a WebSocket upgrade.

**Expected behaviour**: the client is refused without the proxy or the origin seeing the request, and no socket or handle is left behind.

**Status**: handled by `enforces the allowlist on the HTTP path before the origin is contacted` in `test/proxy.test.mjs`, `answers a denied half-open upgrade with a raw 403 and closes the server side` in `test/upgrade.test.mjs`, the tracker cases in `test/denied-sockets.test.mjs` and the config cases in `test/config.test.mjs` (Phase 3, Part 2). A denied HTTP request gets a short `403`; a denied upgrade gets a raw `403` and the server closes its side. A peer that stays half-open cannot retain a server handle, because the socket is tracked and destroyed on disposal (`test/denied-sockets.test.mjs`).

### E-025. A broad IPv6 rule meets an IPv4 client, or an IPv4-mapped client arrives

**Situation**: a listener sets `allow: ["::/0"]`, or a client arrives as `::ffff:127.0.0.1`.

**Expected behaviour**: rules are family-specific, so an IPv6 rule never admits an IPv4 client, and a mapped client is treated as its IPv4 address.

**Status**: handled by `a broad IPv6 rule does not allow an IPv4 or mapped remote`, `a mapped remote address matches an IPv4 rule but no IPv6 rule` and `a mapped-space IPv6 rule does not match a normalised IPv4 remote` in `test/allowlist.test.mjs`, and by `an IPv6-only allowlist does not admit an IPv4 loopback client` in `test/proxy.test.mjs` (Phase 3, Part 2). An IPv4-mapped IPv6 entry whose prefix covers the mapped tail is normalised to IPv4; a shorter prefix stays an IPv6 rule and can never match a normalised IPv4 client.

### E-026. The remote address is missing or a forwarding header is present

**Situation**: the socket reports no remote address, or the client sends `X-Forwarded-For` or a similar header.

**Expected behaviour**: a configured allowlist fails closed on a missing address, and a forwarding header is never trusted.

**Status**: handled by `denies a missing or malformed remote address when a list is configured` in `test/allowlist.test.mjs` (Phase 3, Part 2). The guard in `src/index.js` reads only `socket.remoteAddress`; no header is consulted, which the code makes plain and no test needs to prove.

## Authentication

### E-006. The owner cookie expires while a client is connected

**Situation**: a request arrives with a stale injected cookie.

**Expected behaviour**: one refresh, one retry, and a clear failure if the retry also fails.

**Status**: handled by `execute refreshes once on 401 and retries with the new cookie` and `a second 401 is returned after exactly two sends and one refresh` in `test/cookie.test.mjs`, and by `refreshes once on 401 and retries a request without a body` and `passes a second 401 through after exactly one refresh` in `test/proxy.test.mjs`.

### E-007. Several requests arrive at once with a stale cookie

**Situation**: concurrent requests each observe a `401`.

**Expected behaviour**: a single refresh, with the others waiting for it rather than each starting a login. Overlapping refreshes share one exchange; a `401` that arrives after another request's refresh has completed starts a new exchange, which is harmless but not deduplicated.

**Status**: handled by `concurrent first calls share exactly one exchange`, `refresh exchanges again and concurrent refreshes share one exchange` and `refresh joins a bootstrap that is already in flight` in `test/cookie.test.mjs`.

### E-008. The client sends its own `Cookie` header

**Situation**: a browser or an attacker replays a cookie for the same origin.

**Expected behaviour**: the client's cookie is replaced, never merged, so only the proxy's cookie reaches the origin.

**Status**: handled by `authorize replaces every cookie header variant and preserves the rest` in `test/cookie.test.mjs` and `forwards the owner cookie and never a client cookie` in `test/proxy.test.mjs`.

## Proxying

### E-009. The client requests an upgrade on an unexpected path

**Situation**: a WebSocket upgrade arrives for a path the origin does not serve.

**Expected behaviour**: the origin's refusal is passed back and no socket is left open.

**Status**: handled by `passes a refused handshake back to the client and closes the socket` and `does not leave a client reset after a refused handshake unhandled` in `test/upgrade.test.mjs`. The refusal body is buffered so it can be written with a correct `content-length`; a client FIN during that short buffered read is not observed, and the socket is released when the origin ends or the listener is disposed.

### E-021. An upgrade client aborts while the handshake is still being prepared

**Situation**: a client half-closes, resets or disconnects while the cookie session is resolving or while the origin is being dialled.

**Expected behaviour**: no origin handshake is completed after the abort and no socket is left open.

**Status**: handled by `never dials the origin when the client half-closes while the session is pending`, `releases the origin socket when the client aborts during the dial`, `does not leave a client reset after a dial failure unhandled` and `tears both sockets down when the client resets the connection` in `test/upgrade.test.mjs` (Phase 1, Part 4). A denied upgrade follows the same rule: it is answered with a raw `403`, the server closes its side, and a half-open peer's socket is tracked and destroyed on disposal (Phase 3, Part 2).

### E-010. Server-sent events are buffered by the proxy

**Situation**: the GUI's event stream arrives as `text/event-stream`.

**Expected behaviour**: chunks reach the client as they are produced, with no compression added at the proxy.

**Status**: handled by `delivers text/event-stream events incrementally with no added encoding` and `streams the response to the client before the origin ends` in `test/proxy.test.mjs`.

### E-011. Large uploads and multipart responses

**Situation**: a file upload or a result with byte attachments passes through.

**Expected behaviour**: bodies stream in both directions without a size cap or an in-memory copy of the whole body.

**Status**: handled by `streams the request body without waiting for the client to finish` and `carries a multi-megabyte upload and a multipart response byte for byte` in `test/proxy.test.mjs`.

### E-012. The proxy is configured to point at itself

**Situation**: a listener address and port resolve to the proxy's own dial target.

**Expected behaviour**: configuration is rejected, so the Host cannot enter a request loop.

**Status**: handled for literal IPv4 and IPv6 addresses, their expanded and IPv4-mapped forms, bracketed origins and `localhost`, before any effect, by `rejects a listener that targets the captured origin before registering an effect` in `test/index.test.mjs` (Phase 3, Part 1). This includes a listener on the Host origin's own address and port: booting the Host on the listener's port, for example `--port 3088` with a `127.0.0.1:3088` listener, is refused at activation, so the README keeps the Host on `--port 0` and puts a stable port on the listener. Residual gap: an origin returned as a wildcard (`0.0.0.0` or `::`) or as a DNS name is not matched by the check, so such a listener would bind and then retry `EADDRINUSE` rather than fail activation. The current Host returns a literal loopback origin, so this is recorded rather than repaired.

### E-017. The Host origin itself serves HTTPS with a certificate Node does not trust

**Situation**: the Host web server runs with its own TLS certificate (for example a self-signed one), so `ctx.webServer.getOrigin()` returns an `https:` origin.

**Expected behaviour**: the plugin should reach the origin or report a clear incompatibility. Today the cookie exchange and the proxy use Node's default certificate verification, so a self-signed origin fails with a `CookieExchangeError` or a proxy `502`.

**Status**: not handled. The Phase 1 cookie exchange and the proxy use Node's default certificate verification, so a self-signed origin fails with a `CookieExchangeError` or a proxy `502`. Phase 1 assumes the default plain-HTTP loopback origin; the compatibility probe is D-007 and this can be revisited in Phase 3. `docs/SECURITY.md` documents the `502`/`503` symptoms and the unsupported-origin guidance.

### E-018. The de facto `Proxy-Connection` header arrives from the client

**Situation**: a client sends `Proxy-Connection`, which is not standard but is treated as hop-by-hop by convention.

**Expected behaviour**: the header is dropped like the other hop-by-hop headers.

**Status**: handled by `drops the de facto Proxy-Connection header on the HTTP request path` in `test/proxy.test.mjs` (Phase 2, Part 3). The header is in the shared hop-by-hop set, so both the HTTP proxy and the upgrade relay drop it.

### E-019. The client disconnects during the cookie bootstrap or 401 refresh

**Situation**: the client aborts while the session is waiting for the token exchange.

**Expected behaviour**: no origin request is made after the abort.

**Status**: not handled: one request may still be sent, because the proxy checks the destroyed response only after the session resolves. The request is harmless and the socket is torn down, but cancelling the exchange would be cleaner. `docs/SECURITY.md` explains that this path is not an access or session boundary.

### E-020. The client sends dot segments, backslashes or `OPTIONS *`

**Situation**: a request target such as `/a/../b`, `/a/%2e%2e/b`, `/a\b` or `OPTIONS *`.

**Expected behaviour**: the request still reaches the fixed loopback origin and cannot escape it; normalising the path is acceptable.

**Status**: handled by design: the proxy rebuilds the target from the `new URL` pathname and query, so the dial target is fixed, dot segments are normalised and `OPTIONS *` becomes `/*`. Not separately tested.

## Status panel

### E-027. The Settings tab is visited and then hidden

**Situation**: the user opens Portal listeners, then switches to another settings page or view. The settings shell may keep a visited section mounted while it is hidden or detached.

**Expected behaviour**: the panel stops polling while it is not rendered, and resumes when it is shown again.

**Status**: handled by `pauses polling while hidden, never overlaps reads, and aborts a hung read` and `skips a tick while the panel root is not rendered, and resumes when it is` in `test/client.test.mjs` (Phase 3, Part 3), and since Phase 6, Part 2 by `shares one interval and one in-flight read between the settings page and the indicator` and `skips a tick only while every subscriber root is unrendered, and resumes when one is rendered` in the same file. The page registers in `settings.section`, so the settings shell owns visibility. The shared store now checks `document.visibilityState` and whether any subscriber root has client rects; the five-second cadence and manual Refresh are unchanged.

### E-028. A status read hangs

**Situation**: the Host route does not answer, or answers after the panel has moved on.

**Expected behaviour**: a hung read is abandoned, a late result is discarded, and another read is never overlapped.

**Status**: handled by `pauses polling while hidden, never overlaps reads, and aborts a hung read` in `test/client.test.mjs` (Phase 3, Part 3), and since Phase 6, Part 2 by `shares one interval and one in-flight read between the settings page and the indicator` in the same file, which clears the interval and aborts a hung read on the last unmount. Each read has its own `AbortController` with a ten-second timeout and an in-flight guard; the shared store is the only reader.

### E-029. A refresh fails after a good reading

**Situation**: a poll or Refresh rejects, returns a `404` or returns malformed JSON after the panel already holds a snapshot.

**Expected behaviour**: the last good snapshot stays visible with a stale note and its time, not the "not active" copy, and nothing is announced as an error.

**Status**: handled by `keeps the last good snapshot and marks it stale after a failed refresh` and `shows the no-listener and error copy only when there has never been a snapshot` in `test/client.test.mjs` (Phase 3, Part 3). The no-snapshot `404` copy means no listener is configured or the Host lacks the Fetch seam; a non-404 failure with no snapshot has its own error copy. Since Phase 6, Part 2 the same retention lives in the shared store and the indicator shows the stale copy after a failed refresh.

### E-030. The slot injects no `t` function

**Situation**: the registration's locale seat is absent in a changed client shell.

**Expected behaviour**: the panel does not throw and blank the slot entry.

**Status**: handled by `falls back to the inline English dictionary when the slot injects no t` in `test/client.test.mjs` (Phase 3, Part 3), and since Phase 6, Part 2 by `renders the indicator through the injected translator` in the same file. The registration still declares the `locale` namespace; the fallback only prevents a crash.

### E-031. The active locale formats a time without a colon or with a day period

**Situation**: the client locale renders `14.04` (Finnish) or `14:04 น.` (Thai), or uses non-Latin digits such as `١٤:٠٤`.

**Expected behaviour**: the panel shows the correct locale time, and the test suite does not depend on the agent's own locale.

**Status**: handled by the exact frozen-clock assertions in `test/client.test.mjs` (Phase 3, Part 3), which compute the expected line with the same `Intl` call as the panel and pass under default, `th_TH`, `fi_FI` and `ar_EG`. Mutation checks reject `Updated undefined`, an empty time, a one-minute shift, a 12-hour format, a changed separator and a stripped Thai suffix.

### E-032. A listener recovers but keeps its last error

**Situation**: a listener retried, reached `listening`, and its snapshot still carries the earlier failure.

**Expected behaviour**: the panel labels the error as recovered and does not paint it red as if the listener were still failing.

**Status**: handled by `shows a recovered listener with a neutral treatment and errors red only while failing` in `test/client.test.mjs` (Phase 3, Part 3). Red is reserved for `retrying` and `failed`.

## Continuous integration

### E-033. A workflow step is disabled without removing it

**Situation**: someone adds a step-level `if: false`, `continue-on-error: true` or a redirecting `working-directory` to `.github/workflows/ci.yml`, so a gate still exists in the file but no longer blocks a merge.

**Expected behaviour**: the workflow contract test fails, so a gate cannot be neutered by a small edit.

**Status**: handled by `keeps every job and step from softening or redirecting a gate` in `test/workflow.test.mjs` (Phase 4, Part 2 fix), which rejects `if`, `continue-on-error` and `working-directory` at job and step level; adding `continue-on-error: true` to a step fails that test. Residual gaps: the parser requires the colon immediately after the key, so `if : false` or `"if": false` is not caught, and a later, more specific `.gitattributes` rule could override the LF pin while the LF test still passes. Both are recorded rather than repaired; the workflow and attribute files are short and reviewed.

### E-034. A Windows checkout materialises CRLF and exact-text assertions fail

**Situation**: the Windows runner checks out the repository with `core.autocrlf=true`, so `cordis.patch.yml`, the Markdown and the JavaScript arrive with CRLF. `test/package.test.mjs` compares an exact LF patch block and matches a detail image line ending in `\r`.

**Expected behaviour**: every platform checks out the text files with LF, so the same assertions pass without changing the merged tests.

**Status**: handled by the repository `.gitattributes` (Phase 4, Part 2 fix): `* text=auto eol=lf` pins LF for every text file and `*.bat text eol=crlf` keeps the Windows batch scripts native, applied on checkout. `pins LF for the repository and CRLF for the batch scripts` in `test/workflow.test.mjs` guards the rules and their order. The first Windows CI run failed before the fix; the next run is the proof.

### E-035. The helper's `--keep` flag leaves the Host credential file behind

**Situation**: `user-scripts/host-smoke.mjs --keep` retains the disposable directory for debugging on a failure. The Host writes its browser-session credential to `<work>/home/.credentials.yaml`.

**Expected behaviour**: the directory is removed on success and on failure; with `--keep` it is retained, but no secret is printed or committed.

**Status**: not handled. The credential file is never read, printed or recorded, and the helper tells the operator the directory was kept, but it does not remove or warn about `home/.credentials.yaml`. A kept directory is a local secret and must be deleted after debugging. Recorded from the Part 3 review; the default path removes every disposable directory. The helper's configuration-route checks keep the owner cookie in memory only and refuse to emit text carrying a token or cookie; covered by `collects each owner cookie pair and value as a secret`, `refuses to emit text carrying a token, a cookie header or a cookie value` and `refuses a configuration response that unexpectedly carries a secret` in `test/host-smoke.test.mjs` (Phase 6, Part 4).

### E-036. A `--dsh` path containing spaces on Windows needs a shell shim

**Situation**: a caller passes `--dsh "C:\Program Files\...\dsh.cmd"` on Windows. The helper sets `shell: true` for a `.cmd` shim but passes the path unquoted, so the spaced path can fail.

**Expected behaviour**: every invocation route accepts the installed CLI.

**Status**: not handled. `--dsh-prefix` resolves the CLI from an npm prefix and is the portable Windows route, and the workflows use it; a bare `--dsh` works without spaces. Recorded from the Part 3 review rather than repaired.

## Compatibility

### E-037. The newest published DSH removes the Host service the plugin needs

**Situation**: DSH `0.2.3-alpha.4` replaced `ctx.connection.authenticatedUrl` with a `HostConnectionHandle`; the tokenised entry URL is delivered by the `webserver/entry-url` event.

**Expected behaviour**: the plugin refuses to activate with a named compatibility error, the declared range excludes that release, and the compatibility probe records the break without gating pull requests.

**Status**: repaired in Phase 5, Part 1. `src/compat.js` now prefers `ctx.connection.authenticatedUrl` when present and otherwise resolves the tokenised entry URL from `webserver/entry-url`, lazily at the first exchange for DSH 0.3 (E-041, E-043). The declared range is now `>=0.2.2-rc.5 <0.4.0`; the Compatibility workflow has blocking `floor` and `supported` jobs plus the non-gating out-of-range probe (D-021).

### E-038. The CI runner has no pnpm, so the bundle install falls back

**Situation**: `dsh plugin add` forwards to pnpm. On a clean GitHub runner with an npm-installed DSH there is no pnpm, so the bundle install fails; locally with the desktop CLI it succeeds because that environment ships pnpm.

**Expected behaviour**: the smoke still installs the plugin and proves the Host paths, and reports which install shape it used.

**Status**: handled. The Compatibility workflow installs pinned `pnpm@12.16.1` in the floor, supported and probe jobs before the smoke helper, so the plugin installs as a bundle and the smoke still requires the reversible edit. The fallback remains for environments without pnpm; on an insert install the helper still checks the configuration read and invalid candidate, skips the reversible save and restore, prints a token-free note, and reports `edit=skipped-insert`, never `edit=ok`. Covered by `installs a pinned pnpm before the smoke helper in every Compatibility job` in `test/workflow.test.mjs`, and by `skips the reversible listener edit for an insert install without sending a save`, `still saves and restores listeners for an explicit bundle install` and `reports edit=ok only for a bundle install and the skipped edit for insert` in `test/host-smoke.test.mjs` (Phase 6 follow-up, Part 5). The README and `docs/RELEASING.md` still state that `dsh plugin add` forwards to pnpm and that pnpm is required for a bundle install.

### E-039. The e2e workflow cannot be dispatched before it is on the default branch

**Situation**: `.github/workflows/e2e.yml` uses `workflow_dispatch` and a schedule. GitHub resolves both against the default branch, so on `phase-4-release` the REST dispatch returns 404 even though the file exists on the branch.

**Expected behaviour**: the manual dispatch and the first scheduled run happen once the file is on `main`; until then the job is proved locally and by static review.

**Status**: closed for the dispatch path. `test/e2e.test.mjs` passed 4/4 locally against disposable Hosts for 0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2, the workflow is guarded by `test/workflow.test.mjs`, and the first real `e2e.yml` dispatch from `main`, run 49361996239, is green (recorded in `docs/completed_plan.md`); the weekly schedule now starts from `main`.

### E-041. The current DSH contributes no tokenised entry URL

**Situation**: on DSH 0.2.3 or 0.3, the token provider is absent, fails to load, or appends no entry for the Host origin when `webserver/entry-url` is emitted.

**Expected behaviour**: activation or the first cookie exchange fails with a named `CompatibilityError` that names `webserver/entry-url`; the plugin never falls back to a tokenless URL or quietly proxies unauthenticated requests.

**Status**: handled by `src/compat.js` and `src/cookie.js` (Phase 5, Part 1). Legacy `ctx.connection.authenticatedUrl` is preferred; otherwise the resolver emits `webserver/entry-url`, selects a non-empty entry preferring `dsh web`, waits for the loader and emits once more, and fails closed with a `CompatibilityError` naming `webserver/entry-url` when no entry arrives. The cookie exchange deadline bounds the wait, and a compatibility failure is answered `503` on both the HTTP and upgrade paths. Tests: `fails at resolver call time when webserver/entry-url contributes no usable entry URL`, `fails when the webserver/entry-url emitter throws without leaking a tokenised URL` and `waits for the loader and emits webserver/entry-url once more` in `test/compat.test.mjs`; `fails activation before any effect when neither entry-URL seam exists` and `resolves webserver/entry-url lazily after the loader settles at the first exchange` in `test/index.test.mjs`; `a compatibility failure from the resolver rejects and the session can retry`, `an asynchronous compatibility failure rejects and the session can retry` and `the exchange deadline bounds a pending resolver and starts no late exchange` in `test/cookie.test.mjs`; `answers 503 when the resolver reports a compatibility failure` in `test/proxy.test.mjs` and `test/upgrade.test.mjs`. Disposable-Host smoke passed on 0.2.2-rc.5 and 0.3.0-rc.2. The tokenised URL is proved once when available and never logged, stored or attached to an error.

### E-042. The client settings slot moves again

**Situation**: a future DSH removes `settings.section` or stops mounting `@deepseek-ai/dsh-client-ui-settings-general`.

**Expected behaviour**: the panel registers in the successor slot or is reported missing; it never throws, blanks another settings page, or writes outside its component.

**Status**: handled for the current range in Phase 5, Part 2. The page registers in `settings.section` through `@deepseek-ai/dsh-client-ui-settings-general` with id `portal`, order 30 and the Portal listeners label, and the panel renders with no props. `cordis_inspect` on the running 0.3.0-rc.2 client confirmed the slot exists and its catalog states Settings shows every entry while the Plugins page also shows the registering bundle row; a served-module check on a disposable 0.3.0-rc.2 profile found the module listed in `__DSH_BOOT__` and the served batch containing the `settings.section` registration. Tests: `registers and disposes the settings.section page and renders it with no props` in `test/client.test.mjs`, the inject assertion in `test/package.test.mjs` and the Settings copy assertion in `test/docs.test.mjs`. The client cannot report a missing slot to the Host log, so a future removal remains a compatibility risk covered by CI and the user's visual check; the rendered appearance remains unverified without the owner's browser.

### E-043. The 0.3 token provider registers its entry-URL listener after plugin activation

**Situation**: DSH 0.3's `@deepseek-ai/dsh-host-authentication-token` registers its `ctx.on('webserver/entry-url', ...)` listener near the end of its asynchronous apply, so a plugin activated earlier sees the event return no entries.

**Expected behaviour**: activation succeeds once a structural seam exists, the event resolver runs lazily at the first cookie exchange, and a genuine absence still fails closed with a named `CompatibilityError` naming `webserver/entry-url` instead of proxying without a token.

**Status**: handled by the lazy event resolver and loader wait in `src/compat.js`, with the exchange deadline in `src/cookie.js`; covered by `waits for the loader and emits webserver/entry-url once more` in `test/compat.test.mjs` and `resolves webserver/entry-url lazily after the loader settles at the first exchange` in `test/index.test.mjs`. Attempt 1 failed the disposable-Host smoke on 0.3.0-rc.2 before this fix; attempt 2 passed the smoke on 0.2.2-rc.5 and 0.3.0-rc.2.

### E-044. A future non-`dsh web` entry provider contributes a tokenless URL

**Situation**: the resolver accepts the first non-empty `webserver/entry-url` entry when no `dsh web` entry is present. Today only the token provider listens.

**Expected behaviour**: the plugin never proxies without an owner cookie; a non-token entry URL makes the exchange fail closed rather than opening access.

**Status**: not handled beyond fail-closed exchange, recorded from the Part 1 review. The resolver still prefers `dsh web`; if a future DSH release adds another entry provider, the selection rule needs a new decision.

### E-045. The out-of-range compatibility probe has no release to test

**Situation**: every published DSH release satisfies `engines.dsh`; on 2026-12-14 the newest is `0.3.0-rc.2` and no published release is above the range.

**Expected behaviour**: the non-gating probe records that no out-of-range release exists and completes without installing or booting DSH; the blocking `floor` and `supported` jobs still prove the range.

**Status**: handled by the probe's `none` convention and the workflow's guarded install and smoke steps. Tests: `selects the newest published release above the supported range, or none` and `prints none and exits 0 when the probe has no out-of-range release` in `test/host-smoke.test.mjs`; `selects the floor and supported DSH for the blocking jobs and probes above the range`, `skips the probe install and Host smoke when no out-of-range release exists` and `records the probe version, outcome and token-free failure reason` in `test/workflow.test.mjs`. The probe remains the only tolerant job.

### E-046. A future 0.4 pre-release satisfies the `<0.4.0` upper bound

**Situation**: DSH matches `engines.dsh` with `semver.satisfies(..., { includePrerelease: true })`, so a published `0.4.0` pre-release sorts below `0.4.0` and satisfies `>=0.2.2-rc.5 <0.4.0`.

**Expected behaviour**: the helper mirrors the DSH resolver; the blocking `supported` job would select and test the newest 0.4 pre-release, while a stable `0.4.0` is outside the range and the non-gating probe records it. The range should be revisited with a new decision before the 0.4 line stabilises.

**Status**: recorded rather than repaired; the behaviour matches the DSH resolver and the helper test `matches the DSH resolver by admitting pre-releases inside the range bounds` in `test/host-smoke.test.mjs`. Supporting the 0.4 line is not claimed.

## Listener configuration editing

### E-048. The Host has no configuration editor or no plugin entry

**Situation**: the profile lacks the `config-editor` row from `dsh-base`, the plugin is applied directly in a test or embedding, or `ctx.fiber.entry` is absent.

**Expected behaviour**: the plugin stays active with its listeners as configured, the settings page stays read-only and names the reason, and no save is written. A missing editor must not fail activation or fall back to editing the patch by hand.

**Status**: handled by `reports distinct read-only reasons when the editor or the plugin entry is missing` and `maps an override, a vanished entry and an activation failure to safe errors` in `test/config-route.test.mjs` (Phase 6, Part 1), and by `enters edit mode with a loading state and renders the labelled listener form` and `shows distinct read-only reasons and configuration read failures beside the read-only view` in `test/client.test.mjs` (Phase 6, Part 3). GET returns `canEdit: false` with `missing-editor` or `missing-entry`, POST refuses with `unavailable`, and activation stays active; the page names the reason and keeps the read-only view usable. The smoke helper's configuration read rejects an absent route and a read-only result with its reason, covered by `refuses an absent configuration route and a read-only surface with its reason` in `test/host-smoke.test.mjs` (Phase 6, Part 4).

### E-049. The bundle's default configuration has no listeners

**Situation**: the installed row still has `listeners: []` under D-004.

**Expected behaviour**: no listener, proxy, session or TLS file read starts. When the Host has the Fetch seam, the status and edit routes exist so the owner can add the first listener from Settings; without the seam the plugin stays no-effect as today. The empty status is reported as not configured, not as a route failure.

**Status**: handled by `registers the configuration route beside the status route and answers GET`, `an empty configuration registers both routes without probing and checks the Host on save`, `saves the first listener from an empty configuration after the structural check` and `does not register the configuration route or an effect without the Fetch seam` in `test/config-route.test.mjs`, and by `an empty configuration registers the status and configuration routes when the Fetch seam exists` in `test/status.test.mjs` (Phase 6, Part 1). The empty state starts no listener, proxy, cookie session or TLS read; `test/index.test.mjs` keeps its no-seam empty case. The indicator maps an empty list to `Portal not configured` (`maps each shared status view to the indicator label, detail and colour tone`), and the editor shows its empty state (`removing the last listener confirms inline, saves an empty list and shows the empty editor state`). Part 4 also proved on the three disposable Hosts that an empty configuration answered GET with `listeners: []` and `canEdit: true`, accepted the first listener, and could be cleared again to an empty list with the routes still answering.

### E-050. A higher layer overrides the row

**Situation**: a home patch on `0.3.0-rc.2` or a command-line overlay supplies the configuration, or the profile patch is not the layer `configEditor` writes.

**Expected behaviour**: the save is handled only by `configEditor`. On `0.3.0-rc.2` a home override may be updated in the home patch; on `0.2.2-rc.5` and `0.2.3-alpha.4` the override is rejected and the file is left unchanged. The form shows a distinct override message and never bypasses the higher layer or writes the patch itself.

**Status**: handled by `maps an override, a vanished entry and an activation failure to safe errors` in `test/config-route.test.mjs` (Phase 6, Part 1), which maps the editor's higher-layer refusal to the distinct `overridden` error without bypassing the higher layer, and by `gives distinct copy and next steps for override, conflict and activation failures` and `offers Reload after a conflict and loads the newer configuration without overwriting it` in `test/client.test.mjs` (Phase 6, Part 3). The form shows the override copy and a Reload next step. Part 4 proved the branch live on disposable Hosts: on `0.3.0-rc.2` a home-patch override was updated in `$DSH_HOME/cordis.patch.yml` while the profile patch stayed unchanged; on `0.2.2-rc.5` and `0.2.3-alpha.4` the same save returned 409 with the overridden result and left the profile patch unchanged.

### E-051. Two tabs or profiles edit the same row

**Situation**: one form loaded the listener array, another owner changes it, and the first form saves.

**Expected behaviour**: the form sends its loaded baseline; the Host rejects the stale save with a conflict instead of silently overwriting the newer configuration. The form offers a reload and keeps the draft visible. File writes remain serialised by `configEditor`.

**Status**: handled by `refuses a stale baseline and a concurrent change` in `test/config-route.test.mjs` (Phase 6, Part 1), which rejects a stale baseline before the editor call and rechecks the baseline inside the change function, and by `gives distinct copy and next steps for override, conflict and activation failures`, `offers Reload after a conflict and loads the newer configuration without overwriting it`, `maps Host field errors back to inputs or the listener card and keeps the draft` and `reports a restart conflict and reloads the newer configuration without saving again` in `test/client.test.mjs` (Phase 6, Part 3). The form sends its baseline, keeps the draft after rejection and offers Reload without overwriting the newer configuration.

### E-052. A save restarts the plugin while clients are connected

**Situation**: an ordinary field is saved, the plugin restarts, portal clients briefly lose their connections and the status route is absent during the gap.

**Expected behaviour**: the form warns that saving restarts the Portal, shows a restarting state, re-reads the configuration and status, and only reports success once the saved listeners are present. A lost POST response is resolved by re-reading the configuration, not by assuming failure. The settings page on the Host origin survives the restart; portal clients may reconnect.

**Status**: handled by `shows the local save-triggered restarting state until the status route reports again` and `keeps the restarting state when a read was already in flight` in `test/client.test.mjs` (Phase 6, Part 2), and by `enters the shared restarting state after a save and recovers when the listeners report again`, `reports a bounded restart timeout and points to the Host log`, `keeps the restarting state when a second save starts while a read is in flight`, `treats a lost save response as saved when a re-read finds the saved listeners`, `reports an unconfirmed outcome and keeps the draft when a lost response cannot be verified` and `reports a restart conflict and reloads the newer configuration without saving again` in the same file (Phase 6, Part 3). The form warns of the restart, enters the shared restarting state and re-reads configuration and status with a bounded timeout; the overlapping-save review note is fixed and covered. Part 4 proved the live sequence on the three disposable Hosts: a changed save persisted, the plugin restarted and the status route reported `listening` again, and an in-flight POST through a listener lost its response while the Host-origin configuration re-read returned the new listeners. E-065 records the recovery-tick race, which was not observed there.

### E-053. A save removes the last listener or rebinds an endpoint

**Situation**: the owner removes a listener, clears the list, changes an existing address or port, or changes TLS settings.

**Expected behaviour**: a destructive confirmation names the affected endpoints and the restart impact; cancelling changes nothing. Saving the empty list leaves the plugin active with its routes but no listener, so the indicator reports not configured and the owner can add a listener again. Clients on removed or old endpoints disconnect.

**Status**: handled by `confirms a rebind inline and sends the save only after confirmation`, `confirms a listener removal and saves the remaining listeners`, `confirms a TLS change and omits tls when the toggle is off`, `removing the last listener confirms inline, saves an empty list and shows the empty editor state` and `tracks dirty state, shows unsaved changes and discards the draft on Cancel` in `test/client.test.mjs` (Phase 6, Part 3), together with the empty-configuration route tests in `test/config-route.test.mjs` (Part 1). Cancelling sends no request, and saving an empty list leaves the plugin active with its routes so the indicator reports not configured. Part 4 proved the live restart on the three disposable Hosts: an in-flight POST through the listener was reset as the plugin restarted, and the listener and its routes returned after the restart; the Host-origin save returned normally. The rendered confirmation remains part of the owner's visual check.

### E-054. TLS material is invalid or changes after validation

**Situation**: the certificate or key is missing, unreadable, malformed or mismatched, or the files change between the save validation and the activation.

**Expected behaviour**: the save is rejected with a field-aware message naming the certificate and key, with no fallback to plain HTTP. `configEditor` restores the prior file when activation fails, and the form keeps the draft and shows the rejection.

**Status**: handled by `rejects invalid candidates with field errors and never calls the editor` and `maps an override, a vanished entry and an activation failure to safe errors` in `test/config-route.test.mjs` (Phase 6, Part 1), and by `requires both TLS paths and moves focus to the first invalid field`, `maps Host field errors back to inputs or the listener card and keeps the draft` and `gives distinct copy and next steps for override, conflict and activation failures` in `test/client.test.mjs` (Phase 6, Part 3). Invalid, missing and mismatched TLS pairs are rejected with field-keyed errors before the editor is called, `src/validate.js` is the shared validation used by activation and saves, and the form keeps the draft and shows the rejection. Part 4 proved rollback live on the three disposable Hosts by changing the TLS key between the route's pre-validation and the plugin activation: the save answered 422 with `activation-failed`, the previous configuration remained in place and the listener returned to `listening`.

### E-055. A save response is lost or the owner double-submits

**Situation**: the POST fails after the write, the connection drops during the restart, or the owner activates Save twice.

**Expected behaviour**: one request is in flight at a time. After an ambiguous outcome the client re-reads the configuration; if the saved listeners are present it treats the save as successful, otherwise it reports that the outcome could not be confirmed and keeps the draft. It never retries automatically while a request is pending.

**Status**: handled by `treats a lost save response as saved when a re-read finds the saved listeners`, `reports an unconfirmed outcome and keeps the draft when a lost response cannot be verified`, `re-reads the configuration after a malformed server error instead of claiming failure`, `does not trust a save response with a wrong media type and confirms by re-reading` and `does not send a second save while one request is in flight` in `test/client.test.mjs` (Phase 6, Part 3). One request is in flight at a time, and an ambiguous outcome is resolved by re-reading before the form reports success or an unconfirmed result. Part 4 proved the lost-response path live through a portal listener on all three releases: the POST response was reset by the restart and the re-read confirmed the saved listeners.

### E-056. A client edits the configuration through a portal listener

**Situation**: the owner opens Settings through a listener instead of the Host origin and saves.

**Expected behaviour**: the route is reachable because the `/api` bridge admits the owner session and the proxy presents the owner cookie. Such a client already holds owner-level access. The security guide states the boundary plainly; the plugin adds no second authentication layer and cannot distinguish a direct owner from a proxied owner without a new trust seam.

**Status**: handled by the write-path section in `docs/SECURITY.md` (Phase 6, Part 1), which states that the route sits behind the same `/api` fence, that a client reaching a listener already holds owner-level access, and that the plugin cannot distinguish a direct owner from a proxied owner without a new trust seam. Part 4 proved on all three disposable Hosts that a listener client could GET the configuration with `canEdit: true` and POST a reversible change without a cookie; the restart reset the POST response, and the re-read confirmed the saved listeners before the restore.

### E-057. The form has unsaved changes when the page is left or an external edit lands

**Situation**: the owner navigates away, switches settings sections, closes the page, or another tab changes the row.

**Expected behaviour**: dirty state is visible, Cancel discards the draft, unmounting does not save, and a stale baseline is caught on the next save. The owner is never surprised by an automatic write.

**Status**: handled by `tracks dirty state, shows unsaved changes and discards the draft on Cancel`, `leaving edit mode or unmounting with an unsaved draft never saves and does not retain the draft`, `offers Reload after a conflict and loads the newer configuration without overwriting it` and `maps Host field errors back to inputs or the listener card and keeps the draft` in `test/client.test.mjs` (Phase 6, Part 3). Dirty state is visible, Cancel discards, leaving or unmounting never saves, and a stale baseline is caught on the next save.

### E-058. The allowlist loses its last rule

**Situation**: the owner removes the final `allow` rule in the form.

**Expected behaviour**: the form shows `All addresses` and saves by omitting `allow`. It never sends `allow: []`, which the configuration validator rejects.

**Status**: handled by `saves the edited listeners with the baseline, omits an empty allowlist and adds a TLS listener` in `test/client.test.mjs` (Phase 6, Part 3), which shows `All addresses` and saves by omitting `allow`; the form has no path that sends `allow: []`.

### E-059. The listener form is long or the viewport is 390 px

**Situation**: there are several listeners or many allow rules, with long IPv6 addresses and TLS paths, on a phone-sized screen.

**Expected behaviour**: fields stack, the action row wraps, long values wrap without horizontal scrolling, labels and errors stay associated, and focus remains visible. The layout is checked in the owner's browser.

**Status**: partly handled by `styles the listener editor with host theme tokens and never calls native confirm` in `test/client.test.mjs` (Phase 6, Part 3), which checks the narrow-width field stacking, wrapping and action-row rules. Part 4's source review checked host theme tokens, narrow-width stacking, wrapping and accessible wiring. The rendered 390 px layout in light and dark themes needs a browser and remains unverified for the owner's visual check.

### E-066. The row comes from a manual insert item

**Situation**: the plugin was loaded with a manual `insert:` row in the profile's `cordis.patch.yml` (the development install shape) rather than installed as a bundle. The Host's configuration editor refuses to edit a row added by that insert path and answers HTTP 409 with the overridden result.

**Expected behaviour**: the page must not bypass the Host or write the profile patch itself. A save from the edit form is refused with the overridden result, the form keeps the draft and offers the reload next step, and the documentation says to change that row's `config` in the profile patch by hand. The smoke helper must not claim that an insert row was edited.

**Status**: handled by the existing `maps an override, a vanished entry and an activation failure to safe errors` in `test/config-route.test.mjs` and `gives distinct copy and next steps for override, conflict and activation failures` in `test/client.test.mjs` (Phase 6, Part 1 and Part 3), and by `skips the reversible listener edit for an insert install without sending a save` and `reports edit=ok only for a bundle install and the skipped edit for insert` in `test/host-smoke.test.mjs` (Phase 6 follow-up, Part 5). The README, detail page and security guide state that the edit form covers bundle installs only and that a manual insert row is changed in the profile patch.

## Chat presence indicator

### E-060. The composer dock slot is missing or moves in a future DSH

**Situation**: a Host does not declare `conversation.composer.dock`, or a later release removes or renames it.

**Expected behaviour**: the indicator does not render and nothing throws. The Settings page still works, and the code does not fall back to DOM access or another plugin's slot.

**Status**: handled by `registers the indicator in the composer dock with no props and disposes it with its slot` and `leaves the indicator absent when the composer dock slot never fires` in `test/client.test.mjs` (Phase 6, Part 2). The indicator registers through `ctx.slots.inject('conversation.composer.dock', ...)` with id `portal` and order 2, and a later removal remains a compatibility risk covered by the optional injection. Part 4 found the client module in the served boot graph on all three releases and the served conversation module declaring the slot.

### E-061. The Settings page and the indicator are both mounted

**Situation**: the owner has Settings open while a chat session shows the composer dock, or more than one session view is mounted.

**Expected behaviour**: one shared status store owns one interval and one in-flight read. The second consumer does not start another request. Polling pauses while the document is hidden or no subscriber is rendered, resumes when one is, and clears the timer and aborts a read when the last subscriber unmounts.

**Status**: handled by `shares one interval and one in-flight read between the settings page and the indicator`, `skips a tick only while every subscriber root is unrendered, and resumes when one is rendered` and `registers the indicator in the composer dock with no props and disposes it with its slot` in `test/client.test.mjs` (Phase 6, Part 2). The second consumer shares the snapshot, interval and in-flight read; unmounting the last consumer clears the timer and aborts a hung read.

### E-062. The indicator has no documented way to open Settings

**Situation**: the owner expects the indicator to open the Portal listeners page.

**Expected behaviour**: the indicator is not a Settings link. Clicking it only toggles its local listener popup; it does not read the Settings DOM, replace the shipped settings launcher or publish a navigation API. No documented client API exposes that action today.

**Status**: handled by `renders the indicator as an accessible toggle without touching the Settings DOM or navigation APIs` and `registers the indicator in the composer dock with no props and disposes it with its slot` in `test/client.test.mjs` (Phase 7, Part 1 and follow-up Part 2). The indicator is a button that toggles a local listener dialog without fetching or navigating, and the tests reject Settings DOM lookup, the launcher, `openSettings` and the navigation APIs. The rendered appearance remains unverified without browser control.

### E-063. Listeners are in a mixture of states

**Situation**: one listener is listening and another is retrying or failed, every listener is retrying or failed, or the list is empty.

**Expected behaviour**: the indicator distinguishes active (at least one listening, none failing), partly active (at least one listening plus a retrying or failed listener), unavailable (none listening), not configured (empty list) and loading or starting. The opened details give the listener count and each listener's address, port and state; its label and tone never call the portal active merely because a listener exists.

**Status**: handled by `maps each shared status view to the indicator label and colour tone`, `opens one listener with its singular count and bracketed IPv6 endpoint in the dialog`, `shows the plural listener count and every IPv4 and IPv6 endpoint and state` and `reports zero listeners in the dialog after a successful empty reading` in `test/client.test.mjs` (Phase 7, Part 1 and follow-up Part 2). Loading, active, partly active with one listening plus one retrying, all retrying or failed, zero listeners, status unavailable and restarting each map to their own label and tone; the opened dialog names each endpoint and state, and zero listeners is shown only after a successful reading.

### E-064. The status route is unavailable while the plugin is absent or restarting

**Situation**: the plugin has not loaded, the Host has no Fetch seam, or a save has restarted the plugin and the route is momentarily absent.

**Expected behaviour**: with no prior snapshot, the indicator shows status unavailable rather than not configured or active, and its details say they are not available yet. After a save it shows restarting until the route returns and does not present the old listeners as current. A transient failure after a good reading keeps the last snapshot, with the stale note in its opened details, as the settings page already does.

**Status**: handled for the client states by `maps each shared status view to the indicator label and colour tone`, `says listener details are not available in the dialog while loading`, `says listener details are not available in the dialog when the first reading fails or is missing`, `keeps the last-good listener details in the dialog with the stale wording after a failed refresh`, `does not present old listeners as current while restarting`, `shows the local save-triggered restarting state until the status route reports again` and `keeps the restarting state when a read was already in flight` in `test/client.test.mjs` (Phase 7, Part 1 and follow-up Part 2). A status read that was in flight when a local save started is aborted, and only a later successful read clears restarting. The save UI that triggers the restart is Part 3. Part 4's live restart sequence left the status route reporting `listening` again on all three releases.

### E-067. Holding Space or Enter repeats the indicator toggle

**Situation**: the owner holds Space or Enter on the focused status line instead of pressing it once.

**Expected behaviour**: one activation opens or closes the popup once; a held key should not flip it repeatedly.

**Status**: handled by `toggles once from Enter or Space and suppresses repeated keydown activation` in `test/client.test.mjs` (Phase 7 follow-up, Part 2). The first Enter or Space keydown prevents the native button click and toggles once. A repeated keydown still prevents the native click but does not toggle again. The reviewer verified that the old native-only path repeated on Enter in Chromium and that the test fails if the repeat guard or its ordering regresses.

### E-068. The declared floor lacks the document portal standard prop

**Situation**: on `0.2.2-rc.5` the renderer supplies no `useDocumentPortal` standard prop, though the composer dock and its statistics popup exist.

**Expected behaviour**: the listener popup still opens through a supported document portal rather than disappearing or falling back to an inline region.

**Status**: handled by `renders through the shared react-dom portal into the body on the floor-shaped path` and `renders the dialog through the document portal with unique ids and anchor names` in `test/client.test.mjs` (Phase 7 follow-up, Part 2). The indicator calls `createPortal` from the shared `react-dom` baseline for every release, as the floor's own statistics popup does, and no longer depends on `useDocumentPortal`. The reviewer verified that `0.2.2-rc.5` seeds `react-dom` in its platform modules.

### E-069. Keyboard opening leaves another statistics dialog open

**Situation**: a DSH context percentage statistics dialog is open and the owner activates the status line with Enter or Space, without a pointer press.

**Expected behaviour**: the other dialog would close on the outside activation, leaving only the Portal popup.

**Status**: not handled, noted by the second Phase 7 reviewer. Suppressing the native click for the trigger's own keyboard toggle means the statistics dialog's capture click dismissal does not run, so both non-modal dialogs can remain open. Pointer opening still closes the statistics dialog through its outside pointerdown handler. The impact is low and no data or configuration changes.

## Operations

### E-013. TLS material is missing or mismatched

**Situation**: `certFile` and `keyFile` do not belong together, are empty or are unreadable.

**Expected behaviour**: that listener refuses to start and the error names the file; no fallback to plain HTTP.

**Status**: handled by `rejects a missing certificate or key file, naming it, and binds nothing`, `rejects an empty certificate or key file, naming both files, and binds nothing`, `rejects an unreadable certificate file, naming it, and binds nothing`, `rejects malformed PEM material, naming the offending file, and binds nothing` and `rejects a key that does not match the certificate, naming both files, and binds nothing` in `test/tls.test.mjs` (Phase 1, Part 5). An encrypted private key is rejected with the key file named; there is no passphrase support by design, and Node's OpenSSL reason is unhelpful. Whitespace-only material gets the parse diagnostic naming the file rather than the "empty" wording.

### E-022. A TLS certificate chain is ordered intermediate first

**Situation**: `certFile` holds a chain whose first certificate is not the leaf, so the private key does not match it.

**Expected behaviour**: the listener refuses to start rather than serving a broken chain.

**Status**: handled by the same mismatch path, which refuses activation and names both files. The error does not explain the ordering, because validation compares the key against the first certificate and assumes leaf-first PEM, as documented by the Host web server. Covered by `rejects a key that does not match the certificate, naming both files, and binds nothing` in `test/tls.test.mjs`.

### E-023. TLS material is rotated or removed after activation

**Situation**: the certificate and key files are replaced or deleted while a listener is running.

**Expected behaviour**: the listener keeps serving the material it read once at activation; a restart is required to pick up new material.

**Status**: handled by `serves the activated certificate after the files are rotated and removed` and `reads TLS material once at activation and reuses it across a retry` in `test/tls.test.mjs` (Phase 1, Part 5; Phase 3, Part 1). The tests compare the peer certificate fingerprint after each step and would fail if the listener re-read the files.

### E-014. Tailscale is running but `serve` is not configured

**Situation**: the plugin listens on loopback, and nothing forwards to it.

**Expected behaviour**: the README explains the symptom; the status surface, when it exists, reports that the listener is up and unreachable from the network.

**Status**: not handled. The Phase 3 panel reports listener state only, so a healthy loopback listener with no `serve` front remains indistinguishable from a reachable one; the README and `docs/SECURITY.md` explain the symptom and the `tailscale serve status` and ACL checks.

## Release

### E-040. A release rerun meets an unusual tag state

**Situation**: a rerun of an already-cut release finds that `vX.Y.Z` exists only on `origin` alongside later local commits, or that a local tag with that name points at a non-commit object.

**Expected behaviour**: the helper recognises the already-cut release, creates no second commit or tag, never force-pushes or moves a pushed tag, and refuses a tag that does not name the release commit.

**Status**: partly handled by `user-scripts/release.mjs` (Phase 4, Part 4). A remote-only tag is fetched and verified, and the helper refuses a tag whose commit subject is not `Release X.Y.Z` or whose commit is not an ancestor of `HEAD`; a rerun after later commits reports the release and deliberately leaves those commits unpushed. A local tag on a non-commit object is not caught by the taken-tag check, because `rev-parse tag^{commit}` fails and the helper treats it as absent; the run then stops when tag creation fails, after the version commit. The operator inspects the tag and recovers by hand. Recorded from the Part 4 review; no path rewrites history and none force-pushes.

### E-047. A nested `node --test` inherits `NODE_TEST_CONTEXT` and runs zero tests

**Situation**: the disposable release-commit proof in `test/release.test.mjs` runs the real suite from inside the outer test process; an inherited `NODE_TEST_CONTEXT=child-v8` makes the nested Node test runner report zero tests and exit 0.

**Expected behaviour**: the proof runs the real tests and cannot pass vacuously.

**Status**: handled in `test/release.test.mjs` by deleting `NODE_TEST_CONTEXT` from the proof's child environment and preventing recursion with `DSH_PORTAL_RELEASE_PROOF_CHILD`; test name `a disposable release commit with a bumped version passes the post-bump checks`.

## Restart recovery

### E-065. A recovery tick lands before the old instance is disposed

**Situation**: after a confirmed save restarts the plugin, the form re-reads the configuration and status; a tick may reach the old plugin instance, whose running listener array still shows the configuration that was replaced on disk.

**Expected behaviour**: the form should keep waiting for the new instance instead of presenting a false restart conflict. If the real Host sequence makes this race visible, the recovery check needs a way to distinguish the old reading from a genuine external edit.

**Status**: recorded rather than handled, and verified in Phase 6, Part 4. The recovery compares the configuration GET with the saved listeners and treats any mismatch as a conflict, with `reports a restart conflict and reloads the newer configuration without saving again` in `test/client.test.mjs` covering the branch. On disposable Hosts for `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`, a Host-origin save returned after the new instance was active and the listener-route save that lost its response was followed by an immediate re-read that returned the new listeners; no tick saw the old instance. A future Host that answers from the old instance would still show the restart conflict, so the fallback remains.
