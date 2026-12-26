# Story Plan: 94 — Semantic versioning and releases

## Branch

`feature/94-semantic-versioning-releases`

## Role

--full — set from the command flag (run is `/story 94 96 95 --full`, one story at a time)

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 94` — restored when the whole run (94, 96, 95) ends

## Context

`.github/memorybank/stories/94/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (server health response, shared contract, tooling and CI workflows)

## Summary

One version number across all packages, a manual release command that prepares it, and a workflow that tags and publishes a GitHub release when a version change is merged.

## Acceptance Criteria

See AC-1 to AC-4 in `context.md` (approved and marked `adlc:refined` on 2026-12-26).

## Assumptions

- Merging the PR publishes `v1.0.0` with whatever is on `main`; this run does not merge.

## Implementation Notes

### Backend

- `GET /api/health` returns `{ "status": "ok", "version": "1.0.0" }`; contract in `packages/shared`
- Version consistency check (required CI check), release command, `CHANGELOG.md`, publish workflow
- No authorization change (health is public)

## Test Strategy

- Unit tests: version check, release command, publish logic
- Integration tests: `GET /api/health`

## Requirements (from phase 1)

- AC-1: One version everywhere
- AC-2: The release command prepares a version
- AC-3: The release command refuses bad input
- AC-4: Merging the release pull request publishes the version
- Test Awareness Matrix (Required): Unit (backend), API integration, Security
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

## Blocked

PR not created (2026-12-26): auto mode denied writing `pr-body.md`. Branch is pushed (f6c52c8). Do not merge the PR
until the quiz stories are on `main` if `v1.0.0` must include them.

## Agent Sequence

1. @requirements, gated by @requirements-review
2. @code-backend, gated by @code-review and @test-review
3. @test-api, gated by @test-review and @code-review
4. @pr-create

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

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| ----- | ------- | ------ | ------- | -------- | ----- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix: state where release-command tests run (integration suite only covers apps/server specs); publish must fail before tagging when the changelog entry is missing |
| implementation | 1 | 3 | REFINE | @code-review | No code defect; impacted runs selected 0 tests (rerun with full suites); confirm concurrency queue: max |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: no test for a failing gh release create |
| implementation | 2 | 5 | APPROVE | @code-review | Full unit and integration suites and lint pass |
| implementation | 2 | 3 | REFINE | @test-review (unit) | Must Fix: highest-tag test passed without the numeric sort |
| implementation | 3 | 5 | APPROVE | @code-review | |
| implementation | 3 | 4 | APPROVE | @test-review (unit) | Should Fix (carried to tests phase): entry scripts' exit codes and messages untested |
| tests | 1 | 4 | APPROVE | @test-review (int) | Should Fix: CRLF test does not assert the written version |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: no spawnSync timeout; beforeEach has the default 10 s hook timeout |
