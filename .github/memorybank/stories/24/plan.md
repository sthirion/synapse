# Story Plan: 24 — Web members and accept-invitation pages

## Branch

`feature/24-web-members-accept-invitation-pages`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 21` — restored when the whole run ends

## Context

`.github/memorybank/stories/24/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Frontend only (story tag `[frontend]`): `/w/:workspaceId/members` (member list, invite form, role changes, removal, pending invitations, leave), public `/invite/:token`, `next` and email prefill on sign-up and sign-in, `next` through the verification `callbackURL`. Consumes existing server routes (mocked `fetch` in tests).

## Summary

Owners and admins invite and manage members in the app; an invited person joins from the email link, with or without an account.

## Acceptance Criteria

Approved AC live in `context.md`; `requirements.md` copies them verbatim.

## Assumptions

None yet (phase 1 pending).

## Implementation Notes

### Frontend

- Members page, invite form, pending invitations, accept-invitation page, sign-in/sign-up prefill and `next` handling, i18n strings, accessible dialogs.

## Test Strategy

- Unit tests: component, hook and service tests with mocked `fetch`, axe-core.
- Integration tests: none (frontend only).
- E2E tests: existing specs must keep passing (mock new routes where needed; a story 22 and 23 lesson: an unmocked request to the real E2E server answers 401 and ends the session); journeys come in #25.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 route, sub-navigation, personal workspaces; AC-2 member list; AC-3 controls per role; AC-4 invite; AC-5 pending invitations; AC-6 resend and revoke; AC-7 change role; AC-8 remove member; AC-9 leave; AC-10 access changes; AC-11 /invite/:token preview; AC-12 signed out; AC-13 sign-in/sign-up next and email prefill; AC-14 verification returns to the invitation; AC-15 Join and Decline; AC-16 invalid link; AC-17 other email; AC-18 next stays same-origin; AC-19 translations and a11y; AC-20 narrow screens
- Test Awareness Matrix: Required: unit frontend, accessibility, i18n, role-based, security. N/A: backend, API integration, E2E (no existing E2E spec changes; journeys, axe in browser, 320 px and keyboard-only checks in #25).
- Tracker update: Not needed
- Existing tests to change: WorkspaceLayout.test.tsx:250 (2 nav links become 3), pseudo.test.tsx:286-293 (members path used as unknown page; use /w/<acme>/unknown)

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. `@code-frontend`; gates `@code-review` and `@test-review` (unit)
3. No phase 4 (no integration or E2E tests apply); `@code-review` checks no existing E2E spec makes a new unmocked request
4. `@pr-create`

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| implementation | 3       | 4      | APPROVE | @code-review (HIGH) | No open findings; Consider: settle() uses a real 100 ms wait in MembersPage.test.tsx |
| implementation | 3       | 4      | APPROVE | @test-review (unit) (MEDIUM conf) | Should Fix (open): leave double-press test should wait for navigation/settle before toBe(1); no break check reported for the accepted ref on the accept page; no invitations-list 500-retried-on-remount test |
| implementation | 2       | 4      | APPROVE | @code-review (MEDIUM conf) | Should Fix: retryOnMount:false in useWorkspaceQueries.ts:70,83 applies to every error, not only access changes (make conditional or document); comment on module-level WeakSet |
| implementation | 2       | 3      | REFINE  | @test-review (unit) (MEDIUM conf) | Must Fix: (1) no test fails if the reportedErrors WeakSet check in reportAccessChangeOnce is removed (add services/workspaces.test.ts, and make list-403/404 tests assert no remount loop); (2) no resend double-press test (resendingRef guard). Should Fix: leave Cancel case; prove or drop the left/accepted refs |
| implementation | 1       | 3      | REFINE  | @code-review (HIGH) | Must Fix: MemberList.tsx:211-218 per-row Change role button has no member name in its accessible name (AC-19). Should Fix: after successful decline focus falls to body and status may not be announced (AcceptInvitationPage.tsx:85-89,200-211) |
| implementation | 1       | 3      | REFINE  | @test-review (unit) (MEDIUM conf) | Must Fix: no test fails if (1) queryClient.clear() removed from accept page sign-out (AC-17); (2) leave navigation becomes push instead of replace, and ['workspaces'] invalidation on leave unasserted (AC-9); (3) list-query access-change effects in MemberList/PendingInvitations removed (GET members/invitations answering 403/404, AC-10). Should Fix: members-refetch assertion weak; resend list invalidation; Create account link state; Cancel cases; 255-char boundary; preview request 0 on sign-in with next; signingOut and left guards; padded axe test |
| requirements   | 1       | 4      | APPROVE | @requirements-review (MEDIUM conf) | Should Fix: BDD structure (one Feature per gherkin block; Background contradiction on signed-out scenario); keyboard-only E2E deferral to #25 not named; missing scenarios (AC-6 revoke dialog state and resend 429, AC-8 404/403/409, AC-9 generic leave failure); garbled Safe next outline. Handed to @code-frontend as extra unit cases |
