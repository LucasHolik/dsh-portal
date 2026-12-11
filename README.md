# dsh-portal

Open the DeepSeek Harness Web GUI that is already running on your computer from your phone, a tablet or another machine, over a private network, without copying a launch token each time.

**Status: Phase 1 in progress.** HTTP listeners proxy the running GUI with the owner cookie injected automatically and streamed responses, WebSocket upgrades pass through so the RPC channel connects, and TLS listeners validate their certificate pair once at activation. The end-to-end verification against a real Host is still landing. See [docs/plan.md](docs/plan.md) and [docs/rough_plan.md](docs/rough_plan.md).

## What it will do

- Serve the running DSH Web GUI on the listeners you choose: loopback for use with `tailscale serve`, a tailnet address, or a LAN address.
- Optionally terminate TLS itself from a certificate and key file, so the URL can be `https://` and the browser treats it as a normal secure origin.
- Authenticate on your behalf: it exchanges the process launch token for the owner cookie once and injects that cookie on forwarded requests, so a bookmarked URL keeps working with no token in the address bar.
- Pass everything through unchanged, including the RPC channel, event streams, file attachments and WebSocket upgrades, because it proxies the live server rather than reimplementing it.

It is not a second harness and it does not start one. It fronts the GUI that is already running, so the app or Host process must be up while you use it.

## Intended usage

A listener is an address, a port and an optional certificate pair:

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

## Security

A client that can reach a listener is the owner: it can run commands, read files and change settings. The listener is therefore the security boundary. Keep it on loopback behind a private proxy or VPN, restrict it with tailnet ACLs, and do not publish it to the internet.

## Development

Run `user-scripts/install.sh` (or `user-scripts/install.bat`) once, then `user-scripts/test.sh`, `user-scripts/build.sh` and `user-scripts/run.sh`. See [AGENTS.md](AGENTS.md) for how work is planned and reviewed, [ARCHITECTURE.md](ARCHITECTURE.md) for the code map, and `docs/` for plans and decisions.
