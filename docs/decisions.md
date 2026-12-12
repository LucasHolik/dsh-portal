# Decisions

## Open

### D-002. Which linter?

**Question**: which linter enforces the verification gate in `AGENTS.md` section 3?

**Options**:
- Biome: one dependency for lint and format, fast, small configuration.
- ESLint plus TypeScript tooling: more plugins, heavier,
- None for now: the gate is weaker and the placeholder script stays.

**Status**: open. Related to D-003.

### D-003. Which formatter?

**Question**: which formatter keeps the code and documentation consistent?

**Options**: Biome (shares one dependency and one configuration with D-002), Prettier (widely known, Markdown support is strong), none.

**Status**: open. Related to D-002.

### D-005. Drop-in row first, or bundle packaging first?

**Question**: which distribution shape does Phase 1 target?

**Options**:
- Drop-in row first: fastest path to testing the proxy inside the Desktop app, no package metadata needed.
- Bundle first: appears in the plugin manager and installs with `dsh plugin add`, but packaging work delays the proxy.
- Both in Phase 1: more scope.

**Status**: open, needs the user. The rough plan places packaging in Phase 2.

### D-007. DSH compatibility policy

**Question**: how should the plugin track DSH releases, given that `ctx.connection.authenticatedUrl()` is documented as the Web app's own helper rather than a third-party contract?

**Options**: pin a tested minor version and refuse to start outside it; accept a range and probe the service at activation, degrading with a warning when it is missing; track `latest` with no checks.

**Status**: open. A probe is planned for Phase 3.

### D-008. License file and copyright holder

**Question**: which license, and whose name goes in the notice?

**Options**: MIT with "Lucas Holik" and the current year (conventional for a small public plugin); Apache-2.0 (patent grant, more ceremony); no license file (the repository stays unusable for others).

**Status**: open, needs the user. The project was discussed as MIT.

## Closed

### D-001. Plain ESM JavaScript with no build step

**Question**: should the plugin be written in TypeScript and compiled, or shipped as plain ESM JavaScript with no build step?

**Context**: the plugin uses only Node built-ins and the `ctx` object it receives, so it needs few or no type imports from DSH packages. A build step adds `typescript` as a development dependency and a `dist/` artefact; plain JavaScript removes both but loses compile-time checking of the configuration shape.

**Options**:
- TypeScript with `tsc`: type safety, familiar to DSH package authors, costs one development dependency and a build gate.
- Plain ESM JavaScript with JSDoc types: no build, still checked if a type checker is added later, weaker guarantees at authoring time.

**Choice**: plain ESM JavaScript with JSDoc types and no build step.

**Reason**: the Phase 1 plan names `src/*.js` entry files and the user instructed that plan to be implemented; the plugin needs no type imports from DSH packages, and removing the build keeps the plugin a single loadable file with no development dependency.

**Decided by**: the user, by instructing implementation of `docs/plan.md` on 2026-12-11.

### D-004. An empty configuration starts nothing

**Question**: when a user installs the plugin and configures nothing, what should it do?

**Options**:
- Start nothing and require one listener: safest, but a user who installs and sees nothing may think it is broken.
- Start a loopback listener on a fixed port such as 3088: immediately useful with `tailscale serve`, small surface, but it occupies a port by default.
- Start nothing but print the example configuration.

**Choice**: start nothing and require at least one configured listener. The README carries the example configuration.

**Reason**: the Phase 1 plan's Part 1 acceptance criterion requires no listener when the configuration is empty; failing closed avoids an unexpected port and matches the security model, where the listener is the boundary.

**Decided by**: the user, by instructing implementation of `docs/plan.md` on 2026-12-11.

### D-006. No runtime dependencies

**Question**: may the plugin take runtime dependencies?

**Options**: none (standard library only, easiest to audit and to run inside a Host of unknown shape); allow on a case-by-case basis with a record here; allow liberally.

**Choice**: no runtime dependencies. Phase 1 uses only Node built-ins and `package.json` is unchanged.

**Reason**: the plugin loads inside a Host of unknown shape and must stay a single loadable file; every feature in the plan can be built on `node:http`, `node:https`, `node:net` and `node:fs`.

**Decided by**: the user, by instructing implementation of `docs/plan.md` on 2026-12-11.

### D-009. Who may merge pull requests?

**Question**: may the overseer merge a pull request without asking the user?

**Context**: the first version of `AGENTS.md` allowed the overseer to merge freely, and the setup PR was merged that way. The user corrected this: a pull request exists so that they can see a change before it lands on the default branch, and an agent that merges on its own initiative defeats that purpose.

**Options**:
- Merge freely: fastest, but the user loses the review point that the branch and PR are for.
- Merge only with the user's explicit approval: one extra round trip per PR, but every change is seen before it becomes part of the default branch.

**Choice**: the overseer may commit, push and open PRs, and must get the user's explicit approval before merging any PR, at any stage and whichever agent opened it.

**Reason**: the user wants to review changes before they reach the default branch.

**Decided by**: the user, 2026-12-11.
