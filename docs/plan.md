# Phase 4 plan: release

Phase 4 is complete and recorded in [completed_plan.md](completed_plan.md). All six parts are approved and committed on `phase-4-release`; pull request #6 (https://github.com/LucasHolik/dsh-portal/pull/6) is open for the owner's review and merge. No agent may merge it.

The first public release of `@lucasholik/dsh-portal` is the owner's manual step: after the pull request merges, run the helper from [RELEASING.md](RELEASING.md) on `main` and publish with `npm publish --access public`. The real-Host `e2e.yml` workflow can only be dispatched from `main` after the merge (E-039); dispatch it once and record the run in [completed_plan.md](completed_plan.md).

No next phase is planned in [rough_plan.md](rough_plan.md). Remaining work is the owner's release, DSH 0.2.3 or 0.3.x support under a new decision (D-020), and the panel's visual check when a browser is available. No bug is open; E-003, E-014, E-017 and E-019 remain not handled and are documented in the README and [SECURITY.md](SECURITY.md).
