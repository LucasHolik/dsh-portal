# dsh-portal

A DeepSeek Harness Host plugin that publishes the running Web GUI to a private network without exposing the launch token to the browser.

dsh-portal serves the DeepSeek Harness Web GUI that is already running on the host machine. It exchanges the Host launch token for the owner cookie once, injects that cookie on forwarded requests, and proxies the live server unchanged, including HTTP, WebSocket upgrades, the RPC channel and event streams. It is not a second harness and does not start one; the Host must already be running.

## Status

The current published release is `0.4.0`. It adds listener editing, the configuration route and the composer presence indicator. The declared DSH range is `>=0.2.2-rc.5 <0.4.0`, tested on `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`.

## Features

- Publishes the running DSH Web GUI on loopback, a tailnet address or a LAN address.
- Exchanges the process launch token for the owner cookie once and injects the cookie on forwarded requests. The browser never receives the token, so the portal URL is token-free and bookmarkable.
- Proxies HTTP, WebSocket upgrades, the RPC channel, event streams and file attachments without reimplementing them.
- Optionally terminates TLS from a certificate and key file. The pair is read once at activation; rotation requires a Host reload.
- Retries a listener that cannot bind, using exponential back-off from 1 s to a 30 s cap, and keeps the Host running when a listener fails permanently.
- Checks the DSH Host contract at activation and rejects a listener that targets the Host origin.
- Supports a per-listener source-address allowlist of IPv4 and IPv6 literals and CIDRs.
- Provides a Settings > Portal listeners page for state, last errors, allowlists and explicit listener editing. The same status reading drives a compact indicator beneath the chat composer: collapsed, it shows only a status light and state label for loading, active, partly active, unavailable, not configured, status unavailable and restarting; activating it opens a floating popup with the listener count, addresses and states.

## Requirements

- Node.js `^24.22.3 || >=26.13.1`.
- A DSH installation with the Web GUI and the `webServer` and `connection` services.
- pnpm for `dsh plugin add`, which DSH forwards to pnpm.

## Installing and configuring

The plugin is a DSH bundle, distributed as the scoped package `@lucasholik/dsh-portal`. It installs into a profile, the directory `$DSH_HOME/profiles/<name>` that holds that profile's bundle layers, so the profile must already contain the web app, not merely exist, before you add the plugin.

### Check or create the profile

A fresh `DSH_HOME` has no profiles. Installing into a missing name creates only a bare profile, without the web app that the plugin fronts, and a Host booted from it waits for the `webServer` and `connection` services that never arrive.

First check whether the profile exists and already contains the web app, using `dsh --profile <name> --dump-config`:

```sh
dsh --profile portal --dump-config
```

The command prints the composed profile tree and exits with `dsh: profile "<name>" does not exist` when the profile is missing. That error suggests creating the profile with `dsh plugin --profile portal add <package>`; accept that only if a bare profile is what you want, because the suggestion creates a profile without the web app. An existing profile can also lack the web app, so confirm the printed tree includes the web app, for example `@deepseek-ai/dsh-web-app`, before you rely on it. Profiles are plain directories under `$DSH_HOME/profiles` (`%DSH_HOME%\profiles` on Windows).

Only for a new or disposable profile, bootstrap the shipped web template and print the result without booting:

```sh
dsh --profile portal --from-default-profile web --dump-config
```

**Warning**: this replaces the named profile with a fresh copy of the shipped web template and drops every plugin installed in it. It does not merge. Bootstrap only a custom profile name: a shipped profile name such as `web`, `headless` or `desktop` cannot be a custom profile target, so the CLI refuses it with a message such as `dsh: profile "web" names shipped profile "web" and cannot be a custom profile target; omit --from-default-profile to use it`. The `desktop` profile is additionally app-managed and refuses with its own message.

The `desktop` profile is managed by the Desktop app, not the CLI. Open the Desktop app once, and fully quit it before running `dsh plugin --profile desktop ...`; until then the command stops with `Open DeepSeek Harness Desktop once to initialize its profile`. The Desktop app also refuses to replace its profile, so `dsh --profile desktop --from-default-profile web` fails with `profile "desktop" is managed exclusively by the Electron application`. For a CLI-only setup, bootstrap a different name as above and install into that.

### Install the bundle

Install from the registry with `dsh plugin`, naming the profile you boot:

```sh
dsh plugin --profile desktop add @lucasholik/dsh-portal
```

Use another profile name if you boot a different one, for example `dsh plugin --profile portal add @lucasholik/dsh-portal` after bootstrapping `portal`. The install downloads the package into the profile, adds `@lucasholik/dsh-portal` to `dsh.profile.bundles` in `$DSH_HOME/profiles/<name>/package.json`, and makes the bundle available in the plugin manager with its exported title, description, detail page and icon.

The registry is the primary install path once the package has been published. If the registry lookup does not resolve the name yet, the packed tarball or the checkout path installs the same bundle. Pass a checkout directory or the packed tarball by path instead, for example `dsh plugin --profile portal add /path/to/lucasholik-dsh-portal-0.4.0.tgz`.

Immediately after a new release is published, pnpm's minimum release age may keep an unversioned install on the previous version. To install the new release straight away, name its exact version, for example `dsh plugin --profile desktop add @lucasholik/dsh-portal@0.4.0`.

If `dsh` is not on `PATH`, call the executable by its full path. On macOS the desktop app bundles it at:

```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add @lucasholik/dsh-portal
```

You can also link it once and keep using `dsh`:

```sh
sudo ln -s "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" /usr/local/bin/dsh
dsh plugin --profile desktop add @lucasholik/dsh-portal
```

On Windows or Linux, use the full path to the installed `dsh` executable instead, or add its directory to `PATH`.

### Try the local checkout

To check a checkout before merging, install the local package into the profile you use. Inside the Desktop app, **Plugins** > **Add plugin** installs a local directory. For a terminal install, fully quit the Desktop app and run:

```sh
user-scripts/install-local.sh
```

On Windows use `user-scripts\install-local.bat`. The script defaults to the `desktop` profile, accepts `--profile <name>` for a custom profile, runs `dsh plugin --profile <name> add <checkout>`, verifies the composed profile contains the `dsh-portal` row, and never writes the profile files itself. Pass `--dsh <path>` or `--dsh-prefix <dir>` if `dsh` is not on `PATH`. It warns that the Desktop app must be fully quit before a CLI install into the `desktop` profile.

With the plugin installed and the app or profile reloaded, open Settings, then Portal listeners. The page also appears on the Plugins page. Select Edit listeners to open the form. The compact indicator appears beneath the chat composer in a session. The installed bundle links to this checkout, so later source changes load on the next app or Host reload.

The helper only installs the bundle and verifies the profile. It does not start DSH, create a listener or write profile files. A custom profile must already contain the web app; bootstrap it from the shipped web template first, because a bare profile has no GUI for a listener to serve.

### Boot the profile

Open the Desktop app for the `desktop` profile. For a CLI profile, boot the profile you installed into by naming it with `--profile` and passing the web app's flags:

```sh
dsh --profile portal --host 127.0.0.1 --port 0 --no-open
```

The Host prints a tokenised URL on a free port; use the part before `/?token=` as the origin. `--no-open` stops it opening a browser on the machine that runs it. Keep the Host on `--port 0`, which avoids the common case: when the listener binds the same address as the Host origin, its port must differ from the Host's GUI port, and activation otherwise fails with `listeners[0] targets the Host origin ...; the proxy cannot forward to itself`. A listener on a different address, for example the tailnet address, may reuse the Host's port. When a `tailscale serve` front or a bookmarked URL needs a stable port, set that port on the listener, not on the Host.

Do not add `web` after the profile name: `dsh --profile portal web --host ...` passes `web` to the app as an extra argument and is rejected. `dsh web` boots the shipped `web` profile without a custom profile, and `dsh --profile portal --help` shows the app flags that profile accepts. On Windows call the full path to `dsh`, or add its directory to `PATH`.

## Configuration

### How a listener works

The plugin runs inside the DeepSeek Harness Host on this machine. A listener is an address and port on this machine that serves the already-running GUI. Your phone or another computer is only the browser client: it connects to this machine's address, not the other way round.

The default `listeners: []` starts no listener and exposes nothing. To add one, open Settings, then Portal listeners (the page also appears on the Plugins page), select Edit listeners, choose Add listener, and fill in:

- **Address**: an address that belongs to this machine: `127.0.0.1` for use with `tailscale serve`, the machine's tailnet address, or a LAN address. Do not enter the phone's or client's address.
- **Port**: a free port on this machine. Use a port from 1024 to 65535 unless the Host runs as root. Keep the Host on `--port 0`; the listener port must differ from the Host GUI port when the address is the same.
- **Allow** (optional): source addresses or CIDRs that may connect. With no rules, every address that can reach the port is allowed. Each rule is an IPv4 or IPv6 literal or CIDR and is matched per family. Only the socket's remote address is checked, never a forwarding header. Behind `tailscale serve`, every client appears as `127.0.0.1`, so use tailnet ACLs instead.
- **TLS** (optional): Host paths to a PEM certificate chain and its matching private key.

Saving restarts the plugin; clients on the listener briefly disconnect and reconnect. A listener has no login of its own: any client that can reach it has owner-level access to this machine. Keep it on loopback or a private network. The full model and safe setups are in [docs/SECURITY.md](docs/SECURITY.md).

### Profile patch

The bundle inserts one row with id `dsh-portal` (the package name is scoped, but the row id is unchanged), with `listeners: []`. It therefore starts nothing until you configure a listener (D-004). The preferred path is Settings > Portal listeners > Edit listeners. Alternatively, override that row by id in the profile's own patch layer, `$DSH_HOME/profiles/<profile>/cordis.patch.yml`:

```yaml
- id: dsh-portal
  config:
    listeners:
      - address: "127.0.0.1"
        port: 3088
      - address: "100.64.0.5"
        port: 4443
        allow:
          - "100.64.0.0/10" # the tailnet range
          - "100.101.102.103" # or one device
        tls:
          certFile: "/path/to/cert.pem"
          keyFile: "/path/to/key.pem"
```

A by-id patch replaces the whole `config` of the row, never merging fields, so restate every listener you need whenever you edit the override. On Windows the same file is `%DSH_HOME%\profiles\<profile>\cordis.patch.yml`.

A manual `insert:` row, the development install shape, is not editable through the Host's configuration editor. The Host refuses to edit a row added by that patch, so a save from the page is refused as overridden and the row must be changed by hand. Install the bundle to edit listeners from the page.

### Restricting clients by source address

Each listener has its own optional `allow` array. Every entry is an IPv4 or IPv6 literal, or a CIDR in one of those families. A literal such as `100.101.102.103` allows one device; a CIDR such as `100.64.0.0/10` allows the tailnet range. Omitting `allow` allows every address. An empty array, a hostname, an IPv6 zone suffix or a prefix outside the family's range is a configuration error, so a listener cannot be left silently open by a typo.

Rules are kept strictly per family. An IPv4 rule matches IPv4 clients only, and an IPv6 rule matches IPv6 clients only, so a broad rule such as `::/0` does not open a listener to IPv4 clients. An IPv4-mapped IPv6 client is compared as its IPv4 address, so allow it with an IPv4 rule. An IPv4-mapped IPv6 entry whose prefix is at least /96 is normalised to its IPv4 address; a shorter prefix stays an IPv6 rule because it also covers ordinary IPv6 space.

The check uses the socket's remote address only. A forwarding header such as `X-Forwarded-For` is never trusted. A client outside the list receives a short `403` and its request never reaches the proxy or the Host. A denied WebSocket upgrade receives a raw `403` and the connection closes. The check fails closed: a listener with `allow` denies a connection whose remote address is missing.

The listener remains the security boundary. An allowlist narrows who can reach it, but it does not replace tailnet ACLs or the private network, and every client that gets through still holds owner-level access. Behind `tailscale serve`, the plugin sees every client as `127.0.0.1`, so an allowlist cannot distinguish devices there; use tailnet ACLs in that setup, or listen on the tailnet address directly.

### Listener status and editing

Open Settings, then Portal listeners. The page also appears on the Plugins page. It lists every configured listener with its address and port, its state (`starting`, `listening`, `retrying`, `failed` or `closed`), its last error and the addresses it allows, reading `All addresses` when the listener has no `allow` list. A listener that is `listening` again after a failure keeps its last error, labelled as recovered, so the history is visible without implying it is still broken.

The page keeps the live read-only view. An explicit Edit listeners mode changes the address, port, allowlist and TLS certificate and key paths, and adds or removes listeners. Entering the mode loads the configuration; when the Host provides its configuration editor, every field is editable, including the address, port, optional allowlist and optional TLS certificate and key paths. An allowlist with no rules is shown as `All addresses` and saved by omitting `allow`. Save is enabled only when the draft differs from the loaded configuration; Cancel discards the draft. Removing a listener, changing an existing listener's address or port, or changing TLS settings prompts for inline confirmation naming the affected endpoints and warning that clients will disconnect and reconnect.

Every changed configuration restarts the plugin; the form shows that restart and re-reads the configuration and status until the saved listeners are confirmed and the status reports again, or points to the Host log after a bounded wait. If a save response is lost, for example when the restart closes a save made through a listener, the form re-reads before deciding: if the saved listeners are present the save is treated as successful, otherwise it reports that the outcome could not be confirmed and keeps the draft. Higher-layer overrides and concurrent edits are refused rather than overwritten, with Reload offered as the next step; on DSH 0.3.0-rc.2 a home-patch override may be updated in that home patch, while the older supported releases reject the override. The form validates only basic input shape; the Host's field errors are shown against the matching input or listener card. Saves go only through the Host's configuration editor; the plugin never writes `cordis.patch.yml` directly. The configuration route sits on the same owner-authenticated `/api` bridge as the rest of the GUI, so a client that can reach a listener already holds owner-level access; the plugin adds no second authentication layer. If the Host lacks the configuration editor or the running plugin entry, the edit mode stays read-only and names the reason.

The page reads a token-free status route on the same origin every five seconds while visible, pauses while the tab is hidden, keeps the last good reading with a stale note when a refresh fails, and never sends a token or cookie to the page. Refresh refreshes the status reading; Reload also refreshes the listener configuration. The structured log lines remain the fallback when no browser is open.

The same status reading drives the compact indicator beneath the chat composer. Collapsed, it shows only a status light and a bold label: loading, active, partly active, unavailable, not configured, status unavailable or restarting. It does not claim the portal is active unless a listener is actually listening. Click the line, or focus it and press Enter or Space, to open a floating popup anchored above the line and rendered over the page; activate it again, press Escape, or click or press outside the popup to close it. The popup shows the listener count and each listener's address, port and state. When no reading has succeeded yet, or while the portal is restarting, the popup says the listener details are not available yet; a failed refresh keeps the last good reading visible and says it is stale. Opening or closing the popup makes no request of its own: it reads the same shared snapshot, never opens Settings or navigates anywhere, and never changes the configuration. The page and the indicator share one five-second poll, so having both visible does not double the requests; the poll pauses while the tab is hidden or neither surface is rendered.

### For a phone

- A loopback listener plus `tailscale serve --bg 3088` gives `https://<machine>.<tailnet>.ts.net` with a certificate Tailscale issues and renews.
- A listener on the tailnet address gives `http://<tailnet-ip>:3088`. The traffic is encrypted by Tailscale, but the browser sees an insecure origin, so clipboard, notifications and PWA install are unavailable.

## Security

A client that can reach a listener is the owner: it can run commands, read files and change settings. The listener is therefore the security boundary. Keep it on loopback behind a private proxy or VPN, restrict it with tailnet ACLs, and do not publish it to the internet.

Read [docs/SECURITY.md](docs/SECURITY.md) before exposing a listener. It covers the threat model, the recommended loopback plus `tailscale serve` and direct tailnet setups, the known failure modes, incident response and per-platform walkthroughs for macOS, Windows and Linux. A least-privilege Tailscale policy sample is in [docs/tailscale-acl.example.json](docs/tailscale-acl.example.json).

## Compatibility

The declared range is `engines.dsh: >=0.2.2-rc.5 <0.4.0`. Three jobs keep the matrix honest: the blocking `floor` job installs the declared floor `0.2.2-rc.5`, the blocking `supported` job installs the newest published DSH that satisfies that range and must pass the default suite and the disposable-Host smoke test, and a separate non-blocking `probe` job tracks the newest published release above the range and records its outcome without gating pull requests. `0.2.3-alpha.4` is in range and is checked manually on disposable Hosts; it has no blocking job. The probe keeps a future contract break visible instead of hiding it, and it makes no support claim for the probed release ([D-021](docs/decisions.md#d-021-how-should-the-plugin-support-dsh-023-and-03x)). The Compatibility jobs install pnpm so the plugin installs as a bundle and the smoke exercises the listener editing checks; without pnpm the helper falls back to the manual insert row and reports `edit=skipped-insert`. The Phase 6 checks for configuration GET, validation, a reversible save and restart, the listener route and the indicator are recorded in [docs/completed_plan.md](docs/completed_plan.md).

| DSH version     | Status                                              | Evidence                                                                                                                                                                                                                             |
| --------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0.2.2-rc.5`    | Declared floor, blocking and tested green           | Default suite and disposable-Host smoke pass: `install=bundle retry=ok status=ok proxy=ok config=ok edit=ok`; legacy `ctx.connection.authenticatedUrl` seam; manual Phase 6 configuration, listener-route and indicator checks pass. |
| `0.2.3-alpha.4` | In range, tested manually and green                 | Same default suite and smoke; event seam (`webserver/entry-url`) with the lazy loader wait; the same manual Phase 6 checks pass, with no blocking job.                                                                               |
| `0.3.0-rc.2`    | Newest supported release, blocking and tested green | Default suite and smoke; real-Host end-to-end check passes 4/4; the client module is served with the `settings.section` and `conversation.composer.dock` registrations; manual Phase 6 checks pass, including the home-patch branch. |
| DSH `0.4.x`     | Out of scope                                        | Stable `0.4.0` and later are outside the range. Supporting the 0.4 line needs a new decision and matrix.                                                                                                                             |

DSH matches `engines.dsh` with `includePrerelease`, so a future `0.4.0` pre-release would satisfy the `<0.4.0` bound and would be selected by the blocking `supported` job; the non-gating probe would record stable releases above the range.

## Development

Run `user-scripts/install.sh` (or `user-scripts/install.bat`) once. It runs `npm install` and installs Biome 2.6, pinned exactly as the only development dependency. The package requires Node.js `^24.22.3 || >=26.13.1`.

- `npm test` (or `user-scripts/test.sh`) runs the Node test runner. The default suite needs no DSH, browser, internet or tailnet.
- `npm run lint` runs `biome check .` over JavaScript, JSON and Markdown, without writing files.
- `npm run format:check` reports formatting differences only. `npm run format` rewrites JavaScript, JSON and Markdown in place. `docs/completed_plan.md` is excluded because it is append-only, and `package-lock.json` is owned by npm.
- `npm run typecheck` is a documented placeholder for plain ESM JavaScript with JSDoc (D-001).

There is no build step (D-001). `user-scripts/build.sh` stays a placeholder, and `user-scripts/run.sh` runs the placeholder `npm run dev`; the plugin loads inside a DSH Host through the bundle install or a manual `insert:` row.

### Real-Host verification

`test/e2e.test.mjs` is an opt-in check against a running DSH Web Host. Set `DSH_PORTAL_E2E_ORIGIN` and `DSH_PORTAL_E2E_TOKEN` and run `npm test`. It verifies the GUI index, the unary RPC channel and the WebSocket event mux. It needs a disposable `DSH_HOME`, skips with a clear reason when either variable is missing, and never prints or asserts the token or a cookie. Do not leave the disposable Host running afterwards.

`user-scripts/host-smoke.mjs` is the compatibility helper used by CI. It boots a disposable Host, checks the listener retry, proxy, status and configuration routes, and removes its `DSH_HOME` on success and failure.

## Versioning and releases

The distribution name is `@lucasholik/dsh-portal`. Each release is published to npm under that name, and the package version is independent of the DeepSeek Harness version it supports. Releases are cut from `main`, tagged `vX.Y.Z` and given a GitHub Release. A release is never cut from another branch. The first public release was `0.3.0`. The current release is `0.4.0`, published on 2026-12-20.

The package follows semver with reduced promises while it remains `0.x`. A patch release fixes a bug, a documentation error or a packaging mistake without changing the configuration shape, the listener behaviour or the declared DSH range. A minor release may change behaviour or the configuration shape. A major release is reserved for a stable plugin interface and DSH contract. `engines.dsh` moves with the code, not with the package version, and a release that changes the range is at least a minor release.

Run the release helper from the repository root:

```sh
user-scripts/release.sh 0.4.0
```

On Windows use `user-scripts\release.bat 0.4.0`. A single leading `v` is accepted. The helper checks `main`, a clean tree and the gates, updates `package.json` and `package-lock.json` together, runs the gates again, commits `Release X.Y.Z`, creates and pushes the annotated tag, and stops before publishing. Publishing is a manual step with the owner's npm login and 2FA. The full checklist, verification steps and rollback path are in [docs/RELEASING.md](docs/RELEASING.md).

`dsh plugin add` installs through pnpm, so pnpm must be available on the machine that runs the install; the release helper itself does not use pnpm.

## Current limitations

- The plugin manager card belongs to the bundle install; a manual `insert:` row has no card (D-005).
- The Settings edit form writes only rows the bundle declares. The Host's configuration editor refuses a manual `insert:` row as overridden, so change that row's `config` in the profile patch by hand.
- `engines.dsh` is a narrow tested range. The activation probe and entry-URL resolver give a named error when a service is missing or changed, but they cannot repair a changed contract; a future DSH release outside the range, or a change to the `settings.section` slot, needs a new decision and matrix (E-041 and E-042).
- A listener that cannot bind retries indefinitely at up to 30 s intervals, so a permanently held port or a missing address stays `retrying`; the page shows that state and the last error while the logs remain the fallback (E-001 and E-002).
- The page reports listener state only. It cannot tell a healthy loopback listener with no `tailscale serve` front from a reachable one, and it cannot report a Host origin that changed while the plugin is active (E-003 and E-014).
- A Host origin that itself serves HTTPS with a certificate Node does not trust is not supported (E-017); the proxy expects the default plain-HTTP loopback origin.
- The type check is a documented placeholder (D-001).
- Automated tests do not cover rendered layout, light and dark themes, or mobile widths.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): module and data-flow map.
- [docs/SECURITY.md](docs/SECURITY.md): threat model, network setups and platform walkthroughs.
- [docs/RELEASING.md](docs/RELEASING.md): release checklist and rollback.
- [docs/decisions.md](docs/decisions.md), [docs/edge_cases.md](docs/edge_cases.md) and [docs/bugs.md](docs/bugs.md): design and defect records.
- [docs/plan.md](docs/plan.md), [docs/completed_plan.md](docs/completed_plan.md) and [docs/rough_plan.md](docs/rough_plan.md): current phase, completed phases and long-term plan.
- [AGENTS.md](AGENTS.md): contribution and review workflow.

## License

MIT. See [LICENSE](LICENSE).
