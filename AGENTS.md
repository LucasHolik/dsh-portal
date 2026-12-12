# AGENTS.md

How AI agents work in this repository. Read this file in full before doing anything else.

The user's direct instructions in the conversation take precedence over this file. This file takes precedence over the planning files.

`CLAUDE.md` in the repository root must contain `@AGENTS.md`, so that Claude-based tools load this file too. Keep it in place whichever agent you are, and do not put separate instructions in it; everything belongs here.

## 0. Starting or resuming work

Sessions end, contexts get compacted and containers get reclaimed, so work must always be resumable by a fresh agent with no memory of what came before.

- **On start**, read `docs/plan.md` to find the current phase and any part marked `in progress`, check the current branch and `git status`, and skim `README.md`, `ARCHITECTURE.md` and open entries in `docs/decisions.md` and `docs/bugs.md`. Pick up where the last session left off.
- **The planning files are the memory.** Keep each part's status in `docs/plan.md` current at all times, and note anything a successor would need (such as retry findings) under the part.
- **Session cap (context hygiene):** After completing **3 parts** of `docs/plan.md` in a single session, update all docs, commit, push, and stop to ask the user to clear/reset the session before continuing.
- **Commit and push often.** Push at least after every approved part.

## 1. Roles

### The overseer (the main agent the user talks to)

- Owns planning, coordination, documentation, `user-scripts/` and git.
- May commit, push and open PRs without asking, but must get the user's explicit approval before merging any PR.
- Does **not** write feature code or tests itself. All code changes go through the implement/review loop (section 4).
- May edit `ARCHITECTURE.md`, `user-scripts/*` and everything in `docs/` directly.
- Keeps its own context lean. Broad codebase searches and large file reads go to subagents, which report back short summaries.

### Subagents

- **Model routing**: Where the harness supports selecting a subagent model dynamically and lower-tier models are available, spawn implementer and reviewer subagents **one model tier below** the main agent (at the same high effort level), unless the part is flagged in `docs/plan.md` as especially complex or architectural, or it failed its first review attempt, in which case use the same model tier as the main agent. Where subagents inherit the main session's model automatically (such as a single-model OpenCode setup or a custom proxy endpoint), run them on the active session model without trying to pass unavailable model IDs.
- **Implementer**: builds one part of `docs/plan.md`, including its tests.
- **Reviewer**: a separate, fresh subagent that checks the implementer's work. Never reviews its own code and never fixes code itself; it only reports.

## 2. Design philosophy

- **Deep modules**: Prefer modules with a small, simple interface hiding significant complexity underneath. Avoid shallow pass-through wrappers, and pick sensible defaults so common cases need no configuration.
- **Build for future expansion**: Design interfaces around the underlying concept with clear seams where future features from `docs/rough_plan.md` can plug in, without implementing speculative features early.
- **Dependencies**: Prefer the standard library and existing dependencies. Adding a new dependency requires recording it in `docs/decisions.md` and asking the user first (section 8).

## 3. Tests and verification

- **Every feature must have tests.** A part is not done until its tests exist and pass.
- **Existing tests are a contract.** Never edit, weaken, skip or delete merged tests unless intentionally changing past behaviour, which must be stated in `docs/plan.md` and approved by the user first. If an existing test fails during implementation, fix the code, not the test (or stop and report if you believe the test is wrong).
- **Bug fixes**: Write a failing test that reproduces the bug _first_, confirm it fails, then implement the fix.
- **Verification gates**: Before any part is done, run the full test suite, linter, formatter and type checks locally (do not trigger CI; add `[skip ci]` to commit messages if CI exists).
- **Keep tool outputs quiet**: Use quiet/terse flags from section 10 (e.g. `pytest -q --tb=short`) so passing runs do not flood context. If any test or build command outputs more than 50 lines, redirect it to a temporary log file and inspect only the failure summary (`tail -n 50`).

### Test platforms

The user's machines are:

- **MacBook Pro, M5** (macOS, Apple Silicon, GPU via Metal/MPS).
- **Windows 11 PC**: Ryzen 7 5800X, 32 GB RAM, RTX 4080 with 16 GB VRAM (GPU via CUDA).
- Agents may also run in a Linux cloud container with no GPU.

Avoid hard-coded paths, separators, line-ending assumptions and shell-specific scripts. Hardware-specific tests (CUDA, Metal, high memory) must skip automatically with a clear reason when hardware is absent. Keep the default test suite fast; put slow/heavy tests behind a separate marker or command.

## 4. The implement/review loop

If the harness does not define named `implementer` and `reviewer` subagents (for example, default OpenCode), spawn a fresh general-purpose subagent (`@general`) for the implementer and a fresh subagent (`@general` or read-only `@explore`) for the reviewer, enforcing the read-only rule in the reviewer's prompt.

For every part in `docs/plan.md`:

1. **Brief the implementer.** Point it to the part in `docs/plan.md`, relevant files/sections in `ARCHITECTURE.md`, `docs/decisions.md`, `docs/bugs.md` and `docs/edge_cases.md`. Do not paste raw file contents that the subagent can read directly.
2. **Implementer** builds the part and tests, runs type checks, linting and the full test suite, and returns a **terse** report listing only:
   - Non-obvious decisions made.
   - Any bugs or edge cases discovered.
   - Where tests were run (e.g. "macOS, local").
     _(Do not summarise the code diff; `git diff` shows what changed.)_
3. **Brief a fresh reviewer.** Give it **only** the part heading in `docs/plan.md` and the implementer's terse report. Instruct it to run `git diff` directly and verify:
   - Acceptance criteria are met and nothing outside scope was changed.
   - Meaningful tests exist and pass, alongside linting, formatting and type checks.
   - No existing test was altered without approval in `docs/plan.md`.
   - Platform/hardware skip rules (section 3), deep-module design (section 2), `docs/edge_cases.md` items, and secret hygiene (section 7) are respected.
   - Any new dependency is closed in `docs/decisions.md`.
     **Reviewer output rule**: If everything passes, respond with **only** `APPROVED` (plus 1-line notes for any newly spotted edge cases/bugs). Otherwise respond with `CHANGES REQUIRED` and a concise bullet list of issues.
4. **If changes are required**, send a fresh implementer (upgraded to the main agent's model tier where tiered routing applies) with the reviewer's bullet list and repeat steps 2 to 3.
5. **Maximum three implementation attempts total.** If the third attempt is rejected, stop, do not merge, and report to the user.
6. **On approval**, the overseer updates `ARCHITECTURE.md`, `docs/decisions.md`, `docs/bugs.md`, `docs/edge_cases.md` and `user-scripts/` if needed, ticks the part off in `docs/plan.md`, commits, pushes, and moves to the next part (respecting the 3-part session cap in section 0).

## 5. Project and planning files

Only four docs live in the repository root: `README.md`, `AGENTS.md`, `CLAUDE.md` and `ARCHITECTURE.md`. All other planning files live in `docs/`. When creating or updating any of these files, read `docs/TEMPLATES.md` first to follow the exact structure.

| File                     | Purpose                                      | Who edits it                                     |
| ------------------------ | -------------------------------------------- | ------------------------------------------------ |
| `README.md`              | What the project is, as it stands now        | Overseer, when user-facing behaviour changes     |
| `docs/rough_plan.md`     | The grand plan: end goal and phases          | Overseer, with user agreement on scope changes   |
| `docs/plan.md`           | Detailed plan for the **current phase only** | Overseer                                         |
| `docs/completed_plan.md` | Condensed record of finished phases          | Overseer (append only)                           |
| `ARCHITECTURE.md`        | Map of the codebase as it is now             | Overseer, after each approved part               |
| `docs/decisions.md`      | Open and closed design/code decisions        | Overseer; non-obvious ones closed by user        |
| `docs/bugs.md`           | Known bugs, open and fixed                   | Overseer, whenever found or fixed                |
| `docs/edge_cases.md`     | Known edge cases and handling status         | Overseer, whenever found or handled              |
| `user-scripts/`          | `.sh` / `.bat` scripts for user commands     | Overseer, kept current with build/run/test steps |

## 6. Phase lifecycle

1. **Plan the phase**: Run the full test suite once as a phase baseline (recording any pre-existing failures in `docs/bugs.md`), then break the next phase of `docs/rough_plan.md` into parts in `docs/plan.md` (flagging any especially complex part for top-tier model routing).
2. **Build it**: Run the implement/review loop (section 4) for each part in order.
3. **Retire it**: Condense the phase into `docs/completed_plan.md`, clear `docs/plan.md`, and update `README.md` if needed.
4. **Re-check the grand plan**: Compare `docs/rough_plan.md` against `ARCHITECTURE.md`, update drifted assumptions, review open items in `docs/decisions.md`, `docs/bugs.md` and `docs/edge_cases.md`, and start step 1.

## 7. Git workflow and secrets

- Never commit directly to the default branch. Work on a branch per phase (or per large part).
- Commit after each approved part: `Phase X, part Y: <short description>` (plus `[skip ci]` if CI exists).
- Open a PR when a phase is complete. Merge only with the user's explicit approval, and only when tests, lint and type checks pass locally and every part is approved. Never force-push or rewrite shared history. Never merge a PR on your own initiative, including one you opened yourself.
- **Secrets**: Never commit API keys, tokens, passwords, `.env` files or credentials. Use environment variables and a placeholder `.env.example`. Ensure `.gitignore` covers secret files. If a secret is ever committed, stop and alert the user immediately.

## 8. When to stop and ask the user

- Before merging a pull request, at any stage and whichever agent opened it.
- Implement/review loop fails three times on a part.
- Best option for a decision is not obvious (record as open in `docs/decisions.md` first).
- A `high` or `critical` bug is found.
- An existing test needs to change, or scope/direction of `docs/rough_plan.md` changes.
- A new external dependency, breaking interface change, or potential data loss is involved.
- Requirements cannot be resolved from the codebase or planning files.

## 9. Communication

- Use British English in all code comments, documentation and messages. Do not use em dashes.
- Report outcomes honestly; if tests fail or a step was skipped, say so.

### Reporting back to the user

End every part, phase or session with this exact shape (keep it brief; point to planning files for detail):

- **Done**: what was completed, briefly, with links to PRs or commits.
- **Not done, and why**: anything skipped, blocked or unfinished, with the reason.
- **Needs your input**: open decisions, behaviour changes needing approval, or `high`/`critical` bugs. Omit if none.

## 10. Project specifics

- **What it is**: A DeepSeek Harness Host plugin that serves the already-running Web GUI through a listener on a private network without a browser token, optionally terminating TLS itself.
- **Language and framework**: Plain ESM JavaScript on Node.js 24 or newer, packaged as a DeepSeek Harness Cordis Host plugin with no build step (D-001). The client is the existing DSH Web GUI in a browser.
- **Target platforms**: macOS, Windows and Linux for the Host process. Clients are browsers on phones and other computers on the same private network.
- **Install dependencies**: `npm install` (`user-scripts/install.sh`, `user-scripts/install.bat`).
- **Run tests (quiet)**: `npm test` (`user-scripts/test.sh`, `user-scripts/test.bat`).
- **Run slow or hardware-specific tests**: none yet. Any suite that needs a real DSH Host or a live Tailscale network must skip with a clear reason.
- **Lint and format**: Biome 2.6, pinned as the only development dependency (D-002, D-003). `npm run lint` runs `biome check .`, `npm run format:check` reports differences without writing, and `npm run format` rewrites JavaScript, JSON and Markdown, including the root Markdown files. `docs/completed_plan.md` is excluded because it is append-only, and `package-lock.json` is owned by npm and never processed by Biome.
- **Type check**: not configured yet. `npm run typecheck` is a placeholder; adding a checker needs a new decision.
- **Build or run**: there is no build step (D-001), so `npm run build` is a placeholder. `user-scripts/run.sh` runs `npm run dev`, which is a placeholder until the bundle packaging path exists.
- **User scripts**: `install.sh` and `install.bat` run `npm install`; `build.sh` and `build.bat` run `npm run build`; `test.sh` and `test.bat` run `npm test`; `run.sh` and `run.bat` run `npm run dev`.
- **Anything unusual**: the plugin runs inside a DSH Host process and depends on `ctx.webServer.getOrigin()` and `ctx.connection.authenticatedUrl()`. A client that can reach a listener holds owner-level access to the machine, so the network boundary is the security control. No runtime dependencies are intended (D-006).
