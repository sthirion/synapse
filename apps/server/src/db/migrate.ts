import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

/** The package's `drizzle/` folder; resolves the same from `src/db` (tsx) and `dist/db` (built). */
export const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Applies pending migrations in one transaction; applied ones are skipped. Throws on failure. */
export function runMigrations(
  sqlite: Database.Database,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER,
): void {
  migrate(drizzle(sqlite), { migrationsFolder });
}
