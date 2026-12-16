# Bugs

## Open

None.

## Fixed

### B-010. The merged Phase 6 failed the Compatibility workflow because the smoke edit check ran on the insert fallback

**Description**: pull request #8 merged Phase 6. The `Compatibility` workflow on `main` (run 49589916133) then failed in both blocking jobs, `Floor DSH` and `Supported DSH`. The GitHub runner had no pnpm, so `dsh plugin add` fell back to the manual insert row. The extended smoke then attempted its reversible listener edit, and the Host's configuration editor refused to edit a row added by that insert path with HTTP 409, `overridden`. The edit check had passed locally because the checkout installs as a bundle where pnpm is present.

**Steps to reproduce**: on `main` at `177e248`, run the `Compatibility` workflow; or remove pnpm from `PATH` and run the smoke helper against an installed disposable Host. The bundle install fails with `spawn pnpm ENOENT`, the helper falls back to the insert row, and the save is rejected with `the listener save was rejected (HTTP 409, overridden)`.

**Severity**: high (blocked the release gate and left `main` red after the phase merged; no data loss)

**Location**: `.github/workflows/compat.yml`; `user-scripts/host-smoke.mjs`, the `runSmoke` and `checkConfiguration` edit path

**Status**: fixed in the Phase 6 follow-up, Part 5. The `floor`, `supported` and `probe` jobs install pinned `pnpm@12.16.1` before the smoke, so the plugin installs as a bundle and the smoke requires the reversible edit. The helper keeps the no-pnpm fallback but skips only the reversible save and restore for an insert install, prints a token-free note, and reports `edit=skipped-insert`, never `edit=ok`; the manual insert-row limit is documented. Regression tests: `installs a pinned pnpm before the smoke helper in every Compatibility job` in `test/workflow.test.mjs`; `skips the reversible listener edit for an insert install without sending a save`, `still saves and restores listeners for an explicit bundle install` and `reports edit=ok only for a bundle install and the skipped edit for insert` in `test/host-smoke.test.mjs`.

### B-008. The release commit failed CI because the package test pinned the version

**Description**: `test/package.test.mjs` asserted that `package.json` version is exactly `0.1.0`. `user-scripts/release.mjs` ran the gates before `npm version`, then committed only `package.json` and `package-lock.json`. The release commit therefore carried a version that the merged test rejected, so `npm test` was red on the release commit locally and in CI even though every gate passed before the bump.

**Steps to reproduce**: on a clean `main`, run `user-scripts/release.sh 0.2.0` in a disposable clone; after the release commit, run `npm test`. It failed at the version assertion in `test/package.test.mjs`.

**Severity**: high (blocked a clean release; no data loss)

**Location**: `test/package.test.mjs` version assertion; `user-scripts/release.mjs` `runGates` and `bumpAndCommit`

**Status**: fixed in Phase 5, Part 3. `test/package.test.mjs` now asserts a strict `X.Y.Z` version and agreement with both lockfile version fields instead of the literal `0.1.0`. `user-scripts/release.mjs` runs the gates again after the version bump and before the release commit, and restores the two version files when the bump or a post-bump gate fails. Regression tests: `keeps a strict X.Y.Z version that agrees with the lockfile` in `test/package.test.mjs`; `leaves no release commit when the version bump fails`, `leaves no release commit when a gate fails after the version bump` and `a disposable release commit with a bumped version passes the post-bump checks` in `test/release.test.mjs`; the existing disposable-clone release test now expects the post-bump gates.

### B-009. Activation probed `webserver/entry-url` before the 0.3 token provider registered its listener

**Description**: on DSH 0.3.0-rc.2, Part 1 attempt 1 emitted `webserver/entry-url` during activation and threw `CompatibilityError` because the token provider registers its listener at the end of its asynchronous apply; the plugin failed to activate even though the provider was present. `0.2.2-rc.5` was unaffected.

**Steps to reproduce**: install the attempt 1 checkout into a disposable profile on `0.3.0-rc.2` and boot the Host; activation fails with `webserver/entry-url did not provide a non-empty entry URL`.

**Severity**: high (blocked activation on `0.3.0-rc.2`; fixed before the part committed, no data loss)

**Location**: `src/compat.js`, entry-URL resolution at activation

**Status**: fixed before Part 1 committed. The event resolver is lazy at the first cookie exchange, waits for the Host loader to settle and retries the emit once, and fails closed only if no entry arrives; the exchange deadline bounds the wait. Regression tests: `waits for the loader and emits webserver/entry-url once more` and `fails at resolver call time when webserver/entry-url contributes no usable entry URL` in `test/compat.test.mjs`, `resolves webserver/entry-url lazily after the loader settles at the first exchange` and `fails activation before any effect when neither entry-URL seam exists` in `test/index.test.mjs`; disposable-Host smoke passes on `0.2.2-rc.5` and `0.3.0-rc.2` (E-043).

### B-006. A recovered listener read as broken and a failed refresh blanked a good snapshot

**Description**: the status panel painted a `listening` listener's retained last error in red under "Last error", so a listener that had recovered still looked broken. A single failed poll or `404` replaced a good snapshot with the "portal is not active" copy, which is false for a transient blip and offered no next step.

**Steps to reproduce**: let a listener retry `EADDRINUSE` and then recover; open the panel. Then fail one poll after a good reading.

**Severity**: low (display only; no wrong state was acted on)

**Location**: `src/client.js`, the last-error and outcome rendering

**Status**: fixed before the part was committed, from the required UI/UX review. A retained error on a `listening` listener is labelled as recovered with a neutral colour, red is reserved for `retrying` and `failed`, and a failed read keeps the last snapshot with a stale note and its time. Regression tests: `shows a recovered listener with a neutral treatment and errors red only while failing`, `keeps the last good snapshot and marks it stale after a failed refresh` and `shows the no-listener and error copy only when there has never been a snapshot` in `test/client.test.mjs`.

### B-007. A panel test assumed a colon-separated time, so it failed under other locales

**Description**: the `Updated` and stale-note assertions parsed a `HH:MM` token. Under Thai the panel correctly renders `14:04 น.` and the assertion returned null, failing the suite; `LC_ALL=th_TH.UTF-8` gave 169 pass, 2 fail.

**Steps to reproduce**: run `npm test` with `LC_ALL=th_TH.UTF-8 LANG=th_TH.UTF-8`.

**Severity**: low (test portability, not a product defect)

**Location**: `test/client.test.mjs`, time assertions

**Status**: fixed before the part was committed. `withFixedNow` freezes the panel clock and the test compares the full `Updated` and stale lines against the same `Intl` call the panel uses, so separators, digit sets and a day-period suffix are covered. The suite passes under `th_TH`, `fi_FI` and `ar_EG`.

### B-001. A NUL byte in an IPv6 zone failed activation with a Node error instead of a ConfigError

**Description**: `resolveConfig` accepted an IPv6 zone containing a NUL byte. `server.listen` then threw `ERR_INVALID_ARG_VALUE`, so activation failed with a Node error that did not name the configuration field. Earlier listeners were still closed by the transactional teardown.

**Steps to reproduce**: configure `{ address: "fe80::1%\u0000", port: 3088 }` and activate the plugin.

**Severity**: low

**Location**: `src/config.js`, zone validation in `resolveAddress`

**Status**: fixed. The zone check rejects a NUL byte with a `ConfigError` whose `field` is `listeners[n].address`, before any effect is registered, and leaves the handling of `%`, empty zones and other invalid zones unchanged. Regression tests: `rejects a NUL byte in an IPv6 zone suffix` in `test/config.test.mjs` and `rejects a NUL byte in an IPv6 zone before registering an effect` in `test/index.test.mjs`.

### B-002. The cookie exchange timeout stopped at response headers

**Description**: `timeoutMs` covered the exchange request until response headers arrived. A response body that never ended kept its socket open indefinitely, and discarding the body of a `401` was likewise untimed.

**Steps to reproduce**: point the stub origin at a handler that sends `302` with `Set-Cookie` and then never ends the body, and call `getCookieHeader()`.

**Severity**: low (the origin is the local Host and normally ends a tiny redirect body)

**Location**: `src/cookie.js`, exchange and `401` drain

**Status**: fixed. `drainResponse` applies the exchange deadline to the response body in both the exchange and the `401` discard, destroys the response at the deadline, clears the timer on end, close or error, and does not hold the event loop open; the exchange still resolves from the headers and the cached cookie is kept. Regression tests: `bounds the exchange body drain and closes the origin socket` and `bounds the 401 body discard and closes the origin socket` in `test/cookie.test.mjs`.

### B-003. The de facto `Proxy-Connection` header was forwarded

**Description**: the hop-by-hop set omitted `proxy-connection`, so a client could send it to the loopback origin unless it also named it in `Connection`. It is not a standard header and the origin ignores it; the effect was cosmetic.

**Steps to reproduce**: send `Proxy-Connection: keep-alive` through the proxy and echo the origin's request headers.

**Severity**: low

**Location**: `src/proxy.js`, `HOP_BY_HOP_HEADERS`

**Status**: fixed. `proxy-connection` is in the shared hop-by-hop set, and the upgrade relay now relies on that set instead of deleting the header separately. Regression test: `drops the de facto Proxy-Connection header on the HTTP request path` in `test/proxy.test.mjs`.

### B-004. A client reset after a refused or failed upgrade could terminate the Host

**Description**: after the listener's `upgrade` event, Node removes its own socket `error` listener. The relay removed its pre-handshake guards before answering a non-101 refusal or a dial-failure `502`, leaving no `error` listener, so a client `ECONNRESET` on those paths became an unhandled `'error'` event and exited the process.

**Steps to reproduce**: point the relay at a stub origin that answers `404`, send an upgrade, and reset the client socket as soon as the refusal arrives.

**Severity**: high (fixed before the part was committed)

**Location**: `src/upgrade.js`, upgrade handler and pre-handshake guards

**Status**: fixed. One `error` absorber stays attached from the `upgrade` event until the socket closes. Regression tests: `does not leave a client reset after a refused handshake unhandled` and `does not leave a client reset after a dial failure unhandled` in `test/upgrade.test.mjs`.

### B-005. A client FIN during cookie resolution leaked the origin socket

**Description**: the pre-handshake abort guard watched only `destroyed`, so a client `end` while `session.authorize()` was pending left the socket half-open. The relay then dialled the origin and completed the `101`, but the client's `end` had already fired, so `relaySockets` never observed the abort and the origin socket stayed open.

**Steps to reproduce**: send an upgrade, half-close the client while the cookie session is resolving, then let the stub origin accept the handshake and inspect its socket.

**Severity**: high (fixed before the part was committed; socket leak)

**Location**: `src/upgrade.js`, pre-handshake abort handling

**Status**: fixed. A `clientAborted` flag fed by `end`, `close` and `error` prevents the dial and concludes the handshake, and a half-closed client socket is ended. Regression tests: `never dials the origin when the client half-closes while the session is pending` and `releases the origin socket when the client aborts during the dial` in `test/upgrade.test.mjs`.
