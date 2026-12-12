import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkDatabaseSchema } from './check-db.mjs'
import {
  getAuthoritativeSchema,
  loadSchemaFromDrizzleSnapshot,
  resolveTargetDatabase,
} from './lib/schema-introspect.mjs'

/**
 * Explicit historical baseline boundary.
 * Neither `--adopt-baseline` nor `--upgrade-legacy` may mark or reconcile migrations
 * beyond this boundary; all subsequent forward migrations (`0002+`) must execute through
 * the normal journal-driven versioned migration path.
 */
export const BASELINE_MIGRATION_TAGS = Object.freeze([
  '0000_futuristic_iron_monger',
  '0001_consolidate_schema_hardening',
])
export const CURRENT_BASELINE_TAG = '0001_consolidate_schema_hardening'
export const BASELINE_SNAPSHOT_FILE = '0001_snapshot.json'

const DEFAULT_MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations')
const INTERNAL_TABLE_PREFIXES = ['sqlite_', '_litestream_', '__drizzle_']

/**
 * Loads ordered versioned migrations from Drizzle's authoritative `meta/_journal.json`.
 */
export function loadDrizzleJournal(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const journalPath = path.join(migrationsDir, 'meta', '_journal.json')
  if (!fs.existsSync(journalPath)) {
    throw new Error(`Drizzle-migrationsjournal saknas: ${journalPath}`)
  }

  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
  const entries = Array.isArray(journal.entries) ? [...journal.entries] : []
  entries.sort((a, b) => Number(a.idx) - Number(b.idx))

  return entries.map((entry) => {
    const filePath = path.join(migrationsDir, `${entry.tag}.sql`)
    if (!fs.existsSync(filePath)) {
      throw new Error(`SQL-migrationsfil saknas för journalpost "${entry.tag}": ${filePath}`)
    }
    return {
      idx: Number(entry.idx),
      tag: String(entry.tag),
      when: Number(entry.when || 0),
      filePath,
    }
  })
}

/**
 * Splits Drizzle-generated SQL strictly on Drizzle's official `--> statement-breakpoint` marker,
 * preserving SQL comments, quoted strings, and semicolons inside string literals.
 */
export function splitDrizzleSqlStatements(rawSql) {
  return rawSql
    .split('--> statement-breakpoint')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
}

function resolveBaselineSchema(migrationsDir, overrideBaselineTables) {
  if (overrideBaselineTables) return overrideBaselineTables
  const snapshotPath = path.join(migrationsDir, 'meta', BASELINE_SNAPSHOT_FILE)
  if (!fs.existsSync(snapshotPath)) {
    throw new Error(`Baseline-snapshot saknas: ${snapshotPath}`)
  }
  return loadSchemaFromDrizzleSnapshot(snapshotPath)
}

async function ensureMigrationsTable(executor) {
  await executor.execute(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at NUMERIC
    )
  `)
}

async function getRecordedMigrations(client) {
  const existsRes = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
  )
  if (existsRes.rows.length === 0) return { hasTrackingTable: false, recorded: new Set() }
  const rowsRes = await client.execute('SELECT hash FROM "__drizzle_migrations" ORDER BY id ASC')
  return {
    hasTrackingTable: true,
    recorded: new Set(rowsRes.rows.map((r) => String(r.hash))),
  }
}

async function getApplicationTables(client) {
  const res = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
  return res.rows
    .map((r) => String(r.name))
    .filter((name) => !INTERNAL_TABLE_PREFIXES.some((prefix) => name.startsWith(prefix)))
}

function formatSchemaProblems(check) {
  return [
    ...check.missingTables.map((t) => `saknad tabell: ${t}`),
    ...check.missingColumns.map((c) => `saknad kolumn: ${c}`),
    ...check.incompatibleColumns.map((c) => `inkompatibel kolumn: ${c}`),
    ...check.missingUniqueConstraints.map((u) => `saknad UNIQUE: ${u}`),
    ...check.missingForeignKeys.map((f) => `saknad FK: ${f}`),
    ...check.incompatibleForeignKeys.map((f) => `inkompatibel FK: ${f}`),
    ...check.missingIndexes.map((i) => `saknat index: ${i}`),
    ...check.incompatibleIndexes.map((i) => `inkompatibelt index: ${i}`),
  ]
}

/**
 * Applies a single versioned SQL migration atomically inside a libSQL write transaction
 * together with its `__drizzle_migrations` tracking record.
 * If any statement fails, the entire transaction rolls back and tracking is untouched.
 */
async function applySqlMigrationAtomically(client, migration) {
  const rawSql = fs.readFileSync(migration.filePath, 'utf8')
  const statements = splitDrizzleSqlStatements(rawSql)

  const tx = await client.transaction('write')
  try {
    await ensureMigrationsTable(tx)
    for (const stmt of statements) {
      await tx.execute(stmt)
    }
    await tx.execute({
      sql: 'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
      args: [migration.tag, Date.now()],
    })
    await tx.commit()
  } catch (err) {
    try {
      await tx.rollback()
    } catch {
      // Ignore rollback error if transaction was already aborted by SQLite
    }
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`Migrering "${migration.tag}" misslyckades och rullades tillbaka: ${reason}`, {
      cause: err,
    })
  }
}

/**
 * Authoritative Drizzle journal-driven migration runner.
 *
 * Modes:
 * - Normal (default): Applies pending journaled SQL migrations atomically in order.
 * - `adoptBaselineOnly`: Verifies structural compatibility against the historical baseline
 *   snapshot (`meta/0001_snapshot.json`) FIRST, then records ONLY `BASELINE_MIGRATION_TAGS`
 *   (`0000`, `0001`) in `__drizzle_migrations`. Subsequent forward migrations (`0002+`)
 *   remain pending so data-only or future structural migrations are never silently skipped.
 * - `upgradeLegacy`: Reconciles a pre-journal legacy database ONLY up to the historical
 *   baseline (`meta/0001_snapshot.json`) inside a single write transaction, verifies
 *   baseline compatibility, records ONLY `BASELINE_MIGRATION_TAGS`, and then executes any
 *   subsequent forward journaled migrations (`0002+`) atomically in order.
 */
export async function migrateDatabase(
  client,
  {
    silent = false,
    dryRun = false,
    adoptBaselineOnly = false,
    upgradeLegacy = false,
    verifySchema = true,
    migrationsDir = DEFAULT_MIGRATIONS_DIR,
    expectedTables = getAuthoritativeSchema(),
    baselineTables = undefined,
    onLegacyStep = undefined,
  } = {},
) {
  const log = (...args) => {
    if (!silent) console.log(...args)
  }

  const journalEntries = loadDrizzleJournal(migrationsDir)
  const baselineTagSet = new Set(BASELINE_MIGRATION_TAGS)
  const baselineEntries = journalEntries.filter((e) => baselineTagSet.has(e.tag))
  const forwardEntries = journalEntries.filter((e) => !baselineTagSet.has(e.tag))

  // MODE 1: Explicit baseline adoption (STRICTLY bounded to BASELINE_MIGRATION_TAGS: 0000 & 0001)
  if (adoptBaselineOnly) {
    const resolvedBaseline = resolveBaselineSchema(migrationsDir, baselineTables)
    const verification = await checkDatabaseSchema(client, { expectedTables: resolvedBaseline })
    if (!verification.ok) {
      const reasons = formatSchemaProblems(verification)
      throw new Error(
        `Baseline-adoption nekad: databasen är inte kompatibel med etablerad baseline (${CURRENT_BASELINE_TAG}): ${reasons.slice(0, 6).join('; ')}${reasons.length > 6 ? ` ... (+${reasons.length - 6} till)` : ''}.`,
      )
    }

    const { recorded } = await getRecordedMigrations(client)
    const missingBaselineTags = baselineEntries
      .map((e) => e.tag)
      .filter((tag) => !recorded.has(tag))

    if (!dryRun && missingBaselineTags.length > 0) {
      const tx = await client.transaction('write')
      try {
        await ensureMigrationsTable(tx)
        for (const tag of missingBaselineTags) {
          await tx.execute({
            sql: 'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
            args: [tag, Date.now()],
          })
          recorded.add(tag)
        }
        await tx.commit()
      } catch (err) {
        try {
          await tx.rollback()
        } catch {
          // Ignore rollback error
        }
        throw err
      }
    }

    const pendingForwardMigrations = forwardEntries
      .map((e) => e.tag)
      .filter((tag) => !recorded.has(tag))

    return {
      mode: 'adopt-baseline',
      tablesChecked: resolvedBaseline.length,
      tablesCreated: [],
      columnsAdded: [],
      sqlMigrationsApplied: [],
      pendingForwardMigrations,
      baselineAdopted: missingBaselineTags.length > 0,
      verified: true,
    }
  }

  const appTables = await getApplicationTables(client)
  const { hasTrackingTable, recorded } = await getRecordedMigrations(client)

  // MODE 2: Explicit legacy upgrade (reconciles ONLY up to 0001_snapshot.json inside a transaction,
  // then executes all subsequent forward migrations 0002+ through the normal journal path)
  if (upgradeLegacy) {
    const resolvedBaseline = resolveBaselineSchema(migrationsDir, baselineTables)
    const existingSet = new Set(appTables)
    const tablesCreated = []
    const columnsAdded = []

    // Pre-plan all additive baseline DDL statements (validating NOT NULL constraints before writing)
    const plannedOps = []
    for (const table of resolvedBaseline) {
      if (!existingSet.has(table.name)) {
        plannedOps.push({ kind: 'table', label: table.name, sql: table.createTableSql })
        tablesCreated.push(table.name)
      } else {
        const info = await client.execute(`PRAGMA table_info("${table.name}")`)
        const existingCols = new Set(info.rows.map((r) => String(r.name)))
        for (const col of table.columns) {
          if (!existingCols.has(col.name)) {
            if (!col.alterSpec.safeToAdd) {
              throw new Error(
                `Automatisk additiv migrering avbruten för [${table.name}.${col.name}]: ${col.alterSpec.reason}`,
              )
            }
            plannedOps.push({
              kind: 'column',
              label: `${table.name}.${col.name}`,
              sql: `ALTER TABLE "${table.name}" ADD COLUMN "${col.name}" ${col.alterSpec.definition}`,
            })
            columnsAdded.push(`${table.name}.${col.name}`)
          }
        }
      }

      for (const idx of table.indexes) {
        plannedOps.push({ kind: 'index', label: idx.name, sql: idx.sql })
      }
    }

    if (dryRun) {
      return {
        mode: 'upgrade-legacy',
        tablesChecked: resolvedBaseline.length,
        tablesCreated,
        columnsAdded,
        sqlMigrationsApplied: forwardEntries.map((e) => e.tag).filter((t) => !recorded.has(t)),
        baselineAdopted: false,
        verified: false,
      }
    }

    // Execute all baseline DDL operations inside a single atomic SQLite/libSQL write transaction.
    // On failure, the transaction rolls back and __drizzle_migrations is untouched;
    // even if a prior interruption occurred outside a transaction, re-running is safely resumable.
    if (plannedOps.length > 0) {
      const ddlTx = await client.transaction('write')
      try {
        for (const op of plannedOps) {
          if (op.kind === 'table') log(`  ➕ [legacy] Skapar tabell [${op.label}]...`)
          else if (op.kind === 'column') log(`  ➕ [legacy] Lägger till kolumn [${op.label}]...`)
          if (onLegacyStep) await onLegacyStep(op)
          await ddlTx.execute(op.sql)
        }
        await ddlTx.commit()
      } catch (err) {
        try {
          await ddlTx.rollback()
        } catch {
          // Ignore rollback error
        }
        const reason = err instanceof Error ? err.message : String(err)
        throw new Error(`Legacy-uppgradering avbröts och rullades tillbaka: ${reason}`, { cause: err })
      }
    }

    // Verify structural compatibility against the historical baseline BEFORE recording baseline tags
    const baselineCheck = await checkDatabaseSchema(client, { expectedTables: resolvedBaseline })
    if (!baselineCheck.ok) {
      const problems = formatSchemaProblems(baselineCheck)
      throw new Error(
        `Legacy-uppgradering kunde inte konvergera mot etablerad baseline (${CURRENT_BASELINE_TAG}) — migrationsstatus uppdaterades inte: ${problems.slice(0, 6).join('; ')}`,
      )
    }

    const trackTx = await client.transaction('write')
    let baselineAdopted = false
    try {
      await ensureMigrationsTable(trackTx)
      for (const entry of baselineEntries) {
        if (!recorded.has(entry.tag)) {
          await trackTx.execute({
            sql: 'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
            args: [entry.tag, Date.now()],
          })
          recorded.add(entry.tag)
          baselineAdopted = true
        }
      }
      await trackTx.commit()
    } catch (err) {
      try {
        await trackTx.rollback()
      } catch {
        // Ignore rollback error
      }
      throw err
    }

    // Now apply any subsequent forward journaled migrations (0002+) through the normal atomic SQL path
    const sqlMigrationsApplied = []
    for (const entry of forwardEntries) {
      if (recorded.has(entry.tag)) continue
      log(`  📜 Tillämpar SQL-migrering [${entry.tag}]...`)
      await applySqlMigrationAtomically(client, entry)
      sqlMigrationsApplied.push(entry.tag)
    }

    let verified = true
    if (verifySchema) {
      const finalCheck = await checkDatabaseSchema(client, { expectedTables })
      if (!finalCheck.ok) {
        const problems = formatSchemaProblems(finalCheck)
        throw new Error(
          `Strukturell slutkontroll misslyckades efter legacy-uppgradering: ${problems.slice(0, 6).join('; ')}`,
        )
      }
    } else {
      verified = false
    }

    return {
      mode: 'upgrade-legacy',
      tablesChecked: expectedTables.length,
      tablesCreated,
      columnsAdded,
      sqlMigrationsApplied,
      baselineAdopted,
      verified,
    }
  }

  // Guard: Existing populated DB without __drizzle_migrations must explicitly choose --adopt-baseline or --upgrade-legacy
  if (!hasTrackingTable && appTables.length > 0) {
    throw new Error(
      `Databasen innehåller redan ${appTables.length} tabeller men saknar __drizzle_migrations.\n` +
        '  • Om databasen redan matchar baseline (0001): kör med --adopt-baseline.\n' +
        '  • Om databasen är en äldre version (t.ex. 0000): kör med --upgrade-legacy efter backup.',
    )
  }

  // MODE 3: Standard journal-driven forward migration (fresh DB or tracked DB)
  const pending = journalEntries.filter((entry) => !recorded.has(entry.tag))
  const sqlMigrationsApplied = []

  for (const entry of pending) {
    log(`  📜 Tillämpar Drizzle-migrering [${entry.tag}]${dryRun ? ' (dry-run)' : ''}...`)
    if (!dryRun) {
      await applySqlMigrationAtomically(client, entry)
    }
    sqlMigrationsApplied.push(entry.tag)
  }

  if (dryRun) {
    return {
      mode: appTables.length === 0 ? 'fresh-init' : 'forward-migrate',
      tablesChecked: expectedTables.length,
      tablesCreated: [],
      columnsAdded: [],
      sqlMigrationsApplied,
      baselineAdopted: false,
      verified: false,
    }
  }

  let verified = false
  if (verifySchema) {
    const postCheck = await checkDatabaseSchema(client, { expectedTables })
    if (!postCheck.ok) {
      const problems = formatSchemaProblems(postCheck)
      throw new Error(
        `Strukturell efterkontroll misslyckades efter migrering (tillämpade migreringar: ${sqlMigrationsApplied.join(', ') || 'inga'}): ${problems.slice(0, 6).join('; ')}`,
      )
    }
    verified = true
  }

  return {
    mode: appTables.length === 0 ? 'fresh-init' : 'forward-migrate',
    tablesChecked: expectedTables.length,
    tablesCreated: [],
    columnsAdded: [],
    sqlMigrationsApplied,
    baselineAdopted: sqlMigrationsApplied.includes(CURRENT_BASELINE_TAG),
    verified,
  }
}

async function runCli() {
  const argv = process.argv.slice(2)
  const dryRun = argv.includes('--dry-run')
  const adoptBaselineOnly = argv.includes('--adopt-baseline')
  const upgradeLegacy = argv.includes('--upgrade-legacy')

  const target = resolveTargetDatabase(argv, { requireConfirmForRemote: !dryRun })

  console.log('\n======================================================')
  console.log(
    `🛡️  DATABASMIGRERING: ${target.label}${dryRun ? ' [DRY-RUN]' : ''}${adoptBaselineOnly ? ' [ADOPT-BASELINE]' : ''}${upgradeLegacy ? ' [UPGRADE-LEGACY]' : ''}`,
  )
  console.log('======================================================')
  console.log('Källa    : server/db/migrations/meta/_journal.json (Drizzle SQL)')
  console.log(`Baseline : ${BASELINE_MIGRATION_TAGS.join(' → ')}`)
  console.log('Regel    : Varje versionerad SQL-migrering körs atomiskt exakt en gång.\n')

  const summary = await migrateDatabase(target.client, {
    dryRun,
    adoptBaselineOnly,
    upgradeLegacy,
  })
  target.client.close()

  console.log(`\n✓ Läge                   : ${summary.mode}`)
  console.log(
    `✓ SQL-migreringar körda  : ${summary.sqlMigrationsApplied.length > 0 ? summary.sqlMigrationsApplied.join(', ') : '0 (redan uppdaterad)'}`,
  )
  if (summary.tablesCreated.length > 0) console.log(`✓ Nya tabeller (legacy)  : ${summary.tablesCreated.length}`)
  if (summary.columnsAdded.length > 0) console.log(`✓ Nya kolumner (legacy)  : ${summary.columnsAdded.length}`)
  if (summary.pendingForwardMigrations?.length) {
    console.log(`⚠️  Väntande framtida SQL : ${summary.pendingForwardMigrations.join(', ')} (kör pnpm db:migrate för att tillämpa)`)
  }
  if (summary.verified) console.log('✓ Strukturell kontroll   : OK')
  console.log('\n🎉 Klart!\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('❌ Migrering misslyckades:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
