# Story Plan: 27 — Presentation library API

## Branch

`feature/27-presentation-library-api`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 26` — restored when the whole run ends

## Context

`.github/memorybank/stories/27/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend only (server routes, service, repository; uses the shared contract from #26)

## Summary

Presentation repository, service and routes on the workspace sub-router: library listing with search, sort and paging; create with one default content slide; read with slides; rename with the version check; archive, restore and permanent delete; plus building blocks for #28 to #30.

## Acceptance Criteria

AC-1 onward as approved in the tracker issue (see `context.md`).

## Assumptions

Approved AC mode: AC are copied verbatim from `context.md`. Gaps are recorded by `@requirements` in `requirements.md`.

## Implementation Notes

### Backend

- Layout per project-config: routes, services, repositories; every route declares one `requireWorkspace(action)`.
- Contracts from `@synapse/shared` (story 26, merged): presentation schemas, `imageUrl`, limits, slide registry in `apps/server/src/slides/registry.ts`.

## Test Strategy

- Unit tests: parseIfMatch, toTitleSearch, limit check, row-to-slide mapper, versioned write, cursor.
- Integration tests: every route, authorization order, paging, search, version conflicts.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-12 (verbatim from the tracker)
- Test Awareness Matrix: Required: Unit (Backend), API Integration, Role-Based/Authorization, Security (OWASP). N/A: frontend unit, E2E, a11y, i18n
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

Should Fix items from the requirements review, for the test agents and reviewers:

- AC-4: a `sort=title` cursor whose id belongs to another workspace gives `400 validation_failed` path `cursor`; an archived or restored cursor row still pages from its current `title_search`
- AC-6 stored row values, AC-7 older configVersion migrated but not written back, AC-11 every success response parses with its #26 schema: need tests
- AC-2 pairs: 401 before 404 workspace_not_found; 404 presentation_not_found before the route's 409 (delete of an unknown id never gives not_archived)

## Agent Sequence

1. `@requirements` (approved AC mode), gated by `@requirements-review`
2. `@code-backend`, gated by `@code-review` and `@test-review` (unit)
3. `@test-api`, gated by `@test-review` and `@code-review` (test code)
4. `@pr-create`

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] Integration tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| implementation | 1       | 4      | APPROVE | @code-review         | Consider only: async-callback guard in versionedWrite, missing image row in mapper, titleSearch fallback |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: sort=created multi-page test where createdAt order differs from updatedAt order |
| implementation | 2       | 4      | APPROVE | @code-review         | Consider items open: missing image row in mapper, titleSearch fallback, assertPresentationLimit placement |
| implementation | 2       | 5      | APPROVE | @test-review (unit)  | All findings addressed |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Should Fix open: exactly one log entry per action; q at 120 emoji; sort=created full order over HTTP; version_conflict message text |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix open: fixed test clock start; trackHarnesses for password leak check; conditional assertion in write.spec |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix: logged in Requirements |
