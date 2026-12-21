# Pattern Registry

The agents' record of which coding patterns and libraries this codebase uses, and which
are preferred. Maintained by `@drift` and `.github/scripts/drift/scan-drift.mjs` — it starts
empty and fills itself:

- The **first scan** records every dependency in the project's manifests as `Active`.
- Later scans add new dependencies as `Candidate` for a human decision via `@drift /scan`.
- Patterns are added when `@drift` registers a detector for one (in
  `.github/scripts/drift/drift.config.json`), typically when adopting or deprecating an approach.

The script owns every column except **Status** and **Notes**, which record decisions.
Don't edit between the `drift:` markers by hand except for those two columns.

Last scan: 2026-12-20 (`d58e879`)

## Patterns

<!-- drift:patterns -->
| Pattern | Scope | Status | Files | Occurrences | Oldest use | Newest use | Skills | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /drift:patterns -->

## Libraries

<!-- drift:libraries -->
| Library | Ecosystem | Version | Status | First seen | Notes |
| --- | --- | --- | --- | --- | --- |
| @axe-core/playwright | npm | ^4.14.1 | Active | 2026-12-20 |  |
| @hono/node-server | npm | ^2.1.13 | Active | 2026-12-20 |  |
| @playwright/test | npm | ^1.66.1 | Active | 2026-12-20 |  |
| @synapse/shared | npm | 0.1.0 | Active | 2026-12-20 |  |
| @tanstack/react-query | npm | ^5.108.9 | Active | 2026-12-20 |  |
| @testing-library/jest-dom | npm | ^8.0.0 | Active | 2026-12-20 |  |
| @testing-library/react | npm | ^16.3.3 | Active | 2026-12-20 |  |
| @testing-library/user-event | npm | ^14.6.15 | Active | 2026-12-20 |  |
| @types/better-sqlite3 | npm | ^9.6.0 | Active | 2026-12-20 |  |
| @types/nodemailer | npm | ^8.0.2 | Active | 2026-12-20 |  |
| @types/react | npm | ^19.3.4 | Active | 2026-12-20 |  |
| @types/react-dom | npm | ^19.3.0 | Active | 2026-12-20 |  |
| @vitejs/plugin-react | npm | ^6.3.1 | Active | 2026-12-20 |  |
| better-sqlite3 | npm | ^13.2.0 | Active | 2026-12-20 |  |
| drizzle-kit | npm | ^0.31.11 | Active | 2026-12-20 |  |
| drizzle-orm | npm | ^0.45.4 | Active | 2026-12-20 |  |
| hono | npm | ^4.9.0 | Active | 2026-12-20 |  |
| i18next | npm | ^27.2.16 | Active | 2026-12-20 |  |
| jsdom | npm | ^31.3.0 | Active | 2026-12-20 |  |
| nodemailer | npm | ^10.6.8 | Active | 2026-12-20 |  |
| react | npm | ^19.3.1 | Active | 2026-12-20 |  |
| react-dom | npm | ^19.3.1 | Active | 2026-12-20 |  |
| react-i18next | npm | ^18.0.4 | Active | 2026-12-20 |  |
| react-router | npm | ^8.5.5 | Active | 2026-12-20 |  |
| tsx | npm | ^4.23.16 | Active | 2026-12-20 |  |
| vite | npm | ^8.4.4 | Active | 2026-12-20 |  |
| zod | npm | ^4.6.7 | Active | 2026-12-20 |  |
<!-- /drift:libraries -->

## Columns

| Column | Meaning |
| --- | --- |
| Files / Occurrences | Files containing the pattern, and total matching lines, at the last scan. |
| Oldest use / Newest use | Commit dates (UTC, from `git blame`) of the oldest and newest surviving matching lines. A Deprecated pattern with a recent **Newest use** is still being written. |
| Skills | Skills that teach or reference the pattern — the ones to update when it's deprecated. |
| First seen | Date (UTC) of the scan that first found the library. |
| Notes | Decision rationale, replacement, and the tracker story for the migration. |

## Status Legend

- **Candidate** — detected, awaiting a human decision.
- **Active** — the preferred approach; skills teach it.
- **Deprecated** — don't use in new code; `@code-review` flags new uses and a tracker story
  covers updating the skills (and optionally migrating existing code).
- **Removed** — was Deprecated and no longer appears in the codebase (set by the scan).
- **Ignored** — reviewed and deliberately not tracked; not flagged again.
