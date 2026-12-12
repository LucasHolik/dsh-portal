# Documentation Templates

Read this file only when creating or updating project documentation.

### `README.md`

- Describes what the project **is** today (what it does, who it is for, problem solved) in a few short paragraphs.
- Covers working features, installation, basic usage (referencing `user-scripts/`), and key limitations.
- Single README in the root for humans and agents alike; link to `ARCHITECTURE.md` and `docs/` for detail.

### `docs/rough_plan.md`

- Desired end goal in a few sentences, broken into **phases** with a one-paragraph description and rough definition of done per phase. High level only.

### `docs/plan.md`

- Covers one phase from `docs/rough_plan.md` at a time, split into numbered **parts** (each one coherent, reviewable diff).
- Each part includes:
  - **Complexity**: `standard` or `high` (if `high`, subagents use the main agent's model tier).
  - **Goal**: what this part achieves.
  - **Changes**: files/modules to create or modify, and interfaces to add or change.
  - **Tests**: what must be tested, including edge cases.
  - **Acceptance criteria**: how the reviewer decides it is done.
  - **Existing tests affected**: normally `none`.
  - **Status**: `todo`, `in progress`, `done`.

### `docs/completed_plan.md`

- Append-only summary of each finished phase: what was built, key decisions and why, and anything deferred. Never rewrite earlier entries.

### `ARCHITECTURE.md`

- Quick-orientation map: main modules, responsibilities, public interfaces, dependencies, and data flow as the code **is today**. Keep readable in two minutes; link to files rather than duplicating code.

### `docs/decisions.md`

- Two sections: **Open** and **Closed**.
- Format per entry: ID (`D-001`), question, context, options with trade-offs, and (once closed) choice, reason, who decided, and date. Supersede old decisions with new entries rather than rewriting history.

### `docs/bugs.md`

- Two sections: **Open** and **Fixed**.
- Format per entry: ID (`B-001`), description, steps to reproduce, severity (`low`, `medium`, `high`, `critical`), location in code, status, and (when fixed) the regression test name.

### `docs/edge_cases.md`

- Grouped by module/feature.
- Format per entry: ID (`E-001`), situation, expected behaviour, and status: `handled` (with test name), `not handled`, or `needs decision` (linked to `docs/decisions.md`).
