# dsh-portal

Open the DeepSeek Harness Web GUI that is already running on your computer from your phone, a tablet or another machine, over a private network, without copying a launch token each time.

**Status: Phase 1 (proxy core) complete.** HTTP listeners proxy the running GUI with the owner cookie injected automatically and streamed responses, WebSocket upgrades pass through so the RPC channel connects, TLS listeners validate their certificate pair once at activation, and an opt-in end-to-end check has been run against a real DSH Host. Packaging is Phase 2. See [docs/completed_plan.md](docs/completed_plan.md) and [docs/rough_plan.md](docs/rough_plan.md).

## What it does

- Serves the running DSH Web GUI on the listeners you choose: loopback for use with `tailscale serve`, a tailnet address, or a LAN address.
- Optionally terminates TLS itself from a certificate and key file, so the URL can be `https://` and the browser treats it as a normal secure origin. The pair is read once at activation, so a rotation needs a Host reload.
- Authenticates on your behalf: it exchanges the process launch token for the owner cookie once and injects that cookie on forwarded requests, so a bookmarked URL keeps working with no token in the address bar.
- Passes everything through unchanged, including the RPC channel, event streams, file attachments and WebSocket upgrades, because it proxies the live server rather than reimplementing it.

It is not a second harness and it does not start one. It fronts the GUI that is already running, so the app or Host process must be up while you use it.

## Intended usage

A listener is an address, a port and an optional certificate pair. Until packaging lands in Phase 2, the plugin is loaded from a loader row that points at `src/index.js`:

```yaml
- id: portal
  name: ./plugins/dsh-portal/index.js
  config:
    listeners:
      - address: "127.0.0.1"
        port: 3088
      - address: "100.64.0.5"
        port: 4443
        tls:
          certFile: "/path/to/cert.pem"
          keyFile: "/path/to/key.pem"
```

For a phone, the two usual setups are:

- A loopback listener plus `tailscale serve --bg 3088`, which gives `https://<machine>.<tailnet>.ts.net` with a certificate Tailscale issues and renews.
- A listener on the tailnet address, which gives `http://<tailnet-ip>:3088`. The traffic is encrypted by Tailscale, but the browser sees an insecure origin, so clipboard, notifications and PWA install are unavailable.

## Current limitations

- Packaging is Phase 2 and D-005 is still open, so there is no plugin manager card, bundle patch or install command yet.
- A listener that cannot bind logs a warning and leaves the Host running; it does not retry with back-off. A tailnet address that is not up yet therefore needs a Host restart (Phase 3, E-001 and E-002).
- There is no status surface and no source-address allowlist yet (Phase 3).
- A Host origin that itself serves HTTPS with a certificate Node does not trust is not supported (E-017); the proxy expects the default plain-HTTP loopback origin.
- The type check is still a documented placeholder (D-001); the lint, format and test gates run, and Biome is a development dependency only.

## Security

A client that can reach a listener is the owner: it can run commands, read files and change settings. The listener is therefore the security boundary. Keep it on loopback behind a private proxy or VPN, restrict it with tailnet ACLs, and do not publish it to the internet.

## Verifying against a real DSH web Host

`test/e2e.test.mjs` is an opt-in end-to-end check. It proves that the GUI index loads through a proxy listener, that a session can be opened over the unary RPC channel, and that the WebSocket mux and its event stream stay connected. It uses Node built-ins only, so it needs no browser, no extra package and no internet access. It does need loopback networking: it binds a listener on `127.0.0.1`, makes HTTP requests to the real Host and opens a raw WebSocket mux to it.

1. Start a disposable Host, not the live desktop profile. The check creates a blank session, so point `DSH_HOME` at a fresh directory and leave the Host running until step 5. This command uses the CLI bundled with the macOS desktop app; on another platform substitute the full path to your `dsh` executable, or put it on `PATH` before the command.

   ```sh
   DSH_HOME=/tmp/dsh-portal-e2e-home \
     "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
     web --host 127.0.0.1 --port 0 --no-open
   ```

   The command prints a URL of the form `http://127.0.0.1:<port>/?token=<token>`. Use the part before `/?token=` as the clean origin and the value after `token=` as the token. Keep that terminal open: the Host must stay up while the check runs.

2. Point the test at that Host and run the suite:

   ```sh
   export DSH_PORTAL_E2E_ORIGIN="http://127.0.0.1:<port>"
   export DSH_PORTAL_E2E_TOKEN="<token>"
   npm test
   ```

   In Windows PowerShell, set them with `$env:DSH_PORTAL_E2E_ORIGIN = "http://127.0.0.1:<port>"` and `$env:DSH_PORTAL_E2E_TOKEN = "<token>"` instead.

3. A pass reports `proxies the real DSH web GUI, unary RPC and event mux` with three passing subtests: the GUI index contains the root element and the `__DSH_BOOT__` marker, `session/create` returns a session that `session/list` confirms, and the mux answers its Pings and stays open. The liveness step assumes the Host's default two-second WebSocket heartbeat. A skip is reported for the same test with a reason naming whichever of `DSH_PORTAL_E2E_ORIGIN` and `DSH_PORTAL_E2E_TOKEN` is missing; the rest of the default suite runs and passes as usual.

4. Clear the credentials when finished:

   ```sh
   unset DSH_PORTAL_E2E_ORIGIN DSH_PORTAL_E2E_TOKEN
   ```

   In Windows PowerShell, use `Remove-Item Env:DSH_PORTAL_E2E_ORIGIN, Env:DSH_PORTAL_E2E_TOKEN` instead.

5. Stop the disposable Host and remove its profile directory. A Host left running on loopback is still an owner-level listener, so do not leave it up. Press Ctrl-C in the terminal from step 1, then delete the directory that step 1 created:

   ```sh
   rm -rf /tmp/dsh-portal-e2e-home
   ```

   On Windows, delete the same directory from File Explorer or with `Remove-Item -Recurse -Force <path>`.

The token is a credential. Do not paste it into an issue, log, chat or commit, and do not commit the tokenised URL. The test never prints or asserts the token or a cookie value. The listener remains the security boundary: a client that can reach it is the owner, so keep it on loopback or a private network. The proxy still rewrites `Host` and `Origin` to the loopback origin and injects the owner cookie; the check does not weaken any Host trust check.

## Development

Run `user-scripts/install.sh` (or `user-scripts/install.bat`) once. It runs `npm install` and installs Biome 2.6, pinned exactly as the only development dependency. The test suite itself needs no dependency, no network and no Biome install:

- `npm test` (or `user-scripts/test.sh`) runs the Node test runner.
- `npm run lint` runs `biome check .`: formatting, the recommended lint rules and import sorting over `src/`, `test/`, the root Markdown files, the Markdown under `docs/` and the JSON configuration, without writing files.
- `npm run format:check` reports formatting differences only and never writes.
- `npm run format` rewrites JavaScript, JSON and Markdown in place, including the root Markdown files. `docs/completed_plan.md` is excluded because it is append-only, and `package-lock.json` is owned by npm and never processed by Biome.
- `npm run typecheck` is still a placeholder: plain ESM JavaScript with JSDoc and no type checker yet (D-001).

There is no build step (D-001) and no packaged dev entry point yet, so `user-scripts/build.sh` and `user-scripts/run.sh` are placeholders until packaging lands. See [AGENTS.md](AGENTS.md) for how work is planned and reviewed, [ARCHITECTURE.md](ARCHITECTURE.md) for the code map, and `docs/` for plans, decisions and the completed phase record.
