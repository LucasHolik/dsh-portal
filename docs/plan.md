# Phase 4 plan: release

Scope: make the plugin installable and usable by an outside user from the README alone. Publish it as `@lucasholik/dsh-portal`, add continuous integration on the three target platforms, prove a compatibility matrix against newer DSH releases before widening the declared range, document and exercise the release process, and write the security guidance in full. No runtime dependency is added; the client half and the default suite stay browser-free.

Decisions: D-014 (scoped npm name), D-015 (CI matrix), D-016 (manual release), D-017 (compatibility evidence), D-018 (scheduled real-Host check) and D-019 (security guidance) are closed in [decisions.md](decisions.md).

Status values: `todo`, `in progress`, `done`.

## Part 1: Scoped package identity and publish metadata

- **Complexity**: standard
- **Goal**: the package can be published as `@lucasholik/dsh-portal` and installed from the registry with the documented command, without changing how the bundle loads or how the panel ships.
- **Changes**: `package.json` name becomes `@lucasholik/dsh-portal`, with `publishConfig.access: "public"` and the metadata a registry page needs (keywords, homepage, bugs). `cordis.patch.yml` names the same scoped package in its inserted row while keeping the row id `dsh-portal`, so an existing profile override by id still works. README install examples, the `dsh` full-path examples, `docs/DETAIL.md` and `user-scripts/` comments use the scoped spec. The locale, icon, exports, `files`, `engines` and the client manifest are unchanged.
- **Tests**: `npm pack --dry-run` lists the same files under the scoped name; a test asserts the manifest name, the `publishConfig`, the scoped patch row and the README install command agree; a disposable profile installs the packed tarball by path and shows the row in `--dump-config`.
- **Acceptance criteria**: `dsh plugin --profile <name> add @lucasholik/dsh-portal` is the documented install; the bundle row and the plugin manager card still resolve; `npm pack --dry-run` and `npm publish --dry-run` succeed; the tarball installs and boots in a disposable profile.
- **Existing tests affected**: `test/package.test.mjs` asserts `manifest.name === 'dsh-portal'` and the exact patch row `name: dsh-portal`; both assertions must become the scoped name. This edit needs the user's explicit approval before implementation; the user chose the scoped name on 2026-12-14, which is recorded here. **Approved by the user on 2026-12-14** during Phase 4 implementation: only the manifest-name assertion and the patch-row-name assertion (including the exact expected patch block) may change to `@lucasholik/dsh-portal`, with the row id staying `dsh-portal`; no other assertion is edited.
- **Status**: done
- **Notes**: the package name appears in the patch row, so a scoped rename is a loader change as well as a metadata change. The row id stays `dsh-portal` so profile overrides by id keep working. `engines.dsh` is not widened in this part.
  - Successor note: the approved test edit is limited to `test/package.test.mjs` line 60 (manifest name) and line 116 plus the expected patch block at line 123 (row name). The repository name, the row id and the locale stay unchanged.
  - Second approval (2026-12-14): the installed DSH documentation states that the browser factory id equals the package name, so `src/client.js` must register `id: '@lucasholik/dsh-portal'` for the panel to resolve from the scoped bundle. The single merged assertion at `test/client.test.mjs:573` (`definition.id`) and that test's title may change with it. The locale namespace (`NS = 'dsh-portal'`, the `locale` registration and the `options.locale` assertions) stays unchanged. No other client test assertion is edited.
  - Approved by the reviewer on 2026-12-14: `APPROVED`, with one follow-up already applied in ARCHITECTURE.md (scope the patch row name in the packaging paragraph) and one accepted note (the README registry command is live only once Part 4 publishes; the branch is not merged before then).
  - Evidence (macOS, Node 26.12.1, DSH 0.2.2-rc.5): `npm test` 173 tests, 172 pass, 0 fail, 1 opt-in e2e skip, about 0.9 s; lint clean over 39 files; format clean over 38; typecheck is the D-001 placeholder; `git diff --check` clean. `npm pack --dry-run` produced `@lucasholik/dsh-portal@0.1.0`, 18 files, 39.1 kB; `npm publish --dry-run` succeeded with public access. A disposable `DSH_HOME=/tmp/dsh-portal-phase4b` profile initialised from the web template, installed the tarball by path and showed `- id: dsh-portal`, `name: '@lucasholik/dsh-portal'` and `listeners: []` in `--dump-config`; the reviewer repeated the tarball install, boot and GUI-plus-status check with the same result. The token was never printed and both disposable profiles were removed. The panel's rendered appearance remains unverified (no browser control).

## Part 2: Continuous integration on three platforms

- **Complexity**: standard
- **Goal**: every push and pull request runs the gates on the three target platforms, without secrets and without slowing the default suite.
- **Changes**: new `.github/workflows/ci.yml` with `permissions: contents: read`, a concurrency group that cancels superseded runs, timeouts, `npm ci` with the npm cache, and jobs for Ubuntu on Node 24 and 26 plus Windows and macOS on Node 26 running `npm test`; a lint, format check and typecheck job on Ubuntu. The workflow installs no runtime dependency and runs no DSH, browser or tailnet step.
- **Tests**: a new `test/workflow.test.mjs` asserts the workflow triggers, the four test jobs and their runner and Node versions, the lint and format gates, the read-only permissions and the absence of `pull_request_target` and of secrets in the CI workflow. The real proof is the first green run on the branch, recorded in `docs/completed_plan.md`.
- **Acceptance criteria**: CI runs on push and pull request; all four platform jobs and the lint job pass; no secret is referenced; the default suite is unchanged and still fast.
- **Existing tests affected**: none
- **Status**: done
- **Notes**: keep the workflow free of third-party actions beyond `actions/checkout` and `actions/setup-node`, pinned to a major version, so the supply chain stays small. Windows and macOS use the same `npm test`; no shell-specific step is added.
  - Sequencing note for a successor: the workflow cannot run before it is pushed. The implementer and reviewer verify the YAML and the local suite; the overseer commits and pushes the approved part, watches the first run with `gh run list`/`gh run view`, and records the run id, URL and job results in this entry. If a job fails, that is a defect and gets a fresh implementer and reviewer cycle before the part is ticked done. The green run is condensed into `docs/completed_plan.md` when the phase is retired.
  - Approved by the reviewer on 2026-12-14: `APPROVED`, with one recorded test-guard note (step-level `if: false` and `continue-on-error: true` mutations survive the workflow test) now recorded as E-033. Local gates: `npm test` 181 tests, 180 pass, 0 fail, 1 opt-in e2e skip, about 0.9 s; lint clean over 40 files; format clean over 39; typecheck is the D-001 placeholder; `git diff --check` clean. The workflow parses as valid YAML and both `v7` action refs and the Node 24/26 images exist.
  - First CI run 49277686541 (https://github.com/LucasHolik/dsh-portal/actions/runs/49277686541) on commit 3c00b5e: Ubuntu Node 24, Ubuntu Node 26 and Quality green; Windows Node 26 failed with 2 of 180 tests (`inserts exactly one listener-less row and no top-level override` and `ships a detail document with functionality, usage and limitations` in `test/package.test.mjs`), because the Windows checkout converts LF to CRLF and those merged assertions compare exact LF text. macOS was still queued when the failure was diagnosed.
  - Fix, approved by a fresh reviewer on 2026-12-14: a repository `.gitattributes` (`* text=auto eol=lf`, `*.bat text eol=crlf`) pins LF on checkout without editing the merged tests; `test/workflow.test.mjs` gains a gate-softening guard (E-033) and a `.gitattributes` guard (E-034), and `package.test.mjs` is unchanged. Local gates: 183 tests, 182 pass, 0 fail, 1 opt-in skip; lint, format, typecheck and `git diff --check` clean; the gate guard failed on a `continue-on-error: true` mutation and passed after a byte-identical restore.
  - Green run 49280277614 (https://github.com/LucasHolik/dsh-portal/actions/runs/49280277614) on commit 2453ebc: all five jobs succeeded, `Test on ubuntu-latest with Node 24`, `Test on ubuntu-latest with Node 26`, `Test on windows-latest with Node 26`, `Test on macos-latest with Node 26` and `Quality`. The Windows job now passes with 183 tests, proving the `.gitattributes` fix. Part 2 is done.

## Part 3: Compatibility matrix and the real-Host workflow

- **Complexity**: high (installs an external DSH release, boots a Host and handles a job-local token)
- **Goal**: prove the plugin against the newest supported 0.2.x DSH, keep the newest published 0.2.x incompatibility visible without gating pull requests, and keep the real-Host end-to-end check running on a schedule and on demand.
- **Changes**: new `.github/workflows/compat.yml` with two jobs. The blocking `dsh` job installs the newest published `@deepseek-ai/dsh` that satisfies `engines.dsh` (currently `0.2.2-rc.5`) into a temporary prefix, runs the default suite and a disposable Host smoke test (boot a Host with a temporary `DSH_HOME` and profile, configure a loopback listener, confirm the retry and the status route, request the GUI through the listener), and records the tested version in the job summary. The separate `probe` job installs the newest published 0.2.x (`0.2.3-alpha.4` today), runs the same suite and smoke, is `continue-on-error: true`, records the version, outcome and any named contract error, and never gates a pull request (D-020). New `.github/workflows/e2e.yml` with `workflow_dispatch` and a schedule that runs `test/e2e.test.mjs` against a disposable Host with a job-local token, never printed. A cross-platform helper under `user-scripts/` holds the Host smoke and boot steps so the workflow and a human run the same commands. `engines.dsh` is **not** widened in Phase 4; the 0.2.3 contract break is recorded, not repaired.
- **Tests**: the smoke helper is exercised locally on a disposable profile against `0.2.2-rc.5` and against an npm-installed `0.2.3-alpha.4`; `test/workflow.test.mjs` (or a new case in it) asserts the compat and e2e workflows exist, the blocking job installs the supported version, only the probe allows failure, both use a disposable `DSH_HOME`, and neither echoes the token; the matrix result is recorded in the README table.
- **Acceptance criteria**: the blocking compat job is green against the newest supported 0.2.x and the smoke test proves retry, status and proxy; the probe records `0.2.3-alpha.4`'s named compatibility failure without failing CI; the scheduled e2e workflow is green on a manual dispatch; the README names every tested DSH version, the declared range and the incompatible newest 0.2.x; the token never appears in a log.
- **Existing tests affected**: none
- **Status**: in progress
- **Notes**: DSH 0.3.0-rc.1 is already published but is outside `>=0.2.2-rc.5 <0.3.0`; it stays out of scope until a separate decision. The compat job must not make the pull request path depend on the network beyond the registry.
  - **D-020 supersedes D-017's gating rule.** The newest published 0.2.x on 2026-12-14 is `0.2.3-alpha.4`, and it removed `ctx.connection.authenticatedUrl` (the tokenised entry URL moved to the `webserver/entry-url` event), so the plugin raises its named `CompatibilityError` there. A blocking job against it would be permanently red. The blocking job therefore tests the newest version the declared range supports, and the probe keeps the break visible. `engines.dsh` stays `>=0.2.2-rc.5 <0.3.0`; widening needs a new decision and a 0.2.3 seam.
  - The installed desktop DSH 0.2.2-rc.5 is not an npm install; the compat jobs install DSH from the registry into a temporary prefix. `dsh plugin add` does not enforce `engines.dsh`, and the bundle path activates (and fails the probe) under `0.2.3-alpha.4`; the documented manual `insert:` row remains the fallback and is exercised locally.
  - The helpers belong under `user-scripts/` and must run on macOS, Windows and Linux; Node ESM using only built-ins is preferred to shell so the workflow and a human run the same commands. The e2e workflow runs only on `workflow_dispatch` and a schedule (D-018), never on push or pull request.
  - Second implementation attempt (2026-12-14): the first attempt built `compat.yml`, `e2e.yml` and the `user-scripts/` helper and proved that `0.2.3-alpha.4` fails activation with `ctx.connection.authenticatedUrl is missing or not a function`. The user chose D-020, so this attempt changes the compat workflow to a blocking supported-version job plus a non-blocking newest-0.2.x probe and updates the tests and README. No widening, and the 0.2.3 break is left for a later decision.
  - Approved by the reviewer on 2026-12-14: `APPROVED`, with two low-severity notes recorded as E-035 (`--keep` leaves the Host credential file in the kept directory) and E-036 (a spaced `--dsh` `.cmd` path on Windows; `--dsh-prefix` is the portable route). Local evidence: 203 tests, 202 pass, 0 fail, 1 opt-in e2e skip; lint, format, typecheck and `git diff --check` clean; all three workflows parse as YAML; `--mode supported` returns `0.2.2-rc.5` and `--mode latest` returns `0.2.3-alpha.4`; supported smoke `retry=ok status=ok proxy=ok`; probe fails with the named `CompatibilityError` and no token; `--mode e2e` is 4/4 against both versions. The workflow and e2e runs after pushing, including the manual e2e dispatch, are the remaining proof.

## Part 4: Release process and first publish

- **Complexity**: high (publishing is irreversible and uses the owner's credentials)
- **Goal**: a documented, repeatable release that the owner can run, ending in a published `@lucasholik/dsh-portal` and a GitHub Release.
- **Changes**: new `user-scripts/release.sh` and `release.bat` that check the branch and a clean tree, run `npm test`, `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check`, require the new version as an argument, update `package.json` and `package-lock.json`, commit `Release X.Y.Z`, tag `vX.Y.Z`, push the branch and tag, and stop before publishing with the exact `npm publish --access public` command printed. New `docs/RELEASING.md` with the checklist and the rollback and deprecation path. README gains the registry install and the versioning policy.
- **Tests**: a new `test/release.test.mjs` asserts the scripts exist, are referenced by the docs, stop before publishing, and that `package-lock.json` and `package.json` versions agree; `npm pack --dry-run` and `npm publish --dry-run` are run and recorded. The actual publish is a human step with the owner's credentials, never performed by an agent.
- **Acceptance criteria**: the scripts are idempotent and refuse a dirty tree or a taken tag; the dry runs succeed; `docs/RELEASING.md` covers version choice, notes, publish, verify and yank; the owner can follow it without prior context.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: no npm token is stored in the repository, and an agent must never run `npm publish` or handle 2FA. If the owner later wants tag-triggered publishing, that is a new decision and a repository secret they own.

## Part 5: Security guidance

- **Complexity**: high (security-sensitive documentation)
- **Goal**: an operator can choose a safe setup and understand the boundary before exposing a listener.
- **Changes**: new `docs/SECURITY.md` with the threat model (a client that reaches a listener holds owner-level access; the token never reaches the browser; the cookie is injected by the proxy; TLS terminates at the listener or at `tailscale serve`; the allowlist is defence in depth and cannot distinguish devices behind `tailscale serve`), recommended setups for loopback plus `tailscale serve`, a tailnet listener and a LAN listener, the failure modes (E-003, E-014, E-017, E-019), incident steps (stop the Host, remove the listener, rotate the launch token, review tailnet ACLs) and per-platform walkthroughs for macOS, Windows and Linux. New `docs/tailscale-acl.example.json` with a least-privilege ACL sample. README security section links to the guide, and `docs/DETAIL.md` points at it.
- **Tests**: a new `test/docs.test.mjs` asserts the required headings and links exist, the sample ACL parses as JSON and grants only the documented ports, the guide names the `tailscale serve` limitation and the owner-access boundary, and no token, cookie or credential appears. `npm run format:check` covers the Markdown.
- **Acceptance criteria**: the guide matches the shipped behaviour, the ACL sample is valid and least privilege, the README links it, and no statement promises a guarantee the code does not provide.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: the guide must not recommend publishing a listener to the internet, and it must keep the panel's read-only status in scope rather than implying it can enforce policy.

## Part 6: Outside-in installation verification

- **Complexity**: standard
- **Goal**: prove that a person who has never seen the repository can install and use the plugin from the README alone.
- **Changes**: none to the product unless the check finds a gap; the work is a disposable-profile exercise following the README verbatim, from the packed tarball and then from the published scoped package if it is available, including a listener, the allowlist and the panel data path. Record the token-free commands and the outcome in `docs/completed_plan.md`.
- **Tests**: the exercise itself, plus any regression test the gaps it finds require.
- **Acceptance criteria**: install, configure, boot, proxy, allowlist and panel data path all work from the README alone; the panel's rendered appearance is reported unverified unless a browser is available; the disposable profile is removed.
- **Existing tests affected**: none
- **Status**: todo
- **Notes**: this part depends on Parts 1, 4 and 5. Do not claim a visual pass without browser control.

## Phase verification

For every part, run `npm test` quietly, `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check`. The default suite must stay fast and free of DSH, internet, browser and tailnet dependencies; CI is the only place that installs DSH or boots a Host. No existing test is edited without the approval recorded in Part 1; all other parts add tests.

After all six parts are approved, open a pull request to `main` with the phase summary and the CI and compatibility evidence, and ask the user for explicit approval to merge. Do not merge it.

## Session plan and deferred items

The session cap is three parts. Parts 1 to 3 fit one session; Parts 4 to 6 need a second, because publishing and the outside-in check depend on them. If the session ends after Part 3, record the state here, commit, push and continue in a fresh session.

Model routing note: this harness exposes exactly one route, `opencode-go/deepseek-v4.1-flash`, so every implementer and reviewer inherits the session model. There is no lower tier to select and no unavailable model id is passed. Part 3 is flagged `high`; it and any retried attempt still run on the same inherited model.

Phase baseline on 2026-12-14 before Part 1: `npm test` reports 172 tests, 171 pass, 0 fail, 1 skip (the opt-in end-to-end check, missing environment variables named), about 0.9 s; `npm run lint` is clean over 39 files; `npm run format:check` is clean over 38; `npm run typecheck` is the D-001 placeholder; `git diff --check` is clean.

Deferred beyond Phase 4: DSH 0.3.x support (a new decision after testing), an automated tag-triggered publish (D-016 keeps it manual for now), any client panel editing (D-010 keeps the panel read-only), and E-019 (a client abort during the cookie bootstrap).
