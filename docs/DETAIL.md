![A phone and a laptop reach the DeepSeek Harness Web GUI through a gateway on a private network](preview.svg)

## Functionality

DSH portal serves the DeepSeek Harness Web GUI that is already running on this machine through the listeners you configure. It exchanges the Host launch token for the owner cookie once and injects that cookie on forwarded requests, so a client connects without a token in its address bar. Plain HTTP and WebSocket upgrades are proxied unchanged, which keeps the RPC channel, event streams, attachments and the rest of the live GUI working.

A listener can also terminate TLS itself from a certificate and key file, so the address can be `https://` and the browser treats it as a secure origin. The pair is read once when the Host activates the plugin; rotating it needs a Host reload.

## Usage

Install the bundle with `dsh plugin --profile desktop add @lucasholik/dsh-portal`, then configure at least one listener by overriding the inserted `dsh-portal` row by id in the profile's `cordis.patch.yml`. The install needs pnpm, because DSH forwards `dsh plugin add` to pnpm. The plugin manager shows the installed bundle and its detail page. The override replaces the whole `config`, so restate every listener you need. The first public release is `0.3.0`.

Each listener binds one concrete IPv4 or IPv6 address on a port, with an optional `tls` object holding `certFile` and `keyFile`. Keep a loopback listener behind `tailscale serve`, or bind a tailnet or LAN address directly. The manual `insert:` row in the profile patch remains available for development and does not appear in the plugin manager.

## Limitations

The installed row starts nothing until a listener is configured, by design. A listener that cannot bind retries with exponential back-off from 1 s to a 30 s cap and keeps the Host running; a failure it cannot recover from stops that listener only. A listener that targets the Host origin is refused at activation, and a missing Host entry-URL seam fails closed with a named compatibility error instead of proxying without a token. The declared range is `engines.dsh: >=0.2.2-rc.5 <0.4.0`, tested on 0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2; supporting the 0.4 line needs a new decision and matrix. Each listener can restrict clients by source address with an optional `allow` list of IPv4 or IPv6 literals and CIDRs; a denied request receives a short `403` and never reaches the proxy, and an omitted list allows every address. A read-only status panel under Settings, Portal listeners shows each listener's state, last error and allowlist; the page also appears on the Plugins page. A Host origin that serves HTTPS with a certificate Node does not trust is unsupported, because the proxy expects the default plain-HTTP loopback origin.

A client that can reach a listener holds owner-level access to this machine: it can run commands, read files and change settings. Treat the listener as the security boundary, keep it on loopback or a private network, and never publish it to the internet. The threat model, recommended setups and a Tailscale ACL sample are in the [security guide](SECURITY.md).
