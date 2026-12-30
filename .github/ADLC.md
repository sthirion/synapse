# ADLC — Agent Development Lifecycle

This guide explains how to use the multi-agent Copilot setup: when to invoke each agent,
recommended workflows, and best practices.

> **New to ADLC?** Start by filling in [project-config.md](project-config.md) with your
> project's tech stack, structure, naming conventions, and ticket tracker. The generic
> agents, instructions, and skills read that file to adapt to your project.

## Prerequisites

The agents rely on a few MCP servers. Which ones you need depends on your project's
ticket tracker and workflow (configured in [project-config.md](project-config.md)).

`create-adlc` generates `.vscode/mcp.json` with the servers for your selected modules
(tracker, SCM, Playwright) plus Context7, and `.vscode/extensions.json` with the recommended
VS Code extensions. Server names match the tool prefixes the agents use (`ado/`, `github/`,
`playwright/`, `context7/`) — don't rename them. Start them via **MCP: List Servers** in the
Command Palette. If either file already existed, the CLI left it untouched and printed the
entries to merge.

### Ticket Tracker MCP Server

Several agents (`@requirements`, `@feature`, `@story`, `@code-review`, `pr-create`)
read work items; only `@requirements`, `@feature`, `pr-create`, `@drift`, and `@assistant` can write
them. The generated `.vscode/mcp.json` includes your tracker's server (Azure DevOps prompts
for the organization name on first start).

### Context7 MCP Server (optional)

Used by implementation and planning agents to fetch up-to-date library documentation.
A soft dependency — agents function without it.

### Tool approvals for autonomous runs

`@story` runs every phase without pausing, so tool confirmations would stall it.
`create-adlc` writes terminal auto-approve rules to `.vscode/settings.json`
(`chat.tools.terminal.autoApprove`): the git commands `@story`, `@feature`, and
`pr-create` use, the build and mutation-test commands of your selected stack, and the test
runner (`test.mjs`, scopes `created`, `related` and `impacted`; never `all`, with bounded
`--repeat` values of 2-5). If
`.vscode/settings.json` already existed, the CLI leaves it untouched and prints the rules
to merge yourself.

MCP tools (tracker, SCM) are approved per tool, not via settings. On the first
`@story` run, choose **Always allow** (workspace) for the tracker and SCM tools it calls,
or pre-approve them with **Chat: Manage Tool Approval**. Avoid Autopilot mode for
`@story`: it answers questions automatically, including the tracker-update approval.

---

## Overview

ADLC uses a **decentralized, multi-agent architecture** — [specialists beat a single
generalist assistant](https://blog.qa-redefined.com/blog/specialist-agents-vs-generalists).
Each agent is specialized for a specific phase of development, uses a model tuned to that
task, and has a minimal set of tools scoped to its responsibilities. See
[Meet ADLC](https://blog.qa-redefined.com/blog/ai-engineering-methodology) for the full
Define → Architect → Instruct, Execute → Review → Refine methodology behind this design.

Agents hand off to each other via **workflow buttons** that appear at the end of a
response. You do not need to manually switch — click the button to continue in the right
context. The exception is `@story`, which runs autonomously: it invokes the specialist and
review agents as **subagents** and only stops at its human checkpoints.

---

## Agent Reference

### Visible Agents (available in the agent picker)

| Agent | Purpose |
| --- | --- |
| `@assistant` | General-purpose fallback. Full-stack help, quick questions, anything that doesn't fit a specialist. |
| `@requirements` | Fetch and analyze user stories. Extract acceptance criteria, surface ambiguities, refine stories, generate BDD scenarios and a test awareness matrix. Can create/update stories in the tracker. |
| `@feature` | Full feature lifecycle orchestrator. Creates branches, initializes feature workspaces, PRD → Design → Tasks → Implementation handoffs. |
| `@story` | Autonomous user story orchestrator. Delegates each phase (requirements, implementation, tests, review, PR) to subagents, gates each with a review agent, and only pauses at human checkpoints. Auto-detects scope (backend / frontend / full-stack). Role flag is optional: `--dev`, `--qe` or, as an exception, `--full`; without one the role is inferred from the story plan (`--dev`, or `--qe` when the plan shows the dev phase complete). |
| `@plan` | Read-only architecture and technical design. ADRs, patterns, API shapes. Never writes code. |
| `@drift` | Keeps the agents in step with the codebase. Detects new, removed, and upgraded libraries, discovers new patterns in the changes since the last scan, and tracks deprecated patterns still in use. Records human decisions in the pattern registry and creates a tracker story per decision to update the skills (and optionally migrate existing code). |
| `@code-backend` | Implement backend services, endpoints, mappers, and unit tests. |
| `@code-frontend` | Implement frontend components, hooks, services, and unit tests. |
| `@test-api` | Write integration tests and additional unit tests. |
| `@test-e2e` | Write Playwright E2E tests using persona-based auth. |
| `@code-review` | Code-quality review: security, SOLID, naming, and test *code* quality. Runs the full test suites to catch regressions (its only terminal use). Never edits files. Also runs as `@story`'s code gate. |
| `@test-review` | Read-only test-adequacy review: were the right tests written — every changed behavior and AC covered by positive, negative, boundary, and auth tests with meaningful assertions (not just coverage). Judges surviving mutants when mutation testing is enabled. Also runs as `@story`'s test gate. |
| `@security-review` | Read-only security gate: exploitable weaknesses in a change, checked against the security checklist and the feature's threat model. Joins `@story`'s implementation gate on sensitive stories; also usable directly. |

### Quality-Gate Agents (hidden — invoked by `@story` as subagents)

| Agent | Purpose |
| --- | --- |
| `@requirements-review` | Rates `@requirements` output (testable AC, negative cases, complete Test Awareness Matrix); recommends approve / refine / escalate. |

### Other Agents

| Agent | Purpose |
| --- | --- |
| `pr-create` | Commits and pushes the story branch, then creates the pull request with a structured description and work item links. Invoked by `@story` or via handoff from `@code-review`. |

Model assignments live in [agents/model-config.json](agents/model-config.json).

---

## Recommended Workflows

### User Story Workflow

Use this when working on a single, well-scoped story.

```text
@story /start <storyId> [--dev | --qe | --full]   # fetch story, create branch, analyse, plan
  ↓ you confirm the Story Plan (the only routine pause)
requirements → requirements-review        # each step runs as a subagent;
code-backend / code-frontend               # REFINE verdicts loop back (max 2 retries)
  → code-review (gate) || test-review (unit)
test-api || test-e2e → test-review (integration/E2E) || code-review (test code)
pr-create                                  # commit, push, PR, link work item
```

`--dev` stops after a draft PR; `--qe` (usually via `/resume <storyId> --qe`) picks up
with tests and marks the PR ready. Without a flag, `@story` infers the role from the story
plan: `--dev`, or `--qe` when the plan shows the dev phase complete. `--full` runs dev and QE in
one go and only runs when typed. `@story` pauses only for:
approving a tracker story update
(only when the refined acceptance criteria differ from the tracker; it shows the assumptions and
open questions behind them), a scope that is still undeterminable after requirements, set-aside
changes that cannot be moved or restored, blocking open questions, and review gate escalations. A story that fails the
Clarity Gate does not pause: it goes straight into requirements.

`@story /refine <storyId>...` refines several stories in parallel and asks for one approval for
all of them. It records on each story that its acceptance criteria are approved (a comment with a
hash of the text), so a later edit shows up as stale. Nothing is written to Git.

`@story /start <ids>... --auto` then delivers those stories one after another, in the order
you give: the `--full` flow, CI (with at most two fix attempts), merge, back to `main`, next
story. **Typing the command approves merging every PR of that run.** A PR is merged only when it
is ready, targets `main`, every check passed and GitHub reports it mergeable; the admin bypass
is used only when `project-config.md` sets **Merge bypass** to `admin`, and then only for your own PR with every
required check passed, an up-to-date branch and no unresolved thread or change request. Anything that would otherwise ask you something stops the whole run and leaves that story
as it is. The merge method comes from `project-config.md` (**Merge method**, default `merge`).
A fix made after a failed CI run is reviewed before it is pushed, like any other change.


### Full Feature Workflow

Use this when starting any new feature from a tracker story.

```text
@requirements <work item ID>
  ↓ [Start Feature Workflow]
@feature /start feature <name>
  ↓ [Architecture Deep Dive] (optional)
@plan
  ↓ [Begin Backend Implementation]
@code-backend
  ↓ [Generate Integration Tests]
@test-api
  ↓ [Send to Code Review]
@code-review
  ↓ [Create Pull Request]  → pr-create (auto)
```

Each `→` button appears at the end of the agent response. Context from the previous step
is passed automatically.

### Quick Implementation Workflow

Use this when requirements are already clear and you just need to build.

```text
@code-backend  (or @code-frontend)
  ↓ [Generate Integration Tests] / [Generate E2E Tests]
@test-api  /  @test-e2e
  ↓ [Send to Code Review]
@code-review
  ↓ [Create Pull Request]
```

### Design-First Workflow

Use this when you need to think through the architecture before writing code.

```text
@plan  (describe the problem)
  ↓ [Begin Backend Implementation]
@code-backend
```

---

## When to Use Each Agent

- **`@requirements`** — you have a work item ID and need to understand what to build,
  surface ambiguities, generate BDD scenarios and a test awareness matrix, or create/update
  a story or bug in the tracker.
- **`@story`** — you're working on a single story and want full orchestration from branch
  to PR, with automatic scope detection. Start with `@story /start <storyId> [--dev | --qe | --full]`
  and resume mid-flight with `@story /resume <storyId> [--dev | --qe | --full]`.
- **`@feature`** — you're starting a feature from scratch and want a PRD, technical design,
  and task breakdown before writing code.
- **`@plan`** — you need an ADR or architecture decision, or a read-only deep-dive into
  existing patterns before committing to an approach.
- **`@code-backend`** — implementing a service, endpoint, mapper, or unit test in the
  backend project.
- **`@code-frontend`** — implementing a component, hook, service, or type in the frontend
  project.
- **`@test-api`** — integration tests covering a new or changed endpoint, plus unit tests.
- **`@test-e2e`** — Playwright tests for a user journey with persona-based auth.
- **`@code-review`** — a structured quality/security review before a PR, or posting review
  threads to an existing PR.
- **`@assistant`** — a quick question that doesn't map to a specialist, or full-stack help
  in a single session.
- **`@drift`** — after merges (`/scan`) to catch new or upgraded libraries, new patterns, and
  stale skills; to register a pattern you noticed (`/register <description>`); or when the
  team retires an approach (`/deprecate <name>`).

---

## Branch Naming Convention

**Format**: `feature/{storyId}-{short-description}`

- Base branch: `main`
- Description: kebab-case, 3-5 words max

Create a branch with the correct convention:

```text
@feature /branch <storyId> <short-description>
```

`@feature` fetches the story title from the tracker, creates the branch from `main`, and
checks it out.

---

## Best Practices

### Starting a session

- Always start specialist agents with a concrete task: a work item ID, a file name, or a
  clear description.
- Bad: `@code-backend add some tests`
- Good: `@code-backend implement the status update endpoint, see TASK-007`

### Using handoffs

- In the manual workflows, let handoff buttons do the context transfer - don't copy-paste output between agents.
- Most handoffs pre-fill the next agent's prompt so you can edit it before sending.
  `Create Pull Request` (from `@code-review`) sends immediately when clicked.
- `@story` does not use handoffs for its own phases: it runs specialist agents as subagents and passes context through the story plan. Its only button, `Refine Requirements Interactively`, is an always-available manual override — click it any time you want to work through requirements with `@requirements` yourself instead of letting `@story` run Phase 1 autonomously. It is not tied to the Clarity Gate: that gate never pauses the run, it just routes a flaky story into a real (not rubber-stamp) requirements review.

### Keeping reviews clean

- Run `@code-review` before every PR, even for small changes.
- `@code-review` is intentionally **read-only** — its feedback won't introduce unintended
  changes.
- Address all **MUST** items before creating a PR.

### Instruction files

The `.github/instructions/` folder contains language and domain-specific rules referenced
by the agents. You do not need to reference them manually — the agents load them via
`applyTo` globs. See
[The Three Layers of Agent Knowledge](https://blog.qa-redefined.com/blog/skills-instructions-scripts)
for when to use an instruction file vs. a skill vs. a script vs. the memory bank.

| File | Referenced by |
| --- | --- |
| `code-write.instructions.md` | `@code-backend`, `@code-frontend` |
| `test-create.instructions.md` | `@test-api`, `@test-e2e` |
| `pr-create.instructions.md` | `pr-create` |

The files above ship with every project (`core/instructions/`). Your **selected modules**
add their own — e.g. a backend module contributes `code-<language>.instructions.md`, a test
module contributes `test-e2e.instructions.md`. Check `.github/instructions/` after generation to see exactly
what's installed for your stack.

### Project context

All agents read [project-config.md](project-config.md) as the single source of truth for
tech stack, structure, naming, ticket tracker identifiers, and build/test commands. Update
that file when your project changes — not the agents.

### Upgrading ADLC

Run `create-adlc` again with `--force` and the same module choices. Agents, skills, instructions
and scripts are regenerated. The files that hold your project's data are kept: `project-config.md`,
`agents/model-config.json`, `scripts/drift/drift.config.json`, `memorybank/patterns/registry.md`,
`scripts/tracker/tracker.config.json` and `scripts/test/suites/`. The run lists the sections, labels
and keys the new template has and your files lack; add the ones you want by hand.

For the settings files, run `npx create-adlc --merge-settings --remove-retired` (try it with
`--dry-run` first): it adds the missing auto-approve rules, MCP servers and extension
recommendations to `.vscode/`, the missing permission rules to `.claude/settings.json` and the
missing MCP servers to `.mcp.json`, and removes rules ADLC no longer ships.
`npx create-adlc --check-settings` exits 1 when one of these files lacks something.

### Security

- `@code-review` checks changes against the `security-checklist` skill: treat exploitable findings as blockers.
- `/feature approve prd` writes a threat model into the feature's `design.md`.
- `@security-review` reviews a change for exploitable weaknesses and checks it against that threat model. `/story` runs it in the implementation gate on stories that match **Security Review** in `project-config.md`: a sensitive path or the `security` label.
- Never commit secrets. Replace generated connection strings or tokens with config keys.
- Authorization failures should return 403 by default (projects may override in `project-config.md`).

---

## Agent Model Configuration

[agents/model-config.json](agents/model-config.json) is the source of truth for which model
each agent uses. Each `.agent.md` file carries a `model:` field in its YAML frontmatter that
should match the config. See
[Match the Model to the Job](https://blog.qa-redefined.com/blog/model-selection-matching-model-to-job)
for why orchestrators, implementers, and PR formatting each use a different model.

- List the current model in every agent file:
  ```sh
  node .github/scripts/agents/set-agent-models.mjs
  ```
- Define each concrete model name once in the `approvedModels` registry, for example
  `"opus": "Claude Opus 5.5"`. Each tier references one registry key or an ordered fallback array
  of keys, for example `"strategic": ["opus", "sol"]`. Then apply it:
  ```sh
  node .github/scripts/agents/set-agent-models.mjs --set          # write changes
  node .github/scripts/agents/set-agent-models.mjs --set --dry-run # preview only
  ```
  Then start a new chat session: agent definitions are cached per session, so an open one keeps the
  old models. The script prints a reminder when it changed a file.
- Validate that the config and the agent files agree (CI gate). It exits 1 on an unknown model key
  or tier, on an agent whose model differs from its tier (drift), on an agent file with no config
  entry (orphan), and on a config entry with no agent file or `model:` line (missing):
  ```sh
  node .github/scripts/agents/set-agent-models.mjs --strict
  ```
- An agent names its tier with `tier` (the older `primary` still works). Frontmatter can hold a
  single model, an inline array or a block list; the script reads all three.
- The `approvedModels` registry documents the models allowed in your org; keep its model names in
  sync with your GitHub Copilot model settings. The script resolves keys to concrete names in agent
  frontmatter and rejects unknown keys in strict mode.
- The Copilot SDK/CLI host uses only the first entry of `model:` and never falls back to the
  next one; VS Code chat walks the list. To catch a first entry your host does not offer, add an
  optional `availableModels` array of registry keys to `model-config.json`: `--strict` then fails
  for any tier whose first key is not in it. Without `availableModels` there is no such check.
  The host's "Available models" error lists ids, not names: drop ` (copilot)`, lower-case the name
  and replace spaces with hyphens to compare them (`GPT-6.1 Sol (copilot)` is `gpt-6.1-sol`).

---

## Maintenance Scripts

The `.github/scripts/` folder holds zero-dependency Node scripts (run with `node`) that keep
the framework consistent as your codebase evolves. The drift scripts read
[scripts/drift/drift.config.json](scripts/drift/drift.config.json) — set `roots` to your source folders;
`@drift` maintains the pattern detectors (each can be limited with `paths` globs) and skill symbol references. See
[Your Agent's Rules Are Probably Wrong](https://blog.qa-redefined.com/blog/drift-detection-keeping-agent-rules-accurate)
for why skills go stale as the codebase evolves and how this validation loop catches it.

| Script | Purpose |
| --- | --- |
| `set-agent-models.mjs` | Sync agent `model:` frontmatter with `model-config.json`. |
| `scan-drift.mjs` | Compare dependency manifests (npm, NuGet, Maven, Gradle) with the last scan, count registered patterns (with `git blame` dates), and update `memorybank/patterns/registry.md`. The first run records a baseline. With no files under the configured `roots` it exits 2 and writes nothing. |
| `validate-skill-examples.mjs` | Verify skill examples reference types/paths/packages that still exist, and flag skills teaching Deprecated or Removed patterns and libraries. |

```sh
node .github/scripts/drift/scan-drift.mjs                        # or --json for @drift, --dry-run to preview
node .github/scripts/drift/scan-drift.mjs --check               # drift since the last committed scan; exits 1 if any
node .github/scripts/drift/validate-skill-examples.mjs           # exits 1 when anything is stale
node .github/scripts/drift/validate-skill-examples.mjs --skill new-component
```

create-adlc also writes a pipeline that runs these weekly and on pull requests:
`.github/workflows/adlc-drift.yml`.
On a pull request it only annotates, because a new library there is normal. The weekly run fails on:
a library that is not in the registry, a major upgrade, a removed library still Active, a deprecated
pattern or library used in more files than at the last scan, a Candidate older than
`candidateMaxAgeDays` (30), and stale skill examples. It also prints the gate metrics. The file is
yours to edit, and upgrades keep it.

### Delegation log

`@story` logs when it starts each subagent, when the subagent returns, and how long it ran. See
which agents are running from a second terminal:

```sh
node .github/scripts/progress/progress.mjs show --story 7 --tail 20
```

### Measuring the agents

`@story` logs every gate verdict, escalation, human decision at Checkpoints 1 and 2, and a few
events (an agent that returned nothing, a flaky spec, a failing script, a stopped `--auto` run)
to `.github/memorybank/metrics/gates/<storyId>.jsonl`, committed with the story. It stores
numbers, agent and model names and fixed words only. In Claude Code it also stores the input,
output and cache tokens of each delegation and of `@story` itself (no prices; Copilot records no
usage). Read it with `@drift /metrics`, or:

```sh
node .github/scripts/metrics/gate-log.mjs report --since 2026-01-01
```

| Measure | Meaning |
| --- | --- |
| first-pass | gates approved at attempt 1 |
| retry | gates that needed a second attempt |
| escalated | gates that reached a human |
| open | gates not finished yet; left out of the rates |

A gate is one phase of one run (requirements, implementation or tests); both reviewers must
approve it. A falling first-pass rate points at the instructions of the agent that writes, or at
a reviewer that changed. These are signals about the agents, not about people, and small numbers
are noise. A run that starts over counts again; delete a story's file to drop it.

### Tracker and SCM scripts

Agents read and write work items and pull requests through two scripts, so every call has the
same shape and returns a short summary. The vendor (Azure DevOps or GitHub) comes from the module
you selected; `scripts/tracker/tracker.config.json` holds your org, project and labels and is
never overwritten.

```sh
node .github/scripts/tracker/tracker.mjs auth-check              # also fetch, search, create, update, comment, link
node .github/scripts/scm/scm.mjs pr-create --title "<t>" --body-file <f.md> --work-items 7
node .github/scripts/scm/scm.mjs changed-files --lines           # change set for reviewers; local, no sign-in
node .github/scripts/scm/scm.mjs branch-create feature/7-add-widget   # branch from origin/main; local
node .github/scripts/tracker/tracker.mjs refine-status 7 8      # refined / stale / unrefined / no-ac
node .github/scripts/scm/scm.mjs pr-checks 12 --wait-min 9      # CI state of the PR's head commit
node .github/scripts/scm/scm.mjs pr-merge 12                    # only when ready, green and mergeable
```

Batch `create` is two steps: a `--dry-run` preview prints a hash, then `--expect-hash <hash>`
creates exactly what you approved. Created bugs and stories get the configured area
path and the current sprint (Azure DevOps).

`scm.mjs changed-files` lists committed, uncommitted and untracked files with their changed line
ranges (`--include <glob>` narrows it; `.github/memorybank/stories/**` is always excluded), because
nothing is committed until `@pr-create` and raw git or search misses files. `@story` writes it to
`.github/memorybank/stories/<id>/changed-files.md` before each review gate.

---

## Test Runner

Agents run tests with one script, so every run uses the same flags and returns the same short
summary instead of raw logs.

```sh
node .github/scripts/test/test.mjs <suite> --scope created|related|impacted [--repeat <2-5>] [--coverage] [--filter "<expr>"]
```

To see which tests a change adds, without running anything (the PR's **Tests Added** table, or a
CSV/JSON export for a test-management tool):

```sh
node .github/scripts/test/test.mjs list [<suite>...] --scope created|all [--format md|csv|json] [--out .github/memorybank/stories/<id>/tests-added.md]
```

- **Suites** (`unit`, `integration`, `frontend`, `e2e`) are JSON files in `.github/scripts/test/suites/`
  that your selected modules provide. They are yours to edit and `create-adlc` never overwrites them.
  Each names a runner adapter (`dotnet`, `vitest`, `playwright`, or `node-test` with a Node stack) in
  `.github/scripts/test/runners/`.
  `testFileGlobs` and `sourceGlobs` take `*`, `**` and `?`; start a glob with `!` to exclude paths
  (for example `!src/App.Tests/Integration/**`). A new test file that no glob matches is not run by
  `--scope created`, so keep the globs broad.
- **`--scope created`**: only the tests added or modified by the current work. Implementers
  (`@code-backend`, `@code-frontend`, `@test-api`, `@test-e2e`) run this and nothing else;
  `@test-e2e` adds `--repeat 3` to expose flaky specs.
- **`--scope impacted`**: the tests impacted by the changed source, without the ones the change added
  or modified. `@code-review` runs this as its regression check; it never re-runs E2E.
- **`--scope related`**: `created` plus `impacted`, for humans.
- **`--scope all`**: the whole suite, for humans and CI only; it is never auto-approved and always
  prompts a human.
- **Coverage** is reported for the changed lines only and never gates anything. E2E coverage is not measured.
- **Exit codes**: 0 pass, 1 failures (including flaky tests), 2 usage or config, 3 runner missing, 4 nothing ran, 5 timeout.

Stacks without a runner yet (Java/Spring) keep their stack test commands
in `project-config.md` and their auto-approve rules until a runner exists. Details for agents:
[skills/test-runner/SKILL.md](skills/test-runner/SKILL.md).

---

## Skills

Your **selected modules** contribute skills tailored to their stack under `.github/skills/`.
Read the matching skill when performing a specialized workflow; skills are the source of truth
for reusable procedures and examples.
