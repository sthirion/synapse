# Story Plan: 26 — Slide registry, content slide type and presentation tables

## Branch

`feature/26-slide-registry-content-type-tables`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 26` — restored when the whole run ends

## Context

`.github/memorybank/stories/26/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (shared contract package plus server tables and migration; no frontend)

## Summary

Replaces the foundation's single-schema slide-type definition with a draft-and-ready version, adds the `content` slide type, the request and response schemas for presentation and image routes, new error codes, limit constants, and the `presentations`, `slides` and `images` Drizzle tables with their migration.

## Acceptance Criteria

AC-1 to AC-16 as approved in the tracker issue (see `context.md`).

## Assumptions

Approved AC mode: AC are copied verbatim from `context.md`. Gaps are recorded by `@requirements` in `requirements.md`.

## Implementation Notes

### Backend

- Registry in `packages/shared/src/slides/`; server instance in `apps/server/src/slides/registry.ts`.
- Schemas in `packages/shared/src/presentations/`.
- Tables in `apps/server/src/db/schema.ts`; migration generated with `npm run db:generate -w apps/server`.

## Test Strategy

- Unit tests: registry, parseDraft, migration, content type, schemas, constants.
- Integration tests: migration and referential behaviour (AC-15, AC-16).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-16 (verbatim from the tracker)
- Test Awareness Matrix: Required: Unit (Backend), API Integration (database level; no routes), Security (OWASP). N/A: frontend, E2E, a11y, i18n, authorization
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

Should Fix items from the requirements review, for the test agents and reviewers:

- AC-12 envelope schemas: each valid, and fails with an extra key or a wrong type
- AC-12 bounds: slideCount 101, version 0, position -1, non-UUID ids fail
- AC-9 package-entry export test for everything AC-9 lists
- AC-11: `createPresentationRequest({})` passes; `renamePresentationRequest({})` and a blank title fail; `imageAlt` with a control character fails; trimming
- AC-14 "constants, not literals" is a manual `@code-review` item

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
| implementation | 1       | 3      | REFINE  | @code-review         | Must Fix: auth-tables.spec.ts regression (tableNames filter, migration count 3 to 4) |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: no test for listPresentationsQuery archived=false and sort=created |
| implementation | 2       | 5      | APPROVE | @code-review         | Must Fix fixed; skipped Considers: migration rename, toIssue code check |
| implementation | 2       | 5      | APPROVE | @test-review (unit)  | All findings addressed |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Should Fix open: assert specific SQLITE_CONSTRAINT_FOREIGNKEY/UNIQUE codes; assert columns of two indexes |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix open: move spec to a presentations folder; guard findIndex of 0002_workspaces |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix: envelope and bound scenarios, package-entry test, AC-11 edge cases (logged in Requirements) |
