# Story Plan: 25 — End-to-end workspace journeys and docs

## Branch

`feature/25-end-to-end-workspace-journeys-docs`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 21` — restored when the whole run ends

## Context

`.github/memorybank/stories/25/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Chore / test (`[test]`): Playwright E2E journeys, E2E helpers and docs only. No application code (`apps/server`, `apps/web`, `packages/shared` source) changes. Delegation: `@test-e2e` for the E2E specs and helpers, the general-purpose agent for the docs (AC-11, AC-12).

## Summary

Test the main workspace journeys end to end (sign-up to personal workspace, invite a new address, decline and wrong account, viewer and role change, account deletion blocked then allowed, keyboard-only, 320 px and axe page-state matrix), and document the workspace decisions and the authorization model.

## Acceptance Criteria

Approved AC: AC-1 to AC-12 in `context.md` (copied verbatim into `requirements.md` by `@requirements`).

## Assumptions

Open items from the Completeness Check: none beyond those `@requirements` records (ASSUMPTION-10 workspace mail budget of at most 25 per repeat is in the approved AC).

Lessons from earlier stories of this run to apply: an unmocked request in a page-state test reaches the real E2E server, answers 401 and ends the session (mock `**/api/me/deletion-check`, `**/api/workspaces` and the invitation routes); use deterministic focus logic; same-origin `next` only; the verification callback is accepted as `/verify-email` or `/verify-email?next=%2Finvite%2F<43-char token>`; `signInAsAda` mocks an empty workspace list; E2E suite timeout 900 s; outbox capacity 100.

## Implementation Notes

- E2E: `e2e/support/workspaces.ts` (`createWorkspace`, `addMember`), workspace journeys, keyboard specs, page-state matrix S-1 to S-10 (overflow at 320/1280, axe in both themes at both widths); reuse `e2e/helpers/` from story 18.
- Docs: `.github/memorybank/decisions.md` (Workspaces and members entry), `.github/project-config.md` (Authorization Model), `.github/memorybank/features/workspaces-and-members/design.md` (leave row, `beforeDelete` risk).

## Test Strategy

- E2E tests: journeys against the real server, page-state tests with mocked routes, keyboard-only flows, axe matrix.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 Reused environment and workspace helpers; AC-2 Sign-up lands in the personal workspace; AC-3 Invite a new address, sign up from the link, verify, return and join; AC-4 Decline, wrong account and invalid link; AC-5 Viewer sees no management controls, role change applies on next load; AC-6 Account deletion blocked, then allowed after transfer; AC-7 Keyboard-only journeys with focus checks; AC-8 No horizontal overflow at 320 px; AC-9 axe-core in light and dark at phone and desktop widths; AC-10 Stable under repetition; AC-11 decisions.md records the workspace decisions; AC-12 Authorization Model in project-config.md and design follow-ups
- Test Awareness Matrix: Required: E2E/Playwright, Accessibility, Role-Based/Authorization, Security. Recommended: i18n. Not applicable: backend unit, frontend unit, API integration (no application code)
- Tracker update: Not needed

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. `@test-e2e` for E2E specs and helpers; general-purpose agent for docs (in parallel)
3. Gate: `@test-review` (E2E) and `@code-review` (test code and docs) in parallel
4. `@pr-create`, cleanup, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] E2E tests written
[x] Docs written
[x] Code reviewed (test code)
[ ] PR ready

## Review Gate Status

| Phase          | Attempt | Rating | Verdict | Reviewer             | Notes |
| -------------- | ------- | ------ | ------- | -------------------- | ----- |
| requirements   | 1       | 4      | APPROVE | @requirements-review (HIGH) | Should Fix: S-1..S-10 state count is 21 not 22; BDD examples should list each state; AC-12 negatives (localStorage key, no contradiction, beforeDelete risk closed) lack scenarios; label WCAG 2.2 AA not 2.1; name the setup for the helper fail-fast negative |
| tests          | 1       | 4      | APPROVE | @test-review (E2E) (HIGH) | Should Fix: AC-6 Enter-bypass absence check is a snapshot (workspace-account-deletion.spec.ts:35-43), use a request listener or expect.poll; optional: assert verify and invitation mail counts for addMember |
| tests          | 1       | 4      | APPROVE | @code-review (test code + docs) (HIGH) | Should Fix: design.md sits in gitignored .github/memorybank/features/, so its AC-12 edits are local only. Consider: expect.poll for the minCount 0 absence check and focusIsInsideDialog; apiActorOf in workspace-helpers.spec.ts; reword "never compares role strings" in project-config.md (approved AC text; code compares role === owner for owner rules) |
