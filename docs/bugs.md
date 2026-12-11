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

None yet.
