# Story Plan: 28 — Versioned slide editing and snapshot

## Branch

`feature/28-versioned-slide-editing-snapshot`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 26` — restored when the whole run ends

## Context

`.github/memorybank/stories/28/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend only (server slide routes, service, repository; builds on #26 and #27, both merged)

## Summary

Slide operations (add, edit, duplicate, delete, reorder) with the `If-Match` version check, contiguous positions, draft validation, and the `snapshot()` service call the live session engine will use.

## Acceptance Criteria

As approved in the tracker issue (see `context.md`).

## Assumptions

Approved AC mode: AC are copied verbatim from `context.md`. Gaps are recorded by `@requirements` in `requirements.md`.

## Implementation Notes

### Backend

- Reuse the presentations module from #27 (`versionedWrite`, `parseIfMatch`, the slide mapper, the slide registry).
- Every route declares one `requireWorkspace(action)`.

## Test Strategy

- Unit tests: operations, position handling, snapshot.
- Integration tests: every slide route, authorization order, version conflicts.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-12 (verbatim from the tracker)
- Test Awareness Matrix: Required: Unit (Backend), API Integration, Role-Based/Authorization, Security (OWASP). N/A: frontend, E2E, a11y, i18n
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

Decision on the Should Fix about ASSUMPTION-1: the `400 unknown_slide_type` answer applies to the add route only. Reads (`GET /presentations/:id`) and PATCH without a new type keep `500 internal_error` for an unreadable stored slide (AC-11 and the #27 spec say so), and the log holds only the error name, never the type. Do not change the global `mapError` in a way that alters reads.

Other Should Fix items for the test agents and reviewers:

- AC-6 bullets without a scenario: re-parse of the stored config when the body has no `config`; same `imageId` does not reset alt or decorative; alt or decorative set without an image are stored and `image` stays null; non-empty alt or `decorative: true` removes `image_alt_required`; 2,000-code-point notes and trimmed 250-code-point `imageAlt`; config `null`, unknown key, wrong type
- AC-1 `403 origin_rejected`; AC-12 success log content (`slide_*`, ids only) and failure paths leaking no config, notes, alt, type name or body ids
- AC-2 ignored non-JSON body on duplicate; `If-Match` detail path; malformed `presentationId`
- AC-11: no route calls `snapshot()`; migrated older config, archived presentation, newer `configVersion` or failing draft config, one-transaction read
- AC-9 / AC-4: state one casing rule for ids in reorder and in `:slideId` lookups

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
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix open: snapshot detachment test (mutate a returned snapshot), snapshot returns migrated older config, duplicate at 99 slides succeeds |
| implementation | 1       | 4      | APPROVE | @code-review         | No Must Fix. Should Fix: delete success log writes the raw slideId path param (log the stored lowercase row id). Unit 970 and integration impacted 1531 passed, lint and audit pass |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix: logged in Requirements, with the mapError scope decision |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Confidence MEDIUM. 186 integration tests pass. Should Fix open: duplicate at 99 slides succeeds, delete log casing check, viewer 403 code assertion, add+reorder currentVersion 6, PATCH body-before-If-Match order, image alt issue on top of config issues, alt/decorative reset separately, exact `config` path match. 413 read as applying only to routes that read a body |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | No Must Fix. Should Fix open: exact expected status in the logs spec table (lines 192, 300). Consider: shared SEED_VERSION and SEED_AT constants |
