import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import {
  BASELINE_MIGRATION_TAGS,
  loadDrizzleJournal,
  migrateDatabase,
} from '../../scripts/migrate-database.mjs'
import { checkDatabaseSchema } from '../../scripts/check-db.mjs'
import { introspectSchemaModule } from '../../scripts/lib/schema-introspect.mjs'

const REPO_ROOT = process.cwd()
const DRIZZLE_KIT_BIN = path.resolve(REPO_ROOT, 'node_modules/drizzle-kit/bin.cjs')

function createIsolatedProjectCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7g-mig-e2e-'))
  const schemaPath = path.join(dir, 'schema.ts')
  const migrationsDir = path.join(dir, 'migrations')
  const configPath = path.join(dir, 'drizzle.config.mjs')
  const dbPath = path.join(dir, 'app.db')

  fs.copyFileSync(path.resolve(REPO_ROOT, 'server/db/schema.ts'), schemaPath)
  fs.cpSync(path.resolve(REPO_ROOT, 'server/db/migrations'), migrationsDir, { recursive: true })

  fs.writeFileSync(
    configPath,
    `export default {
  dialect: 'turso',
  schema: './schema.ts',
  out: './migrations',
  dbCredentials: { url: ${JSON.stringify(pathToFileURL(dbPath).href)} },
}\n`,
  )

  const client = createClient({ url: pathToFileURL(dbPath).href })
  let schemaImportVersion = 0

  function runDrizzleGenerate(name) {
    const args = [DRIZZLE_KIT_BIN, 'generate', '--config=./drizzle.config.mjs']
    if (name) args.push(`--name=${name}`)
    return execFileSync(process.execPath, args, {
      cwd: dir,
      env: { ...process.env, NODE_PATH: path.resolve(REPO_ROOT, 'node_modules') },
      encoding: 'utf8',
    })
  }

  async function loadTempSchemaTables() {
    schemaImportVersion++
    const versionedPath = path.join(dir, `schema_v${schemaImportVersion}.ts`)
    const drizzleOrmUrl = import.meta.resolve('drizzle-orm')
    const drizzleSqliteUrl = import.meta.resolve('drizzle-orm/sqlite-core')
    const rewritten = fs
      .readFileSync(schemaPath, 'utf8')
      .replace(/from 'drizzle-orm'/g, `from '${drizzleOrmUrl}'`)
      .replace(/from 'drizzle-orm\/sqlite-core'/g, `from '${drizzleSqliteUrl}'`)
    fs.writeFileSync(versionedPath, rewritten)
    const mod = await import(pathToFileURL(versionedPath).href)
    return introspectSchemaModule(mod)
  }

  return {
    dir,
    schemaPath,
    migrationsDir,
    dbPath,
    client,
    runDrizzleGenerate,
    loadTempSchemaTables,
    cleanup() {
      client.close()
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows SQLite handle release delay
      }
    },
  }
}

async function seedLegacy0000Database(client) {
  const legacySql = fs.readFileSync(
    path.resolve(REPO_ROOT, 'server/db/migrations/0000_futuristic_iron_monger.sql'),
    'utf8',
  )
  const statements = legacySql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const stmt of statements) {
    await client.execute(stmt)
  }
  await client.execute({
    sql: 'INSERT INTO songs (id, title, is_original, embed_provider, embed_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
    args: ['song-legacy-1', 'Gammal Skåneblues', 1, 'spotify', 'https://open.spotify.com/track/legacy1', 1],
  })
}

test('EDGE-1: --adopt-baseline is strictly bounded to 0000/0001 and leaves future structural & data-only migrations pending', async () => {
  const env = createIsolatedProjectCopy()
  try {
    // Initialize a baseline-compatible DB (0000 + 0001), then strip __drizzle_migrations to simulate existing prod DB
    await migrateDatabase(env.client, { silent: true, migrationsDir: env.migrationsDir })
    await env.client.execute('DROP TABLE "__drizzle_migrations"')
    await env.client.execute({
      sql: 'INSERT INTO songs (id, title, is_original, embed_provider, embed_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
      args: ['song-adopt-1', 'Befintlig Låt', 1, 'spotify', 'https://open.spotify.com/track/adopt1', 1],
    })

    // Generate a real future structural migration (0002)
    let schemaSrc = fs.readFileSync(env.schemaPath, 'utf8')
    schemaSrc = schemaSrc.replace(
      "chords: text('chords'),",
      "chords: text('chords'),\n  releaseNotes: text('release_notes'),",
    )
    fs.writeFileSync(env.schemaPath, schemaSrc)
    env.runDrizzleGenerate('add_release_notes')

    // Add a future data-only migration (0003)
    const journalPath = path.join(env.migrationsDir, 'meta', '_journal.json')
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
    fs.writeFileSync(
      path.join(env.migrationsDir, '0003_backfill_notes.sql'),
      "UPDATE `songs` SET `release_notes` = 'data-migrated' WHERE `id` = 'song-adopt-1';\n",
    )
    journal.entries.push({
      idx: 3,
      version: '6',
      when: Date.now(),
      tag: '0003_backfill_notes',
      breakpoints: true,
    })
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2))

    // Run --adopt-baseline: MUST record ONLY 0000 & 0001, leaving 0002 & 0003 pending!
    const adoptRes = await migrateDatabase(env.client, {
      silent: true,
      adoptBaselineOnly: true,
      migrationsDir: env.migrationsDir,
    })
    assert.equal(adoptRes.baselineAdopted, true)
    assert.deepEqual(adoptRes.pendingForwardMigrations, [
      '0002_add_release_notes',
      '0003_backfill_notes',
    ])

    const trackedAfterAdopt = (
      await env.client.execute('SELECT hash FROM "__drizzle_migrations" ORDER BY id ASC')
    ).rows.map((r) => String(r.hash))
    assert.deepEqual(trackedAfterAdopt, [...BASELINE_MIGRATION_TAGS])

    // Repeated adoption is idempotent and does not touch pending migrations
    const adoptAgain = await migrateDatabase(env.client, {
      silent: true,
      adoptBaselineOnly: true,
      migrationsDir: env.migrationsDir,
    })
    assert.equal(adoptAgain.baselineAdopted, false)

    // Normal migration now executes pending 0002 + 0003 with FULL schema verification enabled!
    const extendedTables = await env.loadTempSchemaTables()
    const forwardRes = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: extendedTables,
      verifySchema: true,
    })
    assert.deepEqual(forwardRes.sqlMigrationsApplied, [
      '0002_add_release_notes',
      '0003_backfill_notes',
    ])
    assert.equal(forwardRes.verified, true)

    const songAfter = await env.client.execute("SELECT release_notes FROM songs WHERE id = 'song-adopt-1'")
    assert.equal(songAfter.rows[0].release_notes, 'data-migrated')

    // Re-running --adopt-baseline after 0002/0003 preserves existing tracking
    await migrateDatabase(env.client, {
      silent: true,
      adoptBaselineOnly: true,
      migrationsDir: env.migrationsDir,
    })
    const trackedFinal = (
      await env.client.execute('SELECT hash FROM "__drizzle_migrations" ORDER BY id ASC')
    ).rows.map((r) => String(r.hash))
    assert.deepEqual(trackedFinal, [
      ...BASELINE_MIGRATION_TAGS,
      '0002_add_release_notes',
      '0003_backfill_notes',
    ])
  } finally {
    env.cleanup()
  }
})

test('EDGE-2 & EDGE-3: Full real drizzle-kit generate lifecycle with verifySchema: true + legacy 0000 upgrade with future migrations', async () => {
  const env = createIsolatedProjectCopy()
  const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7g-edge23-'))
  const freshClient = createClient({ url: pathToFileURL(path.join(extraDir, 'fresh.db')).href })
  const legacyClient = createClient({ url: pathToFileURL(path.join(extraDir, 'legacy.db')).href })

  try {
    // ── SCENARIO A: Unchanged schema ──
    const baseTables = await env.loadTempSchemaTables()
    const initRes = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: baseTables,
      verifySchema: true,
    })
    assert.deepEqual(initRes.sqlMigrationsApplied, [...BASELINE_MIGRATION_TAGS])
    assert.equal(initRes.verified, true)

    const genUnchanged = env.runDrizzleGenerate()
    assert.match(genUnchanged, /No schema changes, nothing to migrate/i)
    assert.equal(loadDrizzleJournal(env.migrationsDir).length, 2)

    await env.client.execute({
      sql: 'INSERT INTO songs (id, title, is_original, embed_provider, embed_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
      args: ['song-life-1', 'Livscykelblues', 1, 'spotify', 'https://open.spotify.com/track/life1', 1],
    })

    // ── SCENARIO B: Add nullable column via REAL drizzle-kit generate + verifySchema: true ──
    let schemaSrc = fs.readFileSync(env.schemaPath, 'utf8')
    schemaSrc = schemaSrc.replace(
      "chords: text('chords'),",
      "chords: text('chords'),\n  releaseNotes: text('release_notes'),",
    )
    fs.writeFileSync(env.schemaPath, schemaSrc)

    const genCol = env.runDrizzleGenerate('add_song_release_notes')
    assert.match(genCol, /0002_add_song_release_notes\.sql/)

    const tablesV2 = await env.loadTempSchemaTables()
    const applyCol = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV2,
      verifySchema: true,
    })
    assert.deepEqual(applyCol.sqlMigrationsApplied, ['0002_add_song_release_notes'])
    assert.equal(applyCol.verified, true)

    // Idempotent re-run
    const applyColAgain = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV2,
      verifySchema: true,
    })
    assert.deepEqual(applyColAgain.sqlMigrationsApplied, [])

    // ── SCENARIO C & D: Add new table + multi-column index via REAL drizzle-kit generate + verifySchema: true ──
    schemaSrc =
      schemaSrc +
      `
export const rehearsalNotes = sqliteTable(
  'rehearsal_notes',
  {
    id: text('id').primaryKey(),
    songId: text('song_id').references(() => songs.id, { onDelete: 'cascade' }),
    noteText: text('note_text').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_rehearsal_notes_song_created').on(table.songId, table.createdAt)],
)
`
    fs.writeFileSync(env.schemaPath, schemaSrc)

    const genTableIdx = env.runDrizzleGenerate('add_rehearsal_notes_and_index')
    assert.match(genTableIdx, /0003_add_rehearsal_notes_and_index\.sql/)

    const tablesV3 = await env.loadTempSchemaTables()
    const applyTableIdx = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    assert.deepEqual(applyTableIdx.sqlMigrationsApplied, ['0003_add_rehearsal_notes_and_index'])
    assert.equal(applyTableIdx.verified, true)

    // ── SCENARIO E: Versioned data-only migration runs EXACTLY once + verifySchema: true ──
    const journalPath = path.join(env.migrationsDir, 'meta', '_journal.json')
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
    fs.writeFileSync(
      path.join(env.migrationsDir, '0004_backfill_release_notes.sql'),
      "UPDATE `songs` SET `release_notes` = COALESCE(`release_notes`, '') || '[backfilled]';\n",
    )
    journal.entries.push({
      idx: 4,
      version: '6',
      when: Date.now(),
      tag: '0004_backfill_release_notes',
      breakpoints: true,
    })
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2))

    const applyTransform = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    assert.deepEqual(applyTransform.sqlMigrationsApplied, ['0004_backfill_release_notes'])

    // Re-running MUST NOT re-execute the data transformation
    await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    const afterTransform = await env.client.execute("SELECT release_notes FROM songs WHERE id = 'song-life-1'")
    assert.equal(afterTransform.rows[0].release_notes, '[backfilled]')

    // ── EDGE-2: Populated legacy 0000 DB upgraded when 0002, 0003, 0004 already exist! ──
    await seedLegacy0000Database(legacyClient)
    const legacyUpgradeRes = await migrateDatabase(legacyClient, {
      silent: true,
      upgradeLegacy: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    assert.equal(legacyUpgradeRes.baselineAdopted, true)
    assert.deepEqual(legacyUpgradeRes.sqlMigrationsApplied, [
      '0002_add_song_release_notes',
      '0003_add_rehearsal_notes_and_index',
      '0004_backfill_release_notes',
    ])
    assert.equal(legacyUpgradeRes.verified, true)

    // Existing legacy row survived AND data transformation ran once
    const legacySong = await legacyClient.execute("SELECT title, release_notes FROM songs WHERE id = 'song-legacy-1'")
    assert.equal(legacySong.rows[0].title, 'Gammal Skåneblues')
    assert.equal(legacySong.rows[0].release_notes, '[backfilled]')

    // Repeated legacy upgrade is safe & idempotent
    const legacyRepeat = await migrateDatabase(legacyClient, {
      silent: true,
      upgradeLegacy: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    assert.deepEqual(legacyRepeat.sqlMigrationsApplied, [])
    assert.equal(legacyRepeat.tablesCreated.length, 0)
    assert.equal(legacyRepeat.columnsAdded.length, 0)

    // ── SCENARIO F: Deliberately failing migration rolls back atomically & retries cleanly ──
    const failingSqlPath = path.join(env.migrationsDir, '0005_failing_then_fixed.sql')
    fs.writeFileSync(
      failingSqlPath,
      "INSERT INTO `rehearsal_notes` (`id`, `song_id`, `note_text`, `created_at`) VALUES ('rn-1', NULL, 'Should rollback', 1);\n--> statement-breakpoint\nTHIS IS INVALID SQL SYNTAX;\n",
    )
    journal.entries.push({
      idx: 5,
      version: '6',
      when: Date.now() + 1,
      tag: '0005_failing_then_fixed',
      breakpoints: true,
    })
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2))

    await assert.rejects(
      () =>
        migrateDatabase(env.client, {
          silent: true,
          migrationsDir: env.migrationsDir,
          expectedTables: tablesV3,
          verifySchema: true,
        }),
      /0005_failing_then_fixed.*rullades tillbaka/,
    )
    const rnCount = await env.client.execute('SELECT count(*) as cnt FROM rehearsal_notes')
    assert.equal(Number(rnCount.rows[0].cnt), 0)

    fs.writeFileSync(
      failingSqlPath,
      "INSERT INTO `rehearsal_notes` (`id`, `song_id`, `note_text`, `created_at`) VALUES ('rn-1', NULL, 'Fixed retry', 1);\n",
    )
    const retryRes = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    assert.deepEqual(retryRes.sqlMigrationsApplied, ['0005_failing_then_fixed'])

    // ── SCENARIO H: Fresh installation AFTER 0002..0005 converges structurally with upgraded DB ──
    const freshRes = await migrateDatabase(freshClient, {
      silent: true,
      migrationsDir: env.migrationsDir,
      expectedTables: tablesV3,
      verifySchema: true,
    })
    assert.deepEqual(freshRes.sqlMigrationsApplied, [
      '0000_futuristic_iron_monger',
      '0001_consolidate_schema_hardening',
      '0002_add_song_release_notes',
      '0003_add_rehearsal_notes_and_index',
      '0004_backfill_release_notes',
      '0005_failing_then_fixed',
    ])

    const freshCheck = await checkDatabaseSchema(freshClient, { expectedTables: tablesV3 })
    const upgradedCheck = await checkDatabaseSchema(env.client, { expectedTables: tablesV3 })
    assert.equal(freshCheck.ok, true)
    assert.equal(upgradedCheck.ok, true)
    assert.deepEqual(freshCheck.appliedMigrations, upgradedCheck.appliedMigrations)

    // Verify a representative structural incompatibility is detected against the extended schema
    await freshClient.execute('DROP INDEX idx_rehearsal_notes_song_created')
    const brokenCheck = await checkDatabaseSchema(freshClient, { expectedTables: tablesV3 })
    assert.equal(brokenCheck.ok, false)
    assert.ok(brokenCheck.missingIndexes.includes('idx_rehearsal_notes_song_created'))
  } finally {
    freshClient.close()
    legacyClient.close()
    env.cleanup()
    try {
      fs.rmSync(extraDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Windows SQLite handle release delay
    }
  }
})

test('EDGE-4: Interrupted --upgrade-legacy rolls back atomically on table/column/index/verification failure and retries cleanly', async () => {
  for (const failKind of ['table', 'column', 'index']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `d7g-legacy-fail-${failKind}-`))
    const client = createClient({ url: pathToFileURL(path.join(dir, 'legacy.db')).href })
    try {
      await seedLegacy0000Database(client)

      // Inject controlled failure on the first operation of kind `failKind`
      await assert.rejects(
        () =>
          migrateDatabase(client, {
            silent: true,
            upgradeLegacy: true,
            onLegacyStep: (op) => {
              if (op.kind === failKind) {
                throw new Error(`Simulated ${failKind} interruption at ${op.label}`)
              }
            },
          }),
        new RegExp(`Simulated ${failKind} interruption`),
      )

      // Existing record intact & __drizzle_migrations NOT created/updated
      const kept = await client.execute("SELECT title FROM songs WHERE id = 'song-legacy-1'")
      assert.equal(kept.rows[0].title, 'Gammal Skåneblues')
      const migTable = await client.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
      )
      assert.equal(migTable.rows.length, 0, `Tracking must remain untouched after ${failKind} failure`)

      // Retry without failure succeeds cleanly and passes full structural check
      const retry = await migrateDatabase(client, { silent: true, upgradeLegacy: true })
      assert.equal(retry.verified, true)
      assert.equal(retry.baselineAdopted, true)

      const postCheck = await checkDatabaseSchema(client)
      assert.equal(postCheck.ok, true)
      assert.deepEqual(postCheck.appliedMigrations, [...BASELINE_MIGRATION_TAGS])
    } finally {
      client.close()
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Windows SQLite handle release delay
      }
    }
  }

  // Failure during structural verification (e.g. legacy table has incompatible column type)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7g-legacy-fail-verify-'))
  const client = createClient({ url: pathToFileURL(path.join(dir, 'legacy.db')).href })
  try {
    await seedLegacy0000Database(client)
    // Introduce incompatible column type on an existing table so baseline verification fails
    await client.execute('DROP TABLE verification')
    await client.execute(`
      CREATE TABLE verification (
        id text PRIMARY KEY NOT NULL,
        identifier integer NOT NULL,
        value text NOT NULL,
        expires_at integer NOT NULL,
        created_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
        updated_at integer DEFAULT (unixepoch() * 1000) NOT NULL
      )
    `)

    await assert.rejects(
      () => migrateDatabase(client, { silent: true, upgradeLegacy: true }),
      /Legacy-uppgradering kunde inte konvergera/,
    )

    const migTable = await client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    assert.equal(migTable.rows.length, 0, 'Tracking must remain untouched after verification failure')

    // Fix incompatibility & retry — safely resumable without duplicate column/table errors!
    await client.execute('DROP TABLE verification')
    const retry = await migrateDatabase(client, { silent: true, upgradeLegacy: true })
    assert.equal(retry.verified, true)
    assert.equal(retry.baselineAdopted, true)

    const kept = await client.execute("SELECT title FROM songs WHERE id = 'song-legacy-1'")
    assert.equal(kept.rows[0].title, 'Gammal Skåneblues')
  } finally {
    client.close()
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Windows SQLite handle release delay
    }
  }
})
