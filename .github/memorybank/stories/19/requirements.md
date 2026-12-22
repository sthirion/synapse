# Requirements — Story 19: Workspace contract, tables and personal workspace

- **Tracker story**: [#19](https://github.com/sthirion/synapse/issues/19)
- **Mode**: Approved AC (copied verbatim from `context.md`; the tracker marker `adlc:refined ac-sha256=663d22f2...` covers this text)
- **Scope**: `[backend]` (shared contract in `packages/shared`, server in `apps/server`)
- **Feature specs**: `.github/memorybank/features/workspaces-and-members/` (prd.md, design.md, tasks.md)
- **Predecessors**: #9 (auth contract, tables, mail), #10 (sign up, verify, sign in/out) — both closed
- **Successors**: #20 (guard, management, members), #21 (invitations), #22 (account deletion), #23 (web shell), #25 (E2E)

## Acceptance Criteria (approved, verbatim)

### Shared contract (`packages/shared/src/workspaces/`, exported from `@synapse/shared`)

**AC-1: Permission map `can()`**

- Given the exports `workspaceRoles` (`owner`, `admin`, `editor`, `viewer`), `assignableRoles` (`admin`,
  `editor`, `viewer`), `workspaceKinds` (`personal`, `organization`) and `workspaceActions` (the nine
  actions of design.md), when a unit test calls `can(role, action, kind)` for all 72 combinations, then
  each answer equals this table (copied into the test, not derived from the implementation):

  | Action | owner | admin | editor | viewer |
  | --- | --- | --- | --- | --- |
  | `workspace.view` | true | true | true | true |
  | `members.view` | true | true | true | true |
  | `content.edit` | true | true | true | false |
  | `session.run` | true | true | true | false |
  | `members.manage` | true | true | false | false |
  | `workspace.rename` | true | false | false | false |
  | `workspace.transfer` | true | false | false | false |
  | `workspace.delete` | true | false | false | false |
  | `workspace.leave` | false | true | true | true |

  This table is for `kind = organization`. For `kind = personal` the answers are the same, except that
  `members.manage`, `workspace.rename`, `workspace.transfer`, `workspace.delete` and `workspace.leave` are
  false for every role.
- Negative: `can('owner', 'workspace.leave', 'organization')` is false; `can('owner', 'workspace.delete',
  'personal')` is false; `can('viewer', 'content.edit', 'organization')` is false.

**AC-2: Workspace name schema**

- Given `workspaceNameSchema`, when it parses a string, then it trims leading and trailing whitespace and
  accepts the result only when it has 1 to 80 Unicode code points and no control character (`\p{Cc}`).
  The parsed value is the trimmed string.
- Boundaries: `"a"` (1) passes; 80 code points pass, including 80 emoji (160 UTF-16 units); `"  Team  "`
  parses to `"Team"`.
- Negative: `""` (0), 81 code points, `"   "` (whitespace only), `"Team\u0007"` and `"Te\nam"` (control
  characters) and a non-string each fail.

**AC-3: Request schemas**

- Given the request schemas, when a body matches its rule, then it parses:

  | Schema | Body | Field rules |
  | --- | --- | --- |
  | `createWorkspaceRequest` | `{ name }` | `workspaceNameSchema` |
  | `renameWorkspaceRequest` | `{ name }` | `workspaceNameSchema` |
  | `deleteWorkspaceRequest` | `{ confirmName }` | `workspaceNameSchema` |
  | `transferOwnershipRequest` | `{ userId }` | UUID |
  | `inviteMemberRequest` | `{ email, role }` | accounts `emailSchema` (trimmed, lowercased); `role` in `assignableRoles` |
  | `changeRoleRequest` | `{ role }` | `role` in `assignableRoles` |
  | `acceptInvitationRequest`, `declineInvitationRequest` | `{ token }` | `invitationTokenSchema`: exactly 43 base64url characters (`[A-Za-z0-9_-]`) |

- Negative: for every schema above, a body with one extra unknown key fails; a missing field fails;
  `role: 'owner'` fails in `inviteMemberRequest` and `changeRoleRequest`; a token of 42 or 44 characters,
  or with `+`, `/` or `=`, fails; `userId: 'abc'` fails.

**AC-4: Response schemas and error codes**

- Given the response schemas below, when a unit test parses a valid payload for each, then it passes.
  Ids are UUID strings; timestamps are ISO 8601 UTC strings (`z.iso.datetime()`); no field is optional
  and only the fields marked `| null` accept `null`:

  | Schema | Shape |
  | --- | --- |
  | `workspaceSummary` | `{ id, name, kind: WorkspaceKind, role: WorkspaceRole, memberCount: integer >= 1, owner: { id, displayName }, createdAt }` |
  | `workspaceResponse` | `{ workspace: workspaceSummary }` |
  | `workspaceListResponse` | `{ workspaces: workspaceSummary[] }` |
  | `memberSummary` | `{ userId, displayName, email, role: WorkspaceRole, joinedAt }` |
  | `memberResponse` | `{ member: memberSummary }` |
  | `memberListResponse` | `{ members: memberSummary[] }` |
  | `invitationSummary` | `{ id, email, role: AssignableRole, invitedBy: { id, displayName } \| null, createdAt, expiresAt }` |
  | `invitationResponse` | `{ invitation: invitationSummary }` |
  | `invitationListResponse` | `{ invitations: invitationSummary[] }` |
  | `invitationPreviewResponse` | `{ workspaceName, inviterName: string \| null, role: AssignableRole, email, expiresAt }` |
  | `acceptInvitationResponse` | `{ workspaceId }` |
  | `deletionCheckResponse` | `{ blocking: { id, name, memberCount }[], deletedWithAccount: { id, name }[] }` |

- Negative: a `role` or `kind` outside its enum fails; `role: 'owner'` fails in `invitationSummary` and
  `invitationPreviewResponse`; `invitedBy: undefined` (missing) fails; `memberCount: 0` fails; a
  non-ISO `createdAt` fails.
- Given `ApiErrorCode`, when the change is done, then it holds every existing code unchanged plus these
  eleven, with the HTTP status the server must use (design.md, Error codes):

  | Code | Status | Thrown by |
  | --- | --- | --- |
  | `workspace_not_found` | 404 | #20 |
  | `member_not_found` | 404 | #20 |
  | `confirmation_mismatch` | 400 | #20 |
  | `cannot_modify_owner` | 403 | #20 |
  | `owner_cannot_leave` | 409 | #20 |
  | `cannot_modify_self` | 409 | #20 |
  | `invitation_not_found` | 404 | #21 |
  | `invitation_email_mismatch` | 403 | #21 |
  | `already_member` | 409 | #21 |
  | `too_many_invitations` | 409 | #21 |
  | `owns_shared_workspaces` | 409 | #22 |

  `forbidden` (403) and `rate_limited` (429) already exist and are reused. The shared package holds only the
  codes. The code-to-status mapping stays where it is today: one `AppError` subclass per code in
  `apps/server/src/errors.ts`, each with its fixed `status`. #19 adds `429` to `ErrorStatus` and a
  `RateLimitedError` (`rate_limited`, sets `Retry-After`). #20 adds `409` to `ErrorStatus` and the classes for
  its codes. #21 and #22 add the classes for theirs.
- Negative: `ApiErrorCode.parse('workspace_missing')` fails.

### Tables and migration

**AC-5: Migration and database constraints**

- Given an empty database, and separately a database migrated to the accounts baseline that already holds
  users, when the migrations run, then `workspaces`, `memberships` and `invitations` exist with the
  columns, checks, foreign keys and indexes of design.md (Data Models), and the existing users are
  unchanged. The migration is generated by drizzle-kit and committed with its journal and snapshot.
- Allowed by the database: two organization workspaces with the same owner; two workspaces with the same
  name.
- Negative (each insert is refused with a constraint error and nothing is written): a second `personal`
  workspace for one `owner_user_id`; a second `owner` membership in one workspace; a second membership for
  the same (`workspace_id`, `user_id`); `kind = 'team'`; membership `role = 'guest'`; invitation
  `role = 'owner'`; a second invitation for the same (`workspace_id`, `email`); a duplicate `token_hash`;
  a membership or workspace pointing to a user id that does not exist.

**AC-6: Cascade on user deletion**

- Given user A owns a personal workspace and an organization workspace W1 (with member B and a pending
  invitation), is an editor in B's workspace W2, and sent a pending invitation in W2, when A's user row is
  deleted (directly, and through `POST /api/auth/delete-user`), then A's personal workspace, W1, W1's
  memberships and W1's invitations are removed; A's membership in W2 is removed; A's invitation in W2
  remains with `invited_by_user_id = NULL`; W2 and B's other rows are unchanged.

### Personal workspace

**AC-7: Personal workspace at sign-up**

- Given a new email address, when `POST /api/auth/sign-up/email` succeeds, then before any workspace route
  is called the database holds exactly one workspace for the new user, with `kind = 'personal'`,
  `name = 'Personal'`, `owner_user_id` = the user, and exactly one membership, the user's, with
  `role = 'owner'`. After the user verifies and calls `GET /api/workspaces`, the list holds exactly that
  workspace with `kind: "personal"` and `role: "owner"`.
- Negative: given an address that is already registered, when sign-up is posted again, then no workspace
  and no membership are created.

**AC-8: Sign-up hook failure is healed**

- Given the personal-workspace step of the sign-up hook throws for a user (test seam), when the user signs
  up, then the sign-up response has the same status and body as a normal success, the user row exists, and
  one `warn` log line (`personal_workspace_failed`) is written whose fields hold the user id and no email
  address.
- Given that user verifies and signs in, when they call `GET /api/workspaces`, then their personal
  workspace is created and returned, and a second call returns the same workspace id.

**AC-9: `ensurePersonalWorkspace` is idempotent**

- Given a user with a personal workspace, when `ensurePersonalWorkspace(userId)` runs again, then it
  returns that workspace and creates nothing.
- Given a signed-in host whose personal workspace is missing (deleted directly in the database), when 5
  `GET /api/workspaces` requests run at once, then exactly one personal workspace and one owner membership
  exist afterwards, and all 5 responses are `200` and list the same personal workspace id.
- Given the insert of the personal workspace hits the partial unique index (another request or the
  sign-up hook created it first, simulated in a unit test by a repository stub that inserts the row
  before the service's insert), when `ensurePersonalWorkspace` runs, then it does not throw: it re-reads and
  returns the existing workspace, and the request answers `200`, never `500`.
- The workspace row and the owner membership are written in one synchronous transaction: a failure on the
  membership insert leaves no workspace row.

**AC-10: Startup backfill**

- Given a database with users U1 and U2 without a personal workspace and U3 with one, when the server
  starts, then after migrations and before the port opens U1 and U2 each get exactly one personal
  workspace with an owner membership, U3's workspace is unchanged, and one `info` log line
  (`personal_workspaces_backfilled`) reports `created: 2`.
- Given the same database, when the server starts again, then nothing is created and the log reports
  `created: 0`.
- Negative: given the backfill throws, when the server starts, then startup rejects, the database is
  closed and no port is opened (same behaviour as a migration error).

### Endpoints

**AC-11: List workspaces (`GET /api/workspaces`)**

- Given a signed-in host who belongs to their personal workspace, an organization workspace "beta" they
  own, and an organization workspace "Alpha" where they are a viewer, when they call
  `GET /api/workspaces`, then the response is `200` with `Cache-Control: no-store` and
  `{ workspaces: [personal, Alpha, beta] }`: the personal workspace first, then by name case-insensitively,
  ties by `createdAt` then `id`. Each item has `id`, `name`, `kind`, `role` (the caller's), `memberCount`,
  `owner: { id, displayName }` and `createdAt` (ISO 8601 UTC), and the body parses with
  `workspaceListResponse`.
- Negative: workspaces of other users where the caller is not a member never appear. Given the caller's
  membership row in "Alpha" is deleted directly in the database (member removal routes arrive in #20),
  when they call `GET /api/workspaces` again, then "Alpha" is not listed.

**AC-12: Create an organization workspace (`POST /api/workspaces`)**

- Given a signed-in host, when they post `{ "name": "  Training team  " }` with the app's `Origin`, then the
  response is `201` with `{ workspace }` where `name` is `"Training team"`, `kind: "organization"`,
  `role: "owner"`, `memberCount: 1` and `owner.id` is the caller; the database holds the workspace with
  `owner_user_id` = the caller and one `owner` membership; the next `GET /api/workspaces` lists it.
- Negative: an invalid name (empty, whitespace only, 81 code points, control character), a missing `name`,
  an unknown key or a body that is not JSON gives `400 validation_failed` with `details` (path `name` for
  name errors) and creates nothing; a missing or foreign `Origin` gives `403 origin_rejected` and creates
  nothing.

**AC-13: Create rate limit**

- The create limiter follows the rolling-window pattern of the accounts `EmailSendLimiter`
  (`apps/server/src/auth/limits.ts`), not the library's fixed-window rules (`RATE_LIMIT_CUSTOM_RULES`):
  per key it keeps the times of the creates in the last 3,600,000 ms, keyed by user id, in memory per
  process, with an injectable `now` clock and the same `LIMITER_MAX_ENTRIES` cap. One instance is built in
  `startServer`; `createApp` takes it as an option (test seam, as the accounts limiters).
- Given a signed-in host who has created 10 workspaces at fake-clock times t0 to t0 + 9 min, when they post an
  11th valid create at t0 + 10 min, then the response is `429 rate_limited` with `Retry-After: 3000`
  (the seconds until t0 + 60 min, rounded up, at least 1) and nothing is created.
- Given the same host, when the clock reaches t0 + 60 min (the first create leaves the window), then one
  create succeeds with `201` and the next one at the same time gets `429` again. Another host is not
  affected by the first host's count. Requests answered `400` do not count toward the limit.

**AC-14: Authentication**

- Given no session cookie, or an invalid or expired session, when `GET /api/workspaces` or
  `POST /api/workspaces` is called, then the response is `401 unauthenticated` and nothing is created.

**AC-15: Logging**

- Given the workspace integration suites, when their log lines are captured, then no line contains an email
  address or a workspace name; workspace log events carry ids only (user id, workspace id, request id).

## BDD Acceptance Test Scenarios

```gherkin
Feature: Workspace contract (packages/shared)

  Scenario: can() matches the approved table for all 72 combinations (AC-1)
    Given the expected table for organization and the personal overrides, written literally in the test
    When can(role, action, kind) is called for every role, action and kind
    Then every answer equals the table

  Scenario: Owner cannot leave, personal workspace cannot be deleted (AC-1 negative)
    Then can('owner', 'workspace.leave', 'organization') is false
    And can('owner', 'workspace.delete', 'personal') is false
    And can('viewer', 'content.edit', 'organization') is false

  Scenario Outline: Workspace name boundaries (AC-2)
    When workspaceNameSchema parses <input>
    Then the result is <outcome>
    Examples:
      | input                 | outcome          |
      | "a"                   | "a"              |
      | 80 emoji              | the same string  |
      | "  Team  "            | "Team"           |
      | ""                    | failure          |
      | 81 code points        | failure          |
      | "   "                 | failure          |
      | "Team\u0007"          | failure          |
      | "Te\nam"              | failure          |
      | 42 (a number)         | failure          |

  Scenario: Request schemas are strict (AC-3)
    Given each request schema with a valid body
    When one unknown key is added, or the required field is removed
    Then parsing fails
    And role 'owner' fails in inviteMemberRequest and changeRoleRequest
    And tokens of 42 or 44 characters or containing '+', '/' or '=' fail
    And userId 'abc' fails

  Scenario: Response schemas reject invalid payloads (AC-4)
    Given a valid payload for each of the 12 response schemas
    Then each parses
    And memberCount 0, a missing invitedBy, a non-ISO createdAt, an unknown role or kind each fail

  Scenario: Error codes are added without changing existing ones (AC-4)
    Then ApiErrorCode contains every existing code plus the eleven new codes
    And ApiErrorCode.parse('workspace_missing') fails

Feature: Workspace tables and migration

  Scenario: Migration on an empty and on an accounts-baseline database (AC-5)
    Given an empty database, and separately a database at the accounts baseline holding users
    When the migrations run
    Then workspaces, memberships and invitations exist with the columns, checks, FKs and indexes of design.md
    And the existing users are unchanged

  Scenario Outline: Constraint violations write nothing (AC-5)
    When <insert> is attempted
    Then a constraint error is raised and no row is written
    Examples:
      | insert                                                         |
      | a second personal workspace for one owner_user_id              |
      | a second owner membership in one workspace                     |
      | a duplicate (workspace_id, user_id) membership                 |
      | a workspace with kind 'team'                                   |
      | a membership with role 'guest'                                 |
      | an invitation with role 'owner'                                |
      | a duplicate (workspace_id, email) invitation                   |
      | a duplicate token_hash                                         |
      | a membership or workspace pointing to an unknown user id       |

  Scenario: Allowed duplicates (AC-5)
    Then two organization workspaces with the same owner, and two workspaces with the same name, insert fine

  Scenario Outline: Cascade on user deletion (AC-6)
    Given A owns a personal workspace and W1 (member B, pending invitation)
    And A is an editor in B's W2 and sent a pending invitation in W2
    When A is deleted <how>
    Then A's personal workspace, W1 and W1's memberships and invitations are gone
    And A's membership in W2 is gone
    And A's invitation in W2 remains with invited_by_user_id NULL
    And W2 and B's other rows are unchanged
    Examples:
      | how                                         |
      | directly in the database                    |
      | through POST /api/auth/delete-user          |

Feature: Personal workspace

  Scenario: Sign-up creates the personal workspace (AC-7)
    Given a new email address
    When POST /api/auth/sign-up/email succeeds
    Then the database holds one personal workspace named 'Personal' owned by the user with one owner membership
    When the user verifies and calls GET /api/workspaces
    Then the list holds exactly that workspace with kind "personal" and role "owner"

  Scenario: Repeated sign-up creates nothing (AC-7 negative)
    Given an address that is already registered
    When sign-up is posted again
    Then no workspace and no membership are created

  Scenario: Hook failure does not fail sign-up and heals later (AC-8)
    Given the personal-workspace step of the hook throws (test seam)
    When the user signs up
    Then the response equals a normal success and the user row exists
    And one warn line personal_workspace_failed holds the user id and no email
    When the user verifies, signs in and calls GET /api/workspaces twice
    Then the personal workspace is created once and both calls return the same id

  Scenario: Idempotent and race-safe ensurePersonalWorkspace (AC-9)
    Given a signed-in host whose personal workspace was deleted directly
    When 5 GET /api/workspaces requests run at once
    Then all answer 200 with the same personal workspace id
    And exactly one personal workspace and one owner membership exist

  Scenario: Unique-index conflict is re-read, not thrown (AC-9)
    Given a repository stub that inserts the personal workspace just before the service's insert
    When ensurePersonalWorkspace runs
    Then it returns the existing workspace without throwing

  Scenario: Membership failure rolls back the workspace (AC-9)
    Given the membership insert fails
    When ensurePersonalWorkspace runs
    Then no workspace row remains

  Scenario: Startup backfill (AC-10)
    Given users U1 and U2 without, and U3 with, a personal workspace
    When the server starts
    Then before the port opens U1 and U2 each get one personal workspace and owner membership
    And U3's workspace is unchanged
    And one info line personal_workspaces_backfilled reports created 2
    When the server starts again
    Then nothing is created and the line reports created 0

  Scenario: Backfill failure stops startup (AC-10 negative)
    Given the backfill throws
    When the server starts
    Then startup rejects, the database is closed and no port opens

Feature: Workspace endpoints

  Scenario: List order and shape (AC-11)
    Given a host with their personal workspace, owned "beta" and viewer in "Alpha"
    When they call GET /api/workspaces
    Then the response is 200 with Cache-Control no-store
    And the order is personal, Alpha, beta
    And the body parses with workspaceListResponse

  Scenario: Non-member workspaces are hidden (AC-11 negative)
    Given the host's membership in "Alpha" is deleted directly
    When they call GET /api/workspaces
    Then "Alpha" is not listed

  Scenario: Create an organization workspace (AC-12)
    Given a signed-in host
    When they post {"name": "  Training team  "} with the app Origin
    Then the response is 201 with name "Training team", kind organization, role owner, memberCount 1, owner.id the caller
    And the database holds the workspace and one owner membership
    And the next GET /api/workspaces lists it

  Scenario Outline: Invalid create requests create nothing (AC-12 negative)
    When they post <body> <origin>
    Then the response is <status> and no workspace is created
    Examples:
      | body                         | origin          | status                    |
      | {"name": ""}                 | app Origin      | 400 validation_failed     |
      | {"name": "   "}              | app Origin      | 400 validation_failed     |
      | 81 code points               | app Origin      | 400 validation_failed     |
      | {"name": "Te\u0007am"}       | app Origin      | 400 validation_failed     |
      | {}                           | app Origin      | 400 validation_failed     |
      | {"name": "X", "extra": 1}    | app Origin      | 400 validation_failed     |
      | not JSON                     | app Origin      | 400 validation_failed     |
      | {"name": "X"}                | no Origin       | 403 origin_rejected       |
      | {"name": "X"}                | foreign Origin  | 403 origin_rejected       |

  Scenario: Rolling-window create limit (AC-13)
    Given a host created 10 workspaces at fake-clock t0 to t0+9 min
    When they post an 11th valid create at t0+10 min
    Then the response is 429 rate_limited with Retry-After 3000 and nothing is created
    When the clock reaches t0+60 min
    Then one create answers 201 and the next at the same time answers 429
    And another host is not affected
    And requests answered 400 do not count

  Scenario Outline: Authentication required (AC-14)
    Given <session>
    When GET or POST /api/workspaces is called
    Then the response is 401 unauthenticated and nothing is created
    Examples:
      | session                 |
      | no session cookie       |
      | an invalid session      |
      | an expired session      |

  Scenario: Logs carry ids only (AC-15)
    Given the workspace integration suites capture their log lines
    Then no line contains an email address or a workspace name
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Shared: `can()` 72-combination table (AC-1), name schema (AC-2), request/response schemas (AC-3, AC-4), `ApiErrorCode` (AC-4). Server: `WorkspaceService.ensurePersonalWorkspace` idempotency, unique-conflict re-read with repository stub, transaction rollback (AC-9); create limiter with fake clock and cap (AC-13); `RateLimitedError` and `Retry-After` mapping in `errors.ts` (AC-4, AC-13) |
| **Unit Tests (Frontend)** | Not Applicable | No `apps/web` change; #23 consumes the contract |
| **API Integration Tests** | Required | Migration and constraints on empty and accounts-baseline databases (AC-5); cascade direct and via delete-user (AC-6); sign-up hook (AC-7, AC-8); concurrent list (AC-9); backfill at `startServer` (AC-10); list/create/limit/auth (AC-11 to AC-14); captured-log scan (AC-15) |
| **E2E / Playwright Tests** | Not Applicable | No UI; workspace journeys are story #25 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | Backend only |
| **Translations / i18n** | Not Applicable | Stored name `Personal` is data; the UI translates it in #23 (design.md) |
| **Role-Based / Authorization** | Required | List returns only the caller's memberships, with the caller's role (AC-11); create makes the caller owner (AC-12); `can()` matrix (AC-1). Per-workspace guard is #20 |
| **Security (OWASP)** | Required | Strict schemas reject unknown keys and control characters (AC-2, AC-3, AC-12); Origin check on POST (AC-12); 401 without session (AC-14); per-user rate limit (AC-13); no email or workspace name in logs (AC-8, AC-15); Drizzle parameterized queries only |

### Required categories in detail

- **Unit (backend)** — Why: AC-1 to AC-4, AC-9, AC-13. Watch out for: the `can()` expectations must be a literal table in the test, not derived from the matrix constant; code-point counting must use `[...str].length` (or `\p{...}` with the `u` flag), not `.length`, so 80 emoji pass; `\p{Cc}` must be checked on the trimmed value; use `z.strictObject` (or `.strict()`) so unknown keys fail; `invitedBy` must be `.nullable()` but not `.optional()`; `Retry-After` is `ceil((oldest + 3_600_000 - now) / 1000)`, minimum 1. Follow `EmailSendLimiter` / `makeRoom` in `apps/server/src/auth/limits.ts`; the create limiter keys by user id (no HMAC needed, the id is not PII, but reuse of the keyer is harmless).
- **API integration** — Why: AC-5 to AC-15. Watch out for: better-sqlite3 transactions are synchronous, so no `await` inside `db.transaction`; `create.after` runs after the sign-up commit, so the hook must catch and log (`warn`, user id only) rather than throw; the sign-up response must be byte-identical to a normal success (compare against a control sign-up); the 5 concurrent requests must go through `app.request` in `Promise.all`; the backfill must run in `startServer` between `runMigrations` and `serve`, inside the existing `try` that closes the database on error; `foreign_keys = ON` is already set by `openSqlite`, so cascades work without extra pragmas. The migration must come from `drizzle-kit generate` (journal and snapshot committed); partial unique indexes need Drizzle's `.where(sql\`...\`)`.
- **Authorization** — Why: AC-11, AC-12, AC-14. Watch out for: mount routes behind the existing `requireUser` (`apps/server/src/auth/require-user.ts`), which already maps a missing or invalid session to `401 unauthenticated`; filter the list query by the caller's membership join, never by `owner_user_id` alone.
- **Security** — Why: AC-12 to AC-15. Watch out for: the existing `originCheck` middleware in `app.ts` already answers `403 origin_rejected`; a non-JSON body must surface as `400 validation_failed`, not `500`; the rate limiter must be consumed only after validation succeeds so `400` answers do not count.

## Assumptions

- ASSUMPTION-1: User ids are UUIDs, so `owner.id` and the workspace foreign keys satisfy the UUID rules of AC-3 and AC-4 (verified: `advanced.database.generateId: 'uuid'` in `apps/server/src/auth/auth.ts`).
- ASSUMPTION-2: Workspace routes live in `apps/server/src/workspaces/` (`workspace-repository.ts`, `workspace-service.ts`, `workspace-routes.ts`, `limits.ts`) as listed in design.md, Server components, and are registered in `createApp` behind `requireUser`.
- ASSUMPTION-3: The new limiter option on `CreateAppOptions` follows the accounts seam: `XLimiter | false`, defaulting to a new instance, with `false` turning it off in tests (as `emailSendLimiter` in `apps/server/src/app.ts`).
- ASSUMPTION-4: `RateLimitedError` carries its `Retry-After` value and the error responder in `app.ts` sets the header; `mapError` keeps its current body shape (`error.code`, `error.message`, no `details`).
- ASSUMPTION-5: The sign-up hook test seam (AC-8) is an injectable option on the workspace service or hook wiring (for example a stub `ensurePersonalWorkspace` passed through `createApp`), not an environment flag.
- ASSUMPTION-6: `memberCount` and `owner.displayName` come from a join in the list query (one query per list, no N+1); `displayName` is the `users.display_name` column mapped by better-auth `fields: { name: 'displayName' }`.
- ASSUMPTION-7: Through `POST /api/auth/delete-user`, A is deleted in AC-6 even though W1 has another member: the `owns_shared_workspaces` block is #22, not this story.
- ASSUMPTION-8: Timestamps are stored as integer milliseconds UTC (as in accounts) and serialized with `new Date(ms).toISOString()`.
- ASSUMPTION-9: `declineInvitationRequest` is added alongside `acceptInvitationRequest` (AC-3 names both) although design.md lists only accept; the schema is the same `{ token }`.

## Open Questions

None. No approved criterion conflicts with the current codebase:

- `ErrorStatus` is `400 | 401 | 403 | 404 | 413 | 500` today; adding `429` (AC-4) is additive.
- `ApiErrorCode` already holds `rate_limited` and `forbidden` (`packages/shared/src/api-error.ts`).
- `emailSchema` already trims and lowercases (`packages/shared/src/auth/fields.ts`).
- `EmailSendLimiter`, `LIMITER_MAX_ENTRIES` and the `now` clock seam exist as AC-13 describes.
- `startServer` already rejects and closes the database on a migration error, the behaviour AC-10 reuses.
- better-auth `user.deleteUser` is enabled, and SQLite foreign keys are on, so the AC-6 cascade is reachable through the library route.

## Discovered Requirements

- None out of scope for this story; invitation, guard and deletion-check behaviour are already split into #20, #21 and #22.
