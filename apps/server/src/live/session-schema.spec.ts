import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sessionContentSnapshot, sessionState } from '@synapse/shared';
import type { SessionContentSnapshot, SessionState } from '@synapse/shared';
import type Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../db/database.js';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from '../db/migrate.js';
import { sessions } from '../db/schema.js';
import { openSqlite } from '../db/sqlite.js';

const NOW = 1_700_000_000_000;
const PREVIOUS_MIGRATION = '0003_same_arachne';
const SESSION_MIGRATION = '0004_flashy_bulldozer';
const SESSION_TABLES = ['sessions', 'participants', 'responses', 'session_images'];

type Row = Record<string, string | number | null>;

let tempDir: string;
let sqlite: Database.Database;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-session-schema-'));
  sqlite = openSqlite(':memory:');
});

afterEach(() => {
  if (sqlite.open) sqlite.close();
  rmSync(tempDir, { recursive: true, force: true });
});

/** A migrations folder holding the journal entries up to and including `tag`. */
function migrationsUpTo(tag: string): string {
  const folder = path.join(tempDir, tag);
  mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    readFileSync(path.join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === tag);
  const entries = journal.entries.slice(0, last + 1);
  for (const entry of entries) {
    cpSync(
      path.join(DEFAULT_MIGRATIONS_FOLDER, `${entry.tag}.sql`),
      path.join(folder, `${entry.tag}.sql`),
    );
  }
  writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );
  return folder;
}

function insert(table: string, row: Row): void {
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    )
    .run(...Object.values(row));
}

const stamps = { created_at: NOW, updated_at: NOW };

const addUser = (id: string): void =>
  insert('users', { id, email: `${id}@example.com`, display_name: id, ...stamps });
const addWorkspace = (id: string, owner: string): void =>
  insert('workspaces', { id, name: id, kind: 'organization', owner_user_id: owner, ...stamps });
const addPresentation = (id: string, workspace: string): void =>
  insert('presentations', {
    id,
    workspace_id: workspace,
    title: id,
    title_search: id,
    ...stamps,
  });
const addImage = (id: string, workspace: string): void =>
  insert('images', {
    id,
    workspace_id: workspace,
    sha256: `sha-${id}`,
    width: 10,
    height: 10,
    bytes: 100,
    created_at: NOW,
  });
const addSession = (id: string, values: Row = {}): void =>
  insert('sessions', {
    id,
    workspace_id: 'w1',
    mode: 'live',
    status: 'lobby',
    title: 'Team day',
    content_snapshot: '{}',
    state: '{}',
    started_at: NOW,
    ...values,
  });
const addParticipant = (id: string, session: string, values: Row = {}): void =>
  insert('participants', {
    id,
    session_id: session,
    nickname: id,
    nickname_key: id,
    token_hash: `token-${id}`,
    status: 'active',
    joined_at: NOW,
    ...values,
  });
const addResponse = (id: string, session: string, participant: string, slide = 'slide-1'): void =>
  insert('responses', {
    id,
    session_id: session,
    slide_id: slide,
    participant_id: participant,
    payload: '{}',
    submitted_at: NOW,
    updated_at: NOW,
  });
const addSessionImage = (session: string, image: string): void =>
  insert('session_images', { session_id: session, image_id: image });

/** The first column of every row, sorted. */
const column = (sql: string): unknown[] => sqlite.prepare(sql).pluck().all().sort();

const failsWith = (code: string, message?: string): unknown =>
  expect.objectContaining({
    code,
    ...(message === undefined ? {} : { message: expect.stringContaining(message) }),
  });
const CHECK = 'SQLITE_CONSTRAINT_CHECK';
const UNIQUE = 'SQLITE_CONSTRAINT_UNIQUE';
const FOREIGN_KEY = 'SQLITE_CONSTRAINT_FOREIGNKEY';

/** `[name, nullable]` in table order. */
const columnsOf = (table: string): [string, boolean][] =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[]).map(
    (info) => [info.name, info.notnull === 0],
  );

const primaryKeyOf = (table: string): string[] =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; pk: number }[])
    .filter((info) => info.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((info) => info.name);

const foreignKeysOf = (table: string): string[] =>
  (
    sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
      table: string;
      from: string;
      on_delete: string;
    }[]
  )
    .map((key) => `${key.from} -> ${key.table} ${key.on_delete}`)
    .sort();

/** Every declared index (not the primary key's own), with its columns and partial predicate. */
function indexesOf(table: string): Record<string, unknown> {
  const list = sqlite.prepare(`PRAGMA index_list(${table})`).all() as {
    name: string;
    unique: number;
    origin: string;
    partial: number;
  }[];
  return Object.fromEntries(
    list
      .filter((index) => index.origin !== 'pk')
      .map((index) => {
        const columns = (
          sqlite.prepare(`PRAGMA index_info(${index.name})`).all() as { name: string }[]
        ).map((info) => info.name);
        const sql = sqlite
          .prepare('SELECT sql FROM sqlite_master WHERE name = ?')
          .pluck()
          .get(index.name) as string;
        const where = index.partial ? sql.slice(sql.indexOf(' WHERE ') + 7) : null;
        return [index.name, { unique: index.unique === 1, columns, where }];
      }),
  );
}

const plain = (...columns: string[]) => ({ unique: false, columns, where: null });
const unique = (...columns: string[]) => ({ unique: true, columns, where: null });
const uniqueWhileActive = (...columns: string[]) => ({
  unique: true,
  columns,
  where: `"sessions"."status" != 'ended'`,
});

/** `later` lists the `responses` columns that migrations after the session one add. */
function expectSessionSchema(later: [string, boolean][] = []): void {
  expect(columnsOf('sessions')).toEqual([
    ['id', false],
    ['workspace_id', false],
    ['presentation_id', true],
    ['host_user_id', true],
    ['mode', false],
    ['status', false],
    ['join_code', true],
    ['title', false],
    ['content_snapshot', false],
    ['state', false],
    ['display_token_hash', true],
    ['started_at', false],
    ['ended_at', true],
    ['ended_reason', true],
  ]);
  expect(columnsOf('participants')).toEqual([
    ['id', false],
    ['session_id', false],
    ['nickname', false],
    ['nickname_key', false],
    ['token_hash', false],
    ['status', false],
    ['joined_at', false],
    ['removed_at', true],
  ]);
  expect(columnsOf('responses')).toEqual([
    ['id', false],
    ['session_id', false],
    ['slide_id', false],
    ['participant_id', false],
    ['payload', false],
    ['score', true],
    ['submitted_at', false],
    ['updated_at', false],
    ...later,
  ]);
  expect(columnsOf('session_images')).toEqual([
    ['session_id', false],
    ['image_id', false],
  ]);

  expect(SESSION_TABLES.map(primaryKeyOf)).toEqual([
    ['id'],
    ['id'],
    ['id'],
    ['session_id', 'image_id'],
  ]);

  expect(foreignKeysOf('sessions')).toEqual([
    'host_user_id -> users SET NULL',
    'presentation_id -> presentations SET NULL',
    'workspace_id -> workspaces CASCADE',
  ]);
  expect(foreignKeysOf('participants')).toEqual(['session_id -> sessions CASCADE']);
  expect(foreignKeysOf('responses')).toEqual([
    'participant_id -> participants CASCADE',
    'session_id -> sessions CASCADE',
  ]);
  expect(foreignKeysOf('session_images')).toEqual([
    'image_id -> images CASCADE',
    'session_id -> sessions CASCADE',
  ]);

  expect(indexesOf('sessions')).toEqual({
    sessions_active_join_code_unique: uniqueWhileActive('join_code'),
    sessions_active_presentation_unique: uniqueWhileActive('presentation_id'),
    sessions_workspace_status_idx: plain('workspace_id', 'status'),
    sessions_presentation_id_idx: plain('presentation_id'),
    sessions_host_user_id_idx: plain('host_user_id'),
  });
  expect(indexesOf('participants')).toEqual({
    participants_token_hash_unique: unique('token_hash'),
    participants_session_nickname_unique: unique('session_id', 'nickname_key'),
    participants_session_status_idx: plain('session_id', 'status'),
  });
  expect(indexesOf('responses')).toEqual({
    responses_participant_slide_unique: unique('participant_id', 'slide_id'),
    responses_session_slide_idx: plain('session_id', 'slide_id'),
  });
  expect(indexesOf('session_images')).toEqual({
    session_images_image_id_idx: plain('image_id'),
  });
}

describe('session tables migration (AC-9)', () => {
  it('creates the four tables with their columns, keys and indexes on an empty database', () => {
    // Given
    // an empty database

    // When
    runMigrations(sqlite);

    // Then
    expectSessionSchema([['response_ms', true]]);
  });

  it('applies to a database at 0003_same_arachne with rows and leaves every row unchanged', () => {
    // Given
    runMigrations(sqlite, migrationsUpTo(PREVIOUS_MIGRATION));
    addUser('u1');
    addWorkspace('w1', 'u1');
    insert('memberships', { workspace_id: 'w1', user_id: 'u1', role: 'owner', ...stamps });
    insert('invitations', {
      id: 'inv1',
      workspace_id: 'w1',
      email: 'bo@example.com',
      role: 'editor',
      token_hash: 'hash',
      expires_at: NOW,
      created_at: NOW,
    });
    insert('auth_sessions', {
      id: 'as1',
      user_id: 'u1',
      token: 'token',
      expires_at: NOW,
      ...stamps,
    });
    insert('auth_identities', {
      id: 'ai1',
      user_id: 'u1',
      provider_id: 'credential',
      account_id: 'u1',
      ...stamps,
    });
    insert('auth_verifications', {
      id: 'av1',
      identifier: 'u1',
      value: 'v',
      expires_at: NOW,
      ...stamps,
    });
    insert('auth_rate_limits', { id: 'rl1', key: 'k', count: 1, last_request: NOW });
    addPresentation('p1', 'w1');
    addImage('i1', 'w1');
    insert('slides', {
      id: 's1',
      presentation_id: 'p1',
      position: 0,
      type: 'content',
      config: '{"title":"Hello"}',
      config_version: 1,
      ready: 1,
      image_id: 'i1',
      ...stamps,
    });
    const tables = column(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'",
    ) as string[];
    const rows = () =>
      tables.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all()]);
    const before = rows();
    expect(before.filter(([, found]) => found?.length !== 1)).toEqual([]);
    expect(tables).not.toContain('sessions');

    // When
    runMigrations(sqlite, migrationsUpTo(SESSION_MIGRATION));

    // Then
    expectSessionSchema();
    expect(rows()).toEqual(before);
  });

  it('stores content_snapshot and state that the shared schemas accept when read back', () => {
    // Given
    runMigrations(sqlite);
    addUser('u1');
    addWorkspace('w1', 'u1');
    const db = createDatabase(sqlite);
    const slideId = randomUUID();
    const snapshot: SessionContentSnapshot = {
      presentationTitle: 'Team day',
      slides: [
        {
          id: slideId,
          type: 'content',
          configVersion: 1,
          config: { title: 'Hello', body: 'Text' },
          notes: '',
          image: null,
        },
      ],
    };
    const state: SessionState = {
      seq: 0,
      slideIndex: -1,
      phase: 'idle',
      deadline: null,
      joinLocked: false,
      bannerVisible: true,
      blank: false,
      standings: 'hidden',
      slideStates: { [slideId]: { phase: 'closed', deadline: NOW } },
    };

    // When
    db.insert(sessions)
      .values({
        id: 'se1',
        workspaceId: 'w1',
        mode: 'live',
        status: 'lobby',
        title: 'Team day',
        contentSnapshot: snapshot,
        state,
        startedAt: new Date(NOW),
      })
      .run();
    const stored = db.select().from(sessions).where(eq(sessions.id, 'se1')).get();

    // Then
    expect(sessionContentSnapshot.parse(stored?.contentSnapshot)).toEqual(snapshot);
    expect(sessionState.parse(stored?.state)).toEqual(state);
  });
});

describe('response time migration (story 100 AC-7)', () => {
  const applied = () => column('SELECT hash FROM __drizzle_migrations');
  const rowsOf = (table: string) =>
    sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Row[];
  const typeOfResponseMs = () =>
    sqlite
      .prepare(
        "SELECT type, \"notnull\", dflt_value FROM pragma_table_info('responses') WHERE name = 'response_ms'",
      )
      .get();
  const NULLABLE_INTEGER = { type: 'INTEGER', notnull: 0, dflt_value: null };

  it('adds one nullable column to a database at 0004_flashy_bulldozer and changes no value', () => {
    // Given: a scored and an unscored answer of an active session
    runMigrations(sqlite, migrationsUpTo(SESSION_MIGRATION));
    addUser('u1');
    addWorkspace('w1', 'u1');
    addSession('se1', { status: 'live' });
    addParticipant('pa1', 'se1');
    addResponse('r1', 'se1', 'pa1', 'slide-1');
    addResponse('r2', 'se1', 'pa1', 'slide-2');
    sqlite.prepare("UPDATE responses SET score = 5 WHERE id = 'r2'").run();
    const tables = ['users', 'workspaces', 'sessions', 'participants', 'responses'];
    const before = tables.map(rowsOf);
    const earlier = applied();

    // When
    runMigrations(sqlite);

    // Then
    expect(applied()).toHaveLength(earlier.length + 1);
    expect(tables.map(rowsOf)).toEqual(
      before.map((rows, index) =>
        tables[index] === 'responses' ? rows.map((row) => ({ ...row, response_ms: null })) : rows,
      ),
    );
    expect(typeOfResponseMs()).toEqual(NULLABLE_INTEGER);
  });

  it('gives an empty database the nullable integer column', () => {
    // Given
    // an empty database

    // When
    runMigrations(sqlite);

    // Then
    expect(typeOfResponseMs()).toEqual(NULLABLE_INTEGER);
  });
});

describe('session table rules', () => {
  beforeEach(() => {
    runMigrations(sqlite);
    addUser('owner');
    addUser('host');
    addWorkspace('w1', 'owner');
    addWorkspace('w2', 'owner');
    addPresentation('p1', 'w1');
    addPresentation('p2', 'w2');
    addImage('i1', 'w1');
    addImage('i2', 'w2');
  });

  describe('check constraints (AC-9)', () => {
    it.each<[string, () => void]>([
      ['sessions.status', () => addSession('bad', { status: 'paused' })],
      ['sessions.mode', () => addSession('bad', { mode: 'other' })],
      ['sessions.ended_reason', () => addSession('bad', { ended_reason: 'crash' })],
      [
        'participants.status',
        () => {
          addSession('se1');
          addParticipant('bad', 'se1', { status: 'banned' });
        },
      ],
    ])('refuses an unknown %s', (_name, attempt) => {
      // Given
      // a migrated database

      // When
      const act = attempt;

      // Then
      expect(act).toThrow(failsWith(CHECK));
    });

    it('accepts every documented enum value', () => {
      // Given
      // a migrated database

      // When
      addSession('lobby', { status: 'lobby' });
      addSession('live', { status: 'live', mode: 'self_paced' });
      for (const reason of ['host', 'host_absent', 'max_duration']) {
        addSession(reason, { status: 'ended', ended_reason: reason });
      }
      addParticipant('a', 'lobby', { status: 'active' });
      addParticipant('r', 'lobby', { status: 'removed' });

      // Then
      expect(column('SELECT id FROM sessions')).toHaveLength(5);
      expect(column('SELECT id FROM participants')).toEqual(['a', 'r']);
    });
  });

  describe('uniqueness (AC-10)', () => {
    it.each([
      ['join_code', '482913', 'lobby'],
      ['join_code', '482913', 'live'],
      ['presentation_id', 'p1', 'lobby'],
      ['presentation_id', 'p1', 'live'],
    ])(
      'refuses a second active session with the same %s (%s, first one %s) until the first ends',
      (name, value, status) => {
        // Given
        addSession('first', { status, [name]: value });

        // When
        const second = () => addSession('second', { [name]: value });

        // Then
        expect(second).toThrow(failsWith(UNIQUE, `sessions.${name}`));

        // When the first session has ended
        sqlite.prepare("UPDATE sessions SET status = 'ended' WHERE id = 'first'").run();
        second();

        // Then
        expect(column('SELECT id FROM sessions')).toEqual(['first', 'second']);
      },
    );

    it('allows two active sessions whose presentations were deleted', () => {
      // Given
      addPresentation('p1b', 'w1');
      addSession('first', { presentation_id: 'p1' });
      addSession('second', { presentation_id: 'p1b' });

      // When
      sqlite.prepare("DELETE FROM presentations WHERE id IN ('p1', 'p1b')").run();

      // Then
      expect(column('SELECT presentation_id FROM sessions')).toEqual([null, null]);
    });

    it.each(['active', 'removed'])(
      'refuses the nickname_key of an %s participant in the same session only',
      (status) => {
        // Given
        addSession('se1');
        addSession('se2');
        addParticipant('first', 'se1', { nickname_key: 'ada', status });

        // When
        const same = () => addParticipant('second', 'se1', { nickname_key: 'ada' });
        addParticipant('other', 'se2', { nickname_key: 'ada' });

        // Then
        expect(same).toThrow(failsWith(UNIQUE, 'participants.nickname_key'));
        expect(column('SELECT id FROM participants')).toEqual(['first', 'other']);
      },
    );

    it('refuses a token_hash that exists, even in another session', () => {
      // Given
      addSession('se1');
      addSession('se2');
      addParticipant('first', 'se1', { token_hash: 'same' });

      // When
      const attempt = () => addParticipant('second', 'se2', { token_hash: 'same' });

      // Then
      expect(attempt).toThrow(failsWith(UNIQUE, 'participants.token_hash'));
    });

    it('refuses a second answer of a participant for a slide and accepts another slide', () => {
      // Given
      addSession('se1');
      addParticipant('pa1', 'se1');
      addResponse('first', 'se1', 'pa1', 'slide-1');

      // When
      const again = () => addResponse('second', 'se1', 'pa1', 'slide-1');
      addResponse('next', 'se1', 'pa1', 'slide-2');

      // Then
      expect(again).toThrow(failsWith(UNIQUE, 'responses.participant_id'));
      expect(column('SELECT id FROM responses')).toEqual(['first', 'next']);
    });
  });

  describe('deletes (AC-11)', () => {
    /** A session with a participant, an answer and an image in each workspace. */
    beforeEach(() => {
      for (const n of ['1', '2']) {
        addSession(`se${n}`, {
          workspace_id: `w${n}`,
          presentation_id: `p${n}`,
          host_user_id: 'host',
        });
        addParticipant(`pa${n}`, `se${n}`);
        addResponse(`r${n}`, `se${n}`, `pa${n}`);
        addSessionImage(`se${n}`, `i${n}`);
      }
    });

    const sessionData = () => ({
      sessions: column('SELECT id FROM sessions'),
      participants: column('SELECT id FROM participants'),
      responses: column('SELECT id FROM responses'),
      sessionImages: column('SELECT session_id FROM session_images'),
    });
    const onlySecond = {
      sessions: ['se2'],
      participants: ['pa2'],
      responses: ['r2'],
      sessionImages: ['se2'],
    };

    it('deleting a workspace removes its session data and keeps the other workspace', () => {
      // Given
      // two workspaces with session data

      // When
      sqlite.prepare("DELETE FROM workspaces WHERE id = 'w1'").run();

      // Then
      expect(sessionData()).toEqual(onlySecond);
    });

    it('deleting a session removes its rows and keeps the images', () => {
      // Given
      // session se1 with a participant, an answer and an image

      // When
      sqlite.prepare("DELETE FROM sessions WHERE id = 'se1'").run();

      // Then
      expect(sessionData()).toEqual(onlySecond);
      expect(column('SELECT id FROM images')).toEqual(['i1', 'i2']);
    });

    it.each([
      ['presentation', "DELETE FROM presentations WHERE id = 'p1'", null, 'host'],
      ['host user', "DELETE FROM users WHERE id = 'host'", 'p1', null],
    ])(
      'deleting the %s keeps the session and nulls its reference',
      (_name, sql, presentationId, hostUserId) => {
        // Given
        // session se1 in a workspace owned by another user than the host

        // When
        sqlite.prepare(sql).run();

        // Then
        expect(
          sqlite
            .prepare("SELECT presentation_id, host_user_id FROM sessions WHERE id = 'se1'")
            .get(),
        ).toEqual({ presentation_id: presentationId, host_user_id: hostUserId });
        expect(column('SELECT id FROM participants')).toEqual(['pa1', 'pa2']);
      },
    );

    it.each<[string, () => void]>([
      ['participant', () => addParticipant('bad', 'ghost')],
      ['response', () => addResponse('bad', 'ghost', 'pa1', 'slide-9')],
      ['session image', () => addSessionImage('ghost', 'i1')],
    ])('refuses a %s for an unknown session with a foreign-key error', (_name, attempt) => {
      // Given
      // no session "ghost"

      // When
      const act = attempt;

      // Then
      expect(act).toThrow(failsWith(FOREIGN_KEY));
    });
  });
});
