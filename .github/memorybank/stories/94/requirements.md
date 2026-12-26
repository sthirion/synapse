# Requirements: 94 — Semantic versioning and releases

Source: `context.md` (issue #94, approved on 2026-12-26). Scope: backend (tooling and CI). The acceptance criteria
are verbatim; no conflict with the current codebase was found.

**Tracker verdict: Not needed.** The refined AC are identical to the story's current AC.

## Current State

- The five `package.json` files, the `@synapse/shared` pins (`apps/server`, `apps/web`, `e2e`) and
  `package-lock.json` all say `0.1.0`. There is no `CHANGELOG.md`, no release command and no tag on the remote.
- `GET /api/health` already returns `{ "status": "ok", "version": <apps/server/package.json version> }`
  (`apps/server/src/app-version.ts`, contract `HealthResponse` in `packages/shared/src/health.ts`). Only the version
  number has to change.
- The ruleset on `main` requires the checks `checks (22)`, `checks (24)` and `e2e`, up to date with `main`. It allows
  merge, squash and rebase merges; recent pull requests used merge commits.

## Requirements

| ID | Requirement | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-REL-001 | The repository shall hold one `MAJOR.MINOR.PATCH` version, and a required check shall fail and name the file when a place differs or the changelog entry is missing | CI | A pull request to `main` | Must | AC-1 |
| REQ-REL-002 | The release command shall raise the version everywhere and move the unreleased changelog lines to a dated entry | Maintainer | Clean checkout, unreleased lines | Must | AC-2 |
| REQ-REL-003 | The release command shall refuse bad input without changing a file | Maintainer | One of the AC-3 cases | Must | AC-3 |
| REQ-REL-004 | A merge that changes the version shall publish one tag and one GitHub release, safely repeatable | Workflow | Push to `main` | Must | AC-4 |

## Acceptance Criteria

#### AC-1: One version everywhere

Given the pull request of this story, when CI runs, then the root, `apps/server`, `apps/web`, `packages/shared` and
`e2e` packages, their `@synapse/shared` pins and `package-lock.json` all say `1.0.0`, `CHANGELOG.md` has an entry for
`1.0.0`, and `GET /api/health` answers `200` with:

```json
{ "status": "ok", "version": "1.0.0" }
```

- Negative: Given one of these places has another version, or the changelog has no entry for the version, when CI
  runs, then a required check fails and names the file.

#### AC-2: The release command prepares a version

Given a clean checkout and at least one line under `## Unreleased` in `CHANGELOG.md`, when a maintainer runs the
release command with `major`, `minor` or `patch`, then:

- the version is raised by the SemVer rules (from `1.2.3`: `2.0.0`, `1.3.0` or `1.2.4`) in every place of AC-1
- the lines under `## Unreleased` move to a new `## <version> - <YYYY-MM-DD>` entry (UTC date), and `## Unreleased`
  stays, empty
- the command commits, tags and pushes nothing; the maintainer opens the pull request

The negative cases are AC-3.

#### AC-3: The release command refuses bad input

Given one of the cases below, when a maintainer runs the release command, then it exits with a non-zero code, prints
the reason and changes no file:

- the argument is missing or is not `major`, `minor` or `patch`
- the working tree has uncommitted changes to tracked files
- `## Unreleased` is missing or empty
- the places of AC-1 do not all have the same version

#### AC-4: Merging the release pull request publishes the version

Given a pull request that changes the version, when it is merged to `main`, then a workflow creates the tag
`v<version>` on that merge commit and a GitHub release with the same name, whose text is the changelog entry.

- Negative: Given a merge that does not change the version, when the workflow runs, then it creates no tag or release
  and succeeds.
- Negative: Given the tag already exists on another commit, when the workflow runs, then it fails and does not move
  the tag.
- Negative: Given the tag was created but the release was not, when the workflow is run again, then it creates the
  release on the existing tag.
- Negative: Given the tag is on this commit and the release exists, when the workflow is run again, then it succeeds
  and changes nothing.
- Negative: Given the new version is lower than the highest `v<version>` tag, when the workflow runs, then it fails
  and creates no tag or release.

CI proves the logic before the merge. The first real tag and release can only be seen after it (see AC-5 in #110).

## BDD Scenarios

```gherkin
Feature: Semantic versioning and releases

  # AC-1
  Scenario: All places have the same version
    Given every package, "@synapse/shared" pin and package-lock.json entry says "1.0.0"
    And CHANGELOG.md has an entry for "1.0.0"
    When CI runs the version check
    Then the check passes

  Scenario: The health endpoint reports the package version
    Given the server package has version "1.0.0"
    When a client requests GET /api/health without signing in
    Then the response status is 200
    And the body is {"status":"ok","version":"1.0.0"}

  Scenario Outline: One place has another version
    Given every place says "1.0.0" except <place>, which says "0.9.0"
    When CI runs the version check
    Then a required check fails
    And the output names "<file>"

    Examples:
      | place                                  | file                         |
      | the root package                       | package.json                 |
      | the server package                     | apps/server/package.json     |
      | the web package                        | apps/web/package.json        |
      | the shared package                     | packages/shared/package.json |
      | the e2e package                        | e2e/package.json             |
      | the "@synapse/shared" pin of the server | apps/server/package.json    |
      | the "@synapse/shared" pin of the web app | apps/web/package.json      |
      | the "@synapse/shared" pin of e2e       | e2e/package.json             |
      | a workspace version in the lockfile    | package-lock.json            |
      | a "@synapse/shared" pin in the lockfile | package-lock.json           |

  Scenario: The changelog has no entry for the version
    Given every place says "1.0.0"
    And CHANGELOG.md has no entry for "1.0.0"
    When CI runs the version check
    Then a required check fails
    And the output names "CHANGELOG.md"

  # AC-2
  Scenario Outline: The release command raises the version
    Given a clean checkout where every place says "1.2.3"
    And CHANGELOG.md has the line "- Quiz slides" under "## Unreleased"
    And the UTC date is 2027-01-15
    When a maintainer runs the release command with "<level>"
    Then every place of AC-1 says "<version>"
    And "- Quiz slides" is under "## <version> - 2027-01-15"
    And "## Unreleased" is still present and empty
    And no commit, tag or push was made

    Examples:
      | level | version |
      | major | 2.0.0   |
      | minor | 1.3.0   |
      | patch | 1.2.4   |

  # AC-3
  Scenario Outline: The release command refuses bad input
    Given a checkout that is ready for a release, except that <problem>
    When a maintainer runs the release command with <argument>
    Then it exits with a non-zero code
    And it prints the reason
    And no file has changed

    Examples:
      | problem                                         | argument    |
      | nothing else is wrong                           | no argument |
      | nothing else is wrong                           | "huge"      |
      | a tracked file has an unstaged change           | "minor"     |
      | a tracked file has a staged change              | "minor"     |
      | CHANGELOG.md has no "## Unreleased" heading     | "minor"     |
      | "## Unreleased" has only blank lines            | "minor"     |
      | the web package has another version             | "minor"     |

  # AC-4
  Scenario: A merge that changes the version publishes it
    Given a merge to main that changes the version from "0.1.0" to "1.0.0"
    And no version tag exists
    When the publish workflow runs
    Then the tag "v1.0.0" points to that merge commit
    And a GitHub release "v1.0.0" exists with the "1.0.0" changelog entry as its text

  Scenario: A merge that does not change the version publishes nothing
    Given the tag "v1.0.0" is on an earlier commit
    And a merge to main leaves the version at "1.0.0"
    When the publish workflow runs
    Then it creates no tag or release
    And it succeeds

  Scenario: The tag is already on another commit
    Given a merge to main that changes the version to "1.1.0"
    And the tag "v1.1.0" is on another commit
    When the publish workflow runs
    Then it fails
    And the tag "v1.1.0" has not moved

  Scenario: A run stopped between the tag and the release is repeated
    Given the tag "v1.1.0" is on the merge commit
    And there is no GitHub release "v1.1.0"
    When the publish workflow is run again for that commit
    Then it creates the release "v1.1.0" on the existing tag

  Scenario: A completed run is repeated
    Given the tag "v1.1.0" is on the merge commit
    And the GitHub release "v1.1.0" exists
    When the publish workflow is run again for that commit
    Then it succeeds
    And the tag and the release are unchanged

  Scenario: The new version is lower than the highest tag
    Given the highest version tag is "v1.10.0"
    And a merge to main changes the version to "1.9.0"
    When the publish workflow runs
    Then it fails
    And it creates no tag or release
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, watch out for |
| --- | --- | --- |
| Unit Tests (Backend) | Required | **What**: version check (each place, missing entry), version raise, changelog move, refusals, and the publish decision for all six AC-4 cases. **Why**: AC-1 to AC-4; the publish logic cannot run for real before the merge. **Watch out**: the `unit` suite only covers `apps/server/src` and `packages/shared/src`, so tests elsewhere need new globs in `vitest.unit.config.ts` and `suites/unit.json`; compare versions as numbers (`1.10.0` > `1.9.0`); inject the date; use fixture folders, never the real files |
| Unit Tests (Frontend) | Not Applicable | No web change except the version in `apps/web/package.json` |
| API Integration Tests | Required | **What**: `GET /api/health` answers `200` with exactly `status` and `version`, and the version equals the package version; the release command against a temporary git repository leaves commits and tags unchanged and changes no file on refusal. **Why**: AC-1, AC-2, AC-3. **Watch out**: `app.spec.ts` already covers health; do not hard-code `1.0.0`, or every later release breaks the test. Temporary repositories need their own git user and no network |
| E2E / Playwright Tests | Not Applicable | No user flow changes; `e2e/smoke.spec.ts` already checks health against the server version |
| Accessibility (WCAG 2.1 AA) | Not Applicable | No user interface |
| Translations / i18n | Not Applicable | Maintainer tooling, English only |
| Role-Based / Authorization | Not Applicable | `GET /api/health` stays public; publishing is limited by the `main` ruleset and the workflow token |
| Security (OWASP) | Required | **What**: unit tests that changelog text with quotes, backticks, `$(...)` and `${{ }}` reaches the release text unchanged, and that only `MAJOR.MINOR.PATCH` is accepted as a version. **Why**: AC-4; both values end up in commands of a workflow with write access. **Watch out**: pass values as arguments, environment variables or files, never inside a `run:` script |
| Workflow configuration | Recommended | **What**: review that only the publish job has `contents: write`, actions are pinned by commit, and required check names are unchanged. **Why**: AC-1, AC-4. **Watch out**: manual review; the first real run is checked in #110 |

## Assumptions

- **ASSUMPTION-1** (AC-1, "a required check"): the check runs inside the existing `checks` job, so `checks (22)` and
  `checks (24)` fail. No ruleset change or renamed job is needed.
- **ASSUMPTION-2** (AC-1, "names the file"): the check runs before `npm ci`, using only Node.js built-ins, because
  `npm ci` can fail first on a lockfile that does not match, without naming the file as required.
- **ASSUMPTION-3** (AC-1, lockfile): "`package-lock.json` says" means the top-level version, the entries of the root
  and the four workspaces, and their `@synapse/shared` pins. Third-party packages at `0.1.0` are not touched.
- **ASSUMPTION-4** (AC-2, command name): the command is the root script `npm run release -- <major|minor|patch>`. It
  needs no network and does not run `npm install`.
- **ASSUMPTION-5** (AC-2, formatting): the changed files pass `prettier --check .`, and the command works with LF
  and CRLF files.
- **ASSUMPTION-6** (AC-3, "uncommitted changes to tracked files"): staged and unstaged changes both count; untracked
  files do not.
- **ASSUMPTION-7** (AC-3, "empty"): a section with only blank lines or only sub-headings such as `### Added` is
  empty.
- **ASSUMPTION-8** (AC-4, "changes the version"): the workflow runs on pushes to `main` and compares the version
  before the push with the version after it. Tag existence alone cannot decide this: `v1.0.0` is on another commit
  for every later merge that leaves the version alone, and that must succeed.
- **ASSUMPTION-9** (AC-4, "that merge commit"): this is the commit at the tip of `main` after the merge, also for
  squash and rebase merges.
- **ASSUMPTION-10** (AC-4, order of rules): the "lower than the highest tag" rule applies only when the tag does not
  exist yet, so repeating an older, half-finished run can still create its release. Tags that are not
  `v<MAJOR>.<MINOR>.<PATCH>` are ignored.
- **ASSUMPTION-11** (AC-4, "text is the changelog entry"): the text is the lines below the version heading; the
  heading would repeat the release name. The release is public, not a draft or pre-release.
- **ASSUMPTION-12** (AC-4, several merges in a short time): a newer push neither cancels nor replaces a waiting
  publish run, so no version is skipped.
- **ASSUMPTION-13** (AC-1, changelog content): the `1.0.0` entry describes what is on `main` now. If other stories
  merge first, the maintainer updates it before merging.
- **ASSUMPTION-14** (documentation): `README.md` describes the release steps, and the sentence "Synapse has no tagged
  releases yet" in `SECURITY.md` is updated, because the merge makes it untrue.

## Open Questions

None.

## Discovered Requirements

None. Deployment is #110; automatic deployment, pre-release versions and showing the version in the web app are out
of scope in the story.
