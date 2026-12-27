import type { SessionContentSnapshot, SessionState } from '@synapse/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const timestamp = (name: string) => integer(name, { mode: 'timestamp_ms' });

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
});

export const authSessions = sqliteTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [index('auth_sessions_user_id_idx').on(table.userId)],
);

export const authIdentities = sqliteTable(
  'auth_identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    accountId: text('account_id').notNull(),
    password: text('password'),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [
    index('auth_identities_user_id_idx').on(table.userId),
    uniqueIndex('auth_identities_provider_account_unique').on(table.providerId, table.accountId),
  ],
);

export const authVerifications = sqliteTable(
  'auth_verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [index('auth_verifications_identifier_idx').on(table.identifier)],
);

export const authRateLimits = sqliteTable('auth_rate_limits', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: integer('last_request').notNull(),
});

export const workspaces = sqliteTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['personal', 'organization'] }).notNull(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [
    check('workspaces_kind_check', sql`${table.kind} IN ('personal', 'organization')`),
    uniqueIndex('workspaces_personal_owner_unique')
      .on(table.ownerUserId)
      .where(sql`${table.kind} = 'personal'`),
    index('workspaces_owner_user_id_idx').on(table.ownerUserId),
  ],
);

export const memberships = sqliteTable(
  'memberships',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'admin', 'editor', 'viewer'] }).notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    check('memberships_role_check', sql`${table.role} IN ('owner', 'admin', 'editor', 'viewer')`),
    index('memberships_user_id_idx').on(table.userId),
    uniqueIndex('memberships_one_owner_unique')
      .on(table.workspaceId)
      .where(sql`${table.role} = 'owner'`),
  ],
);

export const invitations = sqliteTable(
  'invitations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role', { enum: ['admin', 'editor', 'viewer'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull(),
  },
  (table) => [
    check('invitations_role_check', sql`${table.role} IN ('admin', 'editor', 'viewer')`),
    uniqueIndex('invitations_workspace_email_unique').on(table.workspaceId, table.email),
  ],
);

export const presentations = sqliteTable(
  'presentations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    titleSearch: text('title_search').notNull(),
    settings: text('settings', { mode: 'json' })
      .notNull()
      .default(sql`'{}'`),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    archivedAt: timestamp('archived_at'),
  },
  (table) => [
    index('presentations_workspace_archived_updated_idx').on(
      table.workspaceId,
      table.archivedAt,
      table.updatedAt,
    ),
  ],
);

export const images = sqliteTable(
  'images',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    sha256: text('sha256').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    bytes: integer('bytes').notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('images_workspace_sha256_unique').on(table.workspaceId, table.sha256),
    index('images_workspace_id_idx').on(table.workspaceId),
  ],
);

export const slides = sqliteTable(
  'slides',
  {
    id: text('id').primaryKey(),
    presentationId: text('presentation_id')
      .notNull()
      .references(() => presentations.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    type: text('type').notNull(),
    config: text('config', { mode: 'json' }).notNull(),
    configVersion: integer('config_version').notNull(),
    ready: integer('ready', { mode: 'boolean' }).notNull(),
    notes: text('notes').notNull().default(''),
    imageId: text('image_id').references(() => images.id, { onDelete: 'set null' }),
    imageAlt: text('image_alt').notNull().default(''),
    imageDecorative: integer('image_decorative', { mode: 'boolean' }).notNull().default(false),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [
    index('slides_presentation_position_idx').on(table.presentationId, table.position),
    index('slides_image_id_idx').on(table.imageId),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    presentationId: text('presentation_id').references(() => presentations.id, {
      onDelete: 'set null',
    }),
    hostUserId: text('host_user_id').references(() => users.id, { onDelete: 'set null' }),
    mode: text('mode', { enum: ['live', 'self_paced'] }).notNull(),
    status: text('status', { enum: ['lobby', 'live', 'ended'] }).notNull(),
    joinCode: text('join_code'),
    title: text('title').notNull(),
    contentSnapshot: text('content_snapshot', { mode: 'json' })
      .$type<SessionContentSnapshot>()
      .notNull(),
    state: text('state', { mode: 'json' }).$type<SessionState>().notNull(),
    displayTokenHash: text('display_token_hash'),
    startedAt: timestamp('started_at').notNull(),
    endedAt: timestamp('ended_at'),
    endedReason: text('ended_reason', { enum: ['host', 'host_absent', 'max_duration'] }),
  },
  (table) => [
    check('sessions_mode_check', sql`${table.mode} IN ('live', 'self_paced')`),
    check('sessions_status_check', sql`${table.status} IN ('lobby', 'live', 'ended')`),
    check(
      'sessions_ended_reason_check',
      sql`${table.endedReason} IN ('host', 'host_absent', 'max_duration')`,
    ),
    uniqueIndex('sessions_active_join_code_unique')
      .on(table.joinCode)
      .where(sql`${table.status} != 'ended'`),
    uniqueIndex('sessions_active_presentation_unique')
      .on(table.presentationId)
      .where(sql`${table.status} != 'ended'`),
    index('sessions_workspace_status_idx').on(table.workspaceId, table.status),
    index('sessions_presentation_id_idx').on(table.presentationId),
    index('sessions_host_user_id_idx').on(table.hostUserId),
  ],
);

export const participants = sqliteTable(
  'participants',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    nickname: text('nickname').notNull(),
    nicknameKey: text('nickname_key').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    status: text('status', { enum: ['active', 'removed'] }).notNull(),
    joinedAt: timestamp('joined_at').notNull(),
    removedAt: timestamp('removed_at'),
  },
  (table) => [
    check('participants_status_check', sql`${table.status} IN ('active', 'removed')`),
    uniqueIndex('participants_session_nickname_unique').on(table.sessionId, table.nicknameKey),
    index('participants_session_status_idx').on(table.sessionId, table.status),
  ],
);

export const responses = sqliteTable(
  'responses',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** A slide id of the session's snapshot; the slide itself may be gone, so no foreign key. */
    slideId: text('slide_id').notNull(),
    participantId: text('participant_id')
      .notNull()
      .references(() => participants.id, { onDelete: 'cascade' }),
    payload: text('payload', { mode: 'json' }).notNull(),
    score: integer('score'),
    /** The server-measured answer time of a scored, timed slide. */
    responseMs: integer('response_ms'),
    submittedAt: timestamp('submitted_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('responses_participant_slide_unique').on(table.participantId, table.slideId),
    index('responses_session_slide_idx').on(table.sessionId, table.slideId),
  ],
);

/** The images a session's snapshot shows; a row keeps its image out of the cleanup. */
export const sessionImages = sqliteTable(
  'session_images',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    imageId: text('image_id')
      .notNull()
      .references(() => images.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.imageId] }),
    index('session_images_image_id_idx').on(table.imageId),
  ],
);
