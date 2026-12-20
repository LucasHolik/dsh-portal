# Releasing

This is the owner's checklist for publishing `@lucasholik/dsh-portal` to npm and creating its GitHub Release. It assumes no prior knowledge of the repository, of npm publishing or of the release helper. An agent must never publish. The helper stops before that step, and the publish command is run by the owner with the owner's npm login and two-factor authentication.

## Preconditions

Check each item before starting:

- The repository is on `main`, the working tree is clean, and `git fetch origin` shows that local `main` is not behind `origin/main`. The helper refuses a detached HEAD, another branch, and any tracked or untracked change.
- CI is green on the commit you are releasing. The `CI` workflow runs the test suite on Ubuntu, Windows and macOS, and the lint, format and typecheck gates on Ubuntu. The `Compatibility` workflow must also be green: its blocking `floor` job proves `0.2.2-rc.5`, its blocking `supported` job proves the newest DSH satisfying `engines.dsh`, and its non-gating `probe` job records any published release above the range. The Compatibility jobs install pnpm so the plugin installs as a bundle and the smoke exercises listener editing. The probe never gates a release. `0.2.3-alpha.4` is in range and is verified by a manual disposable-Host check; it has no blocking job. The scheduled `End-to-end` workflow is extra evidence, not a release gate.
- Node.js `^24.22.3 || >=26.13.1` (the `engines.node` requirement of DSH 0.2.3 and later) and npm are installed, and `npm install` has run so that the Biome development dependency is present for the lint and format gates.
- You are logged in to npm as an account that can publish to the `@lucasholik` scope: run `npm login` and complete the browser or one-time-code prompt. Two-factor authentication (2FA) must be enabled on that account. The helper never reads a token, a password, a one-time code or `.npmrc`.
- The package is public. `package.json` declares `publishConfig.access: "public"`, and the publish command repeats `--access public`.
- `origin` points at `https://github.com/LucasHolik/dsh-portal.git`.
- pnpm is installed on any machine where you will verify the install with `dsh plugin add`. DSH forwards that command to pnpm, so a machine without pnpm cannot complete a bundle install ([E-038](edge_cases.md#e-038-the-ci-runner-has-no-pnpm-so-the-bundle-install-falls-back)). The release helper itself does not use pnpm.

Do not release from an unmerged pull request, and do not publish from a branch other than `main`.

## Choose the version

The package is still `0.x`, so the usual semver promises are reduced on purpose:

- A patch release, for example `0.2.1`, fixes a bug, a documentation error or a packaging mistake. It must not change the configuration shape, the listener behaviour or the declared `engines.dsh` range.
- A minor release, for example `0.2.0` or `0.3.0`, may change behaviour or the configuration shape. Under `0.x`, a breaking change is a minor release, not a major one.
- A major release, `1.0.0` and later, is reserved for the point where the plugin interface and the declared DSH contract are stable enough to promise compatibility across releases.

`engines.dsh` is independent of the package version. It records which DeepSeek Harness releases have been tested, currently `>=0.2.2-rc.5 <0.4.0`, with the tested releases `0.2.2-rc.5`, `0.2.3-alpha.4` and `0.3.0-rc.2`. A release that widens or narrows that range is at least a minor release, because it changes which Host the plugin claims to support. The compatibility evidence in the README table must exist before the range changes: green blocking `floor` and `supported` Compatibility jobs for a widened range, and a new decision for a narrowed one. DSH matches `engines.dsh` with `includePrerelease`, so a future `0.4.0` pre-release also satisfies `<0.4.0`; revisit the range with a new decision before the 0.4 line stabilises. The Phase 6 evidence for all three tested releases is recorded in `docs/completed_plan.md`.

Versions are immutable once published. Never publish the same version twice, never move or delete a pushed tag, and never edit `package.json` by hand during a release. The helper performs the bump.

The owner cut `0.3.0` as the first public release of the package. It was a minor release because it added support for the DSH 0.2.3 and 0.3.x line, moved the panel to `settings.section`, and gave the package its first published install path. The owner published `0.4.0` on 2026-12-20, a minor release for listener editing, the configuration route and the composer presence popup (D-028).

## Run the helper

From the repository root:

```sh
user-scripts/release.sh 0.4.0
```

On Windows:

```bat
user-scripts\release.bat 0.4.0
```

Both entry points call the same Node engine, so they behave identically. The version is required. It must be strict `X.Y.Z`; a single leading `v` is accepted and stripped, so `user-scripts/release.sh v0.4.0` releases `0.4.0`.

The helper acts on the repository that contains it, not on the directory you happen to be in. It performs these steps in order:

1. Refuses a malformed version, a version that is not greater than the current `package.json` version, a branch other than `main`, a detached HEAD, a dirty working tree, or a tag `vX.Y.Z` that already exists locally or on `origin`.
2. Runs `npm test`, `npm run lint`, `npm run format:check`, `npm run typecheck`, then `git diff --check`. A failure stops the release before anything is changed.
3. Runs `npm version X.Y.Z --no-git-tag-version`, which updates `package.json` and `package-lock.json` together, and verifies that both files now carry the same version.
4. Runs the same gates again on the bumped tree. The release commit itself must pass them, including the strict `X.Y.Z` and lockfile agreement checks in `test/package.test.mjs` (B-008). A bump or post-bump gate failure restores the two version files and stops before the commit.
5. Commits exactly the two version files with the message `Release X.Y.Z`.
6. Creates the annotated tag `vX.Y.Z`, pushes `main` and the tag to `origin`, and stops.
7. Prints the exact publish command and a reminder that publishing is your manual step. The helper never calls `npm publish`.

A refusal exits non-zero and changes nothing. A gate failure before the bump also changes nothing; a failure after the bump restores the two version files before it exits.

The helper is idempotent. Rerunning it with a version that is already cut reports that the release exists, creates no second commit or tag, and exits 0. When `HEAD` is still the release commit it also retries any interrupted push; when later commits exist it leaves them unpushed. If a run was interrupted after the commit but before the tag or the push, rerun the same version: the helper recreates a missing local tag and pushes `main` and the tag. It never force-pushes and never rewrites history. If `origin/main` has moved on, pull or rebase before releasing; if a tag was already pushed, do not move it, release a new patch instead.

The helper restores `package.json` and `package-lock.json` when the version bump or a post-bump gate fails, so a rerun starts from a clean tree. If a run is killed or otherwise leaves changes after the bump, inspect `git status`; before any release commit exists, restore the two files with `git checkout -- package.json package-lock.json` and rerun. Do not hand-edit the versions.

## Publish

After the helper succeeds, check that you are on the release commit and that the tag points at it:

```sh
git status
git log -1 --oneline
git tag --points-at HEAD
```

Then run the command the helper printed:

```sh
npm publish --access public
```

npm asks for your 2FA code, or opens the browser flow you configured, and uploads the tarball. Do not pass a token on the command line, do not export one in the shell and do not disable 2FA for the publish. If the command fails, check whether the version reached the registry before retrying; see the rollback section below. A version that already exists on the registry cannot be replaced.

You can check the tarball contents without uploading with `npm publish --dry-run`, which prints the files and the metadata. It is optional, and it does not replace the real publish.

## Verify after publish

Confirm the registry metadata first:

```sh
npm view @lucasholik/dsh-portal version
npm view @lucasholik/dsh-portal dist-tags
npm view @lucasholik/dsh-portal engines.dsh
npm view @lucasholik/dsh-portal versions --json
```

`version` and the `latest` dist-tag should both name the new version, `engines.dsh` should show the declared range, and `versions` should list the release once. Open the package page on npm and check the description, README, license and repository link.

Then prove a fresh install from the registry in a disposable profile. Never point `DSH_HOME` at your live profile for this check. Name the exact version just published: pnpm's minimum release age can make an unversioned install select the previous release immediately after publication, while naming the exact version proves the release you just published. A plain unversioned install selects the new release once pnpm's age window has passed. If `dsh` is not on `PATH`, use the executable bundled with the Desktop app as described in the README.

```sh
export DSH_HOME=/tmp/dsh-portal-release-check
dsh --profile releasecheck --from-default-profile web --dump-config > /dev/null
dsh plugin --profile releasecheck add @lucasholik/dsh-portal@0.4.0
dsh --profile releasecheck --dump-config
rm -rf "$DSH_HOME"
```

The `--dump-config` output should contain the inserted row with id `dsh-portal`, name `@lucasholik/dsh-portal` and `listeners: []`. On Windows use a temporary directory such as `%TEMP%\dsh-portal-release-check` and the same commands with `set DSH_HOME=...`. The install needs pnpm ([E-038](edge_cases.md#e-038-the-ci-runner-has-no-pnpm-so-the-bundle-install-falls-back)). If you also boot that disposable profile, configure only a loopback listener, check the GUI opens through it, and remove the directory afterwards.

If the registry install fails, the release is not verified. Do not announce it or create the GitHub Release until it is.

## Create the GitHub Release

The helper has already pushed the annotated tag. Create the GitHub Release against that tag, either on the repository's Releases page or with the GitHub CLI:

```sh
gh release create v0.4.0 --verify-tag --title "0.4.0" --notes-file /tmp/dsh-portal-0.4.0.md
```

Use the web form with the existing tag if you prefer. Do not let GitHub create a new tag with the same name.

The notes should state what changed, the tested DSH versions and the declared `engines.dsh` range, the install command `dsh plugin --profile desktop add @lucasholik/dsh-portal`, and any deprecations. Do not attach the npm tarball: npm is the source of truth for the package. A draft release is fine while you write the notes, but publish it only after the registry verification passes.

## Rollback and deprecation

npm does not support replacing a published version. Plan the recovery before you publish, and never promise that a bad release can be removed.

The preferred path for a bad release is deprecation plus a fixed version:

1. Deprecate the bad version with a message that names the problem and the version to use instead:

   ```sh
   npm deprecate '@lucasholik/dsh-portal@0.4.0' 'Broken listener configuration; use 0.4.1'
   ```

   The deprecated version stays installable and shows the message to anyone who installs it. It is not removed from the registry.

2. Fix the problem on `main`, release the next patch with the helper, publish it, and verify it as above.
3. If the new version should be what `latest` points at, move the dist-tag after the publish and confirm it:

   ```sh
   npm dist-tag add @lucasholik/dsh-portal@0.4.1 latest
   npm view @lucasholik/dsh-portal dist-tags
   ```

Unpublishing is not a promised rollback. npm allows `npm unpublish` only in narrow cases, for example within 72 hours of publication and only when no other package depends on the version; npm may refuse, and its policy can change. Unpublishing removes the version from the registry and the version number cannot be reused. Do not rely on it, and do not use it to hide a mistake: deprecate, publish a fix, and leave the history visible. If you believe an unpublish is genuinely required, read npm's current policy first and treat it as an exceptional operation.

Git history is treated the same way. Never force-push and never move or delete a tag that has been pushed. If the bad release is already tagged, revert the change on `main`, release the next patch, and edit the GitHub Release notes to mark the bad version as superseded, or delete the GitHub Release while keeping the tag. The tag remains as an honest record.

If the publish command failed and `npm view @lucasholik/dsh-portal@<version> version` reports that the version does not exist, nothing was published. Fix the cause, or release the next patch if `main` has moved on. If the version does exist, assume the publish succeeded and follow the deprecation path.

## Quick checklist

- [ ] `main` is checked out, clean and up to date with `origin`.
- [ ] CI and Compatibility are green on the commit being released; the blocking `floor` and `supported` jobs passed, and any non-gating probe result is recorded.
- [ ] `npm login` is complete and 2FA is enabled.
- [ ] The version follows the `0.x` policy above and increases.
- [ ] `user-scripts/release.sh X.Y.Z` (or `release.bat`) exits 0 and prints the publish command.
- [ ] `npm publish --access public` succeeds after the 2FA prompt.
- [ ] `npm view` and a fresh disposable-profile `dsh plugin add` verify the release.
- [ ] The GitHub Release is created against the existing tag.
- [ ] The disposable profile is removed and no token, cookie or one-time code was printed.
