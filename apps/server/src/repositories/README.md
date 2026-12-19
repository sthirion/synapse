# Repositories

Repositories are the only code that reads or writes the database.

## Layering

- Routes call services, services call repositories.
- Only `repositories/` and `db/` import `drizzle-orm`, `better-sqlite3` or `src/db/*`. The one
  exception is `server.ts`, which wires up startup through `db/sqlite` and `db/migrate`.
- Routes and services never see SQL, a table object or a database handle.

## Conventions

- **Ids**: a text primary key named `id`, generated in the repository with `crypto.randomUUID()`. The
  client never supplies it.
- **Timestamps**: `INTEGER` milliseconds since the epoch, UTC, in the columns `created_at` and
  `updated_at`.
- **Names**: SQL columns are snake_case; the TypeScript properties are camelCase.
- **JSON columns**: stored as `TEXT`, validated with the owning Zod schema (for slides, the slide-type
  registry) on write and on read. A read that fails validation throws; it never returns partial data.

## Migration workflow

1. Change `src/db/schema.ts`.
2. Run `npm run db:generate -w apps/server`.
3. Commit the generated SQL and `drizzle/meta` together.

A migration is never edited after it reaches `main`; add a new one instead. Pending migrations are
applied at startup, before the server listens, and each is applied once.
