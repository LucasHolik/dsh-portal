# Architecture

## Current state

The repository holds documentation and helper scripts only. There is no runtime code yet: the plugin entry point and proxy land in Phase 1.

## Repository layout

| Path | Purpose |
|---|---|
| `README.md` | What the project is and how to use it |
| `AGENTS.md` | How agents work in this repository |
| `CLAUDE.md` | One line, `@AGENTS.md`, so Claude-based tools load the same instructions |
| `ARCHITECTURE.md` | This file: map of the code as it is today |
| `docs/` | Plans, decisions, bugs, edge cases and the documentation templates |
| `user-scripts/` | Cross-platform helper scripts for install, build, test and run |

## Host contract (planned)

The plugin will run as a DeepSeek Harness Cordis Host plugin and use two services that the Web bundle already provides:

- `ctx.webServer.getOrigin()` returns the live loopback origin, so the plugin follows whichever port the Host chose instead of needing one pinned in configuration.
- `ctx.connection.authenticatedUrl(url)` returns a tokenised login URL for that origin. The plugin exchanges it once for the owner cookie and injects that cookie on forwarded requests, so clients never hold a token.

Both are documented in the installed DSH package (`docs/subsystems/web-server.md`); the second is the helper the Web app itself uses for its startup URL line.

## Planned module map

| Module | Responsibility |
|---|---|
| `src/index.js` | Plugin entry: configuration, listener lifecycle |
| `src/config.js` | Listener validation: concrete address, port, TLS pair |
| `src/proxy.js` | Header rewriting, request and response piping |
| `src/upgrade.js` | WebSocket upgrade relay |
| `src/cookie.js` | Token exchange and cookie refresh |

## Planned data flow

1. A client request arrives on a configured listener.
2. The listener validates the request against its own policy (later phases may add a source allowlist).
3. The proxy rewrites `Host` and `Origin` to the loopback origin and injects the owner cookie.
4. The request is forwarded to `127.0.0.1:<app port>` and the response is streamed back untouched.
5. On `401`, the cookie is refreshed once and the request is retried.

The proxy is one hop inside the machine and never reaches the internet. TLS, when configured, terminates at the listener, so the loopback leg stays plain HTTP.
