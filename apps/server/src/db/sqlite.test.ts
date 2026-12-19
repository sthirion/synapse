import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqlite } from './sqlite.js';

let tempDir: string;
let opened: Database.Database[];

function open(dbPath: string): Database.Database {
  const sqlite = openSqlite(dbPath);
  opened.push(sqlite);
  return sqlite;
}

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'synapse-sqlite-'));
  opened = [];
});

afterEach(() => {
  for (const sqlite of opened) if (sqlite.open) sqlite.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('openSqlite', () => {
  it('openSqlite on a file sets the four connection pragmas', () => {
    // Given
    const dbPath = path.join(tempDir, 'db.sqlite');

    // When
    const sqlite = open(dbPath);

    // Then
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(sqlite.pragma('synchronous', { simple: true })).toBe(1);
  });

  it('openSqlite with a missing parent folder creates the folder and the file', () => {
    // Given
    const dbPath = path.join(tempDir, 'nested', 'deeper', 'db.sqlite');

    // When
    open(dbPath);

    // Then
    expect(existsSync(dbPath)).toBe(true);
  });

  it('openSqlite on :memory: uses the memory journal and keeps foreign keys on', () => {
    // When
    const sqlite = open(':memory:');

    // Then
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('memory');
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('openSqlite enforces foreign keys on inserts', () => {
    // Given
    const sqlite = open(':memory:');
    sqlite.exec('CREATE TABLE parent (id TEXT PRIMARY KEY)');
    sqlite.exec('CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id))');

    // When
    const insert = () => sqlite.exec("INSERT INTO child (id, parent_id) VALUES ('c', 'missing')");

    // Then
    expect(insert).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('openSqlite when the parent path is a regular file throws', () => {
    // Given
    const blocker = path.join(tempDir, 'blocker');
    writeFileSync(blocker, 'x');

    // When
    const attempt = () => openSqlite(path.join(blocker, 'db.sqlite'));

    // Then
    expect(attempt).toThrow(
      expect.objectContaining({ code: expect.stringMatching(/^(ENOTDIR|EEXIST|ENOENT)$/) }),
    );
  });

  it('openSqlite when a pragma fails closes the handle and rethrows the error', () => {
    // Given
    const failure = new Error('pragma boom');
    const handles: Database.Database[] = [];
    const spy = vi.spyOn(BetterSqlite3.prototype, 'pragma').mockImplementation(function (
      this: Database.Database,
    ) {
      handles.push(this);
      throw failure;
    });

    // When
    let thrown: unknown;
    try {
      openSqlite(':memory:');
    } catch (error) {
      thrown = error;
    } finally {
      spy.mockRestore();
    }

    // Then
    expect(thrown).toBe(failure);
    expect(handles.map((handle) => handle.open)).toEqual([false]);
  });
});
