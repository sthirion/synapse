# Story Plan: 31 — Web presentation library and archive

## Branch

`feature/31-web-presentation-library-archive`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 31` — restored when the whole run ends (after story 32)

## Context

`.github/memorybank/stories/31/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend (`[frontend]` in the story; consumes routes delivered by #26, #27, #30)

## Summary

A library page and an archive page per workspace where hosts find, create, rename, duplicate, copy, archive, restore and delete presentations.

## Acceptance Criteria

The 17 approved AC (AC-1 to AC-17) in `context.md`; copied verbatim into `requirements.md` by phase 1.

## Assumptions

Filled by phase 1.

## Implementation Notes

### Frontend

- `LibraryPage` (replaces `WorkspaceHomePage`), `ArchivePage`, cards, actions disclosure, rename and copy dialogs
- `services/presentations.ts`, `services/presentationErrors.ts`, `constants/queryKeys.ts`, `api.ts` additions, `i18n/en.ts`
- Permissions through `useWorkspace().can()` and shared `can()`

## Test Strategy

- Unit tests: components, client functions, error mapping, roles, with mocked `fetch`
- E2E tests: library and archive journeys with axe-core against the real server

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Routes and navigation, AC-2 Library list, AC-3 Search and sort, AC-4 Paging, AC-5 Empty states, AC-6 Create, AC-7 Rename, AC-8 Duplicate, AC-9 Copy to another workspace, AC-10 Archive, AC-11 Archive page and restore, AC-12 Delete permanently, AC-13 Permissions, AC-14 Error messages, AC-15 Accessibility, AC-16 Responsive, AC-17 Shared client pieces and strings
- Test Awareness Matrix: frontend unit, E2E, accessibility, i18n, role-based, security
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

Implementer notes from phase 1: existing workspace E2E specs and `e2e/support/workspace-mocks.ts` assert the old home page and must be updated; unit tests of `WorkspaceLayout`, `MembersPage`, `WorkspaceSettingsPage` and pseudo-locale too.

Open questions: Q1 (Non-blocking): should the archive line name who archived? Assumed no (API does not record it). Main assumptions: editor route shows "Page not found" until #32; dates via i18next `Intl` formatters; a busy button's name is its visible busy label.

## Agent Sequence

1. `@requirements` (Approved AC mode), `@requirements-review`
2. `@code-frontend`, `@code-review` + `@test-review`
3. `@test-e2e`, `@test-review` + `@code-review`
4. `@pr-create`, CI, merge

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

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| --- | --- | --- | --- | --- | --- |
| requirements | 1 | 4 | APPROVE | @requirements-review | Should Fix (scenario gaps, passed to implementers): unit cases for AC-9 (no qualifying workspace, list loading/failed, no target), AC-7 (404, 400 title vs other), AC-8 in flight, AC-3 announcements; focus fallback when a next page adds no new card (stay on Load more, else h1); E2E: AC-16 wide grid, AC-15 focus visibility and icon-only names |
| implementation | 1 | 4 | APPROVE | @code-review | Should Fix: Load more steals focus after search/sort change; typed character can be lost in search box; fixed sleeps in tests; count is loaded cards only (API has no total); empty WorkspaceHomePage.tsx stub to delete by hand |
| implementation | 1 | 3 | REFINE | @test-review (unit) | Must Fix: 120 code point boundary; box follows URL change; visible Load more error; 403 from rename and delete dialogs |
| implementation | 2 | 4 | APPROVE | @code-review | Previous fixes verified; delete WorkspaceHomePage.tsx stub by hand |
| implementation | 2 | 4 | APPROVE | @test-review (unit) | Should Fix: no 401 test for actions/dialogs; clearing the box by typing; copy source refetch failure |
| tests | 1 | 4 | APPROVE | @test-review (E2E) | Should Fix: archive search/paging; refused cursor against real server; "Edited by <name>" not asserted; rename selectionStart |
| tests | 1 | 4 | APPROVE | @code-review (test code) | Should Fix: possible race in library.spec.ts:308-317; assertion that cannot fail at library.spec.ts:102-104; duplicated keyboard helpers |
