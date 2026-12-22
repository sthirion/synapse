# Story Plan: 21 — Invite members by email

## Branch

`feature/21-invite-members-by-email`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 21` — restored when the whole run ends

## Context

`.github/memorybank/stories/21/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Backend (`apps/server`, `packages/shared`); the story touches the shared email verification callback and mail templates.

## Summary

Adds workspace invitations by email: invite, re-invite, list, resend, revoke, the invitation mail, public preview/accept/decline by token, rate limits, and the verification callback that returns an invitee to their invitation.

## Acceptance Criteria

AC-1 to AC-20 as approved in the tracker (see `context.md`; copied verbatim into `requirements.md`). AC-15 was reworded on 2026-12-22 (approved by the human): the per-IP key follows the auth limiter's rule (single valid `X-Forwarded-For` value is the key; no header, several values or a non-IP use one shared fallback key).

## Assumptions

Approved AC mode (`--auto`): AC are approved; `@requirements` derives scenarios, matrix and assumptions against the current code (stories 19 and 20 are merged on `main`). Clarity Gate: not triggered. An earlier phase-1 run stopped on a Blocking question about AC-15; the human chose to match the auth limiter and the AC were updated.

## Implementation Notes

### Backend

- Invitation routes register through the `requireWorkspace` registration hook of story 20; public `/api/invitations/*` routes
- Token minting and hashing; mail template `workspace-invitation`; per-IP and per-workspace limiters (per-IP key: reuse better-auth `getIP` rule as in the auth limiter)
- Verification callback and mail change for the invite flow

## Test Strategy

- Unit tests: token, limiters, service, error classes
- Integration tests: role and kind checks, invite/re-invite/list/resend/revoke, preview/accept/decline, rate limits, mail content, logging

## Requirements (from phase 1)

- Acceptance criteria: AC-1 to AC-20 (verbatim, approved; AC-15 reworded and approved by the human): error classes, token minting and hashing, role and kind checks, invite, re-invite, already a member, 100 pending cap, invitation rate limits, list, resend and revoke, mail, preview, accept, decline, per-IP limit, one answer for invalid token, no email or token in logs, shared verification callback, verification mail callback, return to the invitation
- Test Awareness Matrix: Required: unit backend and shared, API integration, role-based authorization, security. Not applicable: frontend unit, E2E (#25), accessibility, i18n
- Tracker update: Not needed

Full text: `requirements.md` in this folder. Keep only this summary here.

Assumptions (12 in requirements.md): limiter needs a check-without-record then record-after-commit; per-IP key reuses better-auth `getIP` (null maps to a fixed fallback key); route-walk minimum raised from 9 to 13; departures from design.md and templates.ts are listed in the file. Open questions: none.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. `@code-backend`, gates `@code-review` and `@test-review` (unit)
3. `@test-api`, gates `@test-review` and `@code-review` (test code)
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
| implementation | 1       | 3      | REFINE  | @code-review         | Must Fix: AC-16 preview sets Cache-Control no-store before the 404 is thrown, so the invalid-token 404 differs from accept/decline headers (invitation-routes.ts:120-121). Should Fix: `as BetterAuthOptions` cast; email normalization in hasMemberWithEmail and accept |
| implementation | 1       | 4      | APPROVE | @test-review (unit)  | Should Fix: no unit test for invitation-mailer; no-slot test covers only member refusal; assert one link and one callbackURL in AC-19 mail |
| implementation | 2       | 5      | APPROVE | @code-review         | AC-16 Cache-Control fix verified; confidence MEDIUM (only Must Fix re-read closely); unit 255 and integration 894 impacted pass |
| implementation | 2       | 4      | APPROVE | @test-review (unit)  | Should Fix: AC-16 unit test should also assert code invitation_not_found; mailer "returns at once" should assert undefined return |
| tests          | 1       | 3      | REFINE  | @test-review (int/E2E) | Must Fix: AC-17 whole-log check only in invitation-public.spec.ts; management and verify suites need marker, token, hash and @-address leak checks. Should Fix: 429 before 400 for accept/decline; AC-10 other-workspace row unchanged and non-JSON resend body; AC-13 lowercase compare over HTTP |
| tests          | 1       | 4      | APPROVE | @code-review (test code) | Should Fix: AC-17 test depends on run order; unasserted statuses (public:656-660, :316; verify:408); mail_send_failed log read not scoped to marker |
| tests          | 2       | 4      | APPROVE | @test-review (int/E2E) | AC-17 whole-log checks resolved. Should Fix: non-JSON resend test only asserts 200 |
| tests          | 2       | 4      | APPROVE | @code-review (test code) | Should Fix: AC-17 path check in invitation-public.spec.ts reads the whole shared log; per-test afterEach should await pending mail sends before slicing |
| requirements   | 1       | 5      | APPROVE | @requirements-review | Should Fix (notes for implementers): say how AC-15 "nothing is read" is observed (repository spy); production fallback key must never equal a real IP; add `::FFFF:203.0.113.7` normalization row; name the route in each AC-8 row |
