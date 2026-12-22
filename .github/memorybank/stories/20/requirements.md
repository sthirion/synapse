# Requirements: 20 — Workspace guard, management and members

- **Story**: [#20](https://github.com/sthirion/synapse/issues/20)
- **Mode**: Approved AC (`/story start --auto`). The acceptance criteria below are copied verbatim from
  `context.md`; the tracker refinement marker covers exactly that text.
- **Scope**: `[backend]` (`apps/server`; `packages/shared` already holds every contract this story needs)
- **Predecessor**: #19 (merged): shared contract (`can()`, request and response schemas, error codes), tables,
  `WorkspaceRepository`, `WorkspaceService`, `GET`/`POST /api/workspaces`
- **Successors that build on this story**: #21 (invitation routes on the sub-router), #22, #25, #27, #35
- **Design**: `.github/memorybank/features/workspaces-and-members/design.md` (API Contracts, Error codes,
  Server components, Testing Strategy)

## Codebase baseline (checked on `main` after #19)

| Item | State | Location |
| --- | --- | --- |
| `can(role, action, kind)`, `WorkspaceAction`, `assignableRoles` | Exists | `packages/shared/src/workspaces/permissions.ts` |
| `renameWorkspaceRequest`, `deleteWorkspaceRequest`, `transferOwnershipRequest`, `changeRoleRequest` (all `z.strictObject`) | Exists | `packages/shared/src/workspaces/requests.ts` |
| `workspaceResponse`, `memberResponse`, `memberListResponse` | Exists | `packages/shared/src/workspaces/responses.ts` |
| The six #20 codes in `ApiErrorCode` | Exists | `packages/shared/src/api-error.ts` |
| `ErrorStatus` (no `409`), `ForbiddenError`, `ValidationError`, `toDetails`, `mapError` | Exists, to extend | `apps/server/src/errors.ts` |
| `AppEnv.Variables` (`requestId`, `user`, `session`) | Exists, to extend with `workspace`, `role` | `apps/server/src/middleware.ts` |
| `requireUser(auth)`, `originCheck`, `limitBody` | Exists | `apps/server/src/auth/require-user.ts`, `apps/server/src/middleware.ts` |
| `WorkspaceRepository.findForMember`, `listForMember`, `insertWithOwner` | Exists | `apps/server/src/workspaces/workspace-repository.ts` |
| `WorkspaceService.listForUser`, `create`, `toSummary`, `compareWorkspaces` | Exists | `apps/server/src/workspaces/workspace-service.ts` |
| `registerWorkspaceRoutes` (`GET`, `POST /api/workspaces`) | Exists | `apps/server/src/workspaces/workspace-routes.ts` |
| Membership PK (`workspace_id`, `user_id`), `memberships_one_owner_unique` partial index, FK `ON DELETE CASCADE` for memberships and invitations, `foreign_keys = ON` | Exists | `apps/server/src/db/schema.ts`, `apps/server/src/db/sqlite.ts` |
| `require-workspace.ts`, sub-router, registration hook, the eight routes, member queries, transfer transaction | Missing (this story) | `apps/server/src/workspaces/` |
| `createApp` seam for a repository stub (AC-10) and for sub-router route registration (AC-2) | Missing (this story) | `apps/server/src/app.ts` |

No approved criterion conflicts with the current code. See **Assumptions** for the design choices the
criteria leave to the implementer.

## Requirements

REQ-WS-001: The system shall map each of the six #20 error codes to one `AppError` subclass with a fixed status.

- Precondition: `ApiErrorCode` already lists the codes (#19).
- Actor: server code that throws them.
- Priority: Must. Tracker story: 20. Traces to AC-1.

REQ-WS-002: The system shall authorize every `/api/workspaces/:workspaceId` request with
`requireWorkspace(action)` on one sub-router, in the fixed order origin, 401, 404, 403, 400, route rules.

- Precondition: the caller may or may not have a session or membership.
- Actor: any HTTP client.
- Priority: Must. Tracker story: 20. Traces to AC-2, AC-3, AC-4, AC-5, AC-14.

REQ-WS-003: The system shall let a member read the workspace, and the owner of an organization workspace
rename, delete and transfer it.

- Precondition: the caller is a member; for write actions the caller is the owner of an organization workspace.
- Actor: signed-in member / owner.
- Priority: Must. Tracker story: 20. Traces to AC-6, AC-7, AC-8, AC-10.

REQ-WS-004: The system shall let a non-owner member of an organization workspace leave it.

- Precondition: the caller is an admin, editor or viewer of an organization workspace.
- Actor: signed-in member.
- Priority: Must. Tracker story: 20. Traces to AC-9.

REQ-WS-005: The system shall list the members of a workspace and let an owner or admin change the role of,
or remove, another non-owner member.

- Precondition: the caller is a member (list) or an owner/admin of an organization workspace (manage).
- Actor: signed-in member / owner / admin.
- Priority: Must. Tracker story: 20. Traces to AC-11, AC-12, AC-13, AC-14.

REQ-WS-006: The system shall log workspace events with ids only, never an email address or a workspace name.

- Actor: server logger. Priority: Must. Tracker story: 20. Traces to AC-15.

## Acceptance Criteria (approved, verbatim)

### Errors (`apps/server/src/errors.ts`)

**AC-1: Error classes for the six #20 codes**

- Given `apps/server/src/errors.ts`, when the change is done, then `ErrorStatus` includes `409`, and there is
  one `AppError` subclass per code with the fixed status of #19 AC-4: `WorkspaceNotFoundError`
  (`workspace_not_found`, 404), `MemberNotFoundError` (`member_not_found`, 404), `ConfirmationMismatchError`
  (`confirmation_mismatch`, 400), `CannotModifyOwnerError` (`cannot_modify_owner`, 403),
  `OwnerCannotLeaveError` (`owner_cannot_leave`, 409), `CannotModifySelfError` (`cannot_modify_self`, 409).
  `forbidden` reuses the existing `ForbiddenError`.
- Given each class is thrown in a handler, when `mapError` maps it, then the response has its status and
  `{ error: { code, message } }` with no `details`, and the body parses with the shared `ApiError` schema.
- Negative: no message names a workspace, user, email or id.

### Guard and sub-router

**AC-2: `requireWorkspace(action)` and the workspace sub-router**

- Given `apps/server/src/workspaces/require-workspace.ts`, when it is imported, then it exports
  `requireWorkspace(action: WorkspaceAction)`. It runs after `requireUser`, reads `:workspaceId`, loads the
  workspace and the caller's membership in one indexed query, and sets `c.var.workspace`
  (`{ id, name, kind, ownerUserId }`) and `c.var.role` (typed on `AppEnv`). Nothing is read from or stored in
  the session.
- Every route under `/api/workspaces/:workspaceId` is registered on one sub-router, mounted on the app, whose
  middleware run `requireUser` then the membership load before any route handler; each route declares
  exactly one action. Later features add routes to this sub-router through an exported registration hook
  (test seam: the integration suite registers an extra test route through it).
- Order of checks for every route: origin check (state-changing methods), then `401 unauthenticated`, then
  `404 workspace_not_found`, then `403 forbidden`, then body validation (`400 validation_failed`), then the
  route's own rules. The `:userId` path parameter is not part of the `400` step: its format is checked as a
  route rule, and a non-UUID `:userId` gives `404 member_not_found`, the same as an unknown member (AC-12,
  AC-13).
- Given a member whose role allows the action for the workspace's kind (`can(role, action, kind)`), when
  the route is called, then the handler runs; otherwise the response is `403 forbidden` and nothing is
  read beyond the membership or written.

**AC-3: Non-members, unknown and malformed ids get 404 (route walk)**

- Given a signed-in user who is not a member of an existing organization workspace W, when they call every
  route registered on the sub-router (enumerated from the app's route table, including the test route of
  AC-2), each with a valid body, then every response is `404 workspace_not_found`, and W, its memberships
  and its invitations are unchanged.
- The same `404` is returned, for every route, for an unknown UUID, a malformed id (`abc`, an uppercase form
  of W's id, an id of 200 characters) and the id of another user's personal workspace.
- The response for a non-member of an existing workspace has the same status, the same body and the same
  headers (apart from `X-Request-Id`) as the response for an unknown id.
- The walk fails if it finds fewer routes than the eight in this story, so a route that left the
  sub-router is caught.
- Negative: no session gives `401 unauthenticated` on every walked route; a state-changing route with a
  foreign or missing `Origin` gives `403 origin_rejected`.

**AC-4: Role matrix per route**

- Given an organization workspace with an owner, an admin, an editor and a viewer, and a fresh fixture per
  case, when each role calls each route, then the response is the success status where the PRD matrix
  (#19 AC-1 table) allows the route's action, and `403 forbidden` with nothing changed where it does not:

  | Route | Action | Success | owner | admin | editor | viewer |
  | --- | --- | --- | --- | --- | --- | --- |
  | `GET /api/workspaces/:workspaceId` | `workspace.view` | `200` | allow | allow | allow | allow |
  | `PATCH /api/workspaces/:workspaceId` | `workspace.rename` | `200` | allow | 403 | 403 | 403 |
  | `DELETE /api/workspaces/:workspaceId` | `workspace.delete` | `204` | allow | 403 | 403 | 403 |
  | `POST .../transfer` | `workspace.transfer` | `200` | allow | 403 | 403 | 403 |
  | `POST .../leave` | see AC-9 | `204` | `409 owner_cannot_leave` | allow | allow | allow |
  | `GET .../members` | `members.view` | `200` | allow | allow | allow | allow |
  | `PATCH .../members/:userId` (target: viewer) | `members.manage` | `200` | allow | allow | 403 | 403 |
  | `DELETE .../members/:userId` (target: viewer) | `members.manage` | `204` | allow | allow | 403 | 403 |

  For the viewer caller on the member routes, the target is the editor (not themselves).
- The `403` is returned before body validation: an editor calling `PATCH .../members/:userId` with an
  invalid body gets `403 forbidden`, not `400`.

**AC-5: Personal workspace refusals**

- Given a user's personal workspace, when its owner calls `PATCH` (rename), `DELETE` (with the exact name),
  `POST .../transfer` (to any UUID), `POST .../leave`, `PATCH .../members/:userId` or
  `DELETE .../members/:userId` (with their own id and with another UUID), then every response is
  `403 forbidden`, and the workspace and its membership are unchanged.
- Given the same owner, when they call `GET /api/workspaces/:workspaceId` and `GET .../members`, then both
  are `200` (members lists only the owner).

### Workspace management

**AC-6: Read a workspace (`GET /api/workspaces/:workspaceId`)**

- Given a member, when they call the route, then the response is `200` with `Cache-Control: no-store` and
  `{ workspace }` that parses with `workspaceResponse`: `id`, `name`, `kind`, `role` (the caller's),
  `memberCount`, `owner: { id, displayName }` and `createdAt`, with the same values the caller sees for
  this workspace in `GET /api/workspaces`.
- Negative: a former member (removed, or after leaving) or a non-member gets `404 workspace_not_found`; no
  session gives `401 unauthenticated`.

**AC-7: Rename (`PATCH /api/workspaces/:workspaceId`)**

- Given the owner of an organization workspace, when they send `{ "name": "  New name  " }`, then the
  response is `200 { workspace }` with `name: "New name"` (parses with `workspaceResponse`), the stored name
  and `updated_at` change, and the next `GET` returns the new name. The same name as now also gives `200`.
- Negative: an invalid name (per `renameWorkspaceRequest`: empty, whitespace only, 81 code points, control
  character), a missing `name`, an unknown key or a body that is not JSON gives `400 validation_failed`
  with `details` and changes nothing.

**AC-8: Delete (`DELETE /api/workspaces/:workspaceId`)**

- Given the owner of an organization workspace named "Training team" with an admin, a viewer and two
  pending invitations, when they send `{ "confirmName": "Training team" }` (also `"  Training team  "`,
  since `confirmName` is trimmed by `workspaceNameSchema`), then the response is `204` with no body, and the
  workspace row, all its memberships and all its invitations are gone; the former members' next
  `GET /api/workspaces/:workspaceId` gives `404 workspace_not_found` and their `GET /api/workspaces` no longer
  lists it. Other workspaces and the users are unchanged.
- Negative: `confirmName` that differs in any character, including case (`"training team"`), gives
  `400 confirmation_mismatch` and deletes nothing; a missing body, a missing `confirmName`, an invalid name
  or an unknown key gives `400 validation_failed`.

**AC-9: Leave (`POST /api/workspaces/:workspaceId/leave`)**

- Given an admin, an editor or a viewer of an organization workspace, when they call leave, then the response
  is `204`, their membership is gone, the workspace and the other memberships are unchanged, and their next
  `GET /api/workspaces/:workspaceId` gives `404 workspace_not_found`.
- Negative: the owner of an organization workspace gets `409 owner_cannot_leave` and stays owner; the owner
  of a personal workspace gets `403 forbidden` (AC-5); a non-member gets `404 workspace_not_found` (AC-3).
- The route needs no body; a body, if sent, is ignored.

**AC-10: Transfer ownership (`POST /api/workspaces/:workspaceId/transfer`)**

- Given the owner O of an organization workspace and a member M (admin, editor or viewer), when O sends
  `{ "userId": M }`, then the response is `200 { workspace }` with `role: "admin"` and `owner.id` = M (parses
  with `workspaceResponse`); in the database M's membership role is `owner`, O's is `admin`,
  `workspaces.owner_user_id` = M, and the workspace has exactly one `owner` membership.
- Afterwards M can rename, transfer and delete, and O gets `403 forbidden` on rename, transfer and delete and
  `204` on leave.
- The demotion, promotion and `owner_user_id` update run in one synchronous transaction: when the promotion
  fails (test seam: a repository stub that throws after the demotion), nothing is changed and the response
  is `500 internal_error`.
- Negative: a UUID of a user who is not a member (an existing user, and an unknown UUID) gives
  `404 member_not_found`; O's own id gives `409 cannot_modify_self`; `userId: "abc"`, a missing `userId` or
  an unknown key gives `400 validation_failed`. In each case nothing changes.

### Members

**AC-11: List members (`GET /api/workspaces/:workspaceId/members`)**

- Given an organization workspace with owner "Zoe" and members "bob", "Alice" and "Carl", when any member
  calls the route, then the response is `200` with `Cache-Control: no-store` and
  `{ members: [Zoe, Alice, bob, Carl] }`: the owner first, then by display name case-insensitively, ties by
  `joinedAt` then `userId`. Each item has `userId`, `displayName`, `email`, `role` and `joinedAt`
  (the membership's `created_at`, ISO 8601 UTC), and the body parses with `memberListResponse`.
- Pending invitations and users of other workspaces never appear.

**AC-12: Change a member's role (`PATCH /api/workspaces/:workspaceId/members/:userId`)**

- Given an owner or an admin, when they send `{ "role": "admin" | "editor" | "viewer" }` for another
  non-owner member, then the response is `200 { member }` (parses with `memberResponse`) with the new role,
  and the stored role changes. Setting the current role again gives `200` and changes nothing. An admin may
  change another admin's role.
- Negative: target is the owner gives `403 cannot_modify_owner`, also when the caller is the owner
  (the owner check comes before the self check); target is the caller (an admin) gives
  `409 cannot_modify_self`; a `:userId` that is not a member of this workspace, or is not a UUID, gives
  `404 member_not_found`; `role: "owner"`, any other role value, a missing `role` or an unknown key gives
  `400 validation_failed`. In each case nothing changes.

**AC-13: Remove a member (`DELETE /api/workspaces/:workspaceId/members/:userId`)**

- Given an owner or an admin, when they remove another non-owner member (an admin may remove another admin),
  then the response is `204` and that membership is gone; nothing else changes.
- Negative: same rules as AC-12 for the target: owner gives `403 cannot_modify_owner`, the caller gives
  `409 cannot_modify_self` (they use leave), a non-member or non-UUID `:userId` gives `404 member_not_found`.

**AC-14: Changes apply on the next request**

- Given an admin A who has loaded the workspace, when the owner changes A to `viewer`, then A's next
  `PATCH .../members/:userId` gives `403 forbidden` and A's next `GET /api/workspaces/:workspaceId` shows
  `role: "viewer"`, with the same session cookie.
- Given a viewer V, when V is removed, then V's next call to any route of the sub-router gives
  `404 workspace_not_found` and `GET /api/workspaces` no longer lists the workspace, with the same session.
- Given a viewer promoted to admin, when they next call `PATCH .../members/:userId`, then it is allowed.

**AC-15: Logging**

- Given the #20 integration suites, when their log lines are captured, then no line contains an email address
  or a workspace name; workspace events carry ids only (request id, user id, workspace id).

## API contract examples

All examples use `W` = `6f1c2a7e-1b2c-4d3e-8f90-0a1b2c3d4e5f` (organization workspace "Training team"),
owner `O` = `0193f0b2-0000-4000-8000-000000000001` ("Ada"), member `M` = `0193f0b2-0000-4000-8000-000000000002`.
State-changing requests carry `Origin: <PUBLIC_ORIGIN>` and the session cookie.

`GET /api/workspaces/W` as the admin, `200`, `Cache-Control: no-store`:

```json
{
  "workspace": {
    "id": "6f1c2a7e-1b2c-4d3e-8f90-0a1b2c3d4e5f",
    "name": "Training team",
    "kind": "organization",
    "role": "admin",
    "memberCount": 4,
    "owner": { "id": "0193f0b2-0000-4000-8000-000000000001", "displayName": "Ada" },
    "createdAt": "2026-12-19T10:00:00.000Z"
  }
}
```

`PATCH /api/workspaces/W` request `{ "name": "  New name  " }`, `200` with the object above, `name: "New name"`,
`role: "owner"`.

`DELETE /api/workspaces/W` request `{ "confirmName": "Training team" }`, `204` with no body.
Request `{ "confirmName": "training team" }`, `400`:

```json
{ "error": { "code": "confirmation_mismatch", "message": "<fixed text, no name or id>" } }
```

`POST /api/workspaces/W/transfer` request `{ "userId": "0193f0b2-0000-4000-8000-000000000002" }`, `200`:
`{ "workspace": { ..., "role": "admin", "owner": { "id": "0193f0b2-0000-4000-8000-000000000002", "displayName": "<M>" } } }`.

`POST /api/workspaces/W/leave` with no body, `204`; as the owner, `409`:

```json
{ "error": { "code": "owner_cannot_leave", "message": "<fixed text>" } }
```

`GET /api/workspaces/W/members`, `200`, `Cache-Control: no-store`:

```json
{
  "members": [
    { "userId": "0193f0b2-...-01", "displayName": "Zoe", "email": "zoe@example.test", "role": "owner", "joinedAt": "2026-12-19T10:00:00.000Z" },
    { "userId": "0193f0b2-...-03", "displayName": "Alice", "email": "alice@example.test", "role": "editor", "joinedAt": "2026-12-19T10:05:00.000Z" },
    { "userId": "0193f0b2-...-02", "displayName": "bob", "email": "bob@example.test", "role": "viewer", "joinedAt": "2026-12-19T10:04:00.000Z" },
    { "userId": "0193f0b2-...-04", "displayName": "Carl", "email": "carl@example.test", "role": "admin", "joinedAt": "2026-12-19T10:06:00.000Z" }
  ]
}
```

`PATCH /api/workspaces/W/members/M` request `{ "role": "editor" }`, `200`:

```json
{ "member": { "userId": "0193f0b2-0000-4000-8000-000000000002", "displayName": "bob", "email": "bob@example.test", "role": "editor", "joinedAt": "2026-12-19T10:04:00.000Z" } }
```

`DELETE /api/workspaces/W/members/M`, `204` with no body.

Errors (no `details` unless `validation_failed`):

```json
{ "error": { "code": "workspace_not_found", "message": "<fixed text>" } }
{ "error": { "code": "forbidden", "message": "Forbidden." } }
{ "error": { "code": "member_not_found", "message": "<fixed text>" } }
{ "error": { "code": "cannot_modify_owner", "message": "<fixed text>" } }
{ "error": { "code": "cannot_modify_self", "message": "<fixed text>" } }
{ "error": { "code": "validation_failed", "message": "Request is invalid.", "details": [{ "path": "name", "message": "Workspace name is required." }] } }
```

## BDD Scenarios

```gherkin
Feature: Error classes for the six workspace codes (AC-1)

  Scenario Outline: Each error class maps to its fixed status and body
    Given ErrorStatus in apps/server/src/errors.ts includes 409
    And a handler that throws <class>
    When mapError maps it
    Then the response status is <status>
    And the body is { error: { code: "<code>", message } } with no details
    And the body parses with the shared ApiError schema
    And the message names no workspace, user, email or id

    Examples:
      | class                     | code                  | status |
      | WorkspaceNotFoundError    | workspace_not_found   | 404    |
      | MemberNotFoundError       | member_not_found      | 404    |
      | ConfirmationMismatchError | confirmation_mismatch | 400    |
      | CannotModifyOwnerError    | cannot_modify_owner   | 403    |
      | OwnerCannotLeaveError     | owner_cannot_leave    | 409    |
      | CannotModifySelfError     | cannot_modify_self    | 409    |
      | ForbiddenError            | forbidden             | 403    |
```

```gherkin
Feature: requireWorkspace guard and workspace sub-router (AC-2)

  Scenario: The guard module exports requireWorkspace
    Given apps/server/src/workspaces/require-workspace.ts
    When it is imported
    Then it exports requireWorkspace(action: WorkspaceAction)

  Scenario: The guard sets the workspace and role from one indexed query
    Given a signed-in editor of organization workspace W
    When they call GET /api/workspaces/W
    Then the guard runs after requireUser
    And the workspace and the caller's membership are loaded in one indexed query
    And c.var.workspace is { id, name, kind, ownerUserId } of W
    And c.var.role is "editor"
    And nothing is read from or stored in the session

  Scenario: A later feature registers a route through the registration hook
    Given a test route registered through the exported sub-router registration hook with one action
    When the app is created
    Then the test route is mounted under /api/workspaces/:workspaceId
    And requireUser and the membership load run before its handler

  Scenario: Every sub-router route declares exactly one action
    Given the sub-router
    When its routes are inspected
    Then each route declares exactly one WorkspaceAction

  Scenario: Order of checks, 401 before 404
    Given no session
    When POST /api/workspaces/<unknown UUID>/transfer is called with a valid Origin
    Then the response is 401 unauthenticated

  Scenario: Order of checks, origin before 401
    Given no session
    When PATCH /api/workspaces/W is called with a foreign Origin
    Then the response is 403 origin_rejected

  Scenario: Order of checks, 404 before 403
    Given a signed-in non-member of W
    When they call PATCH /api/workspaces/W with an invalid body
    Then the response is 404 workspace_not_found

  Scenario: Order of checks, 403 before 400
    Given a signed-in viewer of W
    When they call PATCH /api/workspaces/W with body { "name": "" }
    Then the response is 403 forbidden

  Scenario: Order of checks, 400 before route rules
    Given the owner of W
    When they call PATCH /api/workspaces/W/members/abc with body { "role": "owner" }
    Then the response is 400 validation_failed

  Scenario: A non-UUID userId is a route rule, not a 400
    Given the owner of W
    When they call PATCH /api/workspaces/W/members/abc with body { "role": "viewer" }
    Then the response is 404 member_not_found

  Scenario: A role that allows the action runs the handler
    Given an admin of W
    When they call GET /api/workspaces/W/members
    Then can("admin", "members.view", "organization") is true
    And the handler runs and the response is 200

  Scenario: A role that does not allow the action is refused before any other read or write
    Given an editor of W
    When they call DELETE /api/workspaces/W/members/<viewer id>
    Then the response is 403 forbidden
    And nothing is read beyond the membership
    And nothing is written
```

```gherkin
Feature: Non-members, unknown and malformed ids get 404 (AC-3)

  Background:
    Given an existing organization workspace W with an owner, an admin, a viewer and one pending invitation
    And a signed-in user N who is not a member of W
    And the walked routes are enumerated from the app's route table, including the test route of AC-2

  Scenario: The walk finds at least the eight routes of this story
    When the routes under /api/workspaces/:workspaceId are enumerated
    Then the walk finds at least 8 routes
    And the walk fails if it finds fewer than 8

  Scenario: A non-member gets 404 on every route
    When N calls every walked route for W, each with a valid body and a valid Origin
    Then every response is 404 workspace_not_found
    And W, its memberships and its invitations are unchanged

  Scenario Outline: Unknown and malformed ids get the same 404 on every route
    When N calls every walked route with workspace id <id>
    Then every response is 404 workspace_not_found

    Examples:
      | id                                   |
      | an unknown UUID                      |
      | abc                                  |
      | the uppercase form of W's id         |
      | an id of 200 characters              |
      | another user's personal workspace id |

  Scenario: Non-member and unknown id answers are indistinguishable
    When N calls GET /api/workspaces/W
    And N calls GET /api/workspaces/<unknown UUID>
    Then both responses have the same status, the same body and the same headers apart from X-Request-Id

  Scenario: No session gives 401 on every walked route
    Given no session cookie
    When every walked route is called for W with a valid Origin
    Then every response is 401 unauthenticated

  Scenario Outline: A state-changing route with a bad Origin is rejected
    Given N's session
    When every state-changing walked route is called for W with <origin>
    Then every response is 403 origin_rejected

    Examples:
      | origin           |
      | a foreign Origin |
      | no Origin header |
```

```gherkin
Feature: Role matrix per route (AC-4)

  Background:
    Given a fresh organization workspace W with an owner, an admin, an editor and a viewer for each case

  Scenario Outline: Each role gets the matrix answer for each route
    When the <caller> calls <route>
    Then the response is <answer>
    And when the answer is 403 forbidden, nothing has changed

    Examples:
      | route                                     | caller | answer                 |
      | GET /api/workspaces/W                     | owner  | 200                    |
      | GET /api/workspaces/W                     | admin  | 200                    |
      | GET /api/workspaces/W                     | editor | 200                    |
      | GET /api/workspaces/W                     | viewer | 200                    |
      | PATCH /api/workspaces/W                   | owner  | 200                    |
      | PATCH /api/workspaces/W                   | admin  | 403 forbidden          |
      | PATCH /api/workspaces/W                   | editor | 403 forbidden          |
      | PATCH /api/workspaces/W                   | viewer | 403 forbidden          |
      | DELETE /api/workspaces/W                  | owner  | 204                    |
      | DELETE /api/workspaces/W                  | admin  | 403 forbidden          |
      | DELETE /api/workspaces/W                  | editor | 403 forbidden          |
      | DELETE /api/workspaces/W                  | viewer | 403 forbidden          |
      | POST /api/workspaces/W/transfer           | owner  | 200                    |
      | POST /api/workspaces/W/transfer           | admin  | 403 forbidden          |
      | POST /api/workspaces/W/transfer           | editor | 403 forbidden          |
      | POST /api/workspaces/W/transfer           | viewer | 403 forbidden          |
      | POST /api/workspaces/W/leave              | owner  | 409 owner_cannot_leave |
      | POST /api/workspaces/W/leave              | admin  | 204                    |
      | POST /api/workspaces/W/leave              | editor | 204                    |
      | POST /api/workspaces/W/leave              | viewer | 204                    |
      | GET /api/workspaces/W/members             | owner  | 200                    |
      | GET /api/workspaces/W/members             | admin  | 200                    |
      | GET /api/workspaces/W/members             | editor | 200                    |
      | GET /api/workspaces/W/members             | viewer | 200                    |
      | PATCH /api/workspaces/W/members/<viewer>  | owner  | 200                    |
      | PATCH /api/workspaces/W/members/<viewer>  | admin  | 200                    |
      | PATCH /api/workspaces/W/members/<viewer>  | editor | 403 forbidden          |
      | PATCH /api/workspaces/W/members/<editor>  | viewer | 403 forbidden          |
      | DELETE /api/workspaces/W/members/<viewer> | owner  | 204                    |
      | DELETE /api/workspaces/W/members/<viewer> | admin  | 204                    |
      | DELETE /api/workspaces/W/members/<viewer> | editor | 403 forbidden          |
      | DELETE /api/workspaces/W/members/<editor> | viewer | 403 forbidden          |

  Scenario: 403 comes before body validation
    When the editor calls PATCH /api/workspaces/W/members/<viewer> with body { "role": "owner" }
    Then the response is 403 forbidden, not 400
```

```gherkin
Feature: Personal workspace refusals (AC-5)

  Background:
    Given user P's personal workspace PW named "Personal"

  Scenario Outline: Management routes are refused on a personal workspace
    When P calls <route> with <body>
    Then the response is 403 forbidden
    And PW and P's owner membership are unchanged

    Examples:
      | route                                   | body                          |
      | PATCH /api/workspaces/PW                | { "name": "Renamed" }         |
      | DELETE /api/workspaces/PW               | { "confirmName": "Personal" } |
      | POST /api/workspaces/PW/transfer        | { "userId": "<any UUID>" }    |
      | POST /api/workspaces/PW/leave           | none                          |
      | PATCH /api/workspaces/PW/members/<P>    | { "role": "viewer" }          |
      | PATCH /api/workspaces/PW/members/<UUID> | { "role": "viewer" }          |
      | DELETE /api/workspaces/PW/members/<P>   | none                          |
      | DELETE /api/workspaces/PW/members/<UUID> | none                         |

  Scenario: Read routes are allowed on a personal workspace
    When P calls GET /api/workspaces/PW
    Then the response is 200
    When P calls GET /api/workspaces/PW/members
    Then the response is 200
    And members lists only P with role "owner"
```

```gherkin
Feature: Read a workspace (AC-6)

  Scenario: A member reads the workspace
    Given an admin of organization workspace W
    When they call GET /api/workspaces/W
    Then the response is 200 with Cache-Control: no-store
    And the body parses with workspaceResponse
    And it has id, name, kind, role "admin", memberCount, owner { id, displayName } and createdAt
    And the values equal those of W in the admin's GET /api/workspaces

  Scenario Outline: Former members and non-members get 404
    Given <caller> of W
    When they call GET /api/workspaces/W
    Then the response is 404 workspace_not_found

    Examples:
      | caller                       |
      | a viewer who was removed     |
      | an editor who left           |
      | a signed-in non-member       |

  Scenario: No session gives 401
    Given no session cookie
    When GET /api/workspaces/W is called
    Then the response is 401 unauthenticated
```

```gherkin
Feature: Rename a workspace (AC-7)

  Background:
    Given the owner of organization workspace W named "Training team"

  Scenario: The owner renames with a padded name
    When they send PATCH /api/workspaces/W with { "name": "  New name  " }
    Then the response is 200 and the body parses with workspaceResponse
    And workspace.name is "New name"
    And the stored name is "New name"
    And the stored updated_at has changed
    And the next GET /api/workspaces/W returns name "New name"

  Scenario: Renaming to the current name succeeds
    When they send PATCH /api/workspaces/W with { "name": "Training team" }
    Then the response is 200

  Scenario Outline: Invalid bodies are refused
    When they send PATCH /api/workspaces/W with <body>
    Then the response is 400 validation_failed with details
    And the stored name and updated_at are unchanged

    Examples:
      | body                                    |
      | { "name": "" }                          |
      | { "name": "   " }                       |
      | { "name": "<81 code points>" }          |
      | { "name": "Bad\u0007name" }             |
      | {}                                      |
      | { "name": "Ok", "extra": 1 }            |
      | not JSON                                |
```

```gherkin
Feature: Delete a workspace (AC-8)

  Background:
    Given the owner of organization workspace W named "Training team"
    And W has an admin, a viewer and two pending invitations
    And another workspace X with its own members

  Scenario Outline: The owner deletes with the exact name
    When they send DELETE /api/workspaces/W with { "confirmName": "<confirm>" }
    Then the response is 204 with no body
    And the workspace row of W is gone
    And all memberships of W are gone
    And all invitations of W are gone
    And the admin's next GET /api/workspaces/W gives 404 workspace_not_found
    And the admin's GET /api/workspaces no longer lists W
    And X, its memberships and all users are unchanged

    Examples:
      | confirm             |
      | Training team       |
      |   Training team     |

  Scenario: A confirmName differing in case is refused
    When they send DELETE /api/workspaces/W with { "confirmName": "training team" }
    Then the response is 400 confirmation_mismatch
    And nothing is deleted

  Scenario Outline: Invalid delete bodies are refused
    When they send DELETE /api/workspaces/W with <body>
    Then the response is 400 validation_failed
    And nothing is deleted

    Examples:
      | body                                              |
      | no body                                           |
      | {}                                                |
      | { "confirmName": "" }                             |
      | { "confirmName": "Training team", "extra": true } |
```

```gherkin
Feature: Leave a workspace (AC-9)

  Scenario Outline: A non-owner member leaves
    Given the <role> of organization workspace W
    When they call POST /api/workspaces/W/leave with no body
    Then the response is 204
    And their membership is gone
    And W and the other memberships are unchanged
    And their next GET /api/workspaces/W gives 404 workspace_not_found

    Examples:
      | role   |
      | admin  |
      | editor |
      | viewer |

  Scenario: A body sent to leave is ignored
    Given the viewer of W
    When they call POST /api/workspaces/W/leave with { "anything": 1 }
    Then the response is 204

  Scenario: The owner of an organization workspace cannot leave
    Given the owner of W
    When they call POST /api/workspaces/W/leave
    Then the response is 409 owner_cannot_leave
    And they are still the owner

  Scenario: The owner of a personal workspace cannot leave
    Given the owner of personal workspace PW
    When they call POST /api/workspaces/PW/leave
    Then the response is 403 forbidden

  Scenario: A non-member cannot leave
    Given a signed-in non-member of W
    When they call POST /api/workspaces/W/leave
    Then the response is 404 workspace_not_found
```

```gherkin
Feature: Transfer ownership (AC-10)

  Background:
    Given owner O of organization workspace W

  Scenario Outline: The owner transfers to a member
    Given M is the <role> of W
    When O sends POST /api/workspaces/W/transfer with { "userId": "<M>" }
    Then the response is 200 and the body parses with workspaceResponse
    And workspace.role is "admin" and workspace.owner.id is M
    And M's stored membership role is "owner"
    And O's stored membership role is "admin"
    And workspaces.owner_user_id is M
    And W has exactly one "owner" membership

    Examples:
      | role   |
      | admin  |
      | editor |
      | viewer |

  Scenario: Rights follow the new owner
    Given O has transferred W to M
    Then M gets 200 on rename, 200 on transfer and 204 on delete
    And O gets 403 forbidden on rename, transfer and delete
    And O gets 204 on leave

  Scenario: A failed promotion rolls the transfer back
    Given a repository stub that throws after the demotion
    When O sends POST /api/workspaces/W/transfer with { "userId": "<M>" }
    Then the response is 500 internal_error
    And O is still owner, M keeps their role and workspaces.owner_user_id is O

  Scenario Outline: Invalid targets are refused
    When O sends POST /api/workspaces/W/transfer with <body>
    Then the response is <answer>
    And nothing changes

    Examples:
      | body                                       | answer                 |
      | { "userId": "<existing non-member user>" } | 404 member_not_found   |
      | { "userId": "<unknown UUID>" }             | 404 member_not_found   |
      | { "userId": "<O>" }                        | 409 cannot_modify_self |
      | { "userId": "abc" }                        | 400 validation_failed  |
      | {}                                         | 400 validation_failed  |
      | { "userId": "<M>", "extra": 1 }            | 400 validation_failed  |
```

```gherkin
Feature: List members (AC-11)

  Background:
    Given organization workspace W with owner "Zoe" and members "bob", "Alice" and "Carl"
    And W has a pending invitation for another email
    And another workspace X with its own members

  Scenario: Any member lists members in order
    When any member of W calls GET /api/workspaces/W/members
    Then the response is 200 with Cache-Control: no-store
    And the body parses with memberListResponse
    And members are in the order Zoe, Alice, bob, Carl
    And each item has userId, displayName, email, role and joinedAt
    And joinedAt is the membership's created_at in ISO 8601 UTC

  Scenario: Equal display names are ordered by joinedAt then userId
    Given two members of W both named "Sam" who joined at different times
    When a member calls GET /api/workspaces/W/members
    Then the earlier-joined "Sam" comes first
    And when joinedAt is equal, the lower userId comes first

  Scenario: Invitations and other workspaces' users never appear
    When a member calls GET /api/workspaces/W/members
    Then no item is the invited email
    And no item is a member of X only
```

```gherkin
Feature: Change a member's role (AC-12)

  Background:
    Given organization workspace W with owner O, admins A1 and A2, editor E and viewer V

  Scenario Outline: Owner or admin changes another non-owner member's role
    When <caller> sends PATCH /api/workspaces/W/members/<target> with { "role": "<role>" }
    Then the response is 200 and the body parses with memberResponse
    And member.role is "<role>"
    And the stored role of <target> is "<role>"

    Examples:
      | caller | target | role   |
      | O      | V      | editor |
      | A1     | V      | admin  |
      | A1     | A2     | viewer |

  Scenario: Setting the current role changes nothing
    When O sends PATCH /api/workspaces/W/members/E with { "role": "editor" }
    Then the response is 200
    And the stored membership of E is unchanged

  Scenario Outline: Protected and unknown targets are refused
    When <caller> sends PATCH /api/workspaces/W/members/<target> with { "role": "viewer" }
    Then the response is <answer>
    And nothing changes

    Examples:
      | caller | target                       | answer                  |
      | A1     | O                            | 403 cannot_modify_owner |
      | O      | O                            | 403 cannot_modify_owner |
      | A1     | A1                           | 409 cannot_modify_self  |
      | O      | <existing non-member user>   | 404 member_not_found    |
      | O      | <unknown UUID>               | 404 member_not_found    |
      | O      | abc                          | 404 member_not_found    |

  Scenario Outline: Invalid role bodies are refused
    When O sends PATCH /api/workspaces/W/members/V with <body>
    Then the response is 400 validation_failed
    And nothing changes

    Examples:
      | body                                |
      | { "role": "owner" }                 |
      | { "role": "superuser" }             |
      | {}                                  |
      | { "role": "editor", "extra": true } |
```

```gherkin
Feature: Remove a member (AC-13)

  Background:
    Given organization workspace W with owner O, admins A1 and A2, editor E and viewer V

  Scenario Outline: Owner or admin removes another non-owner member
    When <caller> sends DELETE /api/workspaces/W/members/<target>
    Then the response is 204
    And the membership of <target> in W is gone
    And every other membership, W itself and all users are unchanged

    Examples:
      | caller | target |
      | O      | V      |
      | A1     | E      |
      | A1     | A2     |

  Scenario Outline: Protected and unknown targets are refused
    When <caller> sends DELETE /api/workspaces/W/members/<target>
    Then the response is <answer>
    And nothing changes

    Examples:
      | caller | target                     | answer                  |
      | A1     | O                          | 403 cannot_modify_owner |
      | O      | O                          | 403 cannot_modify_owner |
      | A1     | A1                         | 409 cannot_modify_self  |
      | O      | <existing non-member user> | 404 member_not_found    |
      | O      | abc                        | 404 member_not_found    |
```

```gherkin
Feature: Changes apply on the next request (AC-14)

  Scenario: A demoted admin loses rights on the next request
    Given admin A of W has called GET /api/workspaces/W with session cookie S
    When the owner changes A to "viewer"
    Then A's next PATCH /api/workspaces/W/members/<viewer> with cookie S gives 403 forbidden
    And A's next GET /api/workspaces/W with cookie S shows role "viewer"

  Scenario: A removed viewer loses access on the next request
    Given viewer V of W with session cookie S
    When the owner removes V
    Then V's next call to any route of the sub-router with cookie S gives 404 workspace_not_found
    And V's GET /api/workspaces with cookie S no longer lists W

  Scenario: A promoted viewer gains rights on the next request
    Given viewer V of W with session cookie S
    When the owner changes V to "admin"
    Then V's next PATCH /api/workspaces/W/members/<editor> with cookie S is allowed with 200
```

```gherkin
Feature: Logging without emails or workspace names (AC-15)

  Scenario: Workspace events carry ids only
    Given the log lines of the #20 integration suites are captured
    When the suites run
    Then no log line contains an email address
    And no log line contains a workspace name
    And workspace events carry only request id, user id and workspace id
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Error classes and `mapError` (AC-1); `requireWorkspace` against a stubbed repository: 404 for no row, 403 via `can()`, sets `workspace`/`role` (AC-2); service rules for leave, transfer, change role, remove (owner check before self check, non-UUID `:userId`); member ordering comparator (AC-11) |
| **Unit Tests (Frontend)** | Not Applicable | Backend-only story; no UI |
| **API Integration Tests** | Required | `app.request` on a temp database: route walk (AC-3), role matrix (AC-4), personal refusals (AC-5), each route AC-6 to AC-13, next-request effect (AC-14), log capture (AC-15), transfer rollback seam (AC-10) |
| **E2E / Playwright Tests** | Not Applicable | No UI here; workspace journeys are #25 |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI |
| **Translations / i18n** | Not Applicable | API error messages are fixed English text, as for existing errors; the client localizes by `code` |
| **Role-Based / Authorization** | Required | Integration: the AC-4 matrix with a fresh fixture per case, personal-kind refusals (AC-5), non-member 404 indistinguishable from unknown id (AC-3), role changes on the next request (AC-14) |
| **Security (OWASP)** | Required | Integration: origin check on PATCH/DELETE/POST (AC-3); 401 before 404 before 403 before 400 (AC-2); strict bodies, unknown keys refused (AC-7, AC-8, AC-10, AC-12); no enumeration (AC-3 identical headers/body); no PII in error messages (AC-1) or logs (AC-15); transaction atomicity (AC-10) |

### Unit Tests (Backend)

- **What**: each new `AppError` subclass status/code/message and `mapError` output parsed with `ApiError`;
  `requireWorkspace` decision table (no row, role allowed, role refused, personal kind); service rules
  (owner before self, member not found, leave by owner, transfer to self); member sort.
- **Why**: AC-1, AC-2, AC-9 to AC-13.
- **Watch out for**: messages must be fixed text (no interpolation). Compare display names in code units
  after `toLowerCase()`, like `compareWorkspaces`, so the order does not depend on the host locale.

### API Integration Tests

- **What**: every scenario above, server `*.spec.ts` next to the routes, through `createApp` and `app.request`.
- **Why**: AC-2 to AC-15 are HTTP-level behavior.
- **Watch out for**: the route walk must enumerate `app.routes` (not a hard-coded list) and assert at least 8;
  send a valid `Origin` and a valid body per route so 404 is not masked by 403/400. AC-3 header equality:
  compare all headers except `X-Request-Id` (a refreshed `Set-Cookie` from `requireUser` must not differ).
  Uppercase id must still 404 (SQLite text comparison is case-sensitive; do not normalize the id).
  AC-10 rollback needs a seam to inject the repository (see Assumptions). AC-15: capture the logger
  (existing test logger pattern) and assert no fixture email or workspace name appears, including the
  `unhandled_error` line from the rollback test.

### Role-Based / Authorization

- **What**: AC-4 table row by row, AC-5 list, AC-14 sequences with the same cookie.
- **Why**: AC-2, AC-4, AC-5, AC-14.
- **Watch out for**: a fresh fixture per case (a successful DELETE or leave changes the state); the viewer
  caller on member routes targets the editor, not themselves.

### Security (OWASP)

- **What**: A01 (authorization per request, no session cache), A03 (strict Zod bodies, parameterized Drizzle
  queries), A04 (transfer atomicity), A09 (no PII in logs).
- **Why**: AC-2, AC-3, AC-10, AC-15.
- **Watch out for**: `403` must be returned before the body is parsed (AC-4); nothing beyond the membership
  is read on a refused request.

## Assumptions

- ASSUMPTION-1 (leave action, AC-2 vs AC-4/AC-9): `can('owner', 'workspace.leave', ...)` is false, so a leave
  route declaring `workspace.leave` would give the organization owner `403`, not the required `409`. The
  leave route therefore declares `workspace.view` (every member passes the guard), and the handler applies
  its own rules in order: personal kind gives `403 forbidden` (AC-5), role `owner` gives
  `409 owner_cannot_leave`, otherwise the membership is deleted. `can()` in `packages/shared` is unchanged.
- ASSUMPTION-2 (guard query, AC-2): a new lean repository method (for example
  `findMembership(workspaceId, userId)`) joins `workspaces` and `memberships` on the membership primary key
  and returns `{ id, name, kind, ownerUserId, role }`; it does not reuse `findForMember`, whose member-count
  subquery and user join are not needed by the guard. A malformed id is passed to the query as-is (no
  format pre-check needed) and simply finds no row.
- ASSUMPTION-3 (registration hook, AC-2): the hook is a `createApp` option (for example
  `registerWorkspaceRoutes?: (router) => void`) plus an exported function that #21 and #27 call; it runs
  before the sub-router is mounted, since a Hono sub-app's routes are copied when it is mounted (verify
  against the installed Hono version). The existing `registerRoutes` option stays for non-workspace routes.
- ASSUMPTION-4 (transfer rollback seam, AC-10): `createApp` gains an optional repository override (for
  example `workspaceRepository?: WorkspaceRepository`), and the transfer runs inside one
  `db.transaction` callback in which demotion, promotion and the `owner_user_id` update are separate
  repository calls (or steps) the stub can fail between. Demotion runs first so the
  `memberships_one_owner_unique` partial index is never violated.
- ASSUMPTION-5 (`:userId` check, AC-2/AC-12/AC-13): the handler validates `:userId` with the shared UUID
  schema after body validation; failure throws `MemberNotFoundError`. Target rules run in the order:
  not found, owner (`cannot_modify_owner`), self (`cannot_modify_self`).
- ASSUMPTION-6 (rename timestamps, AC-7): rename always sets `updated_at` to now, including when the name is
  unchanged; AC-7 only requires `200` for the same name. Role change to the same role writes nothing.
- ASSUMPTION-7 (delete body, AC-8): `DELETE /api/workspaces/:workspaceId` reads a JSON body; a missing body
  is reported as `validation_failed` (like the existing `POST /api/workspaces` JSON parse). `DELETE
  .../members/:userId` and `POST .../leave` never read the body.
- ASSUMPTION-8 (log events, AC-15): new info events, named like `workspace_created`
  (`workspace_renamed`, `workspace_deleted`, `workspace_transferred`, `workspace_left`,
  `member_role_changed`, `member_removed`), carry `requestId`, `userId`, `workspaceId` and, for member and
  transfer events, `targetUserId`. The request log's path contains only ids, which AC-15 allows.
- ASSUMPTION-9 (`Cache-Control`, AC-6/AC-11): `no-store` is set on the two `GET` routes the same way as on
  `GET /api/workspaces`, so it is present on success; error responses are not required to carry it.
- ASSUMPTION-10 (`AppEnv`, AC-2): `workspace` and `role` are added to `AppEnv.Variables`, documented as set
  by `requireWorkspace` only, like `user` and `session`.

## Open Questions

None. No approved criterion conflicts with the merged #19 code; the points above are implementation
choices the criteria leave open.

## Discovered Requirements

- The invitation routes of #21 must register through the AC-2 hook and extend the AC-3 walk count (the walk
  asserts at least eight routes, so it keeps passing as routes are added).
- No rate limit is defined for rename, transfer, role change or removal; the design lists limits only for
  create and invitations. Out of scope here; raise in a later hardening story if needed.
