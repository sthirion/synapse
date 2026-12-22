# Story Plan: 23 — Web workspace shell, switcher and settings

## Branch

`feature/23-web-workspace-shell-switcher-settings`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 21` — restored when the whole run ends

## Context

`.github/memorybank/stories/23/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend only (story tag `[frontend]`): routes `/w`, `/w/:workspaceId`, `/w/:workspaceId/settings`, `/workspaces/new`; `WorkspaceLayout` with `useWorkspace()`; `WorkspaceSwitcher`; create and settings pages; `/w` as default destination. Consumes existing workspace endpoints (mocked `fetch` in tests).

## Summary

Hosts move between their workspaces from the header and manage a workspace's settings; `/w` becomes the default destination after sign-in and verification.

## Acceptance Criteria

Approved AC live in `context.md`; `requirements.md` copies them verbatim.

## Assumptions

None yet (phase 1 pending).

## Implementation Notes

### Frontend

- Routing, `WorkspaceLayout`, `useWorkspace()`, `WorkspaceSwitcher`, create page, settings page (rename, transfer, delete), i18n strings, `lastWorkspaceId` in localStorage, accessible dialogs.

## Test Strategy

- Unit tests: component and hook tests with mocked `fetch`, axe-core.
- Integration tests: none (frontend only).
- E2E tests: existing specs must keep passing (mock new routes where needed); journeys come in #25.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 /w default destination; AC-2 /w last-used or personal; AC-3 WorkspaceLayout and useWorkspace; AC-4 not-found; AC-5 home placeholder; AC-6 switcher content; AC-7 switcher keyboard/pointer; AC-8 create page; AC-9 settings rename; AC-10 transfer; AC-11 delete; AC-12 other roles and personal; AC-13 role changed meanwhile; AC-14 translations and a11y; AC-15 narrow screens
- Test Awareness Matrix: Required: unit frontend, E2E (adapt existing specs only; journeys and 320 px checks in #25), accessibility, i18n, role-based, security. Backend/API N/A.
- Tracker update: Not needed
- Existing tests to adapt: SignIn/SignUp/VerifyEmail page tests (`/` becomes `/w`, mock `GET /api/workspaces`), navigation.test.ts, e2e/account.spec.ts (ACCOUNT_TAB_STOPS gets 'Workspaces' before 'Ada'; mock `**/api/workspaces` in signInAsAda)

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. `@code-frontend`; gates `@code-review` and `@test-review` (unit)
3. Phase 4: `@test-e2e` only if AC or Test Awareness Matrix require E2E
4. `@pr-create`

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[x] E2E tests written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| tests          | 1       | 5      | APPROVE | @test-review (int/E2E) (HIGH) | Note for #25: the signInAsAda workspace-list mock returns an empty list (no personal workspace); return a personal workspace if #25 opens the switcher |
| tests          | 1       | 4      | APPROVE | @code-review (test code) (HIGH) | Should Fix (open): JSDoc of signInAsAda in e2e/account.spec.ts:30 does not list the workspace-list mock |
| implementation | 2       | 5      | APPROVE | @code-review (HIGH) | Both attempt-1 Should Fix items fixed with tests |
| implementation | 2       | 4      | APPROVE | @test-review (unit) (HIGH) | Both Must Fix covered. Should Fix (open): no test asserts the layout 404 effect does not refetch the workspace (expect requestsTo(ACME) to be 2) |
| implementation | 1       | 4      | APPROVE | @code-review (MEDIUM conf) | Should Fix: access notice returns when going A, B, back to A (reset noticeFor on workspaceId change); focus lost to body after successful transfer and after AC-13 remount (move focus to a stable target, e.g. h1 tabIndex -1) |
| implementation | 1       | 3      | REFINE  | @test-review (unit) (MEDIUM conf) | Must Fix: (1) no test for transfer confirm answering 403/404 (dialog closes, notice, workspace GET twice; kills access.report and key=access.epoch mutations); (2) no test for the workspace query itself turning 404 after load (not-found page, notice, workspaces invalidated). Should Fix: WorkspaceRedirectPage fresh:true test; pseudo access-notice/loading/error; read-only dd wrap class |
| requirements   | 1       | 4      | APPROVE | @requirements-review (MEDIUM conf) | Should Fix: BDD gaps (AC-15 trace, AC-9/AC-8 validation and double submit, AC-7 click-outside/Space, AC-10 no transfer without member, AC-13 403 origin_rejected and first-load 404, AC-3 aria-current and signed-out on /w/<id>, AC-1 /signin with auth-page next, AC-11 generic failure); focus indicator deferred to #25. Pass to @code-frontend as extra unit test cases |
