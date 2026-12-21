import type SqliteConnection from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

export type Database = BetterSQLite3Database<typeof schema>;

/** Wraps an open SQLite connection with Drizzle and the schema. */
export function createDatabase(sqlite: SqliteConnection.Database): Database {
  return drizzle(sqlite, { schema });
}
