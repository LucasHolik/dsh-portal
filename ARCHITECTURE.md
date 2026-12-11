# Architecture

## Current state

Phase 1 (proxy core) is in progress on `phase-1-proxy-core`. Parts 1 to 3 landed: the plugin validates configuration, starts one HTTP or HTTPS listener per configured entry, exchanges the Host's tokenised login URL for the owner cookie, and proxies every HTTP request to the loopback origin with rewritten `Host`/`Origin`, streamed bodies and one cookie refresh on `401`. WebSocket upgrades (Part 4), the dedicated TLS test suite (Part 5) and the end-to-end check against a real Host (Part 6) remain; until Part 4 the GUI's RPC channel will not connect through the proxy.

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
| `src/index.js` | Plugin entry: configuration, Host services, listener lifecycle, HTTP/HTTPS server creation |
| `src/config.js` | Listener validation: concrete address, port range, wildcard rejection, TLS pair, duplicates |
| `src/cookie.js` | Token exchange, cookie cache, single-flight refresh, one retry on `401`, cookie replacement |
| `src/proxy.js` | Fixed-target dialling, header rewriting, streaming request and response, hop-by-hop removal, error mapping |
| `src/upgrade.js` (planned) | WebSocket upgrade relay |

## Data flow

1. A client request arrives on a configured listener. An empty configuration starts no listener.
2. The proxy parses the path against the captured loopback origin, so neither a client header nor an absolute-form request line can change the dial target.
3. It drops hop-by-hop headers, rewrites `Host` and, when present, `Origin` to the loopback authority, and injects the owner cookie through the session (the client's own cookie is replaced).
4. The request is piped to `127.0.0.1:<app port>` and the response status, headers and body are streamed back without buffering, re-encoding or compression.
5. On `401`, a replayable request is retried once after a single-flight cookie refresh; a request with a body is passed through and the cookie is refreshed for the next attempt.

The proxy is one hop inside the machine and never reaches the internet. TLS, when configured, terminates at the listener, so the loopback leg stays plain HTTP.

## Tests

`npm test` runs `node --test` over `test/*.test.mjs`, using only Node built-ins. `test/config.test.mjs` covers validation; `test/index.test.mjs` covers listener start, disposal, TLS serving, bind-failure logging and transactional teardown; `test/cookie.test.mjs` covers the exchange, cache, single-flight refresh, cookie replacement and the one-retry `401` policy against a stub origin; `test/proxy.test.mjs` covers methods, header rewriting, both streaming directions, SSE, large and multipart bodies, encodings, cookie integration and error statuses against stub origins. `test/fixtures/` holds a self-signed certificate and key used only by tests.
