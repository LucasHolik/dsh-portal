# Phase 5 plan: DSH 0.2.3 and 0.3.x compatibility

Scope: support the newest published DeepSeek Harness line while keeping the tested 0.2.2-rc.5 floor. The installed Desktop app now runs `0.3.0-rc.2`, which is outside the declared `>=0.2.2-rc.5 <0.3.0` range. Releases `0.2.3-alpha.4` and `0.3.0-rc.2` removed `ctx.connection.authenticatedUrl` and deliver the tokenised entry URL through the `webserver/entry-url` event; they also removed the `settings.plugins.tab` client slot and the `@deepseek-ai/dsh-client-ui-settings-plugins` package. The plugin therefore needs two seams: a dual entry-URL resolver on the Host and a settings-page registration on the stable `settings.section` slot. No runtime dependency is added.

Decisions: D-021 (support strategy and declared range) and D-022 (first-release timing and version) are closed for option A in [decisions.md](decisions.md). The user approved the existing-test changes listed in the parts on 2026-12-14. Implementation continues on the existing `phase-5-dsh-compat` branch and pull request #7; do not open another pull request.

Status values: `todo`, `in progress`, `done`.

## Phase baseline

On 2026-12-14 after Phase 4 merged as `b182bbc`: `npm test` reports 228 tests, 227 pass, 0 fail, 1 opt-in end-to-end skip; `npm run lint` is clean over 49 files; `npm run format:check` is clean over 48; `npm run typecheck` is the D-001 placeholder; `git diff --check` is clean. Published DSH versions on the same date: `0.2.2-rc.5` (current floor), `0.2.3-alpha.4` (newest 0.2.x), `0.3.0-rc.2` (latest). No `0.3.0` final exists yet.

## Part 1: Host entry-URL seam and declared range

- **Complexity**: high (a changed Host contract, a version range, and fail-closed behaviour)
- **Goal**: activation and cookie exchange work on both the legacy API and the current event seam, with a named failure when neither can produce a tokenised entry URL, and the declared range honestly covers the tested releases.
- **Changes**:
  - `src/compat.js`: replace the single `authenticatedUrl` probe with a resolver for the fixed origin. Prefer `ctx.connection.authenticatedUrl(origin)` when that method exists (0.2.2-rc.5). Otherwise emit `ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries)` and select a non-empty entry URL, preferring the `dsh web` entry that the token provider appends. Never log, store or attach the URL to an error; name the missing contract as `ctx.connection.authenticatedUrl` or `webserver/entry-url`.
  - `src/index.js`: capture the origin and resolver once, pass the resolver to `createCookieSession`, and await the status route disposer, which returns a promise on 0.3. Keep every effect and listener disposal idempotent.
  - `package.json`: widen `engines.dsh` to cover the tested releases (candidate `>=0.2.2-rc.5 <0.4.0`, verified against the DSH resolver; fall back to `^0.2.2-rc.5 || ^0.3.0-rc.2` if the 0.3 prerelease is not accepted), and raise `engines.node` to `^24.22.3 || >=26.13.1`, the DSH 0.2.3+ requirement. Do not change the package version in this part.
  - `docs/edge_cases.md`: E-041 records the no-entry-URL failure.
- **Tests**:
  - `test/compat.test.mjs`: legacy context succeeds; event context succeeds and selects the `dsh web` entry; an empty event result fails with the named error when the resolver is called; the tokenised URL is absent from every error and from the returned public data; an unsupported origin still fails; a context with neither seam fails at activation.
  - `test/index.test.mjs`: activation works with a legacy probe and with an event probe; a context with neither seam fails before an effect is registered; an event seam that yields no URL until the loader settles resolves lazily at the first exchange; disposal awaits an asynchronous status route registration.
  - `test/status.test.mjs` and `test/cookie.test.mjs`: add the asynchronous-disposer, asynchronous-resolver, resolver-failure and deadline cases without weakening the existing assertions.
  - `test/proxy.test.mjs` and `test/upgrade.test.mjs`: add a compatibility-failure case that answers `503` like a missing owner cookie, without altering existing assertions.
- **Acceptance criteria**: a disposable Host on 0.2.2-rc.5 and on 0.3.0-rc.2 activates, exchanges the cookie and serves the GUI; a context with neither seam fails with a named `CompatibilityError`; no tokenised URL is logged or returned; `git diff` contains no new dependency.
- **Existing tests affected**: `test/compat.test.mjs` (probe shape and range), `test/index.test.mjs` (probe integration and async disposal), `test/package.test.mjs` (the exact `engines.dsh` and `engines.node` strings), and the single `readDshRange()` equality assertion in `test/host-smoke.test.mjs` because it reads `package.json` and the Part 1 range change makes the old literal fail. That last assertion is part of the user's approved Part 3 host-smoke test updates and was brought forward to keep the suite green. These are merged contracts and the user approved these changes on 2026-12-14. `test/cookie.test.mjs` and `test/status.test.mjs` gain cases but keep their existing assertions.
- **Status**: done
- **Notes**: the event is `'webserver/entry-url'(baseUrl, entries)` with `{ label, url, open }` records appended synchronously; the token provider contributes `dsh web` with the signed URL. Emit it with the WebServer as `this`, as the 0.3.0 WebApp does. `ctx.webServer.getOrigin()` is unchanged. `ctx.connection.fetch.register` returns a disposer that resolves a promise in 0.3. The `engines.dsh` candidate `>=0.2.2-rc.5 <0.4.0` was verified on 2026-12-14 against the installed 0.3.0-rc.2 resolver: `@deepseek-ai/dsh-app-boot` checks `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`, and the 0.3.0-rc.2 semver accepts both `0.2.2-rc.5` and `0.3.0-rc.2` under that range. The fallback `^0.2.2-rc.5 || ^0.3.0-rc.2` is not needed. The candidate range is the one to implement. Part 1 attempt 1 passed the unit gates and review but failed the disposable-Host smoke on 0.3.0-rc.2: activation threw `webserver/entry-url` `CompatibilityError` because `@deepseek-ai/dsh-host-authentication-token` registers its `ctx.on('webserver/entry-url', ...)` listener only after its asynchronous apply finishes, while the loader may activate this plugin first. Attempt 2 must keep the structural seam check at activation, but resolve the event seam lazily at the first exchange and wait for the Host loader to settle before failing, so the token provider can register. The 0.2.2-rc.5 smoke passed. The exchange deadline must still bound the resolver wait, and a resolver `CompatibilityError` must surface as `503` in the proxy and upgrade paths. Attempt 2 passed the full local gates (247 tests, 246 pass, 1 opt-in skip), review, and the disposable-Host smoke on both 0.2.2-rc.5 and 0.3.0-rc.2 (`install=bundle retry=ok status=ok proxy=ok`). B-009 records the activation race; E-043 and E-044 record the resulting edge cases. CI on `c14fe98` (2026-12-14): push CI run 49377792360 succeeded; push Compatibility run 49377792294 initially failed at the npm install of DSH 0.2.2-rc.5 with `ETARGET` for `@aws-sdk/credential-provider-login@^3.973.0`, and the rerun succeeded with `Supported DSH (blocking)` and `Newest 0.2.x probe (non-blocking)` both green; pull_request CI run 49377803569 succeeded; pull_request Compatibility run 49377803265 initially failed the same way and the rerun succeeded with both jobs green. No token was printed.

## Part 2: Client status page on the current settings slot

- **Complexity**: high (client manifest, slot migration and user-visible behaviour)
- **Goal**: the read-only Portal listeners page appears under Settings on 0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2, and its copy names the correct location.
- **Changes**:
  - `src/client.js`: register the page in `settings.section` instead of `settings.plugins.tab`, using `{ name: 'settings.section', id: 'portal', order: 30, label: () => t('tab') }`; keep the locale registration and the read-only panel. Ignore the section owner's `close` and the standard props, which the panel does not use.
  - `package.json`: replace `@deepseek-ai/dsh-client-ui-settings-plugins` in `dsh.client.inject` with `@deepseek-ai/dsh-client-ui-settings-general`, which declares `settings.section` on every supported release.
  - `README.md`, `docs/DETAIL.md`, `docs/SECURITY.md`: name the page as Settings, Portal listeners (the page also appears on the Plugins page); remove the Built-in plugins path.
  - `test/client.test.mjs` and `test/package.test.mjs`: update the slot name and inject array; keep all render, polling, stale, recovered, locale and disposal assertions.
  - `docs/edge_cases.md`: E-042 records a future slot move.
- **Tests**:
  - `test/client.test.mjs`: registers and disposes the `settings.section` entry; renders the page without any owner or standard props; keeps the polling, abort, stale, recovered and locale-portability cases.
  - `test/package.test.mjs`: the manifest injects `@deepseek-ai/dsh-client-ui-settings-general`, not the removed package.
  - `test/docs.test.mjs`: the panel is described as read-only under Settings and the guide does not name the removed path.
  - Static proof against the running 0.3.0-rc.2 client: `settings.section` is available and the registration binds; a served module check on a disposable 0.3 profile.
- **Acceptance criteria**: the package injects only packages that both supported lines mount; the page registers in `settings.section`; the panel stays read-only and browser-free in the default suite; the client module still has no primitives import and no `document.body` write. The rendered appearance is confirmed by the user in the Desktop app when they can, and reported unverified otherwise.
- **Existing tests affected**: `test/client.test.mjs` and `test/package.test.mjs`, because the slot name and the injected package change. The user approved these changes on 2026-12-14. `test/docs.test.mjs` may gain an assertion but must keep the existing security checks.
- **Status**: in progress
- **Notes**: 0.2.2-rc.5 still mounts `@deepseek-ai/dsh-client-ui-settings-plugins` and the `settings.plugins.tab` slot; 0.2.3-alpha.4 and 0.3.0-rc.2 do not. `settings.section` and `@deepseek-ai/dsh-client-ui-settings-general` are present on all three, so one registration covers the range. The slot owner renders the page under Settings and on the Plugins page. The client factory id stays the scoped package name and the locale namespace stays `dsh-portal`. Static proof on 2026-12-14 against the running 0.3.0-rc.2 client through `cordis_inspect` (platform `client`, provider `Slots`, method `listSubTree`, root `settings.section`): the slot is available, its registration takes `id`, optional `order` and `label`, the owner passes a `close` affordance plus the standard props, and the catalog says Settings lists every entry while the Plugins page also shows an entry on the registering bundle row. The overseer has already updated README.md, docs/DETAIL.md and docs/SECURITY.md for the new Settings, Portal listeners location; the implementer must not edit them.

## Part 3: Compatibility matrix, release evidence and 0.3.0

- **Complexity**: standard
- **Goal**: prove the plugin on the floor and the newest supported DSH, keep an out-of-range probe visible, update the user documentation, and prepare `0.3.0` for the owner's manual publish.
- **Changes**:
  - `user-scripts/host-smoke.mjs`: add a floor selector for `0.2.2-rc.5`, make `supported` select the newest release satisfying the new range, and make the probe select the newest published release outside it (today none; the newest 0.3.x when the range is held below 0.4.0). Extend the declarative range parser if the chosen range uses `||`.
  - `.github/workflows/compat.yml`: blocking `supported` and `floor` jobs plus the non-gating probe; record each version and outcome in the job summary. `.github/workflows/e2e.yml`: install the newest supported release.
  - `test/host-smoke.test.mjs` and `test/workflow.test.mjs`: cover the floor selector, the new range parsing, the two blocking jobs and the probe exception.
  - `README.md`, `docs/DETAIL.md`, `docs/SECURITY.md`, `docs/RELEASING.md`: the compatibility table for 0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2, the release version `0.3.0`, and the npm/pnpm install notes.
  - B-008, the release blocker: replace the literal `0.1.0` assertion in `test/package.test.mjs` with a strict `X.Y.Z` check plus lockfile agreement, and run the gates again after the version bump in `user-scripts/release.mjs` before the release commit. Prove the release commit of a disposable copy with the real suite stays green. This must land before any publish.
  - Evidence: disposable-Host smoke on all three versions, `test/e2e.test.mjs` against 0.3.0-rc.2, `npm pack --dry-run` and `npm publish --dry-run`; no publish by an agent.
- **Tests**: the helper and workflow tests above, a release test that bumps a disposable copy with the real package test and runs the post-bump gates, and the recorded disposable-Host and end-to-end evidence. The matrix result is recorded in the README and the phase retirement.
- **Acceptance criteria**: the blocking jobs are green on the floor and the newest supported release; the probe records the newest out-of-range release without gating; all three versions pass install, listener, allowlist and status checks; a release commit with a bumped version passes the full suite; the README states the declared range and every tested version; `engines.dsh` matches the evidence; no token appears in a log.
- **Existing tests affected**: `test/host-smoke.test.mjs`, `test/workflow.test.mjs`, `test/package.test.mjs` (range and version assertion), `test/release.test.mjs` (post-bump gates) and possibly `test/docs.test.mjs` (compatibility copy). The user approved these changes on 2026-12-14.
- **Status**: todo
- **Notes**: D-020's gating rule is replaced by D-021 when it closes. `0.3.0` is a minor release under the 0.x policy because it adds support for a new DSH line and moves the panel to a new settings page. If the owner publishes `0.2.0` before this phase, `0.3.0` remains the next minor; if not, `0.3.0` can be the first public release. The publish command stays `npm publish --access public`, run by the owner.

## Phase verification

For every part, run `npm test` quietly, `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check`. Keep the default suite fast and free of DSH, internet, browser and tailnet dependencies. CI is the only place that installs DSH or boots a Host. No existing test changes without the approval recorded here; every other part adds tests.

After all three parts are approved, retire Phase 5 into `docs/completed_plan.md`, update the README and `ARCHITECTURE.md` for the released range and the settings page, reconcile the decisions, bugs and edge cases, and commit to the existing `phase-5-dsh-compat` branch and pull request #7. Do not open another pull request, and do not merge #7 without the user's explicit approval.

## Session plan and deferred items

The session cap is three parts. Phase 5 fits one session. Model routing note: the harness exposes one route, `opencode-go/deepseek-v4.1-flash`, so every implementer and reviewer inherits the session model; Parts 1 and 2 are flagged high and still run on it. No unavailable model id is passed.

Approvals recorded on 2026-12-14: D-021 option A (dual seam, keep the 0.2.2-rc.5 floor, widen the range, release `0.3.0`), D-022 option A (wait for Phase 5 and publish `0.3.0` manually), and the existing-test changes in Parts 1 to 3. The owner publishes after the phase merges; an agent never publishes.

Deferred beyond Phase 5: any `0.4.x` support needs a new decision and a new matrix; the panel's visual check needs the user's browser; E-003, E-014, E-017 and E-019 remain not handled and are documented.
