# dsh-portal

Open the DeepSeek Harness Web GUI that is already running on your computer from your phone, a tablet or another machine, over a private network, without copying a launch token each time.

**Status: Phase 6 (listener editing and chat presence) is complete on `phase-6-listener-editing` and awaits the owner's visual check and merge; `0.3.0` is published and `0.4.0` is prepared for the owner to cut from `main` after the phase merges.** The plugin supports the tested DSH range `>=0.2.2-rc.5 <0.4.0` (0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2): the Host uses `ctx.connection.authenticatedUrl` where it exists and the `webserver/entry-url` event otherwise, and the listener status and editing page is under Settings, Portal listeners, also shown on the Plugins page. The blocking Compatibility jobs prove the floor and the newest supported release, with a non-gating out-of-range probe; `0.2.3-alpha.4` is checked manually on disposable Hosts and has no blocking job. The owner cuts and publishes the next release from `main` after Phase 6 merges; no agent merges or publishes. See [docs/completed_plan.md](docs/completed_plan.md) and [docs/rough_plan.md](docs/rough_plan.md).

## What it does

- Serves the running DSH Web GUI on the listeners you choose: loopback for use with `tailscale serve`, a tailnet address, or a LAN address.
- Optionally terminates TLS itself from a certificate and key file, so the URL can be `https://` and the browser treats it as a normal secure origin. The pair is read once at activation, so a rotation needs a Host reload.
- Authenticates on your behalf: it exchanges the process launch token for the owner cookie once and injects that cookie on forwarded requests, so a bookmarked URL keeps working with no token in the address bar.
- Passes everything through unchanged, including the RPC channel, event streams, file attachments and WebSocket upgrades, because it proxies the live server rather than reimplementing it.
- Retries a listener that cannot bind yet, for example a tailnet address that Tailscale has not brought up, with indefinite exponential back-off from 1 s to a 30 s cap, and keeps the Host running when a listener fails for good, so a bind failure no longer needs a Host restart.
- Checks the Host contract at activation, so a changed DSH release fails with a message naming the missing service and the tested DSH range instead of an obscure error, and refuses a listener that would target the Host origin itself.
- Optionally restricts each listener to a set of IPv4 or IPv6 addresses and CIDRs, so one listener can serve a single phone while another serves the tailnet range.
- Shows a listener panel in the existing GUI, under Settings, Portal listeners, with each listener's state, its last error and the clients it allows. The page also appears on the Plugins page. An explicit Edit listeners mode changes the address, port, allowlist and TLS certificate and key paths, and adds or removes listeners; destructive changes are confirmed, and a changed configuration restarts the plugin. The page reads token-free routes on the same origin and never writes `cordis.patch.yml` itself.
- Shows the portal's presence beneath the chat composer as a compact, non-interactive indicator: loading, active, partly active, unavailable, not configured, status unavailable and restarting, with listener counts. It shares one status reading with the Settings page, never opens Settings and never changes anything.

It is not a second harness and it does not start one. It fronts the GUI that is already running, so the app or Host process must be up while you use it.

## Installing and configuring

The plugin is a DSH bundle, distributed as the scoped package `@lucasholik/dsh-portal`. It installs into a profile, the directory `$DSH_HOME/profiles/<name>` that holds that profile's bundle layers, so the profile must already contain the web app, not merely exist, before you add the plugin.

### Check or create the profile

A fresh `DSH_HOME` has no profiles. Installing into a missing name creates only a bare profile, without the web app that the plugin fronts, and a Host booted from it waits for the `webServer` and `connection` services that never arrive.

First check whether the profile exists and already contains the web app, using `dsh --profile <name> --dump-config`. On a fresh `DSH_HOME` the check fails at once:

```sh
dsh --profile portal --dump-config
```

The command prints the composed profile tree and exits with `dsh: profile "<name>" does not exist` when the profile is missing. That error suggests creating the profile with `dsh plugin --profile portal add <package>`; accept that only if a bare profile is what you want, because the suggestion creates a profile without the web app. An existing profile can also lack the web app, so confirm the printed tree includes the web app, for example `@deepseek-ai/dsh-web-app`, before you rely on it. Profiles are plain directories under `$DSH_HOME/profiles` (`%DSH_HOME%\profiles` on Windows), so you can list that directory instead.

Only for a new or disposable profile, bootstrap the shipped web template and print the result without booting:

```sh
dsh --profile portal --from-default-profile web --dump-config
```

**Warning**: this replaces the named profile with a fresh copy of the shipped web template and drops every plugin installed in it. It does not merge. Bootstrap only a custom profile name: a shipped profile name such as `web`, `headless` or `desktop` cannot be a custom profile target, so the CLI refuses it with a message such as `dsh: profile "web" names shipped profile "web" and cannot be a custom profile target; omit --from-default-profile to use it`. The `desktop` profile is additionally app-managed and refuses with its own message. Run the check above first, and bootstrap only when you can discard the profile. For a new profile, the check reports that the name does not exist and the bootstrap creates it.

The `desktop` profile is managed by the Desktop app, not the CLI. Open the Desktop app once, and fully quit it before running `dsh plugin --profile desktop ...`; until then the command stops with `Open DeepSeek Harness Desktop once to initialize its profile`. The Desktop app also refuses to replace its profile, so `dsh --profile desktop --from-default-profile web` fails with `profile "desktop" is managed exclusively by the Electron application`. For a CLI-only setup, bootstrap a different name as above and install into that.

### Install the bundle

Install from the registry with `dsh plugin`, naming the profile you boot:

```sh
dsh plugin --profile desktop add @lucasholik/dsh-portal
```

Use another profile name if you boot a different one, for example `dsh plugin --profile portal add @lucasholik/dsh-portal` after bootstrapping `portal`. The install downloads the package into the profile, adds `@lucasholik/dsh-portal` to `dsh.profile.bundles` in `$DSH_HOME/profiles/<name>/package.json`, and makes the bundle available in the plugin manager with its exported title, description, detail page and icon.

The registry is the primary install path once the package has been published. If the registry lookup does not resolve the name yet, the packed tarball or the checkout path below installs the same bundle. Pass a checkout directory or the packed tarball by path instead, for example `dsh plugin --profile portal add /path/to/lucasholik-dsh-portal-0.3.0.tgz`.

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

The bundle inserts one row with id `dsh-portal` (the package name is scoped, but the row id is unchanged), with `listeners: []`. It therefore starts nothing until you configure a listener (D-004). Override that row by id in the profile's own patch layer, `$DSH_HOME/profiles/<profile>/cordis.patch.yml`:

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

### Try the local checkout

To check a checkout before merging, install the local package into the profile you use. Inside the Desktop app, **Plugins** > **Add plugin** installs a local directory. For a terminal install, fully quit the Desktop app and run:

```sh
user-scripts/install-local.sh
```

On Windows use `user-scripts\install-local.bat`. The script defaults to the `desktop` profile, accepts `--profile <name>` for a custom profile, runs `dsh plugin --profile <name> add <checkout>`, verifies the composed profile contains the `dsh-portal` row, and never writes the profile files itself. Pass `--dsh <path>` or `--dsh-prefix <dir>` if `dsh` is not on `PATH`. It warns that the Desktop app must be fully quit before a CLI install into the `desktop` profile.

With the plugin installed and the app or profile reloaded, open Settings, then Portal listeners. The page also appears on the Plugins page. Select Edit listeners to open the form; with the default empty configuration it shows no listeners and lets you add the first one. The compact indicator appears beneath the chat composer in a session. The installed bundle links to this checkout, so later source changes load on the next app or Host reload.

The helper only installs the bundle and verifies the profile. It does not start DSH, create a listener or write profile files. A custom profile must already contain the web app; bootstrap it from the shipped web template first as described above, because a bare profile has no GUI for a listener to serve.

### How a listener works

The plugin runs inside the DeepSeek Harness Host on this machine. A listener is an address and port on this machine that serves the already-running GUI. Your phone or another computer is only the browser client: it connects to this machine's address, not the other way round.

The default `listeners: []` starts no listener and exposes nothing. To add one, open Settings, then Portal listeners (the page also appears on the Plugins page), select Edit listeners, choose Add listener, and fill in:

- **Address**: an address that belongs to this machine: `127.0.0.1` for use with `tailscale serve`, the machine's tailnet address, or a LAN address. Do not enter the phone's or client's address.
- **Port**: a free port on this machine. Keep the Host on `--port 0`; choose the listener port freely, but it must differ from the Host GUI port when the address is the same.
- **Allow** (optional): source addresses or CIDRs that may connect. With no rules, every address that can reach the port is allowed. Each rule is an IPv4 or IPv6 literal or CIDR and is matched per family. Only the socket's remote address is checked, never a forwarding header. Behind `tailscale serve`, every client appears as `127.0.0.1`, so use tailnet ACLs instead.
- **TLS** (optional): Host paths to a PEM certificate chain and its matching private key.

Saving restarts the plugin; clients on the listener briefly disconnect and reconnect. A listener has no login of its own: any client that can reach it has owner-level access to this machine. Keep it on loopback or a private network. The full model and safe setups are in [docs/SECURITY.md](docs/SECURITY.md).

### Boot the profile

Open the Desktop app for the `desktop` profile. For a CLI profile, boot the profile you installed into by naming it with `--profile` and passing the web app's flags. The web app is the profile's default app, so this works without naming `web`:

```sh
dsh --profile portal --host 127.0.0.1 --port 0 --no-open
```

The Host prints a tokenised URL on a free port; use the part before `/?token=` as the origin. `--no-open` stops it opening a browser on the machine that runs it. Keep the Host on `--port 0`, which avoids the common case: when the listener binds the same address as the Host origin, its port must differ from the Host's GUI port, and activation otherwise fails with `listeners[0] targets the Host origin ...; the proxy cannot forward to itself`. Booting the Host on `--port 3088` while the example listener is on the same loopback address and port 3088 is exactly that case. A listener on a different address, for example the tailnet address, may reuse the Host's port. When a `tailscale serve` front or a bookmarked URL needs a stable port, set that port on the listener in the profile's `cordis.patch.yml` (the example above uses 3088), not on the Host.

Do not add `web` after the profile name: `dsh --profile portal web --host ...` passes `web` to the app as an extra argument and is rejected. `dsh web` boots the shipped `web` profile without a custom profile, and `dsh --profile portal --help` shows the app flags that profile accepts. On Windows call the full path to `dsh`, or add its directory to `PATH`, as described above.

The disposable-Host walkthrough under [Verifying against a real DSH web Host](#verifying-against-a-real-dsh-web-host) uses the same app flags; follow it only for the opt-in check, not to install.

### Restricting clients by source address

Each listener has its own optional `allow` array. Every entry is an IPv4 or IPv6 literal, or a CIDR in one of those families. A literal such as `100.101.102.103` allows one device; a CIDR such as `100.64.0.0/10` allows the tailnet range. Omitting `allow` allows every address. An empty array, a hostname, an IPv6 zone suffix or a prefix outside the family's range is a configuration error, so a listener cannot be left silently open by a typo.

Rules are kept strictly per family. An IPv4 rule matches IPv4 clients only, and an IPv6 rule matches IPv6 clients only, so a broad rule such as `::/0` does not open a listener to IPv4 clients. An IPv4-mapped IPv6 client is compared as its IPv4 address, so allow it with an IPv4 rule. An IPv4-mapped IPv6 entry whose prefix is at least /96 is normalised to its IPv4 address; a shorter prefix stays an IPv6 rule because it also covers ordinary IPv6 space.

The check uses the socket's remote address only. A forwarding header such as `X-Forwarded-For` is never trusted. A client outside the list receives a short `403` and its request never reaches the proxy or the Host. A denied WebSocket upgrade receives a raw `403` and the connection closes. The check fails closed: a listener with `allow` denies a connection whose remote address is missing.

The listener remains the security boundary. An allowlist narrows who can reach it, but it does not replace tailnet ACLs or the private network, and every client that gets through still holds owner-level access. Behind `tailscale serve`, the plugin sees every client as `127.0.0.1`, so an allowlist cannot distinguish devices there; use tailnet ACLs in that setup, or listen on the tailnet address directly.

### Listener status and editing

Open Settings, then Portal listeners. The page also appears on the Plugins page. It lists every configured listener with its address and port, its state (`starting`, `listening`, `retrying`, `failed` or `closed`), its last error and the addresses it allows, reading `All addresses` when the listener has no `allow` list. A listener that is `listening` again after a failure keeps its last error, labelled as recovered, so the history is visible without implying it is still broken.

The page keeps that live read-only view and adds an explicit Edit listeners mode. Entering the mode loads the listener configuration; when the Host provides its configuration editor, every field is editable: the address, port, optional allowlist, and optional TLS certificate and key paths as Host paths, not a file picker or upload. Listeners can be added and removed. An allowlist with no rules is shown as `All addresses` and saved by omitting `allow`. Save is enabled only when the draft differs from the loaded configuration; Cancel discards the draft. Removing a listener, changing an existing listener's address or port, or changing TLS settings prompts for inline confirmation naming the affected endpoints and warning that clients will disconnect and reconnect. Every changed configuration restarts the plugin; the form shows that restart and re-reads the configuration and status until the saved listeners are confirmed and the status reports again, or says so and points to the Host log after a bounded wait. If a save response is lost, for example when the restart closes a save made through a listener, the form re-reads before deciding: if the saved listeners are present the save is treated as successful, otherwise it reports that the outcome could not be confirmed and keeps the draft. Higher-layer overrides and concurrent edits are refused rather than overwritten, with Reload offered as the next step; on DSH 0.3.0-rc.2 a home-patch override may be updated in that home patch, while the older supported releases reject the override. The form validates only basic input shape; the Host's field errors are shown against the matching input or listener card. Saves go only through the Host's configuration editor; the plugin never writes `cordis.patch.yml` directly. The configuration route sits on the same owner-authenticated `/api` bridge as the rest of the GUI, so a client that can reach a listener already holds owner-level access; the plugin adds no second authentication layer. If the Host lacks the configuration editor or the running plugin entry, the edit mode names the reason and the read-only view stays usable.

The page reads a token-free status route on the same origin every five seconds while visible, pauses while the tab is hidden, keeps the last good reading with a stale note when a refresh fails, and never sends a token or cookie to the page. Refresh refreshes the status reading; Reload also refreshes the listener configuration. The structured log lines remain the fallback when no browser is open.

The same status reading drives the compact indicator beneath the chat composer. It labels the portal as checking, active, partly active, unavailable, not configured, status unavailable or restarting, includes listener counts, and does not claim the portal is active unless a listener is actually listening. It is not interactive and cannot open Settings. The page and the indicator share one five-second poll, so having both visible does not double the requests; the poll pauses while the tab is hidden or neither surface is rendered.

For development or a manual install, insert a row that loads `src/index.js` directly. Use this instead of the bundle install, not alongside it. A relative path in an inserted row is anchored beside the patch file that contains it, so this example expects the checkout at `$DSH_HOME/profiles/<profile>/plugins/dsh-portal`; use an absolute path instead if it lives elsewhere:

```yaml
- insert:
    - id: dsh-portal-manual
      name: ./plugins/dsh-portal/src/index.js
      config:
        listeners:
          - address: "127.0.0.1"
            port: 3088
```

A row inserted this way has no plugin manager card: the card belongs to the bundle install. It is otherwise the same plugin and takes the same `listeners` shape.

For a phone, the two usual setups are:

- A loopback listener plus `tailscale serve --bg 3088`, which gives `https://<machine>.<tailnet>.ts.net` with a certificate Tailscale issues and renews.
- A listener on the tailnet address, which gives `http://<tailnet-ip>:3088`. The traffic is encrypted by Tailscale, but the browser sees an insecure origin, so clipboard, notifications and PWA install are unavailable.

## Compatibility

The declared range is `engines.dsh: >=0.2.2-rc.5 <0.4.0`. Three jobs keep the matrix honest: the blocking `floor` job installs the declared floor `0.2.2-rc.5`, the blocking `supported` job installs the newest published DSH that satisfies that range and must pass the default suite and the disposable-Host smoke test, and a separate non-blocking `probe` job tracks the newest published release above the range and records its outcome without gating pull requests. `0.2.3-alpha.4` is in range and is checked manually on disposable Hosts; it has no blocking job. The probe keeps a future contract break visible instead of hiding it, and it makes no support claim for the probed release ([D-021](docs/decisions.md#d-021-how-should-the-plugin-support-dsh-023-and-03x)). The Phase 6 checks for configuration GET, validation, a reversible save and restart, the listener route and the indicator are recorded in [docs/plan.md](docs/plan.md).

| DSH version     | Status                                              | Evidence                                                                                                                                                                                                                             |
| --------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0.2.2-rc.5`    | Declared floor, blocking and tested green           | Default suite and disposable-Host smoke pass: `install=bundle retry=ok status=ok proxy=ok config=ok edit=ok`; legacy `ctx.connection.authenticatedUrl` seam; manual Phase 6 configuration, listener-route and indicator checks pass. |
| `0.2.3-alpha.4` | In range, tested manually and green                 | Same default suite and smoke; event seam (`webserver/entry-url`) with the lazy loader wait; the same manual Phase 6 checks pass, with no blocking job.                                                                               |
| `0.3.0-rc.2`    | Newest supported release, blocking and tested green | Default suite and smoke; real-Host end-to-end check passes 4/4; the client module is served with the `settings.section` and `conversation.composer.dock` registrations; manual Phase 6 checks pass, including the home-patch branch. |
| DSH `0.4.x`     | Out of scope                                        | Stable `0.4.0` and later are outside the range. Supporting the 0.4 line needs a new decision and matrix.                                                                                                                             |

DSH matches `engines.dsh` with `includePrerelease`, so a future `0.4.0` pre-release would satisfy the `<0.4.0` bound and would be selected by the blocking `supported` job; the non-gating probe would record stable releases above the range. The range was verified against the DSH 0.3.0-rc.2 resolver on 2026-12-14.

## Versioning and releases

The distribution name is `@lucasholik/dsh-portal`. Each release is published to npm under that name, and the package version is independent of the DeepSeek Harness version it supports. Releases are cut from `main`, tagged `vX.Y.Z` and given a GitHub Release. A release is never cut from another branch. The first public release was `0.3.0`. The next release is `0.4.0`, cut by the owner from `main` after the Phase 6 pull request merges.

The package is still `0.x`, so the usual semver promises are reduced on purpose:

- A patch release, for example `0.2.1`, fixes a bug, a documentation error or a packaging mistake without changing the configuration shape, the listener behaviour or the declared DSH range.
- A minor release, for example `0.2.0` or `0.3.0`, may change behaviour or the configuration shape. Under `0.x`, a breaking change is a minor release, not a major one.
- A major release, `1.0.0` and later, is reserved for the point where the plugin interface and the declared DSH contract are stable enough to promise compatibility across releases.

`engines.dsh` moves with the code, not with the package version. A release that widens or narrows the tested range is at least a minor release, and the compatibility evidence in the table above must exist before the range changes. The range stays a narrow tested range (D-007 and D-021).

The release helper checks `main`, a clean tree and the gates, updates `package.json` and `package-lock.json` together, runs the gates again on the bumped tree, commits `Release X.Y.Z`, creates the annotated tag `vX.Y.Z`, pushes the branch and the tag, and stops before publishing. Run it from the repository root:

```sh
user-scripts/release.sh 0.4.0
```

On Windows use `user-scripts\release.bat 0.4.0`. A single leading `v` is accepted. Publishing is a deliberate manual step with your own npm login and 2FA, so the helper prints the exact `npm publish --access public` command and never runs it. The full checklist, the verification steps and the rollback and deprecation path are in [docs/RELEASING.md](docs/RELEASING.md).

`dsh plugin add` installs through pnpm, so pnpm must be available on the machine that runs the install; the release helper itself does not use pnpm.

## Current limitations

- The plugin manager card belongs to the bundle install; a manual drop-in row has no card (D-005).
- `engines.dsh` is a narrow tested range, `>=0.2.2-rc.5 <0.4.0` (D-007 and D-021). The activation probe and the entry-URL resolver give a named error when a service is missing or changed, but they cannot repair a changed contract; a future DSH release outside the range, or a change to the `settings.section` slot, needs a new decision and matrix (E-041 and E-042).
- A listener that cannot bind retries indefinitely at up to 30 s intervals, so a permanently held port or a missing address stays `retrying`; the panel shows that state and the last error while the logs remain the fallback (E-001 and E-002).
- The panel reports listener state only. It cannot tell a healthy loopback listener with no `tailscale serve` front from a reachable one, and it cannot report a Host origin that changed while the plugin is active (E-003 and E-014). The settings page, edit form and composer indicator registrations are proved by the tests and the served-module checks recorded in [docs/plan.md](docs/plan.md), but their rendered appearance, the 390 px layout and the light and dark themes were not checked in a browser by the agent and remain unverified for the owner's visual check.
- A Host origin that itself serves HTTPS with a certificate Node does not trust is not supported (E-017); the proxy expects the default plain-HTTP loopback origin.
- The type check is still a documented placeholder (D-001); the lint, format and test gates run, and Biome is a development dependency only.
- The plugin manager card was checked through its installed title, description, detail document and icon resources, not in a browser, so its rendered appearance is unverified.

## Security

A client that can reach a listener is the owner: it can run commands, read files and change settings. The listener is therefore the security boundary. Keep it on loopback behind a private proxy or VPN, restrict it with tailnet ACLs, and do not publish it to the internet.

Read [docs/SECURITY.md](docs/SECURITY.md) before you expose a listener. It covers the threat model, the recommended loopback plus `tailscale serve` and direct tailnet setups, the known failure modes, incident response and per-platform walkthroughs for macOS, Windows and Linux. A least-privilege Tailscale policy sample is in [docs/tailscale-acl.example.json](docs/tailscale-acl.example.json).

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

Run `user-scripts/install.sh` (or `user-scripts/install.bat`) once. It runs `npm install` and installs Biome 2.6, pinned exactly as the only development dependency. The package requires Node.js `^24.22.3 || >=26.13.1` (`engines.node`), the DSH 0.2.3 and later requirement. The test suite itself needs no dependency, no network and no Biome install:

- `npm test` (or `user-scripts/test.sh`) runs the Node test runner.
- `npm run lint` runs `biome check .`: formatting, the recommended lint rules and import sorting over `src/`, `test/`, the root Markdown files, the Markdown under `docs/` and the JSON configuration, without writing files.
- `npm run format:check` reports formatting differences only and never writes.
- `npm run format` rewrites JavaScript, JSON and Markdown in place, including the root Markdown files. `docs/completed_plan.md` is excluded because it is append-only, and `package-lock.json` is owned by npm and never processed by Biome.
- `npm run typecheck` is still a placeholder: plain ESM JavaScript with JSDoc and no type checker yet (D-001).

There is no build step (D-001), so `user-scripts/build.sh` stays a placeholder. `user-scripts/run.sh` runs `npm run dev`, which has no entry point because the plugin loads inside a DSH Host, through the bundle install above or the drop-in row. See [AGENTS.md](AGENTS.md) for how work is planned and reviewed, [ARCHITECTURE.md](ARCHITECTURE.md) for the code map, and `docs/` for plans, decisions and the completed phase record.
