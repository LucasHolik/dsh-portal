# Phase 6 plan: listener editing and portal presence in the chat

Phase 6 is approved for implementation. The owner approved this plan on 2026-12-15 and answered D-023 to D-028 in [decisions.md](decisions.md) on the same date, choosing option A for all six; the decisions are closed. The parts proceed in order on the phase branch. The owner merges the phase pull request and cuts and publishes the release manually (D-028); no agent merges or publishes. This file replaces the Phase 5 summary; Phase 5 is recorded in [completed_plan.md](completed_plan.md).

## Baseline

The repository is on `main` at `b011a26` (`Release 0.3.0`) with a clean tree. `package.json` is `0.3.0`, tag `v0.3.0` exists and `@lucasholik/dsh-portal@0.3.0` is published as `latest`. Pull request #7 is merged. `npm test` runs 258 tests: 257 pass, 1 opt-in end-to-end test skips with the missing environment variables named, 0 fail. No bug is open. The README and ARCHITECTURE still carry the Phase 5 merge status and read-only panel description; the parts below update them as the behaviour changes.

## Verified DSH contract

Checked on 2026-12-15 against the installed DSH `0.3.0-rc.2` runtime with `cordis_inspect`, and against the installed documentation and package sources. The 0.2.2-rc.5 and 0.2.3-alpha.4 packages were inspected from their published npm tarballs; they were not run as Hosts during planning.

- `configEditor` is present on the running Host with `entries()`, `configuration()`, `edit(entry, change)`, `editRow()`, `insert()` and `remove()`. This phase uses only `edit(entry, change)`. The contract validates, persists and reconciles the candidate; ordinary fields keep the normal lifecycle and restart the plugin, while a field declared `.volatile()` updates in place.
- `configEditor` is provided by the `dsh-base` bundle in `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`. The `edit(entry, change)` signature is the same in all three. `configuration()` has no `inserted` field on `0.2.2-rc.5`; `editRow()`, `insert()` and `remove()` arrive in `0.2.3-alpha.4`; `0.3.0-rc.2` can write the home patch when the home patch overrides the row, while the two older releases reject a higher-layer override. None of those differences is needed by the planned edit of the row's own listener array.
- `ctx.fiber.entry` is provided by the Loader in 1.1.0 (`0.2.2-rc.5`) and 1.2.0 (`0.3.0-rc.2`), and the installed configuration documentation uses it for `configEditor.edit`. It is verified from source and documentation, not from a live plugin context.
- The exact `/api` Fetch route seam has the same `GET`, `HEAD` and `POST` method type in the `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2` connection packages. The Host/Origin fence and browser authentication run on the `/api` bridge, and exact routes are owner-only. One route may declare more than one method. This plan uses one route at `/api/dsh-portal/config` with `GET` and `POST`.
- `conversation.composer.dock` exists on all three tested releases as a session-scoped list with no owner props. On `0.3.0-rc.2` its occupants are `activity` (order 0) and `usage` (order 1). The client reaches it with `ctx.slots.inject('conversation.composer.dock', ...)`, which waits for the declaration. No `dsh.client.inject` change is proposed for that slot.
- No documented client API opens Settings from an arbitrary component. The client service directory has no settings navigation service; `ctx.layout.selectPanel` selects a registered main panel and `conversation` is the only registered main key; `openSettings` is an owner prop of the `settings.launcher` and `settings.notice` slots, and `settings.open` is a shortcut command. The indicator therefore must not link to Settings.
- The theme tokens used by the existing page and the new controls exist in the installed theme package. The inspected alias-token list is a subset; the existing page already uses `--dsw-alias-label-tertiary`, `--dsw-alias-interactive-bg-hover` and `--dsw-alias-state-business-primary` from the same package.

Part 4 verifies on disposable Hosts the live `configEditor.edit` and restart sequence on each release, the response of a POST that is in flight when the plugin restarts, the home-patch branch on `0.3.0-rc.2`, and the indicator module and slot registration in the served boot graph; the evidence is recorded below. The rendered page and indicator in light and dark themes, including a 390 px viewport, remain unverified for the owner's visual check.

## Decisions resolved before implementation

The owner answered D-023 to D-028 on 2026-12-15 and chose option A for each. The decisions are closed in [decisions.md](decisions.md). The owner approved this plan on 2026-12-15.

- D-023: edit every listener field, including TLS certificate and key paths, and add or remove listeners. TLS stays Host path text inputs. Writes use `configEditor.edit` through the authenticated `/api` route. Destructive changes are confirmed, the baseline is checked for concurrent edits, and a missing editor or entry degrades to read-only.
- D-024: ordinary configuration fields, so every save restarts the plugin and portal clients briefly disconnect and reconnect. The form shows restart feedback and resolves a lost response by re-reading the configuration.
- D-025: when the Fetch seam exists, register the status and edit routes with `listeners: []`; start no listener and allow the first listener to be added from Settings. Without the seam, keep the current no-effect behaviour.
- D-026: show a compact, non-interactive indicator in `conversation.composer.dock` for loading, active, partly active, unavailable, not configured, status unavailable and restarting. It never opens Settings.
- D-027: keep `engines.dsh` at `>=0.2.2-rc.5 <0.4.0`, use optional checks for the editor and the slot, and prove the older releases on disposable Hosts.
- D-028: release as `0.4.0`; the owner cuts and publishes it manually after the phase merges.

The owner's approval of the plan includes the listed changes to existing tests. Existing tests are edited only within the parts that list them.

## Cross-cutting design

- The status payload stays `{ listeners: [...] }`. A second exact route at `/api/dsh-portal/config` reads and saves listener configuration. It uses the existing `/api` Host/Origin and owner-authentication fence, is never registered outside that bridge, and never writes the profile patch directly. All writes go through `configEditor.edit`.
- `src/config.js` stays the shape validator and no `Config` export is added. The Host route pre-validates with `src/config.js` plus the shared activation checks so field errors can reach the form without a new dependency, and `configEditor` still validates and reconciles the final candidate.
- The settings page keeps its live read-only view and adds an explicit Edit mode. Entering the mode loads the configuration; every field is editable, including TLS paths and adding or removing listeners. TLS stays a pair of Host paths, not a browser upload or picker.
- The settings page and the composer dock indicator share one client-side status store that reads the token-free status route, so two visible consumers cause one read and one timer.
- The default suite remains free of DSH, internet, browser and tailnet dependencies. Real-Host checks are opt-in or part of the compatibility workflow and use a disposable `DSH_HOME`; no token, cookie, boot URL or PEM content is printed or recorded.

## Parts

### Part 1: Host configuration editing surface

**Complexity**: high

**Goal**: add the optional, owner-authenticated Host route that reads and updates the plugin's listener configuration through `configEditor`, with shared validation and no direct patch-file access.

**Changes**:

- New `src/validate.js` (or an equivalent shared module) owns the activation checks that are not pure shape validation: rejecting a listener that targets the Host origin and reading and validating the TLS pair. `src/index.js` and the edit route both use it. Existing error messages and the read-once TLS guarantee stay intact.
- New `src/editor.js` owns the configuration editor adapter. It reads `ctx.fiber.entry` and `ctx.get('configEditor')` optionally, returns the current listener array and whether editing is available, validates a candidate, checks the client's baseline for a concurrent change, and calls `configEditor.edit(entry, change)`. The change function returns the complete raw config with only `listeners` replaced, preserving other top-level fields. It never reads, filters or writes `cordis.patch.yml` itself. It reports typed errors with codes such as `unavailable`, `overridden`, `conflict`, `invalid-config` and `activation-failed`.
- `src/index.js` registers `/api/dsh-portal/config` with methods `GET` and `POST` on the existing Fetch seam, alongside the status route. GET returns `{ listeners, canEdit, reason? }`. POST accepts `{ listeners, base }`, validates it, rejects a changed baseline, calls the editor and returns `{ saved: true, listeners }`. Error responses are `{ error: { code, message, fields? } }`; malformed or oversized JSON, a wrong content type and unsupported methods are refused. Responses are `cache-control: no-store` and contain no token, cookie, PEM content or stack trace.
- The status route and its `{ listeners }` payload are unchanged. Both routes are registered in the same effect and both disposers are awaited on disposal, including the asynchronous disposer on 0.3.
- An empty listener configuration still starts no listener and registers no proxy, session or TLS read. When the Fetch seam exists it now registers the plugin effect and the two routes so that the first listener can be added from Settings; without the seam it registers no effect, as today. It does not probe the entry-URL seam at activation. A save from the empty state validates the same structural Host contract a non-empty activation requires before the editor is called, so a Host that could not activate fails the save instead of writing a bad row.
- The route is only registered when the Fetch seam exists. A missing `configEditor` or missing `ctx.fiber.entry` leaves the plugin active and reports editing as unavailable rather than failing activation. The compatibility range is unchanged unless D-027 says otherwise.
- `docs/SECURITY.md` gains the write-path explanation: the route is owner-only behind the existing `/api` fence, any client that can reach a listener is already owner-level, and the plugin still never rewrites the patch directly. `docs/decisions.md` closes the owner-approved decisions and `docs/edge_cases.md` records the handled cases.

**Tests**:

- New route tests with a fake Host context: registration path, methods, buffered body, GET payload, editability reasons, disposal of both routes including an asynchronous disposer, and no route when the Fetch seam is absent.
- Valid POST calls `configEditor.edit` with the entry from `ctx.fiber.entry`; the change function preserves unknown fields and replaces only `listeners`; no direct file write is performed.
- Invalid candidates (address, port, allowlist, TLS pair, duplicate endpoint, self-proxy) return field-keyed errors and never call the editor; malformed JSON, wrong content type, unsupported method and a stale baseline are refused.
- Higher-layer override, activation failure, missing editor and missing entry map to distinct safe errors. A no-op candidate does not restart the plugin.
- Empty configuration registers the routes, starts no listener and no compatibility probe; a save from empty performs the structural Host check first.
- No response contains the launch token, a cookie, PEM material or a stack trace.
- `test/status.test.mjs` updates the empty-configuration expectation when the Fetch seam exists and the route counts while keeping the status payload contract. `test/index.test.mjs` keeps its empty no-seam case and its activation error ordering unchanged.

**Acceptance criteria**:

- Listener activation, proxying and the existing status payload behave as before for every non-empty configuration.
- An owner on the Host origin can read the current listener array and save a valid replacement through the authenticated `/api` route; no code path writes `cordis.patch.yml` directly.
- An empty configuration starts no listener; when the Fetch seam exists it can be given its first listener through the route, and without the seam it stays no-effect as today.
- Editing degrades to an explicit read-only result when `configEditor` or `ctx.fiber.entry` is absent.
- Disposal removes both routes, awaits both disposers and leaves no listener, timer or socket.
- No runtime dependency is added and the default suite stays fast and free of DSH, internet, browser and tailnet requirements.

**Existing tests affected**: `test/status.test.mjs` (route count, route disposal and the empty-configuration test when the Fetch seam exists); `test/docs.test.mjs` if the security guidance and its assertions change. `test/index.test.mjs` is expected to pass unchanged; its empty case has no Fetch seam and stays no-effect.

**Status**: done

### Part 2: Shared status polling and the chat presence indicator

**Complexity**: standard

**Goal**: move the Settings page polling into one shared client store and show the portal's presence beneath the composer in the main chat.

**Changes**:

- `src/client.js` gets a module-scoped status store with subscribers, one snapshot, one five-second interval, one in-flight read, a ten-second abort timeout, the existing last-good snapshot and stale retention, and the visibility check. It starts on the first subscriber, pauses reads while the document is hidden or no subscriber is rendered, and clears the timer and aborts a read when the last subscriber unsubscribes. The Settings page becomes a subscriber instead of owning its own polling.
- A new component registers in `conversation.composer.dock` with id `portal` and order 2, after `activity` and `usage`. It renders the derived state from the shared store: loading, active, partly active, unavailable, not configured, status unavailable and restarting. It is non-interactive because no documented client API opens Settings; it shows a short label and detail or title text, including the listener counts and the reason when the route is absent. It never reads the DOM outside its component, replaces the settings launcher, or publishes a navigation API.
- The indicator uses the existing host theme tokens and its own controls, follows the active locale through the injected `t`, and stacks or shortens its detail on narrow screens while keeping an accessible label. Its root is checked for rendering like the Settings panel, so a hidden session does not keep polling.
- No `dsh.client.inject` change is expected: `ctx.slots.inject` waits for the conversation declaration and an absent slot simply leaves the indicator absent.
- `README.md`, `ARCHITECTURE.md` and `docs/SECURITY.md` describe the indicator and the shared poller after this part; `docs/edge_cases.md` records the missing-slot and multiple-consumer cases.

**Tests**:

- Two mounted consumers share one interval and one in-flight read; mounting the second does not start a second request; unmounting one keeps the other polling; unmounting the last clears the timer and aborts a hung read; a hidden document or an unrendered root skips a read without piling up requests.
- Every derived state maps to the expected label, detail and colour token, including one listening plus one retrying, all retrying or failed, zero listeners, route 404, a first-load loading state, and a local save-triggered restarting state.
- The indicator registration uses the `conversation.composer.dock` name, id `portal` and order 2, renders with no props, and disposes with its slot; a fake context where the slot injection never fires does not throw.
- The Settings page still renders the same read-only information through the shared store, and all new visible strings are in the English dictionary and use the injected translator where present.
- The classic-script assertions still pass: no primitives import, no iframe, no document-body write and no ES module syntax.

**Acceptance criteria**:

- The Settings page and the composer dock show one shared reading; there is no duplicate polling while both are mounted.
- The indicator appears after the existing activity and usage rows, never crashes when the slot is missing, and never claims the portal is active unless at least one listener is listening.
- The indicator cannot open Settings, and the code neither looks for the Settings DOM nor replaces the shipped launcher.
- Polling pauses and resumes correctly, aborts cleanly on the last unmount, and leaves no timer or subscription behind.

**Existing tests affected**: `test/client.test.mjs` (the registration and injection counts move from one slot to two; the polling tests are adapted to the shared store without weakening their assertions); `test/docs.test.mjs` and `test/readme.test.mjs` if the description changes in this part.

**Status**: done

### Part 3: Settings edit mode and the listener form

**Complexity**: high

**Goal**: let the owner edit listener configuration from the Portal listeners page, with validation, confirmations, clean failure handling and restart feedback.

**Changes**:

- `src/client.js` keeps the current read-only view and adds an explicit Edit listeners action. Entering edit mode fetches the configuration route, shows a loading state and renders a form when editing is available; an unavailable editor shows the reason and leaves the read-only view usable. Refresh continues to refresh the status reading; an explicit reload refreshes the configuration too.
- The form edits every supported field: address, port, the optional allowlist, the optional TLS certificate and key paths, and the addition and removal of listeners. TLS is a pair of Host path text inputs with a clear enable toggle, not a native file picker or a file upload. An allowlist with no rules is shown as All addresses and is saved by omitting `allow`, never by sending an empty array.
- The form tracks the loaded baseline and the draft. Save is enabled only when the draft differs and is not pending. Cancel discards the draft. A destructive change (removing a listener, changing an existing listener's address or port, or changing TLS settings) opens an inline confirmation that names the affected endpoints and the restart impact; it does not use native `confirm()`. Non-destructive saves carry a visible note that the Portal will restart.
- The client validates only basic input shape; the Host's field errors are the authority. Errors are mapped back to the matching input or listener card, shown with `aria-invalid` and `aria-describedby`, summarized in an alert, and focus moves to the first problem. Server rejection keeps the draft. A higher-layer override, a concurrent-edit conflict and an activation failure each have distinct copy and a next step.
- A save sends the new listeners with the loaded baseline. If the response is lost, the client re-reads the configuration before claiming failure: if the saved listeners are already present the save is treated as successful; otherwise it reports that the outcome could not be confirmed and keeps the draft. Saving is not retried automatically while a request is pending.
- After a confirmed save the shared status store enters the restarting state the indicator uses. The form shows the restart feedback and refreshes the configuration and status until the listeners report again; if they do not report within a bounded time the form says so and points to the Host log. Live listener state stays visible for saved rows that are unchanged; new or changed rows are marked as pending until saved.
- The form uses only host theme tokens and native controls, labels every input, groups each listener in a labelled fieldset, keeps focus and reading order sane, wraps long addresses, paths and rules, and stacks at narrow widths. All visible copy is added to the English dictionary and read through the injected translator.
- `README.md`, `ARCHITECTURE.md`, `docs/DETAIL.md` and `docs/SECURITY.md` describe the edit mode, the confirmation and restart semantics, the validation and the limits; `docs/SECURITY.md` replaces the read-only panel section with the new owner-only editing story, including the fact that a client reaching a listener already has owner-level access.

**Tests**:

- Entering edit mode fetches the configuration and shows loading; a missing editor, a 404 and a failed read each produce their own state. The form renders address, port, allowlist, TLS and add/remove controls with correct labels and accessible error wiring.
- Dirty tracking, cancel, save payload, baseline conflict, wrong content type, malformed server error, per-field error mapping, alert summary and draft preservation on failure.
- Add and remove listeners; empty allowlist becomes omitted `allow`; TLS toggle requires both paths; removing the last TLS pair omits `tls`; TLS path validation errors map back to the certificate and key inputs.
- Destructive confirmation appears for removals, rebinds and TLS changes, not for an allowlist-only edit; confirming sends the request, cancelling changes nothing; keyboard activation works on every control.
- A lost save response with the new listeners already present is shown as saved; one where the new listeners are absent is shown as unconfirmed; no duplicate request is sent while one is in flight.
- Restart feedback starts after a confirmed save, the shared indicator uses the same state, and the form recovers when the status route returns. A conflict offers Reload and never silently overwrites the newer configuration.
- Every new string is present in the dictionary, the fallback translator still works, the content checks for theme tokens and the classic-script format still pass.

**Acceptance criteria**:

- An owner can add, change and remove listeners, including TLS pairs and allowlists, without editing `cordis.patch.yml` by hand; the Host route remains the only write path and goes through `configEditor`.
- Invalid input never reaches disk: field errors are shown, the editor is not called for a failed pre-validation, and a failed activation rolls back through the config editor.
- Destructive changes are confirmed, the draft survives a server rejection, and a concurrent or higher-layer change is never silently overwritten.
- A save gives clear restart feedback, the status and indicator recover, and the form reports an unconfirmed outcome instead of claiming a failed or successful save it cannot prove.
- The form is accessible and responsive, uses only host theme tokens, has no hard-coded colour, no primitives import, no iframe and no DOM write outside the component.

**Existing tests affected**: `test/client.test.mjs` (the exact footer and intro copy assertions, and any read-only wording that changes); `test/docs.test.mjs`, `test/readme.test.mjs` and possibly `test/package.test.mjs` if the manifest or shipped documentation changes in this part.

**Status**: done

### Part 4: Compatibility proof, documentation and release preparation

**Complexity**: standard

**Goal**: prove both features on the three tested Host releases, record the evidence, and bring the README, architecture, security guide and release notes to their final state without publishing.

**Changes**:

- Extend `user-scripts/host-smoke.mjs` with token-free checks of the configuration route on the disposable Host: read the payload, confirm editing availability, and make a safe, reversible editable change on a disposable profile if the check remains deterministic on all three releases. Any change to the helper is covered by its tests and keeps the launch token and cookie in memory only.
- The existing Compatibility workflow already runs that smoke helper on the declared floor (`0.2.2-rc.5`) and the newest supported release, so an extension covers both without a new job. `0.2.3-alpha.4` remains a manual disposable-Host check at this point; adding a blocking job for it would be a separate workflow change and needs the owner's agreement. The CI quality job already runs the lint, format and typecheck gates.
- Run real-Host checks with a disposable `DSH_HOME` on `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`: configuration GET, a valid POST that persists and restarts, field-error rejection, status recovery, the indicator module in the served boot graph and the slot registration. The live `~/.dsh` and the desktop profile are never touched.
- Update `README.md`, `ARCHITECTURE.md`, `docs/DETAIL.md`, `docs/SECURITY.md` and `docs/RELEASING.md` for the completed behaviour: editing, the write route and its security boundary, the indicator, restart semantics, compatibility evidence and `0.4.0`. Update the README compatibility table and the release checklist for `0.4.0`.
- Update `docs/decisions.md` with the closed decisions and their implementation notes, `docs/edge_cases.md` with handled test names, `docs/bugs.md` if a bug is fixed, and `docs/completed_plan.md` only when the phase is retired. Do not change `package.json` or `package-lock.json` and do not run the release helper; the owner cuts the approved version from `main` after the phase merges.
- Record the UI/UX expert review required by the DSH documentation, including the rendered appearance, the 390 px layout and light and dark themes. Without browser control the agent reports the visual check as unverified for the owner.

**Tests**:

- Unit tests for any new `host-smoke.mjs` logic, including a refusal to print a token or cookie and a clear failure when the configuration route is absent or `canEdit` is false.
- Workflow tests updated for any changed compatibility or smoke command; `test/docs.test.mjs` and `test/readme.test.mjs` updated for the final copy and version references.
- Default suite, lint, format check, typecheck placeholder and `git diff --check` pass locally; no real DSH, browser, internet or tailnet is needed for the default suite.
- Real-Host evidence is recorded in `docs/plan.md` and the completed plan with the device, Node version, disposable profile and version of each Host, and with no secret material.

**Acceptance criteria**:

- Both features work on the declared range, or the owner has approved a narrower range recorded in D-027 and the compatibility matrix.
- The security guide accurately describes the owner-only write route, the fact that a listener client is already owner-level, the validation and rollback, and the absence of an unauthenticated surface.
- The README, detail page, architecture map, decisions, edge cases and release checklist all describe the shipped behaviour and the approved version.
- The rendered Settings form and indicator have been reviewed, with any browser-only verification clearly reported as unverified until the owner checks it.
- No version bump, tag, release or publish is made by an agent. Commits follow the approved parts; the owner merges the phase pull request and cuts and publishes the release.

**Existing tests affected**: `test/docs.test.mjs`, `test/readme.test.mjs`, `test/workflow.test.mjs`, `test/host-smoke.test.mjs`; `test/package.test.mjs` only if the manifest, version or shipped file list changes.

**Notes from Parts 1 to 3**: the session stopped after three completed parts; Part 4 starts in a fresh session. The suite was 307 tests at the start of Part 4: 306 pass, 1 opt-in skip. The editor classifies overridden, conflict and activation failures from DSH message wording, so the disposable-Host checks confirm the wording on 0.2.2-rc.5, 0.2.3-alpha.4 and 0.3.0-rc.2 in the Part 4 evidence below. E-065 records a recovery tick that may arrive before the old instance is disposed; the live sequence is checked in that evidence. The live edit and restart sequence, the home-patch branch, the indicator module and slot registration in the served page are recorded below. The rendered page and indicator in light and dark themes and at 390 px remain unverified for the owner's visual check because no browser control was available.

**Status**: done

## Part 4 evidence

Recorded on 2026-12-15 on a MacBook Pro (Apple M5, Mac17,2), macOS arm64, Node v26.12.1. Every Host and manual check used a disposable `DSH_HOME` under the operating system temp directory and a disposable profile under it, removed afterwards. The live `~/.dsh` and the desktop profile were never touched. No launch token, owner cookie, boot URL or PEM content was printed or recorded. The smoke helper and the manual checks printed only statuses, field names and token-free summaries. The live `canEdit: true` reads and the saves confirm that the running plugin exposes `ctx.fiber.entry` and the Host `configEditor` on all three releases.

- `0.2.2-rc.5`: the extended `user-scripts/host-smoke.mjs --mode smoke` passed in disposable profile `dsh-portal-smoke` with `install=bundle retry=ok status=ok proxy=ok config=ok edit=ok`. Manual disposable-Host checks passed for configuration GET and `canEdit`, invalid-POST field rejection, a valid reversible POST that persisted and restarted the plugin, restoration, adding the first listener from an empty configuration and returning to empty, the listener-route GET and POST (the POST response was lost to the restart and the re-read found the saved configuration), and the overridden, conflict and activation-failure wordings (409, 409 and 422). The indicator module was in the served boot graph, the served client module contained the `settings.section` and `conversation.composer.dock` registrations, and the served conversation module declared `conversation.composer.dock`.
- `0.2.3-alpha.4`: the same extended smoke run passed in disposable profile `dsh-portal-smoke` with `install=bundle retry=ok status=ok proxy=ok config=ok edit=ok`; the same manual checks passed, including the listener-route lost-response re-read and the 409, 409 and 422 error wordings. This release remains a manual disposable-Host check and has no blocking Compatibility job, as recorded in the plan.
- `0.3.0-rc.2`: the same extended smoke run passed in disposable profile `dsh-portal-smoke` with `install=bundle retry=ok status=ok proxy=ok config=ok edit=ok`; the same manual checks passed, including the 409, 409 and 422 error wordings and the listener-route lost-response re-read. The home-patch branch was also proved on a disposable profile whose `$DSH_HOME/cordis.patch.yml` overrode the row: the valid POST updated that home patch, the profile patch was unchanged, and the restore updated the home patch back.
- E-065: the recovery-tick race was not observed on any of the three releases. A save through the Host origin returned after the new instance was active, and where the save POST through a listener lost its HTTP response to the restart, the immediate configuration re-read returned the new listeners. No response from the old instance was seen after a save.
- UI/UX review: the source was reviewed for the Settings edit form and the composer indicator: host theme tokens only with no hard-coded colour, native controls, labels and error wiring, keyboard focus rings, narrow-screen stacking and detail hiding, non-interactive indicator markup, and shared status-store polling. The rendered appearance, the 390 px layout and the light and dark themes need a browser and remain unverified for the owner's visual check.

## Follow-up after Part 4: local checkout install helper

The owner asked for a script that installs this checkout into a local DSH profile for review. `user-scripts/install-local.sh` and `install-local.bat` call `install-local.mjs`, which validates that the checkout is a bundle, runs `dsh plugin --profile <name> add <checkout>` (default profile `desktop`), warns that the Desktop app must be fully quit before a CLI install into `desktop`, verifies the composed profile carries the `dsh-portal` row naming `@lucasholik/dsh-portal`, and prints the Settings > Portal listeners review steps without printing the profile dump. It never writes profile files itself and changes no plugin runtime, package version or release. Owner feedback that the instructions did not explain where a listener runs or what the rules are led to a `How a listener works` README section, a compact help block and Address hint on the Settings page, and the same plain-language guidance in the script's help and success summary. The owner then asked for a formal, concise README rewrite; the README was restructured around installation, configuration, security, compatibility, development and releases without changing the tested install, security or release instructions. `test/install-local.test.mjs`, `test/client.test.mjs` and `test/readme.test.mjs` cover the helper, the in-app guidance and the README copy. **Status**: done.

## Retirement

After Part 4 is approved, the phase follows the repository lifecycle: record it in `docs/completed_plan.md`, clear this file, update `README.md` if needed, and re-check the grand plan. The owner merges the phase pull request and cuts the release; no agent merges or publishes.
