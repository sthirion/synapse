# Requirements: 99 — Resolve the moderate Dependabot alert

Approved AC mode: the acceptance criteria are copied verbatim from `context.md`. Tracker verdict: **Not needed**.

## Current State

| Fact | Evidence |
| --- | --- |
| Vulnerable copy: `esbuild@0.18.20`, nested under `@esbuild-kit/core-utils`, which asks for `~0.18.20` | `package-lock.json` lines 455-463, 819-821 |
| Other copies are already patched: `0.28.2` (root) and `0.25.12` (under `drizzle-kit`) | `package-lock.json` lines 4086-4087, 4325-4326 |
| `drizzle-kit` is `0.31.11`, a dev dependency of `apps/server` | `package-lock.json` line 3655, `apps/server/package.json` line 27 |
| In the installed `drizzle-kit`, only its `package.json` mentions `@esbuild-kit` or `esm-loader` | Text search of `node_modules/drizzle-kit` |
| Root `package.json` has no `overrides` block | `package.json` |
| The `esbuild` ignore entry and its comment exist | `.github/dependabot.yml` lines 20-21 |
| CI runs `npm run audit` (no dev dependencies, level high), so it does not check this moderate advisory | `package.json` line 21, `.github/workflows/ci.yml` line 59 |

## Requirements

| ID | Requirement | Actor | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-DEPS-001 | The repository shall resolve every `esbuild` copy to `0.25.0` or later through an override limited to `@esbuild-kit/core-utils` | Maintainer | Must | AC-001 |
| REQ-DEPS-002 | Migration generation and all CI jobs shall pass with the override | Maintainer, CI | Must | AC-002 |
| REQ-DEPS-003 | Dependabot shall no longer ignore `esbuild` once the override is in place | Maintainer | Must | AC-003 |
| REQ-DEPS-004 | The alert shall be closed with a recorded reason | Maintainer | Must | AC-004 |

Precondition for all: the lockfile on `main` contains `esbuild@0.18.20`. Tracker story: 99.

## Acceptance Criteria

### AC-001: Patched esbuild in the dependency tree

Given the root `package.json` has an override limited to the `esbuild` of `@esbuild-kit/core-utils`, when a maintainer runs `npm ci` and then `npm audit`, then the install succeeds, every `esbuild` entry in `package-lock.json` is `0.25.0` or later, and the audit does not report GHSA-67mh-4wv8-2f99.

- Negative: Given a lockfile that does not match `package.json`, when CI runs `npm ci`, then the Install step fails and the pull request is not merged.
- Boundary: `drizzle-kit` stays at 0.31.11 or later (no downgrade), and the lockfile diff touches only the `esbuild` and `@esbuild/*` entries that follow from the override, for all platforms.

### AC-002: Migration generation and CI still work

Given the change, when the maintainer runs `npm run db:generate -w apps/server` on an unchanged schema, then it exits 0 and creates or changes no file under `apps/server/drizzle`; and when CI runs on the pull request, then the `checks` job (Node 22 and 24) and the `e2e` job pass.

- Negative: Given `db:generate` fails or writes a file, or a CI job fails because of the override, when the maintainer reviews the result, then the override is not merged and AC-004's fallback applies.

### AC-003: Dependabot configuration matches the new state

Given the override is in place, when a maintainer reads `.github/dependabot.yml`, then the `esbuild` ignore entry and its comment are gone, and the `typescript` ignore and all other settings are unchanged.

- Negative: Given the fallback in AC-004 is used instead of the override, when the pull request is prepared, then the `esbuild` ignore entry and its comment stay.

### AC-004: Alert closed with the reason

Given the change is merged to `main`, when GitHub has processed the new lockfile, then alert 1 has the state `fixed`, and the pull request description states the advisory, the dependency path, why the project was not exposed, and that the override can go once drizzle-kit drops `@esbuild-kit/esm-loader`.

- Negative: Given the override cannot be used (AC-002) or the alert is still open after GitHub has processed the merge, when Sven explicitly approves a dismissal, then the alert is dismissed with the reason "Vulnerable code is not actually used" and a comment giving the exposure finding. Without that approval it stays open and the issue says so.

## BDD Scenarios

```gherkin
Feature: Resolve the esbuild Dependabot alert

  Scenario: AC-001 the dependency tree has only patched esbuild versions
    Given the root package.json overrides only the esbuild of @esbuild-kit/core-utils
    When a maintainer runs "npm ci" and then "npm audit"
    Then the install succeeds
    And every esbuild entry in package-lock.json is 0.25.0 or later
    And the audit does not report GHSA-67mh-4wv8-2f99

  Scenario: AC-001 the lockfile change stays limited to esbuild
    Given the lockfile is regenerated with the override
    When a maintainer reads the package-lock.json diff
    Then only esbuild and @esbuild/* entries changed
    And drizzle-kit is 0.31.11 or later

  Scenario: AC-001 a mismatched lockfile stops CI
    Given package-lock.json does not match package.json
    When CI runs "npm ci"
    Then the Install step fails
    And the pull request is not merged

  Scenario: AC-002 migration generation and CI pass
    Given the override is in place and the schema is unchanged
    When the maintainer runs "npm run db:generate -w apps/server"
    Then it exits 0 and no file under apps/server/drizzle is created or changed
    And the checks job (Node 22 and 24) and the e2e job pass on the pull request

  Scenario: AC-002 the override breaks migration generation or CI
    Given db:generate fails or writes a file, or a CI job fails because of the override
    When the maintainer reviews the result
    Then the override is not merged
    And the fallback of AC-004 applies

  Scenario: AC-003 Dependabot no longer ignores esbuild
    Given the override is in place
    When a maintainer reads .github/dependabot.yml
    Then the esbuild ignore entry and its comment are gone
    And the typescript ignore and all other settings are unchanged

  Scenario: AC-003 the fallback keeps the ignore entry
    Given the fallback of AC-004 is used instead of the override
    When the pull request is prepared
    Then the esbuild ignore entry and its comment stay

  Scenario: AC-004 the alert is fixed after the merge
    Given the change is merged to main
    When GitHub has processed the new lockfile
    Then alert 1 has the state "fixed"
    And the pull request description states the advisory, the dependency path, why the project was not exposed, and when the override can go

  Scenario: AC-004 the alert is dismissed with approval
    Given the override cannot be used or the alert is still open after the merge is processed
    When Sven explicitly approves a dismissal
    Then the alert is dismissed as "Vulnerable code is not actually used" with the exposure finding

  Scenario: AC-004 the alert stays open without approval
    Given the override cannot be used or the alert is still open after the merge is processed
    When Sven has not approved a dismissal
    Then the alert stays open and the issue says so
```

## Test Awareness Matrix

No new tests: no source file changes. The Required rows are existing suites that CI runs as regression checks.

| Category | Applicable? | What, why, watch out for |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Existing `unit` suite in the `checks` job, Node 22 and 24 (AC-002). Watch out for: the install must also work on Linux, not only on Windows. |
| **Unit Tests (Frontend)** | Required | Existing `frontend` suite in the `checks` job (AC-002). Watch out for: the root `esbuild@0.28.2` should not move. |
| **API Integration Tests** | Required | Existing `integration` suite in the `checks` job (AC-002). Watch out for: no suite runs `drizzle-kit`, so a pass does not prove `db:generate`. |
| **E2E / Playwright Tests** | Required | Existing `e2e` job (AC-002). Watch out for: it needs the build to pass first. |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI change. |
| **Translations / i18n** | Not Applicable | No text change. |
| **Role-Based / Authorization** | Not Applicable | No route or permission change. |
| **Security (OWASP)** | Recommended | Manual: full `npm audit` does not list GHSA-67mh-4wv8-2f99 (AC-001). Watch out for: `npm run audit` skips dev dependencies and moderate findings, so it cannot prove this. |
| **Manual checks** | Recommended | `npm ci`; `npm run db:generate -w apps/server`, then `git status` on `apps/server/drizzle` (AC-002); lockfile and `dependabot.yml` diffs (AC-001, AC-003); alert state after the merge (AC-004). |

## Assumptions

- ASSUMPTION-1 (the AC sets only a minimum version): the override may use any range at or above `0.25.0`. A range that accepts the root `0.28.2` should let npm share that copy, so the lockfile diff would mostly remove entries.
- ASSUMPTION-2 (exposure reason for the PR): the advisory concerns esbuild's development server (`serve`). The project does not use it, and the installed `drizzle-kit` names `@esbuild-kit` only in its `package.json`. The implementer confirms this before writing it in the PR.
- ASSUMPTION-3 ("audit does not report"): only this advisory is judged. Any other advisory that `npm audit` lists is out of scope.
- ASSUMPTION-4 (timing): AC-004's alert state can be checked only after the merge, so it does not block the pull request.

API contract, input validation and UI display rules do not apply: the story changes only dependency and Dependabot configuration.

## Open Questions

None.

## Discovered Requirements

None.
