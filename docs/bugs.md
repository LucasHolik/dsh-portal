# Bugs

## Open

None.

## Fixed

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
