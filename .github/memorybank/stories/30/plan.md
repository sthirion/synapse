# Story Plan: 30 — Duplicate and copy presentations

## Branch

`feature/30-duplicate-and-copy-presentations`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 29` — restored when the whole run ends

## Context

`.github/memorybank/stories/30/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend

## Summary

Hosts duplicate a presentation inside its workspace (images shared) or copy it to another workspace they can edit (image files copied through story 29's `prepareCopy` / `insertPrepared`), with target permission, presentation limit, storage quota and a shared rate limiter.

## Acceptance Criteria

AC-1 to AC-12 as approved in the tracker story (verbatim copy in `requirements.md` once phase 1 has run).

## Assumptions

- Clarity Gate: passed; the approved AC are complete.
- Approved AC mode: `@requirements` derives scenarios and matrix against the current codebase (including merged story 29 `ImageService`) and reports conflicts as Blocking open questions.
- Known from story 29: `insertPrepared(tx, prepared)` takes an `ImageRepository` bound to the transaction; the `PresentationRepository` transaction does not expose one yet.

## Implementation Notes

### Backend

- `POST .../presentations/:presentationId/duplicate` and `/copy`, each with one `requireWorkspace('content.edit')`; no `If-Match`.
- `PresentationCopyLimiter` (30 per user per rolling hour, injectable clock, `presentationCopyLimiter` option on `createApp`).
- Write copied files before the row transaction; remove them if it fails (consumer contract of #29).

## Test Strategy

- Unit tests: title cut, limiter, service orchestration.
- Integration tests: both routes, order of checks, limits, quota, concurrency, independence.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Authorization in the source workspace, AC-2 Authorization in the target workspace (copy only), AC-3 Order of checks, AC-4 Source lookup is scoped, AC-5 Duplicate within the workspace, AC-6 Duplicate title, AC-7 Copy to another workspace, AC-8 Copy follows the #29 consumer contract, AC-9 Presentation limit and storage quota, AC-10 Independence of copies, AC-11 Rate limit, AC-12 Errors and logging
- Test Awareness Matrix: Required: Unit Tests (Backend), API Integration Tests, Role-Based / Authorization, Security (OWASP). Not applicable: frontend unit, E2E, accessibility, i18n.
- Tracker update: Not needed (AC verbatim, already refined)
- Assumptions (non-blocking): `PresentationRepository.insert` needs a new read (settings, ready) and insert for copies; step 4 needs one synchronous transaction across presentations, images and memberships; reuse `assertPresentationLimit`, `parseJsonBody`, `ImageUploadLimiter` pattern; `release()`/`discard()` never throw with real files, so `presentation_copy_cleanup_failed` is implemented and tested with a throwing stand-in; uppercase `targetWorkspaceId` used as given (404).
- Open questions: none blocking
- Should Fix from review (for test phase): add copy order rows (origin, 401, source 404 before 403), AC-11 counted outcomes (`409 storage_quota_exceeded`, target recheck 404), log assertion for ids only after a second stale 500, AC-10 copy-direction rows, AC-9 refused copy one example per status.

Full text: `requirements.md` in this folder. Keep only this summary here.

## Agent Sequence

1. `@requirements` (Approved AC mode), gated by `@requirements-review`
2. `@code-backend`, gated by `@code-review` and `@test-review` (unit)
3. `@test-api`, gated by `@test-review` (int) and `@code-review` (test code)
4. `@pr-create`, then CI and merge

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
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix: scenario gaps listed in Requirements section; picked up by test phase |
| implementation | 1       | 4      | APPROVE | @code-review         | Consider: comments on limiter counting inside tx and workspaceRepository seam |
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix (open): zero-slide duplicate test; viewer-target count/prepareCopy assertions; discard-throws warn fields; no test for missing mapped image guard |
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) | Should Fix (open): duplicate 409 limit counted row; log assertions after 500s; fixed-message assertions; uppercase target untested |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix (open): hard-coded 30 in exhaustLimiter; unparsed library response cast |
