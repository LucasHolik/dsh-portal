# Bugs

## Open

### B-001. A NUL byte in an IPv6 zone fails activation with a Node error instead of a ConfigError

**Description**: `resolveConfig` accepts an IPv6 zone containing a NUL byte. `server.listen` then throws `ERR_INVALID_ARG_VALUE`, so activation fails with a Node error that does not name the configuration field. Earlier listeners are still closed by the transactional teardown.

**Steps to reproduce**: configure `{ address: "fe80::1%\u0000", port: 3088 }` and activate the plugin.

**Severity**: low

**Location**: `src/config.js`, zone validation in `resolveAddress`

**Status**: open (found in the Part 1 review; no runtime impact unless the configuration contains a literal NUL)

### B-002. The cookie exchange timeout stops at response headers

**Description**: `timeoutMs` covers the exchange request until response headers arrive. A response body that never ends keeps its socket open indefinitely, and discarding the body of a `401` is likewise untimed.

**Steps to reproduce**: point the stub origin at a handler that sends `302` with `Set-Cookie` and then never ends the body, and call `getCookieHeader()`.

**Severity**: low (the origin is the local Host and normally ends a tiny redirect body)

**Location**: `src/cookie.js`, exchange and `401` drain

**Status**: open (found in the Part 2 review; harden in Phase 3)

### B-003. The de facto `Proxy-Connection` header is forwarded

**Description**: the hop-by-hop set omits `proxy-connection`, so a client can send it to the loopback origin unless it also names it in `Connection`. It is not a standard header and the origin ignores it; the effect is cosmetic.

**Steps to reproduce**: send `Proxy-Connection: keep-alive` through the proxy and echo the origin's request headers.

**Severity**: low

**Location**: `src/proxy.js`, `HOP_BY_HOP_HEADERS`

**Status**: open (found in the Part 3 review)

## Fixed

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
