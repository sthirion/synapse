# Product decisions

Decisions that shape the features and stories. Newest first. Dates in UTC.

## 2026-12-29: Sign-up code

- **Optional setting:** `SIGNUP_CODE` limits account creation. It is 12 to 100 characters without leading or
  trailing spaces; unset or empty means sign-up is open, and any other value stops the start. It is compared
  exactly (case-sensitive) in constant time, before any other sign-up work, and never logged.
- **Invitations replace the code:** a pending, unexpired invitation for the same address is enough, and a
  wrong code sent with it is ignored. So every host can still give people an account by inviting them.
- **Refused-code limit:** 10 refusals (missing codes included) per client IP in any rolling 15 minutes, then
  `429` for tries that need a code, also with the right one. The count is in memory; the library's sign-up
  limit does not see refused requests.
- **Not included:** personal codes, expiring codes and an admin page.

## 2026-12-28: Big screen, themes and the poll winner

- **The big screen is dark in both themes:** it carries the deep blue glow whatever the theme, because it
  runs in rooms with a projector. Only its sheets follow the system theme of the computer that shows it.
- **Text as large as fits:** the big screen starts with its largest text and steps down until nothing is cut
  off. The smallest step holds the longest texts a slide allows. An image keeps at least 240 units first.
- **The join page fills the screen:** before the start the big screen and the host view show the code and
  the QR code as large as they fit, for the back of the room.
- **"Most votes" only after the reveal:** the winning option of a poll is marked on the big screen, phones
  and host view once the results are revealed, so that it does not sway voters. Ties are all marked, a poll
  without votes marks none, and the options keep their order.

## 2026-12-28: The leaderboard is a step of its own

- **"Next" shows it:** after a quiz question's results are revealed, "Next" shows the leaderboard and only
  the press after that moves on; after the last question the podium follows the leaderboard. As a separate
  button it was easy to miss. The host can still show and hide both by hand.
- **Only after a reveal:** a question skipped without a reveal goes straight to the next slide, because its
  answers give no points.
- **Not after polls:** a poll gives no points, so the standings would be the same as before it.
- **The web client decides the order:** the server's `next` command still moves to the next slide.

## 2026-12-28: Polls

- **No scores, time limit or weighting:** a poll asks what the room thinks, so there is no right answer to
  reward and no reason to reward speed. Weighted choices belong to ranking (see 2026-12-26). The type has
  no `score`, so polls do not change quiz standings.
- **Votes can change, not be withdrawn:** a vote can be changed until voting closes, because the discussion
  may change a mind, and only the latest one counts. A vote holds at least one option, so a participant
  who has voted stays among the voters unless the host removes them.
- **Percentages are of voters:** each percentage says how much of those who voted chose that option. With
  several choices they can therefore total more than 100.
- **Phones get results only at the reveal:** until then a phone is for voting, and the room watches the big
  screen. A display link, like the host, receives the results in every phase, also those of a hidden poll,
  and the poll's big screen only does not draw them. The server thus sends results to hosts and displays
  the same way for every slide type that takes answers. "Hide results until revealed" keeps them off the screen; it does not keep them secret from
  someone who holds the display link and reads its traffic.

## 2026-12-28: Quiz scoring and standings

- **Points:** a right answer earns 1000 points at once, falling in a straight line to 500 at the time
  limit. Speed counts, and a right answer at the last moment is still worth half.
- **Exact set only:** with several correct options, the chosen set must equal the correct one; there is no
  partial credit. One rule covers every question, and choosing every option cannot earn points unless all
  are correct.
- **Server time only:** the answer time runs from the first opening of the question to the arrival of the
  answer, both on the server's clock, so network delay counts. A phone's clock cannot be trusted, and the
  stored deadline also survives a restart.
- **What counts:** only revealed slides and active participants; no answer is 0. A question skipped without
  a reveal gives no points and totals leak nothing about it, and a removed participant leaves the
  standings as their answers leave the results.
- **Ranks:** equal totals share a rank and the next one is skipped, so equal points are an equal place.
  Within a rank the order is by summed answer time (a missing answer adds none), then nickname, so that the
  list is the same every time it is built.
- **Views:** the leaderboard shows the top 5 and the podium the top 3, short enough to read on a big
  screen. Both need the current slide to be a scored one with revealed results, and the podium needs it to
  be the last scored one, because it closes the quiz. Any navigation hides standings, so the slide the host moves to is what the room sees.
- **Correct options** reach phones and displays only at the reveal, so nobody can copy them from a phone or
  a screen. The host's pages have them throughout; the host's big screen leaves them out until the reveal.
- **Draft schema:** `responses` gains `response_ms`, the answer time, stored at intake beside `score` and
  `null` without a score or a time limit. It orders equal totals, and standings stay one query.

## 2026-12-26: First load test with 500 participants

`node e2e/load/live-load.mjs` (after `npm run build`) runs one session with 500 participants on the built
server. First run, all targets met:

- **Machine:** Intel Core Ultra 9 275HX, 24 cores, 31 GB, Windows_NT 10.0.26300 x64. The clients ran on the
  same machine as the server. These are not the numbers of the VPS.
- **Node:** v26.2.0 (newer than the supported 22 and 24).
- **Commit:** `7cdb2d3` plus uncommitted changes (the load script itself; the server code is that commit's).
- **Participants:** 500 joined and connected.
- **Slide change:** p50 12.5 ms, p95 16.0 ms, maximum 17.8 ms (target p95 at most 1000 ms: met).
- **Ack time:** p50 26.1 ms, p95 42.1 ms (design target 300 ms: met).
- **Answers:** 500 acknowledged and 500 stored, spread 1505 ms (target at most 2000 ms: met).
- **Errors:** none.
- **Deviation from the live engine design and tasks:** an ack p95 over 300 ms is reported as "missed" and
  does not fail the run.

## 2026-12-26: Weighted voting belongs to ranking

- **Ranking** (a later feature) includes a "top 3" mode: a participant picks a first, second and third
  choice, worth 5, 3 and 1 points. Example: choosing a meeting day.
- **Polls** (first release) offer single and multiple choice only, without weighting.

## 2026-12-25: Live session engine

- **Session model:** starting a session copies the presentation's slides into the session, so later edits
  never change it. A presentation has at most one active (not ended) session
  (`409 session_already_active`). Only its host, the member who started it and still has `session.run`,
  controls it.
- **Full-state sync:** on connect and on each change of the session state, every client on the Socket.IO
  namespace `/live` gets the whole `state` view for its role (host, display or participant). Participant
  lists, counts, results and feedback are separate events. Each state has a `seq` number: a client ignores
  only a lower one and applies an equal one. A state change is stored before it is sent, and missed events
  are not replayed: a reconnect gets the current view. That covers a reload, a dropped connection and a
  server restart, after which the active sessions are restored before the port opens.
- **Cookies per role:** the host uses the sign-in cookie. A participant holds `synapse_p_<sessionId>` and a
  display `synapse_d_<sessionId>`: HttpOnly, `SameSite=Lax`, `Secure` in production, valid 9 hours. The
  server stores only hashes of the participant and display tokens. A new display link replaces the old
  one and disconnects the displays.
- **Removal rule:** a removed participant's phone is disconnected, and that browser cannot join,
  reconnect, answer or load the session's images again. Their nickname stays reserved, their answers
  leave the results, and they no longer count toward the limit. The host undoes it with "Restore". Known
  limit: a person can join again from another device or browser with another nickname; the answer to that
  is "Lock joining".
- **Limits:**
  - A session ends after 30 minutes without a connected host (counted anew from a server restart) and,
    at the latest, 8 hours after its start. Both are checked every minute.
  - 500 active participants per session; `SESSION_MAX_PARTICIPANTS` can lower it.
  - 30 failed tries (unknown code) per client IP in any rolling 60 seconds, shared by code lookups and
    joins. Display link exchanges have their own counter with the same limit. The counters are in memory.
  - No limit on connections per IP, because a whole room often shares one address. Each socket is limited
    to 20 messages per second.
- **Deployment:**
  - nginx must pass WebSocket upgrades (`Upgrade` and `Connection` headers) for `/socket.io/`.
  - nginx must overwrite `X-Forwarded-For` with the client address. The server takes the client IP only
    from a header with a single address; in production, requests without one share one limit.
  - The service must be stopped with `SIGTERM` and given more than 10 seconds before it is killed. A clean
    stop stores the waiting answers, ends no session and takes at most 10 seconds.
- **Schema:** the draft schema below is updated in place with the four shipped session tables:
  `sessions`, `participants`, `responses` and `session_images`.

## 2026-12-24: Presentation editor and library

- **Draft and ready slides:** each slide type has a lenient `draftConfig` (shapes and maximum lengths,
  enforced on every save) and a complete `config` that marks a slide ready. Incomplete slides always
  save; only starting a session needs ready slides. An image needs alt text unless it
  is marked decorative, enforced through readiness (`image_alt_required`), never by refusing a save.
  `content` title and body are kept as typed: no trim on save (line endings are normalised to `\n` and
  other control characters removed).
- **Presentation versioning:** one integer `version` per presentation. Every change (rename, slide add,
  update, delete, duplicate, reorder) sends `If-Match: <version>` and increments it. A missing header
  is `428 version_required`; a stale one is `409 version_conflict` with who changed it and when.
  Archive and restore also increment the version but take no `If-Match`. The editor sends one operation
  at a time and shows a conflict dialog with Reload; there is no merge and no co-editing.
- **Image cleanup:** only orphaned image files are removed (no slide uses them and no registered
  reference provider claims them), by the hourly cleanup, 24 hours after upload at the earliest
  (uploading or copying the same file into the workspace again restarts that period). Presentations and
  slides never expire: they are removed only by a permanent delete from the archive or by deleting the
  workspace. A permanent delete removes the presentation and its slides, not the image files; the
  images no slide uses any more become orphans and the hourly cleanup removes them. It removes a
  deleted workspace's folder too. Duplicates share images in a workspace; a copy to another workspace
  copies the files (workspaces never share files).
- **Data folder:** `DATA_DIR` holds the images (`DATA_DIR/images/<workspaceId>/<imageId>.webp`). The
  default is `apps/server/data` outside production. It is required in production, where it must point
  to the persistent volume.
- **Schema:** the draft schema below is updated in place. The `presentations` and `slides` lines list
  the shipped columns, and an `images` line is added.

## 2026-12-22: Workspaces and members

- **Schema refinements:** the draft schema below is updated in place. `workspaces` gains
  `owner_user_id` (cascade on user delete) and `updated_at`, with at most one personal workspace per
  owner. `memberships` gains `created_at` (shown as `joinedAt`) and `updated_at`, with primary key
  (`workspace_id`, `user_id`) and one `owner` membership per workspace. `invitations` gains `id`,
  `invited_by_user_id` (set to null when that user is deleted) and `created_at`, with a lowercased
  `email`, unique (`workspace_id`, `email`) and a unique `token_hash`.
- **Single transferable owner:** every workspace has exactly one owner, held by both `owner_user_id`
  and the `owner` membership and changed only in one transaction. Transfer makes the previous owner an
  admin. The owner cannot leave. Account deletion is refused while the user owns an organization
  workspace with other members (pending invitations do not count); solo organization workspaces and the
  personal workspace are deleted with the account.
- **Role matrix:** the 9-action by 4-role table of the shared `can(role, action, kind)` for organization
  workspaces. The personal workspace is an exception: `members.manage`, `workspace.rename`,
  `workspace.transfer`, `workspace.delete` and `workspace.leave` are false for every role. Admins may
  change and remove other admins. Members are hosts who collaborate on content; the audience joins
  sessions without an account and is never a member. (The leave route itself is guarded by
  `workspace.view`; the service enforces the owner and personal rules.)
- **Workspace in the URL:** `/w/:workspaceId/...` in the web and `/api/workspaces/:workspaceId/...` in
  the API; no active workspace in the session. The last-used workspace is kept per browser in
  `localStorage` under `synapse.lastWorkspaceId` (like `synapse.theme`) and ignored when the user is no
  longer a member. Non-members, unknown and malformed ids all get `404 workspace_not_found`.
- **Invitations:** 256-bit tokens stored as SHA-256 hashes, valid 7 days, single use, replaced by a
  re-invite or resend. The token is the credential for preview and decline. The invite verification
  callback returns a new invitee to `/invite/<token>` in the browser that opens the link; the
  verification mail sent on sign-in does not (known limitation). Tokens are redacted from request logs.
- **Why not the auth library's organization plugin:** it allows several owners, keeps an active
  organization in the session and has no personal workspace, which conflicts with a single transferable
  owner, the workspace in the URL and a personal workspace for every user.
- **Per-IP limits and the proxy:** the auth and invitation limits read `X-Forwarded-For`
  only when it holds a single address, and rely on the deployment proxy overwriting it. Open: no
  answer to whether the proxy does so is recorded in the repository (story 21, Non-blocking
  question 7); confirm at deployment.

## 2026-12-22: Accounts and sign-in

- **Library:** better-auth with the Drizzle adapter on SQLite. Hosts sign in with email and password
  and must verify their email. The password hash lives in `auth_identities`, not on `users`, so
  Google and Microsoft sign-in can add identities later. The auth tables are `users`,
  `auth_sessions`, `auth_identities`, `auth_verifications` and `auth_rate_limits` (see the draft
  schema below).
- **Password rules (NIST SP 800-63B):** 15 to 128 code points after NFKC normalisation; refused when
  on the bundled common-password list or when it equals a context word (the product name, or words
  from the email or display name); checked against the Have I Been Pwned range API, which fails open
  (an outage never blocks a sign-up) and sends only a 5-character hash prefix; no composition rules.
- **Change email:** two links. An approve link goes to the current address, then a verify link goes
  to the new address; the email changes only after both.
- **MFA:** later, not in the first release.

## 2026-12-18: Stack follows Pantry Pal

- Same patterns as Pantry Pal: Hono on `@hono/node-server`, Drizzle ORM with drizzle-kit migrations,
  better-sqlite3, Zod, React 19 + Vite, react-router, TanStack Query, plain CSS theme files, Vitest,
  Playwright, GitHub Actions CI.
- Node: develop on 24, support 22 and 24 (CI runs both). The server runs Node 22 and is upgraded to
  24 in early 2027.
- Internationalisation from the start: i18next, every UI string in translation files, English first.
- Node workspace layout, not .NET-style names: `apps/server` (`@synapse/server`), `apps/web`
  (`@synapse/web`), `packages/shared` (`@synapse/shared`), `e2e` (`@synapse/e2e`).
- Deployment is not part of the platform foundation; it comes once a feature is worth deploying.

## 2026-12-18: Product scope and model

- **Product:** synapse is an interactive presentation app. Hosts build presentations and run them
  live; the audience joins from a phone with a code and answers. Quizzes are the first activity
  type, not the only one.
- **Mixed presentations:** a presentation is an ordered list of slides, and each slide has a type
  (quiz question, poll, word cloud, and so on). One session can mix types. A new activity type adds
  a slide type (shared Zod schemas for its config and response payload, a scoring or aggregation
  module, and its UI), not a new database table or session flow.
- **Hosts have accounts, the audience does not:** hosts sign up with email and password and verify
  their email. Google and Microsoft sign-in come later. Participants join a session with a code and
  a nickname only, and belong to that session, not to an account.
- **Workspaces:** every user has a personal workspace. Organizations can create a shared workspace
  and invite members with roles (owner, admin, editor, viewer).
- **Sessions snapshot their content:** starting a session copies the presentation, so editing it
  later never changes a running session or its results.
- **Storage:** SQLite behind a repository layer; slide config and response payload stored as JSON
  validated per slide type. Live session state is held in memory while it runs and every response
  is persisted.

### First release

1. Accounts and sign-in
2. Workspaces and members
3. Presentation editor and library
4. Live session engine (join code, QR code and link, lobby, reconnect, presenter controls,
   presenter / audience / big-screen views)
5. Quiz slides (time-based scoring, leaderboard, podium)
6. Poll slides

### Later

Word cloud, open-ended, scales and NPS, ranking, audience Q&A, content slides, more slide types,
results history and export, self-paced mode, branding, AI-assisted creation. Out of scope for now:
recurring check-ins, third-party integrations, plans and billing.

### Draft schema

```text
users            id, email, display_name, email_verified, image, created_at, updated_at
auth_sessions    id, user_id, token, expires_at, ip_address, user_agent, created_at, updated_at
                 (sessions of signed-in hosts, not the live presentation `sessions` below)
auth_identities  id, user_id, provider_id, account_id, password (hash), token and scope columns,
                 created_at, updated_at (credential identity only for now)
auth_verifications  id, identifier, value, expires_at, created_at, updated_at
                 (one-time tokens: verify email, reset password, change email)
auth_rate_limits    id, key, count, last_request (request counters per key)
workspaces       id, name, kind (personal|organization), owner_user_id (cascade on user delete),
                 created_at, updated_at (at most one personal workspace per owner)
memberships      workspace_id, user_id, role (owner|admin|editor|viewer), created_at, updated_at
                 (primary key workspace_id + user_id; one owner membership per workspace)
invitations      id, workspace_id, email (lowercased), role (admin|editor|viewer), token_hash (unique),
                 invited_by_user_id (set null on user delete), expires_at, created_at
                 (unique workspace_id + email)
presentations    id, workspace_id (cascade on workspace delete), title, title_search, settings JSON,
                 version, created_by, updated_by (both set null on user delete), created_at,
                 updated_at, archived_at
slides           id, presentation_id (cascade on presentation delete), position, type, config JSON,
                 config_version, ready, notes, image_id (set null on image delete), image_alt,
                 image_decorative, created_at, updated_at
images           id, workspace_id (cascade on workspace delete), sha256, width, height, bytes,
                 created_by (set null on user delete), created_at (unique workspace_id + sha256)
sessions         id, workspace_id (cascade on workspace delete), presentation_id, host_user_id (both
                 set null on delete), mode (live|self_paced), status (lobby|live|ended), join_code,
                 title, content_snapshot JSON, state JSON, display_token_hash, started_at, ended_at,
                 ended_reason (host|host_absent|max_duration) (unique join_code and unique
                 presentation_id among sessions that have not ended)
participants     id, session_id (cascade on session delete), nickname, nickname_key, token_hash (unique),
                 status (active|removed), joined_at, removed_at (unique session_id + nickname_key)
responses        id, session_id, participant_id (both cascade on delete), slide_id (a slide of the
                 snapshot), payload JSON, score (nullable), response_ms (nullable), submitted_at, updated_at
                 (unique participant_id + slide_id)
session_images   session_id, image_id (both cascade on delete; primary key of the two; keeps the image
                 out of the cleanup)
```

## Repository

- Public repo `sthirion/synapse`; stories and bugs are GitHub Issues there.
- Never name or describe a competitor product in committed files, issues, PRs or commit messages.
  Competitor research lives in the gitignored `.private/` folder.

## Mailed links (2026-12-28)

- Opening a mailed link changes nothing, because mail scanners open links too and a link can be sent
  to someone who did not ask for it.
- A sign-up link leads to a page that asks for the account password; only then is the address
  verified and the visitor signed in. The link checks no password once the address is verified, and
  wrong passwords count against the sign-in lockout.
- An email change approval link leads to a page that names the new address and has a button. It works
  once. A new address that is already in use is answered like a free one: the current inbox gets the
  same approval mail, and approving it changes nothing.
- Pending approval and change-email verification links are stored as hashes, so a password reset,
  password change or email change discards them.
- The verification mail holds no display name: whoever signed up with the address typed it.
- Wrong current passwords (change password, delete account) lock that check like sign-in.
- A development server on a public origin needs its own `AUTH_SECRET` and the SMTP transport.
