# Decisions

## Open

None. The Phase 5 decisions D-021 and D-022 are closed below.

## Closed

### D-021. How should the plugin support DSH 0.2.3 and 0.3.x?

**Question**: should the plugin keep the tested 0.2.2-rc.5 floor while adding the newer Host contract and settings slot, or move to the newer DSH line only?

**Context**: the installed Desktop app runs `0.3.0-rc.2`, the newest published release on 2026-12-14. Releases `0.2.3-alpha.4` and `0.3.0-rc.2` removed `ctx.connection.authenticatedUrl` and deliver the tokenised entry URL through `webserver/entry-url`; they also removed the `settings.plugins.tab` client slot and the `@deepseek-ai/dsh-client-ui-settings-plugins` package. `0.2.2-rc.5` still uses both of the older surfaces. The stable replacements are the `webserver/entry-url` event and the `settings.section` slot with `@deepseek-ai/dsh-client-ui-settings-general`. The declared range `>=0.2.2-rc.5 <0.3.0` excludes the installed release.

**Options**:

- A. Add a dual Host resolver (legacy method or event) and move the panel to `settings.section`, keep the 0.2.2-rc.5 floor, widen `engines.dsh` to cover 0.3.x, and release `0.3.0`.
- B. Support the 0.3.x line only and drop 0.2.2-rc.5, simplifying the Host and client code but abandoning the only currently tested release.
- C. Maintain separate branches or packages per DSH line, keeping each range narrow at the cost of duplicate code and releases.

**Recommendation**: A. One code line with two narrow seams is small, keeps the tested floor, and gives the installed Desktop release a supported path.

**Choice**: A. Add a dual Host resolver (legacy `authenticatedUrl` or `webserver/entry-url`) and move the panel to `settings.section`, keep the 0.2.2-rc.5 floor, widen `engines.dsh` to cover 0.3.x, and release `0.3.0`.

**Reason**: One code line with two narrow seams keeps the tested floor and gives the installed 0.3.0-rc.2 a supported path without duplicating the package. The stable settings slot and the event seam are both present on the tested releases.

**Decided by**: the user, 2026-12-14.

**Implemented**: Phase 5 on `phase-5-dsh-compat` (pull request #7), 2026-12-14. The declared range is `>=0.2.2-rc.5 <0.4.0`, the Compatibility workflow has blocking `floor` and `supported` jobs plus the non-gating out-of-range probe, the client page registers in `settings.section`, and the client page uses `@deepseek-ai/dsh-client-ui-settings-general`. Implementation note: the DSH resolver matches pre-releases with `includePrerelease`, so `<0.4.0` also admits 0.4.0 pre-releases; revisit the range with a new decision before the 0.4 line stabilises (E-046).

### D-022. When is the first public release cut, and as which version?

**Question**: should the owner publish `0.2.0` now, which supports only DSH 0.2.2-rc.5, or wait for Phase 5 and publish `0.3.0`, which also supports 0.2.3-alpha.4 and 0.3.0-rc.2?

**Context**: `@lucasholik/dsh-portal` is not published. The release helper and [`docs/RELEASING.md`](RELEASING.md) are ready. A published `0.2.0` would install and work on 0.2.2-rc.5, including its panel, but `engines.dsh` would refuse the installed 0.3.0-rc.2. Phase 5 adds the newer support and moves the panel to the settings page that 0.2.3 and 0.3 require. The release path is currently blocked by B-008: the release commit would fail the suite because `test/package.test.mjs` pins `0.1.0`; Phase 5, Part 3 fixes that before any publish.

**Options**:

- A. Wait for Phase 5, then cut `0.3.0` as the first public release with the full tested range.
- B. Publish `0.2.0` now for 0.2.2-rc.5 users, then `0.3.0` after Phase 5.
- C. Publish `0.2.0` now and leave 0.3.x out of scope.

**Recommendation**: A. It avoids publishing a version that cannot run on the owner's current Desktop release, and the first public version therefore matches the newest tested line.

**Choice**: A. Wait for Phase 5, then cut `0.3.0` as the first public release with the full tested range. The owner publishes manually with `npm publish --access public` after the Phase 5 pull request merges.

**Reason**: It avoids publishing a version that cannot run on the owner's current Desktop release, so the first public version matches the newest tested line and the release process is proved once. The publish remains a deliberate human step (D-016).

**Decided by**: the user, 2026-12-14.

**Status**: Phase 5 is complete and recorded in `docs/completed_plan.md`. The owner merges pull request #7 and publishes `0.3.0` manually with `npm publish --access public` after the merge; no agent merges or publishes.

The Phase 4 decisions D-014 to D-020 follow.

### D-020. What should the compatibility job assert when the newest DSH breaks the Host contract?

**Question**: D-017 planned a blocking job against the newest published 0.2.x DSH and a widened `engines.dsh` after a green run. What happens when that release no longer provides the Host contract the plugin needs?

**Context**: on 2026-12-14 the newest published 0.2.x is `0.2.3-alpha.4`. Its `ctx.connection` is a `HostConnectionHandle` with no `authenticatedUrl`; the tokenised entry URL moved to the `webserver/entry-url` event. The plugin's activation probe raises its named `CompatibilityError`, so a smoke test can never be green there and `engines.dsh` cannot honestly widen. A permanently red required job would block every pull request, while suppressing the evidence would hide the break.

**Options**:

- A. Run the blocking job against the newest 0.2.x anyway: honest but permanently red until the plugin gains a 0.2.3 seam.
- B. Run the blocking job against the newest published DSH that satisfies the declared range, and a separate non-blocking probe against the newest 0.2.x that records the outcome: PRs stay green and the break stays visible.
- C. Drop the compatibility job this phase: fastest, but no matrix evidence at all.
- D. Support 0.2.3 now from the `webserver/entry-url` seam: a new scope and implementation, beyond Phase 4.

**Choice**: B. The blocking `compat` job installs the newest published DSH that satisfies `engines.dsh` (currently `0.2.2-rc.5`), runs the default suite and the Host smoke test, and must be green. A separate `probe` job installs the newest published 0.2.x (`0.2.3-alpha.4` today), runs the same suite and smoke, is marked `continue-on-error: true`, and records the version, outcome and any named contract error in the job summary. It never gates a pull request. `engines.dsh` stays `>=0.2.2-rc.5 <0.3.0`; no widening happens in Phase 4.

**Reason**: This keeps the pull request path honest and green while recording the 0.2.3 contract break on every run, which is the evidence a later decision needs. It avoids claiming compatibility the code does not provide and avoids dropping the matrix entirely. Supporting 0.2.3 remains a new decision and implementation.

**Decided by**: the user, 2026-12-14.

**Superseded by**: D-021 for the declared range and the job-gating rule; the range is now `>=0.2.2-rc.5 <0.4.0`, with blocking `floor` and `supported` jobs and a non-gating out-of-range probe. The tested floor and the requirement to test before widening still stand.

### D-014. Where should the package be published?

**Question**: which registry and package name should Phase 4 publish under?

**Context**: the npm name `dsh-portal` is already taken by a third party (a reserved `0.0.1` portal toolkit), so the current manifest name cannot be published as it stands. npm publishing also needs the user's own npm credentials and 2FA; an agent must not handle them. DSH installs a bundle with `dsh plugin add <spec>`, which forwards to pnpm, so a git or tarball spec may be an alternative to a registry.

**Options**:

- A. npm under a scope the user owns, for example `@lucasholik/dsh-portal`: keeps the project name, needs an npm scope and login, and changes the install command in the README.
- B. npm under a free unscoped name, for example `dsh-portal-plugin`: no scope needed, but the obvious name is lost and the manifest, README and repository name drift apart.
- C. GitHub Releases or a git spec, no npm: no registry account or token, but installs need git access and lose registry metadata and version resolution.
- D. Checkout install only: no publishing work in Phase 4, which then covers CI, the compatibility matrix and security guidance only.

**Recommendation**: A, then publish from the user's own machine (or a protected CI job they authorise) and keep the repository name `dsh-portal`.

**Choice**: npm under the scoped name `@lucasholik/dsh-portal`, published from the user's own machine or an authorised CI job. The repository name stays `dsh-portal`.

**Reason**: The unscoped name is taken, the scope keeps the project name recognisable, and a scoped public package needs only `publishConfig.access` and the owner's npm login. A git or tarball install stays documented as the no-registry path.

**Decided by**: the user, 2026-12-14.

### D-015. Which continuous integration provider and matrix?

**Question**: where and on which platforms should the gates run?

**Context**: the target platforms are macOS, Windows and Linux, and the default suite is fast and dependency-free. No CI exists today and there is no `.github/` directory.

**Options**:

- A. GitHub Actions with Ubuntu on Node 24 and 26, plus Windows and macOS on Node 26, running test, lint, format check and typecheck: broad platform coverage, five jobs.
- B. GitHub Actions on Ubuntu only, Node 24 and 26: cheapest and fastest, but no CI evidence for the two other target platforms.
- C. No CI: keep the local gates, no hosted runs.

**Recommendation**: A.

**Choice**: GitHub Actions with Ubuntu on Node 24 and 26, plus Windows and macOS on Node 26, running test, lint, format check and typecheck.

**Reason**: The plugin targets all three platforms, the suite is fast and dependency-free, and the wider matrix catches path and line-ending mistakes that a single runner would miss.

**Decided by**: the user, 2026-12-14.

### D-016. How is a release cut?

**Question**: what is the release process for a version?

**Context**: the package is plain ESM with no build step. Publishing needs credentials. The repository has no release tooling.

**Options**:

- A. Manual: bump the version, commit, tag `vX.Y.Z`, push the tag, create a GitHub Release with notes, publish from the maintainer's machine; a `user-scripts/` helper documents the steps. No dependency.
- B. Automated on tag with a GitHub Actions publish job using an npm token stored as a repository secret: repeatable, but adds secret handling that the user must own.
- C. changesets or release-please: pull-request driven versioning and notes, at the cost of a development dependency or a GitHub app.

**Recommendation**: A for the first release, with B as a later option once the manual flow is proven.

**Choice**: manual version bump, tag `vX.Y.Z`, GitHub Release and publish from the maintainer's machine, with a `user-scripts/` helper that runs the gates and the checks.

**Reason**: No new dependency or secret is needed for the first release, and publishing stays a deliberate human step with the owner's credentials. A tag-triggered CI publish remains a later option.

**Decided by**: the user, 2026-12-14.

### D-017. How wide is the DSH compatibility matrix?

**Question**: which DSH releases should Phase 4 test and declare?

**Context**: `engines.dsh` is `>=0.2.2-rc.5 <0.3.0`, the only tested release is 0.2.2-rc.5, and D-007 says to widen the range only after testing a newer release. The Host contract is probed at activation but cannot be repaired.

**Options**:

- A. Keep the narrow range and document 0.2.2-rc.5 as the tested release: no new work, no new evidence.
- B. Add a CI job that installs the latest 0.2.x DSH from npm, runs the default suite and a Host smoke test, and widen `engines.dsh` only after it passes.
- C. Also track DSH pre-releases and widen continuously: most current, most churn and flakiness.

**Recommendation**: B, with the matrix recorded in the README and `docs/completed_plan.md` per tested release.

**Choice**: a CI job installs the latest 0.2.x DSH from npm, runs the default suite and a disposable Host smoke test, and `engines.dsh` widens only after that passes; the tested versions are recorded in the README.

**Reason**: This gives evidence before the declared range changes, which D-007 requires. DSH 0.3.0-rc.1 is already published but stays outside the range until a separate decision tests it.

**Decided by**: the user, 2026-12-14.

**Superseded by**: D-020 for the job-gating rule, because `0.2.3-alpha.4` removed the Host contract the plugin needs. The declared range and the requirement to test before widening still stand.

### D-018. Should the real-Host end-to-end check run in CI?

**Question**: should the opt-in `test/e2e.test.mjs` run in a hosted job, or stay local?

**Context**: the check needs a running DSH Host, a disposable `DSH_HOME` and a launch token created in the job. It proves the GUI, RPC and event mux paths but adds a DSH install and a token to CI.

**Options**:

- A. Keep it local-only; CI runs the default suite: fastest and no token handling.
- B. Run it in a separate GitHub Actions workflow that installs DSH, boots a disposable Host and passes a job-local token to the test: strongest evidence, more moving parts and network dependence.
- C. Run it on a schedule or manual dispatch only, not on every pull request.

**Recommendation**: C for now, with B once the workflow is proven.

**Choice**: a scheduled and manually dispatchable GitHub Actions workflow runs the real-Host end-to-end check, not every pull request.

**Reason**: Pull requests stay fast and token-free, while the strongest check still runs on a cadence and on demand with a job-local token.

**Decided by**: the user, 2026-12-14.

### D-019. How much security guidance, and in what form?

**Question**: what should the security documentation cover and where should it live?

**Context**: the listener is the security boundary and a client that reaches it holds owner-level access. The README already has a short section; the rough plan asks for the guidance in full, including tailnet ACL examples.

**Options**:

- A. Extend the README only: one place for users, but it grows long and mixes installation with policy.
- B. Add `docs/SECURITY.md` with a threat model, tailnet ACL examples, the `tailscale serve` caveat, TLS guidance and Windows firewall and LAN notes, and link it from the README.
- C. B plus a sample ACL JSON file and per-platform walkthroughs: most complete, more to maintain.

**Recommendation**: C.

**Choice**: `docs/SECURITY.md` with a threat model, tailnet ACL examples including a sample ACL file, the `tailscale serve` caveat, TLS guidance and per-platform walkthroughs, linked from the README.

**Reason**: The listener is the security boundary and the rough plan asks for the guidance in full. A separate document keeps the README readable while giving operators something they can copy.

**Decided by**: the user, 2026-12-14.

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

**Updated by**: D-021 for the client slot; the panel now registers in `settings.section` through `@deepseek-ai/dsh-client-ui-settings-general` rather than `settings.plugins.tab`. The route, polling and read-only design stand.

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
