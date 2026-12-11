# Phase 1 plan: proxy core

Scope: the plugin entry point, configuration, cookie bootstrap and the proxy itself, tested against a stub origin. Packaging is Phase 2. Each part is one coherent, reviewable diff.

Status values: `todo`, `in progress`, `done`.

## Part 1: Plugin skeleton and listener configuration

- **Complexity**: standard
- **Goal**: a loadable Host plugin that validates a `listeners` array and starts nothing until a listener is configured.
- **Changes**: `src/index.js` (entry, lifecycle), `src/config.js` (validation), `test/config.test.mjs`, `test/fixtures/` if needed.
- **Tests**: accepts a loopback listener without TLS; accepts a listener with a complete TLS pair; rejects a wildcard address, a missing address or port, a port outside 1 to 65535, a TLS pair with only one file, and two listeners sharing an address and port.
- **Acceptance criteria**: an invalid configuration fails with a message naming the offending field; a valid one starts every listener and disposes them on unload; no listener is started when the configuration is empty.
- **Existing tests affected**: none
- **Status**: done

## Part 2: Cookie bootstrap

- **Complexity**: standard
- **Goal**: obtain the owner cookie once from the Host's tokenised login URL and keep it fresh without clients ever seeing a token.
- **Changes**: `src/cookie.js`; tests against a stub origin that mimics the token exchange and `Set-Cookie`.
- **Tests**: the tokenised URL is requested exactly once while the cookie is valid; a `401` triggers one refresh and one retry; a second `401` is returned to the client rather than retried forever; a failed exchange reports a clear error. The listener-level refusal is exercised end-to-end in Part 3, where the proxy handler exists.
- **Acceptance criteria**: forwarded requests carry the owner cookie and never carry the client's own cookie; refresh is single-flight under concurrent requests.
- **Existing tests affected**: none
- **Status**: done
- **Follow-up**: add tests for the invalid-origin, unsupported-scheme and throwing-`authenticatedUrl` exchange branches (the reviewer checked them by hand); the exchange timeout covers headers only (B-002).

## Part 3: HTTP proxy and header rewriting

- **Complexity**: standard
- **Goal**: forward every method and body to the loopback origin, stream the response back, and rewrite the headers the origin's trust fence checks.
- **Changes**: `src/proxy.js`; tests against a stub origin that echoes headers and streams.
- **Tests**: `Host` and `Origin` are rewritten to the loopback origin; hop-by-hop headers are dropped; request and response bodies stream without buffering; a `text/event-stream` response reaches the client incrementally; a large upload and a multipart response survive intact.
- **Acceptance criteria**: no request header from the client can change the origin the proxy dials; chunked and content-length responses both pass; responses keep their status, content type and encoding.
- **Existing tests affected**: `test/index.test.mjs` two lifecycle tests assert the interim 503 body; their setup gains fake Host services and the assertions become proxied-response assertions. Approved by the user on 2026-12-11.
- **Status**: done
- **Follow-ups**: add a response-direction hop-by-hop drop test (the code drops them at `src/proxy.js` but only the request direction is asserted); drop the de facto `Proxy-Connection` header (B-003); consider avoiding the one outbound request a client abort can still send during cookie bootstrap or 401 refresh; `new URL` normalises dot segments, backslashes and `OPTIONS *` before forwarding (accepted, not separately tested).

## Part 4: WebSocket upgrade relay

- **Complexity**: high
- **Goal**: relay upgrade requests so the RPC channel works through the proxy.
- **Changes**: `src/upgrade.js`; tests with a stub WebSocket server.
- **Tests**: an upgrade completes with the expected subprotocol and status `101`; frames travel both ways; a client close, an origin close and a socket error each tear down both sides exactly once; a failed origin handshake is reported to the client.
- **Acceptance criteria**: the relay does no frame parsing; both sockets end when either ends; no listener leak after teardown.
- **Existing tests affected**: none
- **Status**: done
- **Follow-ups**: a client FIN that arrives while a non-101 refusal body is still streaming is not observed, because the refusal body is buffered by design; the client socket stays half-open until the trusted local origin ends or the listener is disposed (bounded, and `close()` releases it). `relaySockets` leaves its inert `once('error')` handlers on the destroyed sockets after teardown; harmless because the `tornDown` guard makes re-entry inert and no reference survives.

## Part 5: Native TLS listeners

- **Complexity**: standard
- **Goal**: serve HTTPS from a per-listener certificate and key, and refuse to fall back to HTTP.
- **Changes**: `src/index.js` (material diagnostics and server creation; the path-shape validation in `src/config.js` was complete in Part 1 and needed no change); `test/tls.test.mjs`; a second test-only fixture pair under `test/fixtures/`.
- **Tests**: an HTTPS listener completes a handshake and serves a request through the proxy; a missing, empty, unreadable, malformed or mismatched pair rejects that listener with an error naming the file or files and binds nothing; an HTTP listener and an HTTPS listener can run at the same time; plain HTTP cannot use the TLS port; the pair is read once, proved by rotating and deleting the files after activation and comparing the peer certificate fingerprint; a later TLS failure closes an earlier listener.
- **Acceptance criteria**: the certificate and key are read once and never re-read; no listener silently serves plain HTTP when TLS was configured.
- **Existing tests affected**: none
- **Status**: done
- **Follow-ups**: an encrypted private key is rejected with the key file named, but Node reports an unhelpful OpenSSL reason; there is no passphrase support by design, and E-013 records the wording. A chain file is validated against its first certificate, so leaf-first ordering is assumed and an intermediate-first bundle is rejected as a mismatch rather than with an ordering-specific message. The unreadable-key case is not separately tested; it shares the `readTlsFile` path with the tested unreadable certificate and missing key.

## Part 6: End-to-end verification against a real DSH Host

- **Complexity**: standard
- **Goal**: prove the proxy against the real GUI, and document how a user does the same.
- **Changes**: `test/e2e.test.mjs` (skips with a clear reason when no DSH Host is available), a README section with the verification steps.
- **Tests**: with a real Host, the GUI index loads through a loopback listener, a session is created over the unary RPC channel and confirmed by `session/list`, and the WebSocket mux opens the `$events` stream, receives its `ready` item and survives a seven-second Ping liveness window; without one, the test skips and names the missing environment variables.
- **Acceptance criteria**: the verified steps and their outcome are recorded in `docs/completed_plan.md`; the skip path is exercised in the default suite.
- **Existing tests affected**: none
- **Status**: done
- **Follow-ups**: the skip reason names only whichever variable is missing, so the README says "whichever is missing". The README commands use POSIX shell syntax with a note for Windows PowerShell. The liveness window assumes the Host's default two-second heartbeat. The check runs `session/create`, which writes a blank session, so the README requires a disposable `DSH_HOME`. No packaging shape is chosen: D-005 remains open.
