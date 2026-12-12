# Phase 2 plan: packaging and installation

Scope: turn the Phase 1 proxy core into an installable DSH bundle, keep a documented drop-in loader row, make the lint and format gate real with Biome, add the MIT license, and close the three open low-severity bugs. Publishing to npm is Phase 4. Bind retry, a status surface, a source-address allowlist and the DSH compatibility probe are Phase 3.

Decisions: D-002 and D-003 (Biome), D-005 (bundle plus drop-in row), D-007 (narrow `engines.dsh` range, probe in Phase 3) and D-008 (MIT) are closed in [decisions.md](decisions.md).

Status values: `todo`, `in progress`, `done`.

## Part 1: Biome, licence and package metadata

- **Complexity**: standard
- **Goal**: replace the lint and format placeholders with a real Biome gate, and add the license and package metadata that installation and publishing need.
- **Changes**: `package.json` (pinned Biome development dependency, `lint`, `format` and `format:check` scripts, `license`, `author`, `repository`), `package-lock.json`, `biome.json`, `LICENSE`, the development and limitations sections of `README.md`, the project specifics in `AGENTS.md`, formatter normalisation of the Markdown under `docs/` and the root, and the existing formatter normalisation of `src/config.js`, `src/proxy.js`, `src/upgrade.js` and four test files (`test/e2e.test.mjs`, `test/proxy.test.mjs`, `test/tls.test.mjs`, `test/upgrade.test.mjs`), including the `node:http` import reorder in `src/upgrade.js` required by Biome's import assist. Those JavaScript and test edits are formatting only and change no behaviour.
- **Tests**: `npm test` still passes without installing Biome; `npm run lint` exits 0 on the repository and rejects a temporary badly formatted or invalid file; `npm run format:check` is non-mutating and agrees with `npm run lint`; `npm run format` writes the same result. The configuration covers `src/**`, `test/**`, `package.json`, `biome.json`, `AGENTS.md`, `CLAUDE.md`, `ARCHITECTURE.md`, `README.md` and `docs/**` Markdown, excluding `docs/completed_plan.md` because it is append-only and `package-lock.json` because npm owns it and Biome treats it as protected.
- **Acceptance criteria**: Biome is the only new development dependency and no runtime dependency is added; the existing code style (single quotes, no semicolons, two-space indent, trailing commas) is preserved; `npm run lint` is a real, non-mutating gate covering every repository Markdown file except `docs/completed_plan.md`; `npm run format` and `npm run format:check` exist and are documented; the MIT license names Lucas Holik and 2026; `npm test` remains fast and dependency-free.
- **Existing tests affected**: none
- **Status**: done
- **Notes**: session of 2026-12-12. The only available subagent route is `opencode-go/deepseek-v4.1-flash`, so implementers and reviewers inherit the main model; there is no lower tier. The npm registry is reachable, but `~/.npm` is not writable in this sandbox, so npm commands need `npm_config_cache=/tmp/dsh-portal-npm-cache`. Review attempt 1 required the root Markdown files to be brought into the gate, the `package-lock.json` coverage claim to be dropped because Biome refuses the file as protected, the `useConst` test override to be removed, with its one remaining `useConst` warning left visible at `test/e2e.test.mjs:408` (that merged test may not be edited without the user's approval, and warnings do not fail `npm run lint`), and the stale lint and format text in `AGENTS.md` and `README.md` to be corrected. The `correctness/noUnusedFunctionParameters` override for `test/**` is retained deliberately: the existing stub handlers have genuinely unused parameters, such as the `request` argument in origin stubs, and the merged tests are a contract that cannot be edited without the user's explicit approval, so those parameters stay as they are. The override is limited to `test/**`, `src/` keeps the full recommended set, and it suppresses 14 warning-level diagnostics in the merged suite; because they are warnings the override removes noise without changing pass or fail.

## Part 2: Bundle packaging, installation and the drop-in row

- **Complexity**: standard
- **Goal**: install the plugin with `dsh plugin`, show it in the plugin manager, and document the drop-in row as the development and manual path.
- **Changes**: `package.json` (`version` 0.1.0, `dsh.bundle.patch`, `exports` for the entry, locale and icon, `files`, `engines.dsh`), new `cordis.patch.yml`, `locale/en.json`, `icon.svg`, `docs/DETAIL.md`, `test/package.test.mjs`, and the installation, configuration and drop-in sections of `README.md`.
- **Tests**: a package test checks the manifest fields, the patch inserts exactly one row with the expected id and name, the locale names the title, description and detail document, the icon and detail document exist and are non-empty, and `dependencies` stays empty. The install exercise uses a disposable `DSH_HOME` and a disposable profile created from a shipped template: `dsh plugin --profile <name> add <repository path>`, then `dsh --profile <name> --dump-config` shows the `dsh-portal` layer, and a boot with a configured listener starts the proxy. The exercise is recorded; it is not part of the default suite because it needs a DSH installation.
- **Acceptance criteria**: the bundle installs from a local checkout through the documented command and appears in `dsh.profile.bundles`; the plugin manager shows its title, description, detail document and icon; the installed row starts nothing until a listener is configured (D-004); `engines.dsh` is `>=0.2.2-rc.5 <0.3.0`; the drop-in row uses `insert:` and is shown in the profile patch layer; the incorrect current README example is replaced; the README explains how to reach the `dsh` command when it is not on `PATH`; no runtime dependency is added.
- **Existing tests affected**: none
- **Status**: done
- **Notes**: the bundle patch carries the default row with `listeners: []`; users override it by id in their profile's `cordis.patch.yml`, and a patch replaces the whole `config`. The manual row remains a development path with no plugin manager card. Installing into the live `desktop` profile needs the user's explicit permission; the disposable profile is used first. Install-exercise facts verified by the overseer on 2026-12-12: a profile created by `dsh plugin --profile <name> add` starts from the base template and does not include the Web app, so initialise it from the shipped web template first with `dsh --profile <name> --from-default-profile web --dump-config`; boot a custom profile with `dsh --profile <name> --host 127.0.0.1 --port 0 --no-open` (there is no `web` argument for a named profile); use `DSH_HOME=/tmp/dsh-portal-phase2`, `npm_config_store_dir=/tmp/dsh-portal-phase2/store` and `PNPM_HOME=/tmp/dsh-portal-phase2/pnpm`; the boot line contains a token that must never be recorded; an id-targeted override appears in `--dump-config` as `patched by <path>`.

## Part 3: Close B-001, B-002 and B-003, and retire Phase 2

- **Complexity**: standard
- **Goal**: fix the three open low-severity bugs with regression tests, run the phase verification, and retire Phase 2.
- **Changes**: `src/config.js` (reject a NUL byte in an IPv6 zone with a `ConfigError` naming the field), `src/proxy.js` (add `proxy-connection` to the hop-by-hop set), `src/cookie.js` (apply the exchange deadline through the body and the `401` drain), the matching tests, and the Phase 2 documentation updates.
- **Tests**: B-001: a zone containing a NUL byte is rejected with `field` set to the address field and no listener started. B-003: a request carrying `Proxy-Connection` reaches the origin without it, in the HTTP path; the upgrade path already drops it. B-002: a stub origin that sends a redirect with `Set-Cookie` and never ends the body does not leave a socket or exchange hanging, and a `401` whose body never ends is likewise bounded. Each test fails before its fix.
- **Acceptance criteria**: `docs/bugs.md` records all three as fixed with their regression test names; the full suite passes; `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check` pass; Phase 2 is recorded in `docs/completed_plan.md`; `docs/plan.md` is cleared for Phase 3; the pull request is opened but not merged.
- **Existing tests affected**: none
- **Status**: todo

## Phase verification

For every part, run `npm test` quietly, `npm run lint`, `npm run format:check`, `npm run typecheck` and `git diff --check`. The default suite must not need DSH, the internet or a browser. The packaging exercise uses a disposable `DSH_HOME` under a temporary directory, and the live `desktop` profile is not touched without explicit permission.

After the three parts are approved, open a pull request against `main` with the Phase 2 summary and the install evidence, then ask the user for approval to merge. Do not merge it.
