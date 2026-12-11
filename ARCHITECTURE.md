# Architecture

## Current state

Phase 1 (proxy core) is in progress on `phase-1-proxy-core`. Part 1 landed: the plugin entry point validates configuration, starts one HTTP or HTTPS listener per configured entry, and disposes every listener on unload. The proxy is not wired yet, so each listener answers `503 dsh-portal: proxy not wired yet`; cookie bootstrap and the proxy itself land in Parts 2 and 3.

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
| `src/index.js` | Plugin entry: configuration, listener lifecycle, HTTP/HTTPS server creation; interim 503 handler until Part 3 |
| `src/config.js` | Listener validation: concrete address, port range, wildcard rejection, TLS pair, duplicates |
| `src/proxy.js` (planned) | Header rewriting, request and response piping, one cookie refresh and retry on `401` |
| `src/upgrade.js` (planned) | WebSocket upgrade relay |
| `src/cookie.js` (planned) | Token exchange, cookie cache, single-flight refresh |

## Data flow

Today a client request reaches a configured listener and receives the interim `503`; an empty configuration starts no listener. The planned flow is:

1. A client request arrives on a configured listener.
2. The listener validates the request against its own policy (later phases may add a source allowlist).
3. The proxy rewrites `Host` and `Origin` to the loopback origin and injects the owner cookie.
4. The request is forwarded to `127.0.0.1:<app port>` and the response is streamed back untouched.
5. On `401`, the cookie is refreshed once and the request is retried.

The proxy is one hop inside the machine and never reaches the internet. TLS, when configured, terminates at the listener, so the loopback leg stays plain HTTP.

## Tests

`npm test` runs `node --test` over `test/*.test.mjs`, using only Node built-ins. `test/config.test.mjs` covers validation; `test/index.test.mjs` covers listener start, disposal, TLS serving, bind-failure logging and transactional teardown. `test/fixtures/` holds a self-signed certificate and key used only by tests.
