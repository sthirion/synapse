# Story Plan: 22 — Account deletion with shared workspaces

## Branch

`feature/22-account-deletion-shared-workspaces`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 21` — restored when the whole run ends

## Context

`.github/memorybank/stories/22/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Full-stack (server: `GET /api/me/deletion-check`, better-auth `beforeDelete` hook, `owns_shared_workspaces` 409; web: `DeleteAccountSection` dialog). Story tag `[full-stack]`; AC-1 to AC-6 server, AC-7 to AC-11 web.

## Summary

Hosts deleting their account see which owned organization workspaces block the deletion and which are deleted with it. The server refuses the deletion with `409 owns_shared_workspaces` while a shared workspace is owned.

## Acceptance Criteria

Approved AC (11) live in `context.md`; `requirements.md` copies them verbatim.

## Assumptions

See ASSUMPTION-1 to 8 in `requirements.md`. Notable: widen `RewrittenError.status` to 409; add native `disabled` prop to `SubmitButton`/`ConfirmDialog`; add `axe-core` dev dependency to `apps/web`; both delete-through-POST cases in `workspace-cascade.spec.ts` (owner and member, both via `deleteA`) must be adapted. No open questions.

## Implementation Notes

### Backend

- `WorkspaceService.deletionCheck(userId)` shared by the route and the `beforeDelete` hook; error class and rewrite mapping; no side effects.

### Frontend

- `DeleteAccountSection` loads the check on every dialog opening; blocking and deleted lists; handling of `409`; focus and a11y rules of AC-11.

## Test Strategy

- Unit tests: service, hook, route, error rewrite; frontend component tests with mocked `fetch` and axe-core.
- Integration tests: AC-1 to AC-6.
- E2E tests: none for this story (journeys come in #25).

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Error class; AC-2 Deletion check route; AC-3 Deletion blocked; AC-4 Deletion allowed after the block is resolved; AC-5 One rule for check and block; AC-6 Logging; AC-7 The dialog loads the check; AC-8 Blocking workspaces; AC-9 Workspaces deleted with the account; AC-10 409 from the delete call; AC-11 Accessibility and strings
- Test Awareness Matrix: Required: unit backend, unit frontend, API integration, accessibility, i18n, role-based, security. E2E not applicable (#25).
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. `@code-backend`, then `@code-frontend`; gates `@code-review` and `@test-review` (unit)
3. `@test-api`; gates `@test-review` and `@code-review` (test code)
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
| tests          | 1       | 4      | APPROVE | @test-review (int/E2E) (HIGH) | Should Fix (open): AC-6 log scan NEEDLES misses workspace names B-/b- from the ordering test and invitee addresses; empty-lists test lacks no-store/schema parse (minor) |
| tests          | 1       | 4      | APPROVE | @code-review (test code) (HIGH) | Should Fix (open): account-deletion.spec.ts:227 name claims id tie-break but createdAt differs; :524 accepts 200 or 204 for every resolution. Pre-existing flake in dev-outbox.spec.ts:416 (not.toContain('550') matches timestamp ms), unrelated |
| implementation | 1       | 4      | APPROVE | @code-review (MEDIUM conf) | Should Fix (open): focus rescue in DeleteAccountSection.tsx is a passive useEffect; Chromium may blur a disabled focused button to body first, so use useLayoutEffect and also handle activeElement body/null/outside dialog (jsdom cannot catch). Consider: check and library delete not atomic (tiny window); DeletionCheckData alias redundant |
| implementation | 1       | 4      | APPROVE | @test-review (unit) (MEDIUM conf) | Should Fix (open): canConfirm isFetching/isError terms untested while earlier data is cached (reload after 409 in flight or failed) |
| requirements   | 1       | 4      | APPROVE | @requirements-review | Should Fix: ASSUMPTION-8 must cover both delete-through-POST cases in workspace-cascade.spec.ts (owner case line ~101 and member case ~131-163, both call deleteA); missing scenarios (AC-4 personal-only regression, AC-11 focus outcomes); i18n/security rows lack a test level |
