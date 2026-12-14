# Phase 5 plan: DSH 0.2.3 and 0.3.x compatibility

Phase 5 is complete and recorded in [completed_plan.md](completed_plan.md). All three parts are approved and committed on `phase-5-dsh-compat`; pull request #7 is open for the owner's review and merge. No agent may merge it.

The owner merges pull request #7 and then publishes `0.3.0` manually with `npm publish --access public` (D-022), following [RELEASING.md](RELEASING.md). The package version on the branch is still `0.1.0`; the release helper bumps it to `0.3.0` on `main` after the merge. No agent publishes. The client page's rendered appearance in the Desktop app still needs the owner's visual check; its `settings.section` registration is proved statically and by a served-module check.

No next phase is planned in [rough_plan.md](rough_plan.md). Supporting DSH 0.4.x needs a new decision and a new compatibility matrix; a future pre-release of 0.4.0 currently satisfies the resolver's `<0.4.0` bound (E-046). E-003, E-014, E-017 and E-019 remain not handled and are documented in the README and [SECURITY.md](SECURITY.md). B-008 is fixed; no bug is open.
