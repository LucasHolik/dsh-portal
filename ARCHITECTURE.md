# Architecture

## Current state

Phase 1 (proxy core) is complete and merged to `main` as pull request #3. Phase 2 (packaging and installation) is complete and merged as pull request #4. Phase 3 (hardening) is complete on `phase-3-hardening` and awaits merge: listener supervision with retry, self-proxy rejection and the compatibility probe; the per-listener source-address allowlist; and a read-only status and allowlist panel in the existing Web GUI. The package installs as a DSH bundle with `dsh plugin --profile <name> add <path-or-package>`, appears in the plugin manager with its title, description, detail page and icon, and can also be loaded by a manual `insert:` row. The plugin validates configuration, probes the Host contract, rejects a listener that would target the Host origin, starts one HTTP or HTTPS listener per configured entry, exchanges the Host's tokenised login URL for the owner cookie, proxies every HTTP request to the loopback origin with rewritten `Host`/`Origin`, streamed bodies and one cookie refresh on `401`, relays WebSocket upgrades byte for byte with the same header rewriting, and validates and reads TLS material once at activation with per-file diagnostics. A retryable bind failure is supervised and retried with indefinite exponential back-off, base 1 s, capped at 30 s, while the Host stays up; any other error fails only that listener. The Host half also exposes a token-free status snapshot on the existing `/api` Fetch bridge, and a client module in the bundle renders it as a read-only tab in Settings, Built-in plugins, Portal listeners. The GUI's RPC channel and event mux work through the proxy. Phase 2 closed B-001 to B-003: a NUL byte in an IPv6 zone is a `ConfigError`, `proxy-connection` is hop-by-hop, and the cookie exchange deadline bounds the response body and the `401` drain.

## Repository layout

| Path                | Purpose                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `README.md`         | What the project is and how to use it                                                                                   |
| `AGENTS.md`         | How agents work in this repository                                                                                      |
| `CLAUDE.md`         | One line, `@AGENTS.md`, so Claude-based tools load the same instructions                                                |
| `ARCHITECTURE.md`   | This file: map of the code as it is today                                                                               |
| `package.json`      | Package identity, bundle manifest, metadata, scripts and the pinned Biome dev dependency                                |
| `package-lock.json` | npm lockfile, owned by npm and outside the Biome gate                                                                   |
| `biome.json`        | Biome lint, format and import-sort configuration                                                                        |
| `LICENSE`           | MIT license, copyright Lucas Holik, 2026                                                                                |
| `cordis.patch.yml`  | Bundle patch: inserts the `dsh-portal` row with an empty `listeners` list                                               |
| `locale/en.json`    | Plugin manager title, description and detail document path                                                              |
| `icon.svg`          | Original plugin manager icon                                                                                            |
| `src/`              | Plugin source: entry point, configuration, allowlist, supervisor, cookie session, proxy, upgrade relay and client panel |
| `test/`             | `node:test` suites, plus `test/fixtures/` for test-only TLS material                                                    |
| `docs/`             | Plans, decisions, bugs, edge cases and the documentation templates                                                      |
| `docs/DETAIL.md`    | Plugin manager detail page: functionality, usage and limitations                                                        |
| `docs/preview.svg`  | Self-contained illustration used by the detail page                                                                     |
| `user-scripts/`     | Cross-platform helper scripts for install, build, test and run                                                          |

## Host contract

The plugin runs as a DeepSeek Harness Cordis Host plugin, exporting `apply(ctx, config)` and declaring `inject = ['webServer', 'connection']`. It uses two services that the Web bundle already provides:

- `ctx.webServer.getOrigin()` returns the live loopback origin, so the plugin follows whichever port the Host chose instead of needing one pinned in configuration.
- `ctx.connection.authenticatedUrl(url)` returns a tokenised login URL for that origin. The plugin exchanges it once for the owner cookie and injects that cookie on forwarded requests, so clients never hold a token.

Both are documented in the installed DSH package (`docs/subsystems/web-server.md`); the second is the helper the Web app itself uses for its startup URL line.

The Web client half needs no new transport. `ctx.connection.fetch.register()` on the Host registers one exact route on the existing `/api` bridge, which already applies the Host/Origin fence and browser authentication; the client module reads it with an ordinary same-origin `fetch`. The route is optional at activation: a Host or test context without that seam still activates, and the panel then reports the portal as unavailable.

`src/compat.js` probes both before any effect: the services and methods must exist, `getOrigin()` must return a valid `http:` or `https:` URL, and `authenticatedUrl(origin)` must return a non-empty string. A changed Host raises a `CompatibilityError` naming the contract and the tested range, and the tokenised URL is discarded rather than logged or attached to the error. Activation runs the configuration check first, so a `ConfigError` still wins over a missing contract.

## Module map

| Module                  | Responsibility                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src/index.js`          | Plugin entry: activation order, self-proxy rejection, TLS read-once, server factory, effect registration and disposal      |
| `src/config.js`         | Listener validation: address, port, wildcard, zone and NUL rejection, TLS pair, duplicates, allowlist entries              |
| `src/listener.js`       | Per-listener supervisor: lifecycle states, fresh server per attempt, exponential retry, status snapshot and clean disposal |
| `src/compat.js`         | Host contract probe and the named `CompatibilityError` carrying the tested DSH range, never the tokenised URL              |
| `src/allowlist.js`      | Per-listener allowlist guard: strict IPv4/IPv6 family separation, mapped-remote normalisation, fail closed                 |
| `src/denied-sockets.js` | Tracks sockets a denial answered so disposal destroys one a half-open peer still holds                                     |
| `src/client.js`         | Browser half: classic-script module, read-only Portal listeners tab, five-second poll, theme tokens and locale             |
| `src/cookie.js`         | Token exchange, cookie cache, single-flight refresh, one retry on `401`, cookie replacement, bounded body and `401` drains |
| `src/proxy.js`          | Fixed-target dialling, header rewriting (including `proxy-connection`), streaming request and response, hop-by-hop removal |
| `src/upgrade.js`        | WebSocket upgrade relay: handshake rewriting, owner cookie, fixed-target dial, raw byte piping, exactly-once teardown      |

## Packaging

`package.json` declares version 0.1.0 and a DSH bundle: `dsh.bundle.patch` points at `cordis.patch.yml`, `dsh.client` declares `platform: web`, `immediately: true` and injects the client locale and settings-plugins packages, `exports` covers the runtime entry (`src/index.js`), the browser half (`./client`, `src/client.js`), the locale JSON, the icon, the patch and the manifest, and `files` lists the runtime including the client module, patch, locale, icon, detail document and preview so a packed install ships the same resources as a linked checkout. `engines.dsh` is the narrow tested range `>=0.2.2-rc.5 <0.3.0` (D-007). The patch inserts one row, `id: dsh-portal` and `name: dsh-portal`, with `config.listeners: []`, so an installed bundle starts nothing until a user overrides that row by id in the profile's own `cordis.patch.yml` (D-004). A manual `insert:` row naming `src/index.js` remains the development path; it has no plugin manager card because it is not a package bundle (D-005).

`locale/en.json` supplies the plugin manager title, description and detail path; `icon.svg` is the original icon; `docs/DETAIL.md` plus `docs/preview.svg` form the detail page. `test/package.test.mjs` guards the manifest, exports, files list, patch, locale, icon and detail shape without a YAML parser. The install exercise is manual: a disposable `DSH_HOME` is initialised from the shipped web template, the checkout is added with `dsh plugin --profile <name> add <path>`, the profile's `dsh.profile.bundles` and `--dump-config` layer are checked, and a boot with a configured listener serves the GUI through the proxy.

## Data flow

Activation validates the configuration, probes the Host contract, rejects any listener that targets the captured origin, and reads and validates every TLS pair once. Only then is the effect registered. Inside it, the Host also registers the exact `/api/dsh-portal/status` route when the Fetch seam exists, and disposal unregisters it. Inside the effect the supervisor creates a fresh server for each attempt: a retryable bind failure enters `retrying` and schedules an exponential attempt (base 1 s, cap 30 s, reset on success) while the Host stays up, and any other failure marks only that listener `failed`. Disposal clears every timer, closes every server and leaves no handle behind.

1. A client request arrives on a configured listener. An empty configuration starts no listener, an invalid address is rejected before any listener is registered, and a self-proxy listener is rejected before any effect. When the listener sets `allow`, the guard checks `socket.remoteAddress` first: an address outside the list gets a short `403` and the proxy and origin never see the request, a missing address is denied, and a forwarding header is never consulted. An upgrade outside the list gets a raw `403`, and the socket is tracked so disposal can release it if the peer stays half-open.
2. The proxy parses the path against the captured loopback origin, so neither a client header nor an absolute-form request line can change the dial target.
3. It drops hop-by-hop headers, including the de facto `proxy-connection`, rewrites `Host` and, when present, `Origin` to the loopback authority, and injects the owner cookie through the session (the client's own cookie is replaced).
4. The request is piped to `127.0.0.1:<app port>` and the response status, headers and body are streamed back without buffering, re-encoding or compression.
5. On `401`, a replayable request is retried once after a single-flight cookie refresh; a request with a body is passed through and the cookie is refreshed for the next attempt. The exchange deadline bounds both the exchange response body and the discarded `401` body, so a body that never ends is destroyed at the deadline rather than holding its socket.
6. A WebSocket upgrade arrives on the listener's own `'upgrade'` event. The relay applies the same fixed target, `Host`/`Origin` rewriting, shared hop-by-hop drop and owner-cookie injection through `session.authorize`, restores the handshake headers, dials the origin and passes the `101` status, subprotocol and any `head` bytes through. From then on it pipes raw bytes in both directions without frame parsing and destroys both sockets exactly once when either ends or errors. Listener disposal closes upgraded sockets before the servers, because the HTTP server no longer tracks them.

The proxy is one hop inside the machine and never reaches the internet. TLS, when configured, terminates at the listener, so the loopback leg stays plain HTTP.

## Tests

`npm test` runs `node --test` over `test/*.test.mjs`, using only Node built-ins. `test/config.test.mjs` covers validation including the allowlist field; `test/status.test.mjs` covers the route registration, its snapshot and allowlist payload, its disposal and the no-seam case; `test/client.test.mjs` covers the classic-script module, its tab and locale registration, read-only rendering, recovered and stale treatments, busy state, polling pause and abort, and locale-portable time formatting with a frozen clock; `test/allowlist.test.mjs` covers rule parsing, strict family separation, mapped remotes and fail-closed matching; `test/denied-sockets.test.mjs` covers the denied-socket tracker; `test/compat.test.mjs` covers the Host contract probe, the named error and the tested range; `test/listener.test.mjs` covers retry until listening, non-retryable failure, disposal during a retry, the back-off schedule and the status snapshot; `test/index.test.mjs` covers listener start, disposal, TLS serving, bind-failure logging, transactional teardown, self-proxy rejection, the probe ordering and a recovered retry; `test/cookie.test.mjs` covers the exchange, cache, single-flight refresh, cookie replacement and the one-retry `401` policy against a stub origin; `test/proxy.test.mjs` covers methods, header rewriting, both streaming directions, SSE, large and multipart bodies, encodings, cookie integration and error statuses against stub origins; `test/upgrade.test.mjs` covers the handshake, subprotocol, both frame directions, `head` bytes, both close and reset directions, refusals, a denied upgrade, abort paths and listener wiring with a raw-socket stub WebSocket origin; `test/tls.test.mjs` covers the real handshake and proxied request, simultaneous HTTP and HTTPS listeners, refusal of plain HTTP on a TLS port, missing, empty, unreadable, malformed and mismatched material, transactional teardown, and the read-once guarantee after rotation, removal and a retry. `test/package.test.mjs` covers the bundle manifest, exports, packed file list, patch, locale, icon, detail document and preview. `test/e2e.test.mjs` is an opt-in check against a real running DSH web Host, enabled by `DSH_PORTAL_E2E_ORIGIN` and `DSH_PORTAL_E2E_TOKEN`; it skips with a clear reason by default and otherwise checks the GUI index, a session created and listed over RPC, and a live `$events` mux connection. `test/fixtures/` holds two self-signed certificate and key pairs used only by tests. The Phase 2 regressions are `rejects a NUL byte in an IPv6 zone suffix`, `rejects a NUL byte in an IPv6 zone before registering an effect`, `drops the de facto Proxy-Connection header on the HTTP request path`, and the two `bounds ...` tests for the exchange and `401` body drains.

Alongside the suite, `npm run lint` runs `biome check .` over the JavaScript, the JSON and every Markdown file except the append-only `docs/completed_plan.md`; `npm run format:check` reports formatting differences without writing; and `npm run typecheck` is a documented placeholder until a type checker is chosen (D-001).
