# Architecture

## Current state

Phase 1 (proxy core) is in progress on `phase-1-proxy-core`. Parts 1 to 5 landed: the plugin validates configuration, starts one HTTP or HTTPS listener per configured entry, exchanges the Host's tokenised login URL for the owner cookie, proxies every HTTP request to the loopback origin with rewritten `Host`/`Origin`, streamed bodies and one cookie refresh on `401`, and relays WebSocket upgrades byte for byte with the same header rewriting. TLS listeners validate and read their certificate and key once at activation, name the offending file on failure and never fall back to HTTP. The GUI's RPC channel can connect through the proxy. The end-to-end check against a real Host (Part 6) remains.

## Repository layout

| Path | Purpose |
|---|---|
| `README.md` | What the project is and how to use it |
| `AGENTS.md` | How agents work in this repository |
| `CLAUDE.md` | One line, `@AGENTS.md`, so Claude-based tools load the same instructions |
| `ARCHITECTURE.md` | This file: map of the code as it is today |
| `src/` | Plugin source: entry point, configuration, and the proxy modules as they land |
| `test/` | `node:test` suites, plus `test/fixtures/` for test-only TLS material |
| `docs/` | Plans, decisions, bugs, edge cases and the documentation templates |
| `user-scripts/` | Cross-platform helper scripts for install, build, test and run |

## Host contract

The plugin runs as a DeepSeek Harness Cordis Host plugin, exporting `apply(ctx, config)` and declaring `inject = ['webServer', 'connection']`. It will use two services that the Web bundle already provides:

- `ctx.webServer.getOrigin()` returns the live loopback origin, so the plugin follows whichever port the Host chose instead of needing one pinned in configuration.
- `ctx.connection.authenticatedUrl(url)` returns a tokenised login URL for that origin. The plugin exchanges it once for the owner cookie and injects that cookie on forwarded requests, so clients never hold a token.

Both are documented in the installed DSH package (`docs/subsystems/web-server.md`); the second is the helper the Web app itself uses for its startup URL line.

## Module map

| Module | Responsibility |
|---|---|
| `src/index.js` | Plugin entry: configuration, Host services, listener lifecycle, HTTP/HTTPS server creation, TLS pair validation and diagnostics |
| `src/config.js` | Listener validation: concrete address, port range, wildcard rejection, TLS pair, duplicates |
| `src/cookie.js` | Token exchange, cookie cache, single-flight refresh, one retry on `401`, cookie replacement |
| `src/proxy.js` | Fixed-target dialling, header rewriting, streaming request and response, hop-by-hop removal, error mapping |
| `src/upgrade.js` | WebSocket upgrade relay: handshake rewriting, owner cookie, fixed-target dial, raw byte piping, exactly-once teardown |

## Data flow

1. A client request arrives on a configured listener. An empty configuration starts no listener.
2. The proxy parses the path against the captured loopback origin, so neither a client header nor an absolute-form request line can change the dial target.
3. It drops hop-by-hop headers, rewrites `Host` and, when present, `Origin` to the loopback authority, and injects the owner cookie through the session (the client's own cookie is replaced).
4. The request is piped to `127.0.0.1:<app port>` and the response status, headers and body are streamed back without buffering, re-encoding or compression.
5. On `401`, a replayable request is retried once after a single-flight cookie refresh; a request with a body is passed through and the cookie is refreshed for the next attempt.
6. A WebSocket upgrade arrives on the listener's own `'upgrade'` event. The relay applies the same fixed target, `Host`/`Origin` rewriting and owner-cookie injection through `session.authorize`, restores the handshake headers, dials the origin and passes the `101` status, subprotocol and any `head` bytes through. From then on it pipes raw bytes in both directions without frame parsing and destroys both sockets exactly once when either ends or errors. Listener disposal closes upgraded sockets before the servers, because the HTTP server no longer tracks them.

The proxy is one hop inside the machine and never reaches the internet. TLS, when configured, terminates at the listener, so the loopback leg stays plain HTTP.

## Tests

`npm test` runs `node --test` over `test/*.test.mjs`, using only Node built-ins. `test/config.test.mjs` covers validation; `test/index.test.mjs` covers listener start, disposal, TLS serving, bind-failure logging and transactional teardown; `test/cookie.test.mjs` covers the exchange, cache, single-flight refresh, cookie replacement and the one-retry `401` policy against a stub origin; `test/proxy.test.mjs` covers methods, header rewriting, both streaming directions, SSE, large and multipart bodies, encodings, cookie integration and error statuses against stub origins; `test/upgrade.test.mjs` covers the handshake, subprotocol, both frame directions, `head` bytes, both close and reset directions, refusals, abort paths and listener wiring with a raw-socket stub WebSocket origin; `test/tls.test.mjs` covers the real handshake and proxied request, simultaneous HTTP and HTTPS listeners, refusal of plain HTTP on a TLS port, missing, empty, unreadable, malformed and mismatched material, transactional teardown, and the read-once guarantee after rotation and removal. `test/fixtures/` holds two self-signed certificate and key pairs used only by tests.
