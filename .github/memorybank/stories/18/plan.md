# Story Plan: 18 — End-to-end auth journeys and docs

## Branch

`feature/18-end-to-end-auth-journeys-docs`

## Role

--auto

## Set-aside changes

original branch `main`, stash `adlc: set aside for story 21` — restored when the whole run ends

## Context

`.github/memorybank/stories/18/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Test (story tag `[test]`): E2E journeys and helpers under `e2e/`, the Playwright web server configuration, plus documentation (`.env.example`, `.github/memorybank/decisions.md`, `.github/project-config.md`, `README.md`). No application source code is expected to change; an application bug found by a journey is reported, not silently fixed.

## Summary

Playwright journeys through the real server using the dev outbox for every auth flow (sign-up and verify, sign-in and out, forgot password, display name, password, email change, delete), axe-core on every auth page state, stable under `--repeat 3`; auth docs and local sign-in notes.

## Acceptance Criteria

Approved AC live in `context.md`; `requirements.md` copies them verbatim.

## Assumptions

None yet (phase 1 pending).

## Implementation Notes

- E2E: `playwright.config` web server env, `e2e/helpers/outbox.ts` and host/email/IP helpers, new specs; no `waitForTimeout`; no hard-coded emails or IPs.
- Docs: AC-11 files.

## Test Strategy

- E2E tests: all of AC-1 to AC-10, run with `--repeat 3` and the whole suite.
- Docs: verified by reading.

## Requirements (from phase 1)

- Acceptance criteria: AC-1 E2E server outbox mail and no HIBP; AC-2 outbox and host helpers; AC-3 sign-up, verify, sign-out, sign-in; AC-4 forgot-password; AC-5 display name; AC-6 change password signs out other session; AC-7 change email through both links; AC-8 delete account; AC-9 accessibility of every auth page; AC-10 stable under repetition; AC-11 docs
- Test Awareness Matrix: Required: E2E (AC-1..AC-10), accessibility (AC-9). Recommended: authorization, security, docs review (manual), manual `.env` check of AC-1. N/A: unit, API integration, i18n, keyboard-only.
- Tracker update: Not needed
- Notes: `webServer.env` sets only PORT and DB_PATH today (needs `NODE_ENV=test`, `MAIL_TRANSPORT=outbox`, `HIBP_ENABLED=false`, `PUBLIC_ORIGIN`); outbox messages have no `to` field (the helper filters via `?to=`); only a single valid `X-Forwarded-For` is honoured; `e2e/helpers/` does not exist yet; after verification the app lands on `/w/<id>` (check via header and `/account`); docs missing: decisions.md accounts entry and schema fix, project-config.md four items, README "Sign in locally". Discovered: E2E suite timeout 900 s may be tight with `--repeat 3` and about 70 new tests.

Full text: `requirements.md` in this folder.

## Agent Sequence

1. `@requirements` (approved AC mode), gate `@requirements-review`
2. No application implementation phase (test and docs only)
3. Phase 4: `@test-e2e` for AC-1 to AC-10; the `general-purpose` subagent for the docs of AC-11; gates `@test-review` (E2E) and `@code-review` (test code and docs)
4. `@pr-create`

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
| requirements   | 1       | 4      | APPROVE | @requirements-review (HIGH) | Should Fix: ASSUMPTION-5 "phone" is only a 320x568 viewport in desktop-chromium (not the Pixel 5 project), say so; ASSUMPTION-6 quote the AC sentence "combinations already covered by existing specs count"; add a Recommended manual-check matrix row for the AC-1 sample .env run (recorded in the PR description); keyboard-only is N/A (no UI change) |
| tests          | 1       | 3      | REFINE  | @test-review (E2E) (MEDIUM) | Must Fix: AC-6 test in auth-password.spec.ts never re-checks that session A stays signed in after the password change (reload or goto /account, or /api/me 200, assert URL and user menu). Should Fix: AC-8 assert URL is / after deletion; optional AC-2 test that the outbox timeout message names the kind |
| tests          | 1       | 3      | REFINE  | @code-review (test code + docs) (MEDIUM) | Must Fix: README "Sign in locally" and project-config Local auth fail with npm run dev (Vite origin 5173 rejected by originCheck unless PUBLIC_ORIGIN is set to it): document PUBLIC_ORIGIN for dev or the build + npm start route on 3300. Should Fix: decisions.md draft schema columns (users email_verified, image, updated_at; auth_identities provider_id, account_id, password); outbox.ts catch hides non-timeout errors, countMessages lacks response.ok() check |
| tests          | 2       | 5      | APPROVE | @test-review (E2E) (HIGH) | All attempt-1 findings fixed; no open items |
| tests          | 2       | 4      | APPROVE | @code-review (test code + docs) (HIGH) | Consider: auth-account.spec.ts:160 kind assertion cannot fail (helper already filters by kind); outbox.ts could fail fast on a non-retryable outbox status |
