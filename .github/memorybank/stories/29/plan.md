# Story Plan: 29 — Image uploads and cleanup

## Branch

`feature/29-image-uploads-and-cleanup`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 29` — restored when the whole run ends

## Context

`.github/memorybank/stories/29/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend

## Summary

Hosts upload an image to a workspace through a sharp pipeline (WebP, max 1,920 px, no metadata), stored on disk under `DATA_DIR/images/<workspaceId>/` with a per-workspace quota, a serve route, an hourly cleanup of orphaned files, the image reference provider registry, and the `prepareCopy` / `insertPrepared` building blocks for story 30.

## Acceptance Criteria

AC-1 to AC-17 as approved in the tracker story (verbatim copy in `requirements.md` once phase 1 has run).

## Assumptions

- Clarity Gate: passed; the approved AC are complete for scope, authorization and contracts.
- Approved AC mode: `@requirements` derives scenarios and matrix against the current codebase and reports conflicts as Blocking open questions.

## Implementation Notes

### Backend

- `POST /api/workspaces/:workspaceId/images` (`content.edit`), `GET .../images/:imageId` (`workspace.view`), on the workspace sub-router.
- `bodyLimit` before `parseBody`; sharp with `failOn: 'warning'`, `limitInputPixels: 40_000_000`, `autoOrient: true`; at most 2 images processed at once.
- Temp file then rename; insert the row after the file exists.
- `image-repository.ts`, `ImageService`, `ImageReferenceRegistry`, cleanup job wired in `server.ts`.
- `/security-review` is requested by the story; run it at the human's PR review, not by this orchestrator.

## Test Strategy

- Unit tests: pipeline, limiter, repository, service building blocks, cleanup job.
- Integration tests: both routes, order of checks, quota, reuse, cleanup lifecycle.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Authorization, AC-2 Order of checks, AC-3 Body size limits, AC-4 Multipart shape, AC-5 Image pipeline, AC-6 Refused images, AC-7 Reuse within a workspace, AC-8 Storage quota, AC-9 Upload rate limit and processing load, AC-10 Storage location and configuration, AC-11 Serving images, AC-12 Image reference providers, AC-13 Cleanup of orphaned images, AC-14 Cleanup of stray files and deleted workspaces, AC-15 Cleanup job lifecycle, AC-16 Building blocks for #28 and #30, AC-17 Errors and logging
- Test Awareness Matrix: Required: Unit Tests (Backend), API Integration Tests, Role-Based / Authorization, Security (OWASP). Not applicable: frontend unit, E2E, accessibility, i18n.
- Tracker update: Not needed (AC verbatim, already refined)
- Assumptions (non-blocking): code in `apps/server/src/images/`; `sharp` added as runtime dependency; `findImageSize` stays usable inside the presentation transaction after moving to `image-repository.ts`; `Config` gains `dataDir`; `ErrorStatus` gains 415; tests pass `DATA_DIR` through the env argument.
- Open questions: none
- Should Fix from review (for test phase): scenarios for single-frame WebP at own size, row columns, `ACCEPTED_IMAGE_TYPES` mapping, `401` on serve route order, `imageUploadLimiter: false` default / `.env.example` / `e2e/playwright.config.ts` DATA_DIR, `insertPrepared` unique index and FK, `release()` after commit, no read outside `DATA_DIR/images/<W>/`.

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
| implementation | 1       | 2      | REFINE  | @code-review         | Must Fix: db closes after server close (8 database.spec.ts failures); throwing provider must stop deletes across all workspaces |
| implementation | 1       | 3      | REFINE  | @test-review (unit)  | Must Fix: AC-15 stop-flag checks at image-cleanup-job.ts:133 and :137 not provable by tests |
| implementation | 2       | 5      | APPROVE | @code-review         | All attempt-1 findings fixed |
| implementation | 2       | 3      | REFINE  | @test-review (unit)  | Must Fix: stop check at image-cleanup-job.ts:96 (stray-file loop) has no test |
| implementation | 3       | 5      | APPROVE | @test-review (unit)  | Test-only change; code-review not re-run (production code unchanged since its rating 5) |
| tests          | 1       | 3      | REFINE  | @test-review (int/E2E) | Must Fix: no test that createApp without imageUploadLimiter enforces limits (AC-9 default) |
| tests          | 2       | 5      | APPROVE | @test-review (int/E2E) | AC-9 default limiter test added |
| tests          | 2       | 5      | APPROVE | @code-review (test code) | All attempt-1 Should Fix addressed |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: leaked mkdtemp in auth-password-startup.spec.ts, sleep(50) waits, silent tryLink skip, hard-coded origins, spy cleanup |
