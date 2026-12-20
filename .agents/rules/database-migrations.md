# Gunget database migrations and verification

Follow [AGENTS.md](../../AGENTS.md) §3 and the global production-safety and database-quality skills. These instructions describe the workflow. They grant no execution or remote access.

## Before changes

- In read-only reviews inspect source, working changes and existing evidence only. Check `drizzle.config.ts`, `server/db/schema.ts`, versioned SQL under `server/db/migrations/`, matching snapshots and `meta/_journal.json`. Compare journal order and tracked, ignored and untracked files. Preserve pending work. Report discrepancies before generating or applying anything.
- Trace `package.json`, `scripts/migrate-database.mjs`, `scripts/check-db.mjs` and `resolveTargetDatabase` in `scripts/lib/schema-introspect.mjs`. Inspect flags and inherited targets without printing credentials. An explicit URL can override normal selection. The local default can fall back to `file:local.db`, which may hold real work.

## Authorised local schema work

- `pnpm db:generate` writes migration artefacts. Review SQL, journal, snapshots, constraints, data preservation and rollback implications together. Never silently regenerate history or substitute an ad hoc sync script.
- Only against a verified disposable SQLite target, exercise clean creation and representative upgrades using `pnpm db:migrate` (writes), then `pnpm db:check` (schema inspection). Verify retained rows, relations, foreign keys, indexes and affected Drizzle queries and endpoint errors. Keep seeding, copying data and legacy reconciliation separate. Do not treat local success as cloud evidence.

## Remote boundary

No automatic cloud queries, comparisons, exports or migrations. Obtain explicit scope for remote inspection separately from writes. A dry run may still connect. Remote commands, environment confirmations and historical permissions confer no approval. Production migration requires Janis's explicit authorisation, verified target, fresh verified backup, isolated recovery acceptance and a reviewed rollback plan. Stop on uncertainty.
