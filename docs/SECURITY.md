# Security guidance

This guide is for the person who installs and operates dsh-portal. It explains what the plugin does with credentials, what a listener exposes, which network setups are safe, what can go wrong, and what to do if a listener may have been reached by the wrong person. Read it before you configure a listener that is reachable from another device.

The short version: the listener is the security boundary. A client that can reach a listener and use the GUI holds owner-level access to the machine. The plugin does not add a login screen, and it does not make an unsafe network safe.

## Reporting a vulnerability

Please report suspected vulnerabilities in dsh-portal privately. Do not open a public issue, discussion or pull request containing vulnerability details.

Use GitHub's private vulnerability reporting: open the repository's **Security** tab, select **Advisories**, then **Report a vulnerability** (direct link: <https://github.com/LucasHolik/dsh-portal/security/advisories/new>). The report remains private between you and the maintainer while it is discussed.

Include:

- the affected release or commit and the DeepSeek Harness version;
- the listener setup, including whether it uses loopback with `tailscale serve`, tailnet, LAN or TLS and whether an `allow` list is configured;
- the expected impact and the smallest reproduction you can provide;
- any mitigation you have identified.

Never include a DeepSeek Harness launch token, an owner cookie, a TLS private key or any other live credential. Redact credentials from configuration, logs and screenshots; describe where the credential is exposed instead.

If private vulnerability reporting is unavailable, open a public issue asking for a private reporting channel. Do not put vulnerability details in that issue.

## Threat model

### What a client that reaches a listener can do

The plugin forwards requests to the running DeepSeek Harness Host and injects the Host's owner cookie. A client that can open a TCP connection to a listener and speak HTTP or WebSocket to it is treated by the Host as its owner. Through the GUI and the RPC channel that client can:

- run commands and use the agent tools the owner can use;
- read and write files the Host can reach;
- change Host and plugin settings;
- read the conversations and attachments that the Host stores.

No second password, device check or per-client permission is asked. The listener does not distinguish a phone on your tailnet from a browser on a compromised machine that can route to it. Treat reachability as equivalent to sitting at the Host.

### The launch token never reaches the browser

At activation the plugin calls the Host's `ctx.connection.authenticatedUrl(origin)` and receives a tokenised URL on the loopback origin. It uses that URL once per cookie exchange, over a request inside the machine, and never sends it to a browser. The plugin does not log the token, return it from the status route, store it in the status snapshot, or include it in its errors.

The exchange reads the owner cookie from the response and keeps it in memory for the lifetime of the plugin activation, which is normally the life of the Host process. The proxy adds that cookie to every forwarded HTTP request and WebSocket upgrade, replacing any cookie the client sent. The browser never needs the launch token or the cookie value to use the portal, so the portal URL itself is token-free and can be bookmarked. The cookie is refreshed once when a replayable request receives a `401`; a request with a body is not replayed, and its `401` is passed through while the cookie is refreshed for the next request.

### TLS termination

TLS terminates in one of two places:

- at the listener, when the listener sets `tls.certFile` and `tls.keyFile`. The pair is validated once at activation, and every later connection uses that in-memory material. Rotating the files needs a Host reload; the listener does not re-read them.
- at `tailscale serve`, when a loopback listener is published through it. Tailscale obtains and renews the certificate, and the leg from `tailscale serve` to `127.0.0.1` is plain HTTP inside the machine.

Without one of those, the browser connects over plain HTTP. On a direct tailnet listener, Tailscale still encrypts packets between the two devices, but the browser sees an insecure `http:` origin, so features that require a secure context, including clipboard access, notifications and PWA installation, are unavailable. On a LAN listener there is no Tailscale encryption at all unless the listener itself terminates TLS.

When the listener terminates TLS, the leg from the proxy to the Host's loopback origin is still plain HTTP unless the Host origin itself is `https:`. A Host origin that serves HTTPS with a certificate Node does not trust is not supported (see [E-017](https://github.com/LucasHolik/dsh-portal/blob/main/docs/edge_cases.md#e-017-the-host-origin-itself-serves-https-with-a-certificate-node-does-not-trust)).

### The allowlist is defence in depth, not authentication

Each listener can set an `allow` list of IPv4 or IPv6 literals and CIDRs. The guard checks the socket's remote address before the proxy or the origin sees the request. A denied HTTP request gets a short `403`, a denied WebSocket upgrade gets a raw `403`, and a listener with a configured list fails closed when the remote address is missing. Forwarding headers such as `X-Forwarded-For` are never trusted.

That check is useful for narrowing a direct tailnet or LAN listener to known addresses, but it is not proof of identity and it cannot separate devices behind `tailscale serve`. In that setup every tailnet client arrives at the loopback listener from `127.0.0.1`, so all clients look the same and an `allow` list cannot distinguish them. Use tailnet ACLs to decide which devices may reach the `serve` front, or bind a tailnet address directly so the listener sees the real remote address.

### The Host's own browser authentication still applies

The proxy does not disable, weaken or replace the Host's browser-authentication fence. The Host still checks every forwarded request, and the proxy satisfies that check by presenting the owner cookie. The proxy rewrites the `Host` and `Origin` headers to the Host's loopback authority because that is the origin the Host expects for its own GUI; this is not an authentication bypass.

The read-only status route, `/api/dsh-portal/status`, is token-free but is registered on the Host's existing `/api` bridge, which applies the Host and Origin fence and browser authentication. The panel reads it from the same origin with an ordinary `fetch`.

The listener configuration route, `/api/dsh-portal/config`, sits on the same `/api` bridge and inherits the same Host and Origin fence and browser authentication. GET returns the current listener array and whether editing is available; POST validates a candidate, rejects a stale baseline and saves only through the Host's `configEditor.edit` service, never by reading, filtering or writing the profile's `cordis.patch.yml` itself. The Host's editor validates, persists and reconciles the candidate, and a candidate equal to the current configuration is not written or restarted. A missing configuration editor or running plugin entry leaves the route read-only and the plugin active. The route exists only when the Host provides the exact Fetch seam; without it the plugin keeps its existing surface and registers no configuration route. When no listener is configured, the routes still exist so the owner can add the first one; that state starts no listener, proxy, cookie session or TLS read. Responses are uncached and contain no launch token, owner cookie, PEM content or stack trace. A save that restarts the plugin can lose its HTTP response; the page then re-reads the configuration under the same authentication before reporting success or failure, and never retries a write automatically while one request is pending. A client that reaches a listener can already open the GUI and act as its owner (see above), so this route gives a listener client no authority it did not already have, and it creates no unauthenticated surface. The plugin cannot distinguish a direct owner from a proxied owner without a new trust seam.

The plugin adds no second authentication layer. It does not create accounts, identify devices, issue its own sessions or offer per-client permissions. Its only credential handling is the owner-cookie exchange described above.

### Assumptions

This model assumes the machine itself is trusted, the Host and its profile are controlled by the owner, and the user does not deliberately weaken the Host's checks. It does not protect against a compromised operating system, a malicious browser extension running with owner permissions, or someone who already has local access to the Host. A local process can reach a loopback listener directly, with or without this plugin.

## Recommended setups

Choose a setup before you configure anything. The three arrangements below are the supported choices; the first is preferred for a typical single-owner machine.

### Loopback listener with `tailscale serve` (preferred)

Bind a listener on loopback and publish it to the tailnet with `tailscale serve`. In the profile's `cordis.patch.yml`:

```yaml
- id: dsh-portal
  config:
    listeners:
      - address: "127.0.0.1"
        port: 3088
```

Then run:

```sh
tailscale serve --bg 3088
```

Tailscale listens on `https://<machine>.<tailnet>.ts.net` (port 443) with a certificate it issues and renews, terminates TLS there, and forwards to `127.0.0.1:3088`. The listener is not bound to a non-loopback interface.

**Use when**: this is the default recommendation for one owner, one Host and a normal personal tailnet.

**Trade-offs**: the setup depends on `tailscale serve` being configured. A healthy loopback listener with no `serve` front is unreachable from another device while the panel still reports `listening` ([E-014](https://github.com/LucasHolik/dsh-portal/blob/main/docs/edge_cases.md#e-014-tailscale-is-running-but-serve-is-not-configured)). The `allow` list on the loopback listener cannot distinguish tailnet devices, because every client arrives as `127.0.0.1`; the tailnet ACL is the device control. Anyone whose device the ACL admits gets owner access.

### Tailnet listener

Bind the machine's tailnet address directly, for example `100.101.102.103:4443`, and optionally terminate TLS at the listener:

```yaml
- id: dsh-portal
  config:
    listeners:
      - address: "100.101.102.103"
        port: 4443
        allow:
          - "100.64.0.0/10"
        tls:
          certFile: "/path/to/cert.pem"
          keyFile: "/path/to/key.pem"
```

Replace `100.101.102.103` with the Host's own tailnet address, which you can read with `tailscale ip -4`. Remove the `tls` block for plain HTTP. With TLS, the certificate must match the name clients use, for example a Tailscale-issued certificate for `<machine>.<tailnet>.ts.net` when MagicDNS resolves that name; the pair is read once at activation, so renewal needs a Host reload.

**Use when**: you want a stable port without `tailscale serve`, you want the listener to see real tailnet source addresses so a per-device `allow` list is meaningful, or you terminate TLS with your own trusted certificate.

**Trade-offs**: a plain HTTP listener gives an insecure browser origin, even though Tailscale encrypts the transport. With TLS you own certificate renewal and distribution. Tailnet ACLs still apply to traffic reaching this port, and every device the ACL admits holds owner access.

### LAN listener

Bind a LAN address only on a trusted network, with a narrow `allow` list and a matching host-firewall rule:

```yaml
- id: dsh-portal
  config:
    listeners:
      - address: "192.168.1.20"
        port: 3088
        allow:
          - "192.168.1.50/32"
```

**Use when**: Tailscale is not available, or the only client is a known device on a trusted home or office network that you control.

**Trade-offs**: there is no Tailscale ACL and no WireGuard encryption. The LAN is the boundary, and a source address is not proof of identity. Do not use this setup on guest, public or otherwise untrusted Wi-Fi, and do not use a broad CIDR such as the whole LAN unless every device on it is trusted. The host firewall must mirror the `allow` list; an `allow` list alone does not stop traffic to other services, and a DHCP address change can break both. Plain HTTP gives an insecure browser origin; if you need TLS, the certificate has to be trusted by every client device, which is usually more work than using Tailscale.

### Setups to avoid

Do not publish a listener to the internet. Do not configure router port forwarding, a DMZ host or an internet-facing reverse proxy for it. Do not use `tailscale funnel`; it exposes the listener to the public internet, and tailnet ACLs do not make that safe. Do not bind a wildcard address; the configuration rejects `0.0.0.0`, `::` and their equivalent forms anyway.

The plugin has no authentication layer of its own. A public listener would hand owner-level control of the machine to anyone who finds it, and the `allow` list is a source-address filter, not a login.

## Failure modes

The status panel reports listener state and the configured allowlist only. It does not test reachability, and it cannot see a missing `tailscale serve` front or a changed Host origin. These are the known cases where a listener looks healthy but the operator's expectation is wrong. The full records are in [docs/edge_cases.md](https://github.com/LucasHolik/dsh-portal/blob/main/docs/edge_cases.md).

### E-003: the Host restarts and picks a different origin port

**Symptom**: requests through the listener fail with a short `502` (`the origin is unreachable`) or `503` (`the owner cookie is unavailable`), while the panel still shows the listener as `listening`.

**Cause**: the proxy captures the Host origin at activation and dials that fixed origin for every request. A bind is independent of the origin, so the listener stays up even when the captured loopback port no longer exists.

**What to do**: restart the Host process, or reload the plugin, so activation captures the new origin. Confirm by loading the GUI through the listener. Do not trust the panel's `listening` badge for end-to-end health.

### E-014: Tailscale is running but `serve` is not configured

**Symptom**: the panel shows `listening`, the GUI works at `http://127.0.0.1:3088` on the Host, but another device cannot open `https://<machine>.<tailnet>.ts.net`.

**Cause**: `tailscale serve` is the front that forwards tailnet HTTPS traffic to the loopback listener. Without it, the listener is healthy but private to the machine.

**What to do**: run `tailscale serve status`. If no mapping exists, run `tailscale serve --bg 3088` and check the status again. If `serve` is configured but still unreachable, check that the client device is signed in to the same tailnet, that MagicDNS and HTTPS certificates are enabled in the admin console, and that your ACL grants reach the machine. As a fallback, use a direct tailnet listener on port 4443.

### E-017: the Host origin serves HTTPS with an untrusted certificate

**Symptom**: the GUI never loads through the listener; forwarded requests return `503` while the cookie is unavailable, or `502` if a cookie was cached before the certificate became untrusted.

**Cause**: the plugin expects the default plain-HTTP loopback origin. If `ctx.webServer.getOrigin()` returns an `https:` origin with a self-signed or otherwise untrusted certificate, Node's default certificate verification rejects the exchange and the proxy's connection.

**What to do**: run the Host with its default plain-HTTP loopback origin. Do not disable Node's certificate verification globally to work around this. If you need TLS in front of the Host, terminate it at `tailscale serve` or at the listener, not at the Host origin. A Host that requires its own HTTPS origin is not a supported configuration in this release.

### E-019: a client aborts during the cookie bootstrap

**Symptom**: no visible error; a client disconnects while the token exchange is in progress.

**Cause**: the proxy notices a destroyed response only after the cookie session resolves. One origin request may still be sent after the client aborts.

**What it means**: the request is the one the client had already made, it is harmless, and the socket is torn down afterwards. It does not grant the aborted client any additional access and it does not extend the session. Cancelling a request is not a security boundary in this path.

**What to do**: no action. This is recorded as not handled in [E-019](https://github.com/LucasHolik/dsh-portal/blob/main/docs/edge_cases.md#e-019-the-client-disconnects-during-the-cookie-bootstrap-or-401-refresh); do not rely on a client abort to stop a request that is already in flight.

## Incident response

Use this checklist if a listener may have been reachable by someone who should not have owner access, or if you are unsure who could reach it. Work through it in order; containment comes before investigation.

1. **Stop the Host.** Quit the desktop app or stop the Host process. The listeners live inside the Host process, so this closes them and stops the proxy and the cookie session. Do this before editing configuration.
2. **Remove the listener.** Edit the profile's `cordis.patch.yml` and either set `listeners: []` or remove the by-id override so the bundle's empty row applies again; if you used a manual `insert:` row instead, remove that row. If the listener was published with `tailscale serve`, run `tailscale serve reset` and confirm with `tailscale serve status` that no mapping remains. Remove any LAN firewall rule you added for the listener.
3. **Restart the Host to rotate the launch token.** A new Host process mints a new launch token, so a tokenised URL from the old process should stop working. The portal URL is token-free, but the proxy needs the new token to obtain a cookie for a listener you later restore. Do not paste the old tokenised URL into a ticket, chat, issue or commit.
4. **Do not assume the owner cookie was revoked.** The plugin keeps the owner cookie only in memory, so stopping the Host discards the proxy's copy. The Host's own browser-session credential is a separate matter: DSH writes a browser-session credential to `$DSH_HOME/.credentials.yaml` (observed in [E-035](https://github.com/LucasHolik/dsh-portal/blob/main/docs/edge_cases.md#e-035-the-helpers---keep-flag-leaves-the-host-credential-file-behind)). A Host restart may or may not invalidate an owner cookie that was already issued; this repository does not document a revocation command. Check the DSH documentation or source for the credential store and its sign-out path, and verify from a browser that a previously connected session no longer has access. If you cannot verify it, clear or rotate the credential store as DSH documents and sign in again.
5. **Review the tailnet.** Run `tailscale status` and open the admin console. Remove devices you do not recognise, check that every remaining device is one you control, and review the ACL grants that reach this Host. Narrow or remove broad grants. If you use tailnet auth keys, rotate any key that may have been exposed and never include its value in a ticket.
6. **Review TLS material and files.** If a listener's TLS key may have been read, treat it as compromised, replace the certificate and key, and reload the Host because the plugin reads the pair once at activation. Check file permissions on the certificate, key and profile patch. Check the Host log for listener lifecycle messages. The plugin logs listener state transitions; it answers allowlist denials with a `403` and proxy failures with `502` or `503`, but it does not log the denied address or the failed request, so use browser developer tools, Host and system logs, and tailnet logs for client evidence.
7. **Re-enable narrowly.** Prefer loopback plus `tailscale serve` with a tailnet ACL. Restore one listener, verify from a single known device, and watch the panel and the log before widening access.

What is known: a new Host process creates a new launch token, the old tokenised URL should stop working, and the proxy's in-memory cookie is discarded when the Host stops. What you must verify: whether the Host's persisted owner cookie survives a restart, and how your Host version revokes it.

## Platform walkthroughs

These walkthroughs use the preferred loopback setup. All examples use placeholders: replace `<profile>`, `<machine>`, `<tailnet>`, `100.101.102.103`, `192.168.1.20` and `192.168.1.50` with your own values. Never use a real tailnet name, token or credential in a note, issue or commit.

The profile patch is at `$DSH_HOME/profiles/<profile>/cordis.patch.yml` on macOS and Linux, and at `%DSH_HOME%\profiles\<profile>\cordis.patch.yml` on Windows. Use the profile you actually boot; the examples use `desktop`. Install the plugin first with `dsh plugin --profile desktop add @lucasholik/dsh-portal` if you have not already; the install needs pnpm, because DSH forwards `dsh plugin add` to pnpm. The plugin supports the tested DSH range `>=0.2.2-rc.5 <0.4.0`. The first public release was `0.3.0`; the current release is `0.4.0`, published on 2026-12-20. Immediately after a new release is published, pnpm's minimum release age may keep an unversioned install on the previous version; name the exact version to install `0.4.0` straight away. The tested releases are listed in the README.

### macOS

1. Install Tailscale from [tailscale.com/download](https://tailscale.com/download) or the Mac App Store, open it and sign in. The menu-bar icon should show a connected state. If the `tailscale` command is not on `PATH`, use the CLI inside the app or install the standalone package.
2. In the Tailscale admin console, enable MagicDNS and HTTPS certificates for the tailnet. `tailscale serve` needs HTTPS certificates enabled to serve the `*.ts.net` name.
3. Override the plugin row in `$DSH_HOME/profiles/desktop/cordis.patch.yml`:

   ```yaml
   - id: dsh-portal
     config:
       listeners:
         - address: "127.0.0.1"
           port: 3088
   ```

   A by-id patch replaces the whole `config`, so restate every listener you need.

4. Quit and reopen the Host, or reload the plugin, so the listener starts and the panel shows `Listening`.
5. Publish the loopback listener:

   ```sh
   tailscale serve --bg 3088
   tailscale serve status
   ```

6. Open `https://<machine>.<tailnet>.ts.net` on the Mac. It should show the ordinary DSH Web GUI, not a token page.
7. Verify from a second device as described below.
8. To undo: run `tailscale serve reset`, set `listeners: []` in the profile patch (or remove the override), restart the Host, and optionally remove the plugin through the plugin manager.

For a direct tailnet listener, use the configuration under [Tailnet listener](#tailnet-listener), bind the address printed by `tailscale ip -4` on port 4443, and open `http://100.101.102.103:4443` (plain HTTP) or the HTTPS name with a matching certificate. `serve` is not needed in that setup.

### Windows

1. Install Tailscale from [tailscale.com/download/windows](https://tailscale.com/download/windows), sign in, and confirm in PowerShell that the machine is connected:

   ```powershell
   tailscale status
   ```

2. In the admin console, enable MagicDNS and HTTPS certificates.
3. Edit `%DSH_HOME%\profiles\desktop\cordis.patch.yml` and add the same loopback listener block shown in the macOS walkthrough. For a direct tailnet or LAN listener, use the configuration under [Tailnet listener](#tailnet-listener) or [LAN listener](#lan-listener) instead. Keep LF or CRLF consistently; the plugin does not care, but the file must stay valid YAML.
4. Restart the Host so the listener starts and the panel shows `Listening`.
5. Publish it and check the mapping:

   ```powershell
   tailscale serve --bg 3088
   tailscale serve status
   ```

6. Open `https://<machine>.<tailnet>.ts.net` in a browser on the Windows machine.
7. Verify from a second device, then undo with `tailscale serve reset` and by restoring `listeners: []`.

**Windows firewall notes.** A loopback listener plus `tailscale serve` needs no new inbound rule: `serve` reaches `127.0.0.1` inside the machine. If Tailscale itself is blocked, allow the Tailscale app on private networks. A direct tailnet listener on `100.101.102.103:4443` may need an inbound TCP rule scoped to the tailnet range and the Private profile:

```powershell
New-NetFirewallRule -DisplayName "DSH portal tailnet" -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort 4443 -RemoteAddress 100.64.0.0/10 -Profile Private
```

A LAN listener should have a narrow rule instead, scoped to one client address and the Private profile, and no Public-profile rule:

```powershell
New-NetFirewallRule -DisplayName "DSH portal LAN" -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort 3088 -RemoteAddress 192.168.1.50 -Profile Private
```

Remove a rule with `Remove-NetFirewallRule -DisplayName "DSH portal LAN"`. The firewall rule and the listener's `allow` list must agree; neither replaces the other.

### Linux

1. Install Tailscale with your distribution's package or the instructions at [tailscale.com/download/linux](https://tailscale.com/download/linux), then bring it up:

   ```sh
   sudo tailscale up
   tailscale status
   ```

2. Enable MagicDNS and HTTPS certificates in the admin console.
3. Edit `$DSH_HOME/profiles/desktop/cordis.patch.yml` and add the loopback listener block. For a direct tailnet or LAN listener, use the configuration under [Tailnet listener](#tailnet-listener) or [LAN listener](#lan-listener) instead.
4. Restart the Host so the listener starts and the panel shows `Listening`.
5. Publish it; depending on the installation, `serve` may need `sudo`:

   ```sh
   sudo tailscale serve --bg 3088
   tailscale serve status
   ```

6. Open `https://<machine>.<tailnet>.ts.net` on the Linux machine.
7. Verify from a second device, then undo with `sudo tailscale serve reset` and by restoring `listeners: []`.

**Linux firewall notes.** With `serve`, no inbound port has to be opened for 3088, because `serve` connects to loopback. For a direct tailnet listener, allow TCP 4443 from `100.64.0.0/10` on the tailnet interface if your default policy blocks it. For a LAN listener, allow only the client address:

```sh
sudo ufw allow from 192.168.1.50 to any port 3088 proto tcp
```

With firewalld, use a rich rule with the same narrow source:

```sh
sudo firewall-cmd --permanent --add-rich-rule='rule family="ipv4" source address="192.168.1.50/32" port port="3088" protocol="tcp" accept'
sudo firewall-cmd --reload
```

Remove the ufw rule with `sudo ufw delete allow from 192.168.1.50 to any port 3088 proto tcp`, or delete the firewalld rich rule and reload. Check the effective rules after the change; a distribution default can still allow more than you intended.

### Verify from a second device

1. Install Tailscale on the second device and sign in to the same tailnet. A device outside the tailnet is an internet client and this guide does not support it.
2. Open the portal URL, for example `https://<machine>.<tailnet>.ts.net`. You should see the DSH Web GUI directly.
3. Open Settings, Portal listeners (the page also appears on the Plugins page). The panel should show the listener as `Listening` and the allowlist you configured (or `All addresses`).
4. Make one harmless owner-level check that the GUI is really working, for example open an existing conversation; do not change settings while testing.
5. If the GUI fails but the panel says `Listening`, work through the failure modes above. The panel does not test reachability.

### Undo a setup

1. Run `tailscale serve reset` (with `sudo` where your installation needs it) and confirm with `tailscale serve status`.
2. Restore the profile patch to `listeners: []`, or remove the by-id override.
3. Remove any LAN firewall rule you added.
4. Restart the Host. If you are removing the plugin entirely, use the plugin manager's uninstall action or the DSH CLI command for the profile, and confirm the `dsh-portal` row is gone from `--dump-config`.

## Tailscale ACL sample

[docs/tailscale-acl.example.json](tailscale-acl.example.json) is a least-privilege policy sample for this plugin. It is a starting point, not something the plugin installs or enforces. It defines:

- a placeholder group, `group:operators`, whose member must be replaced with the real operator account;
- a tag, `tag:dsh-portal`, owned by that group;
- one grant that lets the group reach the tagged machine on `tcp:443` for `tailscale serve` and `tcp:4443` for a direct tailnet listener.

Port 3088 is deliberately absent. Tailnet traffic to a `serve` front arrives on 443, and in the documented setups 3088 is a loopback port that is not reachable over the tailnet. Do not add 3088, UDP, SSH, port ranges, `*`, `autogroup:member`, `0.0.0.0/0` or `::/0` to this policy.

To apply it:

1. Copy the file, replace `operator@example.com` with the account that operates the Host, and decide whether you need both ports. Keep only `tcp:443` for the `serve` setup or only `tcp:4443` for a direct listener; the sample keeps both because it documents both.
2. In the Tailscale admin console, open Access controls, merge the groups, tag owners and grants into your policy, and use the preview or tests before saving. Existing broad grants, for example one that admits every member to every machine, still apply until you remove them.
3. Tag the Host with `tag:dsh-portal` (for example `sudo tailscale up --advertise-tags=tag:dsh-portal`, or through the admin console). A tagged device is governed by the tag's owner and grants, not by a user account.
4. Confirm from an operator device that the portal loads, and from a device outside the group that it does not.

Tailscale ACLs and the plugin's `allow` list are different layers. The ACL decides which tailnet devices may open the port; the `allow` list is checked by the listener against the socket's remote address. Keep both narrow where you use both.

## Listener status and editing

The page under Settings, Portal listeners (also on the Plugins page) shows each configured listener's address and port, its state, its last error and its configured `allow` list. The status view does not prove that a listener is reachable, that `tailscale serve` is configured, that the Host origin still exists, or that your ACLs admit the device you are holding. A listener can be `listening` and still be unusable from another device (E-003 and E-014). Use it as a diagnostic view, not as a guarantee of availability or security.

An explicit Edit listeners mode lets the owner change the address, port, optional allow list and optional TLS certificate and key paths, and add or remove listeners. It is an owner action on the same `/api` bridge as the rest of the GUI, so every owner browser session can reach it, including one opened through a listener; a client that reaches a listener already holds owner-level access. The plugin adds no second authentication layer and cannot distinguish a direct owner from a proxied owner without a new trust seam.

Every save goes only through the Host's `configEditor.edit` service; the plugin never reads, filters or writes the profile's `cordis.patch.yml` itself. The Host's configuration editor validates, persists and reconciles the candidate. Ordinary listener fields restart the plugin, so portal clients briefly disconnect and reconnect; a candidate equal to the current configuration is not written or restarted. When the Host cannot activate a candidate it keeps the previous configuration and rolls back, and the page shows the activation failure. A higher-layer override or a concurrent edit is refused with its own result and a reload step; on DSH 0.3.0-rc.2 a home-patch override may be updated in that home patch, while the older releases reject the override. A manual `insert:` row is also refused as overridden, so the page cannot edit it and that row's `config` must be changed in the profile patch by hand. The page validates only basic input shape; the Host's field-keyed errors are the authority. If the Host lacks the configuration editor or the running plugin entry, the page stays read-only and names the reason, and no save is attempted. An empty configuration with the Fetch seam still registers the status and configuration routes so the first listener can be added; it starts no listener, proxy, cookie session or TLS read.

The panel changes configuration only through that route; it does not start or stop listeners directly, enforce the allowlist, make authentication decisions, or change a Tailscale policy.

The status data comes from `/api/dsh-portal/status`, a token-free JSON route on the Host's `/api` bridge. It is behind the Host's browser authentication like the rest of the GUI, and it contains no token or cookie value. It is not an unauthenticated endpoint and it does not expose the proxy's credentials.

The same status reading also appears as a compact indicator beneath the chat composer. Collapsed, it shows only a status light and bold state label; activating it with a pointer, Enter or Space opens a floating popup anchored above it with listener count, endpoints and states, and activating it again, pressing Escape, or clicking or pressing outside closes it. It cannot open Settings or change anything, and shares one poll with the Settings page. It reads only the status route and never the configuration route. It is a diagnostic label, not an additional access or authentication surface.
