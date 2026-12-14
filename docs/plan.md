# Phase 4 plan: release

Not planned yet: planning waits on the open decisions D-014 to D-019 in [decisions.md](decisions.md). Phase 3 (hardening) is complete and recorded in [completed_plan.md](completed_plan.md); the phase branch awaits merge. Plan Phase 4 from [rough_plan.md](rough_plan.md) at the start of the next session: publish the package, add continuous integration, document a compatibility matrix against DSH releases and write the security guidance in full, including tailnet ACL examples.

Carried forward: the panel's rendered appearance is still unverified without browser control, E-003 (a Host origin that changes while the plugin is active) and E-014 (a loopback listener with no `tailscale serve` front) are reported but not repaired, E-017 (an untrusted HTTPS origin) and E-019 (a client abort during the cookie bootstrap) remain open, and no bug is open. See [edge_cases.md](edge_cases.md) and [bugs.md](bugs.md).
