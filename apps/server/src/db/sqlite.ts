import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export const IN_MEMORY_PATH = ':memory:';
const BUSY_TIMEOUT_MS = 5000;

/** Opens the SQLite database, creating the parent folder, and sets the connection pragmas. */
export function openSqlite(dbPath: string): Database.Database {
  if (dbPath !== IN_MEMORY_PATH) mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    sqlite.pragma('synchronous = NORMAL');
  } catch (error) {
    sqlite.close();
    throw error;
  }
  return sqlite;
}
