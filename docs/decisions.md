# Decisions

## Open

None. The Phase 6 decisions D-023 to D-028 were answered by the owner on 2026-12-15 and are closed below. D-029 was closed by the owner's instruction of 2026-12-16 to carry out the post-merge CI fix. The Phase 7 presentation choice and its popup clarification were given directly by the owner on 2026-12-19 and are closed as D-031 and D-032 below.

## Closed

### D-031. What should the composer status line show, and what should clicking it reveal?

**Question**: should the indicator beneath the chat composer keep its always-visible detail text, and if clicking the line reveals more, what should it show?

**Context**: D-026 chose a compact, non-interactive indicator with a short label and always-visible detail containing listener counts and a pointer to Settings. The owner asked on 2026-12-19 for the line to show only the status light and its state label, with a click revealing how many listeners there are and which addresses they use. The shared status snapshot already contains each listener's address, port and state, so the details can be local presentation without another request, a route or a Host change. D-026's evidence also records that no documented client API opens Settings.

**Options**:

- A. Keep the status light, the existing bold state label and every existing state and tone, but remove the always-visible detail, counts, pointer and title. Make the line an accessible disclosure: activating it with a pointer, Enter or Space toggles a local details region containing the listener count, each endpoint and its state. It still never opens Settings or navigates.
- B. Keep the text-only indicator and show the listener addresses only in its tooltip. This loses keyboard and touch access to the information and retains an always-visible hover hint.
- C. Make the line a link to Settings. No documented client API opens Settings, so this would require DOM access or a new extension.

**Recommendation**: A. It gives the owner the requested clean line, exposes the count and addresses to clients that use a pointer, keyboard or touch, and reuses the existing snapshot without inventing navigation.

**Choice**: A. The collapsed line shows only the status light and its existing bold state label. Activating the line with a pointer, Enter or Space toggles a details region with the listener count, each listener's address and port, and its state. No reading, loading or restarting is described as a zero count or a current list; a stale reading stays labelled as last-good. Expanding makes no request, opens no Settings page and changes no configuration.

**Reason**: The owner asked for a quieter line and an explicit way to inspect listeners. The existing shared status snapshot already holds the requested facts, so the change stays in the client and avoids a second transport or undocumented navigation.

**Decided by**: the user, 2026-12-19, by direct request.

**Status**: decided; implemented in Phase 7, Part 1 and approved by the independent reviewer. D-026's states, status store, shared polling and no-navigation rule still stand; its always-visible detail text and non-interactive presentation are superseded.

**Superseded for layout and disclosure by**: D-032 (2026-12-19). The label-only collapsed line, existing states, shared status store, polling and no-navigation rule still stand; the inline details region does not.

### D-032. Should the listener details expand inline or open in a popup like the statistics control?

**Question**: when the owner activates the composer status line, should the listener count and endpoints appear in an inline details region below it or in a floating popup like the context percentage control?

**Context**: D-031 implemented an accessible inline disclosure, but the owner clarified on 2026-12-19 that the details should open as a popup like the DSH statistics dialog that appears when the context percentage is clicked. The installed statistics dialog uses a document-body portal, a non-modal dialog role, CSS anchor positioning above its trigger, viewport fallbacks and outside-pointer and Escape dismissal. The declared `0.2.2-rc.5` floor does not provide the newer `useDocumentPortal` standard prop, while its own statistics dialog uses `createPortal` from the shared `react-dom` module. The plugin needs one mechanism that works across the supported range without adding a runtime dependency.

**Options**:

- A. Replace the inline region with a non-modal dialog portaled to `document.body` using `createPortal` from the shared `react-dom` module, anchored above the status line with the same approach and surface as the statistics popup. Keep the existing content, honesty, status store and no-navigation rule, and dismiss on a second activation, Escape and outside pointer or click.
- B. Keep the inline details region from D-031. It meets the earlier request but not the owner's clarification and pushes the composer layout when opened.
- C. Depend only on the host's `useDocumentPortal` prop. It gives a clean portal on current DSH, but the declared floor has no such prop and would show no details at all.

**Recommendation**: A. It matches the requested host control's look and behaviour, avoids layout expansion, and uses a shared baseline module that the declared floor already uses for its own statistics popup.

**Choice**: A. Activating the status line opens a floating, trigger-anchored `role="dialog"` popup rendered into the application document body with `createPortal` from the shared `react-dom` module. The existing listener count, endpoint and state content moves into it unchanged. The popup follows the statistics dialog's surface and CSS anchor placement, closes on a second activation, Escape and an outside pointer or click without swallowing the outside activation, and releases its document listeners. The status line keeps only its light and bold label, stays a native button, and handles Enter and Space explicitly with the repeat guard. The trigger stays mounted and focused across opening and closing.

**Reason**: The owner identified the host statistics popup as the intended interaction. Portalling avoids the dock's in-flow expansion, and the shared `react-dom` baseline preserves the declared 0.2.2-rc.5 compatibility that the optional `useDocumentPortal` prop does not.

**Decided by**: the user, 2026-12-19, by clarifying the requested interaction.

**Status**: decided; implemented in the Phase 7 follow-up, Part 2 and approved by the independent reviewer after re-review. The reviewer's findings on floor compatibility, Enter auto-repeat and the missing focus regression test were fixed.

### D-030. Which GitHub security features and main-branch protections should the repository use?

**Question**: should the repository adopt every `gh-secure` default, enable only selected hosted security features, and which main-branch rules should apply?

**Context**: on 2026-12-19 the repository was public, with base secret scanning and secret scanning push protection already enabled. Private vulnerability reporting, Dependabot alerts, Dependabot security updates and CodeQL default setup were disabled, and `main` had neither legacy branch protection nor active rulesets. `gh-secure`'s legacy branch-protection baseline requests one approving review, blocks force pushes and deletions and requires conversation resolution, but deliberately sets `required_status_checks` to null and `enforce_admins` to false. It therefore does not require the existing CI and Compatibility checks. The repository has one maintainer, who authors its pull requests, and GitHub does not permit an author to approve their own pull request. `user-scripts/release.mjs` commits `Release X.Y.Z` and pushes `main` directly, so a ruleset without an administrator bypass would break the documented release path. The workflows expose five CI checks and two blocking Compatibility checks; the out-of-range DSH probe is explicitly non-blocking.

**Options**:

- A. Enable the four missing features and add one active ruleset for `main`: require a pull request with zero required approvals and resolved review threads, require all five CI checks and both blocking Compatibility checks from GitHub Actions with the branch up to date, block deletions and force pushes, and allow only the repository administrator role to bypass so the release helper continues to work.
- B. Follow `gh-secure`'s `--yes` path. It would leave CI unrequired and use legacy branch protection with an implicit administrator bypass, so it does not fit the release and review model.
- C. Enable no settings and keep the repository unconfigured. Least work, but leaves public reporting and automated scanning unused.

**Recommendation**: A. It fills the public-repository reporting and scanning gaps, makes the existing blocking checks actual merge gates and records the one necessary bypass explicitly.

**Choice**: A. Enable private vulnerability reporting, Dependabot alerts, Dependabot security updates and CodeQL default setup. Create the active `Protect main` ruleset (id `29995019`) with the rules above and a `RepositoryRole` administrator bypass. Add a private-reporting section to `docs/SECURITY.md`. Do not add CodeQL alert enforcement, linear history, signed commits or organisation-level policy from this decision. The initial one-approval requirement was corrected to zero because the sole maintainer cannot approve their own pull requests; the other rules stand.

**Reason**: These features protect a small public JavaScript project without runtime dependencies; CodeQL covers the code and workflows while private reporting gives external reporters a safe route. Making the seven blocking checks required gives the ruleset real technical enforcement. Leaving approvals at zero lets the sole maintainer merge their own passing pull requests without a self-approval that GitHub forbids. The administrator bypass is a deliberate compromise for the direct-to-main release helper, not an accidental gap: ordinary contributors still need a pull request, resolved conversations and current passing checks.

**Decided by**: the user, 2026-12-19, by approving the recommended features and tailored ruleset after the review.

**Amended**: the active ruleset initially required one approving review. The user pointed out that GitHub forbids authors from approving their own pull requests, which blocked the sole maintainer's own pull request. The ruleset now requires zero approvals. The pull request requirement, resolved review threads, seven required checks, up-to-date branch requirement, deletion and force-push blocks, and administrator bypass are unchanged.

**Status**: decided and amended; the four hosted features and ruleset are active on the repository. The reporting section and this record are on the `security-baseline` branch for review.

### D-029. How should the Compatibility workflow prove listener editing when pnpm is absent?

**Question**: should the Compatibility workflow keep using the no-pnpm insert fallback, install pnpm so the plugin uses the bundle path, or drop the edit checks when the fallback is used?

**Context**: pull request #8 merged Phase 6, then the `Compatibility` workflow on `main` failed in both blocking jobs. The GitHub runner has no pnpm, so `dsh plugin add` fell back to the manual `insert:` row. The Host's `configEditor` refuses to edit a row contributed by that insert path and returns the overridden result, so the extended smoke's reversible save failed with HTTP 409. The listener-edit checks had passed locally, where the checkout installs as a bundle because pnpm is present. A manual `insert:` row is a development install shape, and the Host refuses to edit it on the tested releases.

**Options**:

- A. Install a pinned pnpm in every Compatibility job that runs the smoke, so the plugin installs as a bundle and the edit checks run in the blocking jobs. Keep the insert fallback for environments without pnpm, but have it skip only the reversible save and restore and report `edit=skipped-insert`; document the manual insert-row limit.
- B. Skip the edit checks whenever the install falls back to insert and leave CI without pnpm. The workflow stays green, but the blocking compatibility gate never proves the new editing feature.
- C. Remove the insert fallback entirely. CI needs pnpm, but a developer without pnpm loses the fallback proof of the other smoke paths.

**Recommendation**: A. It makes the blocking gate prove the shipped install shaped path and the edit checks, keeps the fallback honest elsewhere, and costs one tool step without adding a package dependency.

**Choice**: A. Install a pinned pnpm in the floor, supported and probe jobs before the smoke; keep the insert fallback and skip only the reversible edit there with `edit=skipped-insert`; document that manual insert rows cannot be edited through the Settings form.

**Reason**: The blocking jobs must prove the path users take, and the insert row is refused by the Host's editor on every tested release. Installing pnpm exercises the bundle install without changing the plugin's runtime or package dependencies.

**Decided by**: the user, 2026-12-16, by instructing the overseer to carry out the recommendation.

**Status**: decided; implemented in the Phase 6 follow-up, Part 5.

### D-023. Should the Portal listeners page edit listener configuration, and through what write path and scope?

**Question**: should the owner be able to change the plugin's listeners from the Settings page, and if so which fields, how are TLS paths edited, and how does a save reach the profile without the plugin rewriting the patch file?

**Context**: D-010 and D-013 made the page read-only and left editing in the profile's `cordis.patch.yml`. DSH provides `configEditor.edit(entry, change)` and the plugin can use `ctx.fiber.entry`. `configEditor` is in `dsh-base` on `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`; the `edit` signature is the same, although `0.3.0-rc.2` can write the home patch when a home patch overrides the row and the older releases reject a higher-layer override. Exact `/api` Fetch routes accept `GET`, `HEAD` and `POST` only, are owner-only and sit behind the existing Host/Origin and browser-authentication fence. The plugin must never rewrite `cordis.patch.yml` itself. TLS is configured as two Host file paths today; a browser file picker cannot reveal a Host path, and uploading key material would add a credential store outside this design. A client that can reach a listener is already owner-level, so the plugin cannot distinguish a direct owner from a proxied owner without a new trust seam.

**Options**:

- A. Add an explicit Edit mode to the Portal listeners page using `configEditor.edit` through a new exact GET/POST route on the existing `/api` bridge. Edit address, port, allowlist, TLS certificate and key paths, and add or remove listeners. Keep TLS as Host path text inputs. Keep `src/config.js` validation, add shared activation validation and return field-keyed errors. Confirm destructive changes and check the loaded baseline for concurrent edits. The page degrades to read-only when `configEditor` or `ctx.fiber.entry` is absent. Accept that any owner session, including one through a listener, can edit, and state that in the security guide.
- B. Same write path but a smaller scope, for example only address, port and allowlist, leaving TLS and adding or removing listeners in the patch file. Smaller form and fewer destructive paths, but the owner still has to hand-edit some common uses.
- C. Keep the page read-only and continue editing the profile patch by hand.
- D. Same as A but with a native file picker or upload for TLS. Not recommended: browser File objects do not expose Host paths, and storing private key material would require a new credential or file store and a new dependency-shaped design.

**Recommendation**: A. It removes the manual patch edit for every supported field, uses the Host's own configuration editor and authentication fence, and keeps the existing validation as the single source of truth without adding a dependency. TLS paths fit the plugin's current read-once file model, and the write path is owner-only by construction.

**Choice**: A. Add an explicit Edit mode using `configEditor.edit` through a new exact GET/POST route on the existing `/api` bridge; edit address, port, allowlist, TLS certificate and key paths, and add or remove listeners; keep TLS as Host path text inputs; keep `src/config.js` validation and return field-keyed errors; confirm destructive changes and check the loaded baseline; degrade to read-only when `configEditor` or `ctx.fiber.entry` is absent; document that an owner session through a listener can edit.

**Reason**: This removes the manual patch edit for every supported field, uses the Host's own configuration editor and authentication fence, and keeps the existing validation as the source of truth without adding a dependency. TLS paths fit the plugin's read-once file model, and the write path remains owner-only.

**Decided by**: the user, 2026-12-15.

**Status**: decided; implemented in Phase 6 Parts 1, 3 and 4. The configuration route sits on the existing `/api` bridge beside the status route, `src/editor.js` wraps the optional `configEditor`, and the Settings page has an explicit Edit mode. Part 4 proved on disposable Hosts for `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2` the configuration GET, field-error rejection, a valid POST that persisted and restarted the plugin, restoration, the listener-route save with lost-response re-read, and the overridden, conflict and activation-failure mappings. On `0.3.0-rc.2` a home-patch override was updated in the home patch; on the two older releases it was rejected with the overridden result (E-050).

### D-024. On save, should the plugin restart and reconnect or reconcile listeners live?

**Question**: when the listener configuration changes, should every save take the normal Loader lifecycle and restart the plugin, or should the listeners be updated in place?

**Context**: `configEditor.edit` keeps the normal lifecycle for ordinary fields, so the plugin restarts and rebuilds its listeners. A field declared `.volatile()` updates in place and is read with `config.field.get()`. The plugin has no `Config` export today and validates in `src/config.js` and at activation. Live reconciliation would need a `Config` schema with volatile fields, a new diff and state-machine path for add, remove, TLS, allowlist and rebind, and probably an import of a DSH schema package, which conflicts with the no-runtime-dependency choice. The Settings page runs on the Host origin and survives a plugin restart; clients that reach the portal through a listener briefly disconnect and can reconnect. The plugin's disposal already closes listeners and cleans up sockets.

**Options**:

- A. Ordinary fields and a plugin restart on every save. Clients on portal listeners reconnect. Show clear restart feedback and disconnect warning. No new dependency and no new configuration schema.
- B. Declare listener fields volatile and reconcile listeners live. Avoids disconnects for allowlist-only changes, but requires a `Config` schema export, a new lifecycle path and much more risk in the proxy, TLS and socket teardown.
- C. Hybrid: allowlist volatile, endpoint and TLS changes restart. The most code and the most cases to test.

**Recommendation**: A. It uses the configuration editor's supported lifecycle, reuses the existing transactional activation and disposal, and keeps the change small. The UI can make the restart and brief disconnect explicit. Live reconciliation remains a later decision if disconnects prove painful.

**Choice**: A. Keep ordinary configuration fields, so every save restarts the plugin and portal clients reconnect; show clear restart feedback and a disconnect warning.

**Reason**: This uses the supported `configEditor` lifecycle and the existing transactional activation and disposal, and it needs no `Config` schema or new dependency. Live reconciliation would require schema and import work that conflicts with the current constraints.

**Decided by**: the user, 2026-12-15.

**Status**: decided; implemented in Phase 6 Parts 1, 3 and 4. Listener fields stay ordinary, a changed save goes through `configEditor.edit`, and the form shows the restart through the shared restarting state. Part 4 proved the live restart sequence on all three releases: a changed save persisted, the plugin restarted, the status route reported `listening` again, and an in-flight POST through a listener lost its response while the re-read confirmed the save. E-065's recovery-tick race was not observed.

### D-025. Should the status and configuration routes exist while no listener is configured?

**Question**: the bundle inserts `listeners: []` and D-004 starts nothing in that state. Should the plugin still register its status and edit routes so the owner can add the first listener from Settings?

**Context**: D-013 registers the status route only inside the listener effect, and activation returns before registering an effect when the listener list is empty. Without a route, the Settings page cannot add the first listener and must fall back to editing `cordis.patch.yml`, which is exactly the manual step this phase removes. Registering routes while empty changes the empty-configuration expectation in `test/status.test.mjs` when the Fetch seam exists, but it starts no listener, no proxy and no TLS read. `test/index.test.mjs` has no Fetch seam in its fake context and can keep its no-effect expectation.

**Options**:

- A. Register the effect and both routes when the listener list is empty and the Fetch seam exists, start no listener, and report an empty list. Keep the empty list on disk until the first save. Without the Fetch seam keep the current no-effect behaviour. Do not probe the entry-URL seam until a non-empty configuration is saved.
- B. Keep the current no-effect behaviour. The page can only edit a configuration that already has at least one listener; adding the first listener remains a manual patch edit.
- C. Register the routes from a separate always-on plugin row or bundle. More packaging and composition, and the same routes would need to be owned outside the listener effect.

**Recommendation**: A. It makes the default installed state editable and keeps D-004's "start nothing" promise; only the route registration changes.

**Choice**: A. Register the effect and both routes when the listener list is empty and the Fetch seam exists, start no listener, and keep the empty list until the first save. Without the Fetch seam keep the current no-effect behaviour. Do not probe the entry-URL seam until a non-empty configuration is saved.

**Reason**: This makes the installed default editable while keeping D-004's promise that an empty configuration starts nothing. Only the route registration and the empty-configuration expectation in `test/status.test.mjs` change.

**Decided by**: the user, 2026-12-15.

**Status**: decided; implemented in Phase 6 Part 1 and proved live in Part 4. With the Fetch seam the empty configuration registers the effect and both routes, starts no listener, proxy, cookie session or TLS read, and checks the Host contract before the first save; without the seam it stays no-effect. Part 4 also proved on the three disposable Hosts that an empty configuration answered GET with `listeners: []` and `canEdit: true`, that the first listener could be saved from that state, and that the list could be cleared again.

### D-026. What should the composer presence indicator show, and can it open Settings?

**Question**: what should the chat indicator display for the portal, in which states, and should it be interactive?

**Context**: the live `0.3.0-rc.2` client has the session-scoped `conversation.composer.dock` slot, described as "Ambient entries below the composer card", with `activity` at order 0 and `usage` at order 1. The slot exists on `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2` with no owner props. No documented client API opens Settings from an arbitrary component; `openSettings` is an owner prop of the `settings.launcher` and `settings.notice` slots, `ctx.layout.selectPanel` selects registered main panels, and `settings.open` is a shortcut command. The indicator can show the shared status reading without a new transport.

**Options**:

- A. Add a compact, non-interactive indicator at order 2. Show loading, active, partly active (at least one listening plus one retrying or failed), unavailable (none listening), not configured (zero listeners), status unavailable (the route is absent) and restarting (after a save). Use a short label and detail or title text with listener counts; keep an accessible label when narrow screens hide the detail. It never opens Settings.
- B. Show the indicator only when at least one listener is configured, hiding the empty and route-unavailable states. Less noise, but the owner cannot tell "not configured" from "plugin absent".
- C. Make it interactive and link to Settings. Not possible through a documented API; it would need DOM access, a replacement launcher or a new published extension, all of which are out of scope.
- D. Put the indicator in another slot, such as the sidebar. Not the requested location.

**Recommendation**: A. It gives an honest ambient state, remains useful when the plugin is installed but unconfigured, and stays within the documented slot and client API. The indicator must not pretend it can navigate to Settings.

**Choice**: A. Add a compact, non-interactive indicator at order 2 in `conversation.composer.dock`. Show loading, active, partly active, unavailable, not configured, status unavailable and restarting, with listener counts in the detail; keep an accessible label on narrow screens; never open Settings.

**Reason**: This gives an honest ambient state, remains useful when the plugin is installed but unconfigured, and stays within the documented slot and client API. No documented client API opens Settings, so the indicator must not pretend it can navigate there.

**Decided by**: the user, 2026-12-15.

**Status**: decided; implemented in Phase 6 Parts 2 and 4. The non-interactive indicator registers at order 2 in `conversation.composer.dock`, covers every listed state and shares the status store. Part 4 found the client module in the served boot graph and its served output containing the `conversation.composer.dock` and `settings.section` registrations on all three releases, with the served conversation module declaring the slot; the rendered appearance was not checked because no browser control was available and remains for the owner's visual check.

**Superseded for presentation and interactivity by**: D-031 (2026-12-19). The existing states, shared status store, polling and no-navigation rule still stand; the always-visible detail text and non-interactive presentation do not.

### D-027. Should the declared DSH compatibility range change for these features?

**Question**: keep `engines.dsh` as `>=0.2.2-rc.5 <0.4.0`, or narrow it for the new features?

**Context**: `configEditor` is in `dsh-base` on all three tested releases and the `edit` contract matches. `conversation.composer.dock` exists in the conversation package on all three. The 0.3.0-rc.2 editor can write the home patch when the home patch overrides the row; the older releases reject that override. The new features check for the editor and the slot optionally, so a Host without them keeps working with reduced functionality. The older versions have not yet been run as Hosts for these features.

**Options**:

- A. Keep the range and the optional behaviour. The features degrade to a read-only settings page and no indicator when a Host lacks the surface. Prove the range on disposable Hosts before the release claims it.
- B. Narrow to `>=0.3.0-rc.2 <0.4.0`, dropping the floor to simplify the editor assumptions and the home-patch story.
- C. Narrow to `>=0.2.3-alpha.4 <0.4.0`, dropping only `0.2.2-rc.5`.
- D. Widen to the 0.4 line. Needs a new compatibility matrix and is outside this phase.

**Recommendation**: A. The surfaces exist across the tested range, the optional checks are small and the floor is the only currently tested compatibility evidence. A narrowing would need its own evidence and would drop working releases.

**Choice**: A. Keep `engines.dsh` at `>=0.2.2-rc.5 <0.4.0` and use optional checks for the editor and the composer dock slot. Degrade to a read-only page or no indicator when a surface is missing. Prove the older releases on disposable Hosts before the release claims the range.

**Reason**: The editor and slot contracts exist across the tested range, the optional checks are small, and the floor is the only currently tested compatibility evidence. Narrowing would need its own evidence and would drop working releases.

**Decided by**: the user, 2026-12-15.

**Status**: decided; implemented and proved in Phase 6. `engines.dsh` stays `>=0.2.2-rc.5 <0.4.0`, and the editor and composer dock are optional checks from Parts 1 and 2. Part 4 proved both features on disposable Hosts for `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`, including the differing home-patch behaviour on `0.3.0-rc.2`; no narrowing was needed. `0.2.3-alpha.4` remains a manual disposable-Host check with no blocking Compatibility job.

### D-028. Which version should this phase be released as?

**Question**: should the next release be a minor `0.4.0`, a patch `0.3.1`, or something else?

**Context**: `0.3.0` is published and tagged. The repository's `0.x` policy says a minor release may change behaviour or the configuration shape, a patch fixes a bug, a documentation error or a packaging mistake without changing configuration or listener behaviour, and a major release is reserved for a stable interface. Phase 6 adds a write capability, a new route and a new indicator, and it changes the read-only panel behaviour. The release helper is manual and the owner publishes; no agent publishes.

**Options**:

- A. `0.4.0` minor release, cut by the owner from `main` after the phase merges.
- B. `0.3.1` patch release. Not consistent with the policy because this phase adds features and changes behaviour.
- C. `1.0.0` major release. Premature while the plugin interface and the DSH contract are still moving.
- D. Defer the number until implementation is complete. The release notes and README can be prepared without a final number.

**Recommendation**: A. Under the published `0.x` policy the new features and the changed panel behaviour are a minor release, and `0.4.0` follows `0.3.0`.

**Choice**: A. Release Phase 6 as `0.4.0`, cut by the owner from `main` after the phase merges.

**Reason**: Under the published `0.x` policy the new features and the changed panel behaviour are a minor release, and `0.4.0` follows `0.3.0`. The owner publishes manually; no agent merges or publishes.

**Decided by**: the user, 2026-12-15.

**Status**: decided; released as `0.4.0` on 2026-12-20. Phase 6 merged in pull request #8 on 2026-12-15, the Compatibility follow-up merged in pull request #9, and the Phase 7 composer status work merged in pull request #11 as `46456a5`. The owner cut `d94e235` (`Release 0.4.0`, tag `v0.4.0`) and published to npm. `latest` points at `0.4.0`, the fresh disposable-profile install passed, and the GitHub Release exists. No agent cut, tagged, merged or published.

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

**Superseded for the read-only aspect by**: D-023 (closed 2026-12-15; implemented in Phase 6). The route, polling and status-snapshot choices stand; listener editing and a second configuration route are implemented.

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

**Superseded for the read-only aspect by**: D-023 (closed 2026-12-15; implemented in Phase 6). The panel and the no-agent-tool choice stand; editing the listeners from the panel is implemented.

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
