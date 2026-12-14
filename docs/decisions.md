# Decisions

## Open

None. Every decision needed for Phase 3 is closed below.

## Closed

### D-013. How does the read-only status panel read live Host state?

**Question**: how should the client half show each listener's state, last error and configured allowlist without a new dependency, a custom app or a new transport?

**Context**: D-010 chose a read-only panel in the existing Web GUI. Host plugins can expose Typert Remotes, but strict descriptors require generated code, and `ctx.remote` on the client is the call surface for those generated namespaces. The panel needs a small, plugin-owned value, not session data, so `wire.view` is the wrong seam. A new HTTP transport or an `/api` route outside the existing fence would add surface and bypass browser authentication.

**Options**:

- Exact Fetch route on the existing `/api` bridge: `ctx.connection.fetch.register` on the Host, an ordinary same-origin `fetch` in the client. No dependency, no codegen, inside the existing Host/Origin and browser authentication fence.
- A Typert Remote namespace: generated descriptors and codegen, so not supportable in plain ESM JavaScript without extra packages.
- A `ctx.webServer` route: outside the `/api` fence, so unauthenticated relative to the GUI.
- A `wire.view` projection: session-derived data, wrong domain for listener state.

**Choice**: an exact Fetch route at `/api/dsh-portal/status`, registered only when the seam exists and for a non-empty listener configuration, with a five-second poll while the panel is visible, a pause when the tab is not rendered, a per-read abort timeout and retention of the last good snapshot with a stale note. The client module is a classic script in the `settings.plugins.tab` slot.

**Reason**: the route gives the panel live plugin-owned state with no dependency, no new transport and no codegen, and it reuses the existing authentication and trust fence. There is no push channel for plugin state, so the panel polls. Retention and the pause keep a transient failure and a hidden tab from degrading the reading or wasting work. The panel stays read-only; editing remains in the profile's `cordis.patch.yml`.

**Decided by**: the overseer, under the user's instruction to implement `docs/plan.md`, 2026-12-14.

### D-010. How should listener state be reported?

**Question**: how should the plugin report whether each listener is starting, listening, retrying or failed?

**Context**: Phase 3 adds retry, so a user needs to know why a listener is not up. The plugin has no status surface today; logs are the only output. The plugin manager card is static and cannot show live state. A client panel would need a client bundle, a Web UI slot and a UI review.

**Options**:

- Structured log lines only: smallest, no new Host service, but not queryable and easy to miss.
- Read-only DSH tool `dsh_portal_status`: queryable by the agent, works even when a listener is retrying or failed, no client bundle; adds a model-facing tool definition.
- Web UI status panel: richest, but needs a client manifest, module, slot and UI review. A client panel ships in the same bundle (`dsh.client` and a `./client` export) and loads in the existing Web GUI, so the user installs the plugin normally and does not need a custom DeepSeek app. It needs a client module, a slot and a Host-to-client data path, and it can display the configured allowlist.
- Read-only tool and client panel together: both share the status registry, so the agent can query the state and the user can see the state and allowlist in the GUI.

**Choice**: a read-only Web UI status and allowlist panel, with structured logs kept as the fallback. No agent tool.

**Reason**: the user wants the listener state and the configured allowlist visible in the GUI. The panel is the human-facing surface and needs no LLM. The agent does not need the listener state, and a model-facing tool would add prompt surface for a question the user can answer in the panel. The panel ships in the same bundle and loads in the existing Web GUI, so installation stays a normal `dsh plugin add`; it needs a client module, a slot, a Host-to-client data path and a UI review. The logs remain for headless diagnosis.

**Decided by**: the user, 2026-12-12.

### D-011. What retry policy should a listener that cannot bind use?

**Question**: when a listener cannot bind, how often and for how long should it retry?

**Context**: a tailnet address may not be up when the Host starts, and a port may be held temporarily. The Host must stay up, and disposal must cancel any retry. The plugin has no retry today.

**Options**:

- Indefinite exponential back-off, base 1 s, cap 30 s, reset on success, retrying `EADDRINUSE`, `EADDRNOTAVAIL`, `ENETDOWN`, `ENETUNREACH` and `EACCES`; other errors fail that listener only.
- A finite number of attempts, then failed: less log noise, but a tailnet that comes up later needs a Host restart.
- A fixed interval indefinitely: simplest, but no back-off and more log noise.

**Choice**: indefinite exponential back-off, base 1 s, cap 30 s, reset on success, retrying `EADDRINUSE`, `EADDRNOTAVAIL`, `ENETDOWN`, `ENETUNREACH` and `EACCES`; other errors fail that listener only.

**Reason**: the common failure is a tailnet address that is not up yet, and the plugin should recover without a Host restart. The cap keeps the log noise bounded, and the status surface makes a permanent failure visible. The delay schedule stays internal and is injectable for tests.

**Decided by**: the user, 2026-12-12.

### D-012. What shape should the optional source-address allowlist take?

**Question**: how should a listener restrict which client addresses may reach it?

**Context**: a listener facing the tailnet or LAN trusts every client that can reach it; the listener is the security boundary. Different listeners have different trust, for example loopback versus a tailnet address. Node's `net.BlockList` handles CIDRs without a dependency.

**Options**:

- A per-listener `allow` array of IPv4 or IPv6 literals and CIDRs; omitted means allow all; an empty array is a configuration error.
- A global allowlist for every listener: simpler, but a loopback listener and a tailnet listener need different rules.
- Exact IP literals only: simpler, but unwieldy for a tailnet range.

**Choice**: a per-listener `allow` array of IPv4 or IPv6 literals and CIDRs; omitted means allow all; an empty array is a configuration error.

**Reason**: a listener's trust differs, and a CIDR covers a tailnet or LAN range while a literal covers one device, so the same field can restrict a listener to a single phone or to a whole subnet. The check uses the socket remote address, never a forwarding header, and fails closed when the remote address is missing. Showing the list in the GUI is part of D-010 and the optional client panel.

**Decided by**: the user, 2026-12-12.

### D-001. Plain ESM JavaScript with no build step

**Question**: should the plugin be written in TypeScript and compiled, or shipped as plain ESM JavaScript with no build step?

**Context**: the plugin uses only Node built-ins and the `ctx` object it receives, so it needs few or no type imports from DSH packages. A build step adds `typescript` as a development dependency and a `dist/` artefact; plain JavaScript removes both but loses compile-time checking of the configuration shape.

**Options**:

- TypeScript with `tsc`: type safety, familiar to DSH package authors, costs one development dependency and a build gate.
- Plain ESM JavaScript with JSDoc types: no build, still checked if a type checker is added later, weaker guarantees at authoring time.

**Choice**: plain ESM JavaScript with JSDoc types and no build step.

**Reason**: the Phase 1 plan names `src/*.js` entry files and the user instructed that plan to be implemented; the plugin needs no type imports from DSH packages, and removing the build keeps the plugin a single loadable file with no development dependency.

**Decided by**: the user, by instructing implementation of `docs/plan.md` on 2026-12-11.

### D-002. Which linter?

**Question**: which linter enforces the verification gate in `AGENTS.md` section 3?

**Options**:

- Biome: one dependency for lint and format, fast, small configuration.
- ESLint plus TypeScript tooling: more plugins, heavier.
- None for now: the gate is weaker and the placeholder script stays.

**Choice**: Biome, as a pinned development dependency of the 2.6 line or newer.

**Reason**: one tool covers the JavaScript, JSON and Markdown files in this repository, so lint and format share one configuration and one dependency. Biome 2.6 added Markdown support. The runtime dependency set stays empty (D-006); only development installs grow. The user chose Biome on 2026-12-12.

**Decided by**: the user, 2026-12-12.

### D-003. Which formatter?

**Question**: which formatter keeps the code and documentation consistent?

**Options**: Biome (shares one dependency and one configuration with D-002), Prettier (widely known, Markdown support is strong), none.

**Choice**: Biome, sharing the configuration and dependency chosen in D-002.

**Reason**: Biome formats JavaScript, JSON and Markdown, so code and documentation have one gate. `docs/completed_plan.md` stays outside the formatter because it is append-only. The user chose Biome on 2026-12-12.

**Decided by**: the user, 2026-12-12.

### D-004. An empty configuration starts nothing

**Question**: when a user installs the plugin and configures nothing, what should it do?

**Options**:

- Start nothing and require one listener: safest, but a user who installs and sees nothing may think it is broken.
- Start a loopback listener on a fixed port such as 3088: immediately useful with `tailscale serve`, small surface, but it occupies a port by default.
- Start nothing but print the example configuration.

**Choice**: start nothing and require at least one configured listener. The README carries the example configuration.

**Reason**: the Phase 1 plan's Part 1 acceptance criterion requires no listener when the configuration is empty; failing closed avoids an unexpected port and matches the security model, where the listener is the boundary.

**Decided by**: the user, by instructing implementation of `docs/plan.md` on 2026-12-11.

### D-005. Drop-in row first, or bundle packaging first?

**Question**: which distribution shape does Phase 2 target?

**Options**:

- Drop-in row first: fastest path to testing the proxy inside the Desktop app, no package metadata needed.
- Bundle first: appears in the plugin manager and installs with `dsh plugin add`, but packaging work delays the proxy.
- Both: the bundle is the installable shape and the row remains a documented development path.

**Choice**: both. A DSH bundle is the installable shape, installed with `dsh plugin --profile <name> add <path-or-package>`, and a drop-in loader row stays documented for development and manual use.

**Reason**: the user wants the plugin available as an installable plugin and also wants the row path. Command-line installation was exercised against a throwaway bundle before this decision: `dsh plugin` links a local checkout that declares `dsh.bundle`, appends it to `dsh.profile.bundles`, and `--dump-config` shows the inserted layer. The bundle patch itself contains a loader row, so one implementation covers both shapes. The drop-in row must use `insert:`; an id-only patch targets an existing row.

**Decided by**: the user, 2026-12-12.

### D-006. No runtime dependencies

**Question**: may the plugin take runtime dependencies?

**Options**: none (standard library only, easiest to audit and to run inside a Host of unknown shape); allow on a case-by-case basis with a record here; allow liberally.

**Choice**: no runtime dependencies. Phase 1 uses only Node built-ins and `package.json` is unchanged.

**Reason**: the plugin loads inside a Host of unknown shape and must stay a single loadable file; every feature in the plan can be built on `node:http`, `node:https`, `node:net` and `node:fs`.

**Decided by**: the user, by instructing implementation of `docs/plan.md` on 2026-12-11.

### D-007. DSH compatibility policy

**Question**: how should the plugin track DSH releases, given that `ctx.connection.authenticatedUrl()` is documented as the Web app's own helper rather than a third-party contract?

**Options**: pin a tested minor version and refuse to start outside it; accept a broad range and probe the services at activation; track `latest` with no checks.

**Choice**: declare a narrow tested range in `engines.dsh` for Phase 2, starting with `>=0.2.2-rc.5 <0.3.0`, and add the activation probe in Phase 3. Widen the range only after testing a newer DSH release.

**Reason**: DSH is pre-1.0, and both `ctx.webServer.getOrigin()` and `ctx.connection.authenticatedUrl()` can change. `engines.dsh` makes DSH refuse an unsupported install or startup, which is an honest failure at the right moment. A probe improves the message for changed or missing services but cannot repair a changed contract. The user agreed to this policy on 2026-12-12.

**Decided by**: the user, 2026-12-12.

### D-008. License file and copyright holder

**Question**: which license, and whose name goes in the notice?

**Options**: MIT with "Lucas Holik" and the current year; Apache-2.0; no license file.

**Choice**: MIT, copyright "Lucas Holik", 2026.

**Reason**: the project was discussed as MIT from the start, it is conventional for a small public plugin, and it keeps the repository usable by others. The user confirmed MIT on 2026-12-12.

**Decided by**: the user, 2026-12-12.

### D-009. Who may merge pull requests?

**Question**: may the overseer merge a pull request without asking the user?

**Context**: the first version of `AGENTS.md` allowed the overseer to merge freely, and the setup PR was merged that way. The user corrected this: a pull request exists so that they can see a change before it lands on the default branch, and an agent that merges on its own initiative defeats that purpose.

**Options**:

- Merge freely: fastest, but the user loses the review point that the branch and PR are for.
- Merge only with the user's explicit approval: one extra round trip per PR, but every change is seen before it becomes part of the default branch.

**Choice**: the overseer may commit, push and open PRs, and must get the user's explicit approval before merging any PR, at any stage and whichever agent opened it.

**Reason**: the user wants to review changes before they reach the default branch.

**Decided by**: the user, 2026-12-11.
