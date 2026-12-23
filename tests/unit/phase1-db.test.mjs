import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq, asc } from 'drizzle-orm'
import { migrateDatabase, CURRENT_BASELINE_TAG } from '../../scripts/migrate-database.mjs'
import { checkDatabaseSchema } from '../../scripts/check-db.mjs'
import { getAuthoritativeSchema, resolveTargetDatabase } from '../../scripts/lib/schema-introspect.mjs'
import * as schema from '../../server/db/schema.ts'
import {
  parseAndValidateSetlistInput,
  saveGigWithSetlist,
  SetlistValidationError,
  GigConflictError,
} from '../../server/utils/gigSetlist.ts'

// Independent explicit list of all 39 authoritative application tables (through 0011_scheduled_job_occurrences)
const EXACT_EXPECTED_TABLES = [
  'account',
  'admin_accounts',
  'admin_home_preferences',
  'admin_oauth_states',
  'admin_sessions',
  'admins',
  'analytics_events',
  'band_members',
  'band_milestones',
  'banned_emails',
  'epk_documents',
  'fan_submissions',
  'gallery_categories',
  'gallery_items',
  'gig_gallery_items',
  'gig_setlist_items',
  'gig_videos',
  'gigs',
  'media_assets',
  'media_references',
  'merch_products',
  'messages',
  'news_posts',
  'rate_limit_entries',
  'scheduled_job_locks',
  'scheduled_job_occurrences',
  'scheduled_job_runs',
  'scheduled_report_deliveries',
  'session',
  'setlist_items',
  'site_settings',
  'social_hashtags',
  'songs',
  'subscribers',
  'user',
  'verification',
  'video_categories',
  'videos',
  'voice_memos',
]

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7g-phase1-'))
  const dbPath = path.join(dir, 'test.db')
  const url = pathToFileURL(dbPath).href
  const client = createClient({ url })
  const db = drizzle(client, { schema })
  return {
    dir,
    client,
    db,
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

test('TEST-FINAL-01 & DB-FINAL-06: Fresh DB creates exact 28 tables, 0 auto-inserted settings, passes structural db:check idempotently', async () => {
  const env = createTempDb()
  try {
    const first = await migrateDatabase(env.client, { silent: true })
    assert.equal(first.tablesChecked, EXACT_EXPECTED_TABLES.length)
    assert.equal(first.verified, true)
    assert.equal(first.baselineAdopted, true)

    // Independent table membership verification (not circular)
    const actualTablesRes = await env.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations' ORDER BY name",
    )
    const actualTableNames = actualTablesRes.rows.map((r) => String(r.name))
    assert.deepEqual(actualTableNames, EXACT_EXPECTED_TABLES)

    // DB-FINAL-06: Schema migration must NOT automatically insert application records into site_settings
    const settingsCountRes = await env.client.execute('SELECT count(*) as cnt FROM site_settings')
    assert.equal(Number(settingsCountRes.rows[0].cnt), 0)

    const check = await checkDatabaseSchema(env.client)
    assert.equal(check.ok, true, `Unexpected drift: ${JSON.stringify(check)}`)
    assert.ok(check.appliedMigrations.includes(CURRENT_BASELINE_TAG))

    // Re-running is idempotent
    const second = await migrateDatabase(env.client, { silent: true })
    assert.equal(second.tablesCreated.length, 0)
    assert.equal(second.columnsAdded.length, 0)
    assert.equal(second.baselineAdopted, false)
  } finally {
    env.cleanup()
  }
})

test('DB-FINAL-01: checkDatabaseSchema detects type, nullability, default, FK cascade, unique, index order, and unexpected drift', async () => {
  const env = createTempDb()
  try {
    await migrateDatabase(env.client, { silent: true })

    // 1. Wrong column type, nullability, default, missing UNIQUE on videos
    await env.client.execute('DROP TABLE videos')
    await env.client.execute(`
      CREATE TABLE videos (
        id text PRIMARY KEY NOT NULL,
        youtube_id integer,
        title text NOT NULL,
        description text,
        description_en text,
        url text NOT NULL,
        thumbnail_url text,
        published_at integer,
        is_active integer DEFAULT 0 NOT NULL,
        sort_order integer DEFAULT 0 NOT NULL,
        created_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
        updated_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
        extra_col text
      )
    `)

    // 2. Wrong FK ON DELETE rule (NO ACTION instead of CASCADE) on admin_home_preferences
    await env.client.execute('DROP TABLE admin_home_preferences')
    await env.client.execute(`
      CREATE TABLE admin_home_preferences (
        admin_id text PRIMARY KEY NOT NULL REFERENCES admins(id) ON DELETE NO ACTION,
        home_path text DEFAULT '/admin/songs' NOT NULL
      )
    `)

    // 3. Wrong index definition (non-unique & reversed column order) on admin_accounts
    await env.client.execute('DROP INDEX admin_accounts_provider_identity_unique')
    await env.client.execute(
      'CREATE INDEX admin_accounts_provider_identity_unique ON admin_accounts (provider_account_id, provider)',
    )

    // 4. Unexpected application table
    await env.client.execute('CREATE TABLE stray_temp_table (id text PRIMARY KEY)')

    const drift = await checkDatabaseSchema(env.client)
    assert.equal(drift.ok, false)
    assert.ok(drift.incompatibleColumns.some((c) => c.includes('videos.youtube_id: type expected TEXT, got INTEGER')))
    assert.ok(drift.incompatibleColumns.some((c) => c.includes('videos.youtube_id: notNull expected true, got false')))
    assert.ok(drift.incompatibleColumns.some((c) => c.includes('videos.is_active: default expected 1, got 0')))
    assert.ok(drift.missingUniqueConstraints.includes('videos.youtube_id'))
    assert.ok(drift.unexpectedColumns.includes('videos.extra_col'))
    assert.ok(drift.incompatibleForeignKeys.some((f) => f.includes('admin_home_preferences.admin_id->admins.id')))
    assert.ok(drift.incompatibleIndexes.some((i) => i.includes('admin_accounts_provider_identity_unique: unique')))
    assert.ok(drift.incompatibleIndexes.some((i) => i.includes('admin_accounts_provider_identity_unique: columns')))
    assert.ok(drift.unexpectedTables.includes('stray_temp_table'))
  } finally {
    env.cleanup()
  }
})

test('DB-FINAL-02: --adopt-baseline rejects empty, incomplete, incompatible, or missing-index DBs without touching migration tracking', async () => {
  // 1. Empty DB rejected & __drizzle_migrations NOT created
  const emptyEnv = createTempDb()
  try {
    await assert.rejects(
      () => migrateDatabase(emptyEnv.client, { silent: true, adoptBaselineOnly: true }),
      /Baseline-adoption nekad/,
    )
    const migTable = await emptyEnv.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    assert.equal(migTable.rows.length, 0, 'Failed adoption must not create __drizzle_migrations')
  } finally {
    emptyEnv.cleanup()
  }

  // 2. Compatible DB with missing index rejected; after restoring index, adoption succeeds idempotently
  const compatEnv = createTempDb()
  try {
    await migrateDatabase(compatEnv.client, { silent: true })
    await compatEnv.client.execute('DROP TABLE __drizzle_migrations')
    await compatEnv.client.execute('DROP INDEX idx_rate_limit_expires_at')

    await assert.rejects(
      () => migrateDatabase(compatEnv.client, { silent: true, adoptBaselineOnly: true }),
      /idx_rate_limit_expires_at/,
    )
    const migAfterFail = await compatEnv.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    assert.equal(migAfterFail.rows.length, 0)

    // Restore index & seed a row, then adopt
    await compatEnv.client.execute('CREATE INDEX idx_rate_limit_expires_at ON rate_limit_entries (expires_at)')
    await compatEnv.client.execute({
      sql: "INSERT INTO site_settings (key, value) VALUES ('custom_key', 'keep_me')",
      args: [],
    })

    const adopted = await migrateDatabase(compatEnv.client, { silent: true, adoptBaselineOnly: true })
    assert.equal(adopted.verified, true)
    assert.equal(adopted.baselineAdopted, true)

    // Repeated adoption is safe & idempotent
    const repeated = await migrateDatabase(compatEnv.client, { silent: true, adoptBaselineOnly: true })
    assert.equal(repeated.baselineAdopted, false)

    const preserved = await compatEnv.client.execute("SELECT value FROM site_settings WHERE key = 'custom_key'")
    assert.equal(preserved.rows[0].value, 'keep_me')
  } finally {
    compatEnv.cleanup()
  }
})

test('DB-FINAL-03: Refuses automatic additive migration for NOT NULL column without explicit default (no invented defaults)', async () => {
  const env = createTempDb()
  try {
    await migrateDatabase(env.client, { silent: true })
    // Simulate a schema expecting a new NOT NULL column with NO default on an existing populated table
    const customSchema = getAuthoritativeSchema().map((t) =>
      t.name === 'songs'
        ? {
            ...t,
            columns: [
              ...t.columns,
              {
                name: 'required_without_default',
                sqlType: 'TEXT',
                notNull: true,
                primary: false,
                isUnique: false,
                hasDefault: false,
                normalizedDefault: null,
                alterSpec: {
                  safeToAdd: false,
                  reason: 'Column "required_without_default" is NOT NULL without an explicit default.',
                },
              },
            ],
          }
        : t,
    )

    await assert.rejects(
      () =>
        migrateDatabase(env.client, {
          silent: true,
          upgradeLegacy: true,
          baselineTables: customSchema,
          expectedTables: customSchema,
        }),
      /Automatisk additiv migrering avbruten/,
    )
  } finally {
    env.cleanup()
  }
})

test('DB-FINAL-04: Remote migration requires explicit confirmation flag', () => {
  assert.throws(
    () => resolveTargetDatabase(['--url=libsql://example-prod.turso.io'], { requireConfirmForRemote: true }),
    /--confirm-remote/,
  )
  const confirmed = resolveTargetDatabase(
    ['--url=libsql://example-prod.turso.io', '--confirm-remote'],
    { requireConfirmForRemote: true },
  )
  assert.equal(confirmed.isRemote, true)
  confirmed.client.close()
})

test('DB-FINAL-05: Sequential forward SQL migrations (0002_*.sql) apply atomically once and preserve existing data', async () => {
  const env = createTempDb()
  const tempMigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'd7g-migs-'))
  try {
    fs.cpSync(path.resolve('server/db/migrations'), tempMigDir, { recursive: true })

    await migrateDatabase(env.client, { silent: true, migrationsDir: tempMigDir })
    await env.client.execute("INSERT INTO site_settings (key, value) VALUES ('keep', 'yes')")

    // Register a representative future SQL migration in the isolated copy's journal
    fs.writeFileSync(
      path.join(tempMigDir, '0002_add_test_marker.sql'),
      'CREATE TABLE `__test_forward_table` (`id` text PRIMARY KEY NOT NULL);\n',
    )
    const journalPath = path.join(tempMigDir, 'meta', '_journal.json')
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
    journal.entries.push({
      idx: 2,
      version: '6',
      when: Date.now(),
      tag: '0002_add_test_marker',
      breakpoints: true,
    })
    fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2))

    const run1 = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: tempMigDir,
      verifySchema: false,
    })
    assert.deepEqual(run1.sqlMigrationsApplied, ['0002_add_test_marker'])

    // Re-running does NOT re-execute 0002 (otherwise CREATE TABLE without IF NOT EXISTS would throw!)
    const run2 = await migrateDatabase(env.client, {
      silent: true,
      migrationsDir: tempMigDir,
      verifySchema: false,
    })
    assert.deepEqual(run2.sqlMigrationsApplied, [])

    const kept = await env.client.execute("SELECT value FROM site_settings WHERE key = 'keep'")
    assert.equal(kept.rows[0].value, 'yes')
  } finally {
    env.cleanup()
    fs.rmSync(tempMigDir, { recursive: true, force: true })
  }
})

test('DB-04: Legacy 0000 database upgrades cleanly, passes db:check, and preserves existing data', async () => {
  const env = createTempDb()
  try {
    const legacySql = fs.readFileSync(
      path.resolve('server/db/migrations/0000_futuristic_iron_monger.sql'),
      'utf8',
    )
    const statements = legacySql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)
    for (const stmt of statements) {
      await env.client.execute(stmt)
    }

    await env.client.execute({
      sql: 'INSERT INTO band_members (id, name, role, bio_sv, sort_order) VALUES (?, ?, ?, ?, ?)',
      args: ['bm-1', 'Janne', 'Gitarr', 'Spelar gött', 1],
    })
    await env.client.execute({
      sql: 'INSERT INTO songs (id, title, is_original, embed_provider, embed_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
      args: ['song-1', 'Skånsk Blues', 1, 'spotify', 'https://open.spotify.com/track/123', 1],
    })

    const beforeCheck = await checkDatabaseSchema(env.client)
    assert.equal(beforeCheck.ok, false)

    // Normal mode must refuse blind execution on an untracked legacy DB
    await assert.rejects(
      () => migrateDatabase(env.client, { silent: true }),
      /saknar __drizzle_migrations/,
    )

    const upgrade = await migrateDatabase(env.client, { silent: true, upgradeLegacy: true })
    assert.ok(upgrade.columnsAdded.includes('band_members.role_en'))
    assert.ok(upgrade.columnsAdded.includes('band_members.favorite_chord_en'))
    assert.ok(upgrade.columnsAdded.includes('songs.lyrics_by'))
    assert.ok(upgrade.columnsAdded.includes('songs.music_by'))
    assert.equal(upgrade.verified, true)

    const afterCheck = await checkDatabaseSchema(env.client)
    assert.equal(afterCheck.ok, true, `Drift after upgrade: ${JSON.stringify(afterCheck)}`)

    const members = await env.db.select().from(schema.bandMembers)
    assert.equal(members.length, 1)
    assert.equal(members[0].name, 'Janne')
    assert.equal(members[0].bioSv, 'Spelar gött')

    const songs = await env.db.select().from(schema.songs)
    assert.equal(songs.length, 1)
    assert.equal(songs[0].title, 'Skånsk Blues')
  } finally {
    env.cleanup()
  }
})

test('DB-03: parseAndValidateSetlistInput distinguishes omitted, cleared, valid, and malformed payloads', () => {
  assert.deepEqual(parseAndValidateSetlistInput({ venue: 'Klubben' }), { mode: 'omit' })
  assert.deepEqual(parseAndValidateSetlistInput({ setlist: null }), {
    mode: 'replace',
    items: [],
    setlistJson: null,
  })
  assert.deepEqual(parseAndValidateSetlistInput({ setlist: [] }), {
    mode: 'replace',
    items: [],
    setlistJson: null,
  })
  assert.deepEqual(parseAndValidateSetlistInput({ setlist: '[]' }), {
    mode: 'replace',
    items: [],
    setlistJson: null,
  })

  const valid = parseAndValidateSetlistInput({
    setlist: JSON.stringify([
      { name: 'Åska över Ängelholm (Live!)', originalArtist: 'Det 7:e Gunget', isOriginal: true, set: 'Extranummer' },
    ]),
  })
  assert.equal(valid.mode, 'replace')
  if (valid.mode === 'replace') {
    assert.equal(valid.items.length, 1)
    assert.equal(valid.items[0].title, 'Åska över Ängelholm (Live!)')
    assert.equal(valid.items[0].setName, 'Extranummer')
  }

  assert.throws(
    () => parseAndValidateSetlistInput({ setlist: '{not valid json' }),
    (err) => err instanceof SetlistValidationError && err.statusCode === 400,
  )
  assert.throws(
    () => parseAndValidateSetlistInput({ setlist: '{"title":"Oops"}' }),
    (err) => err instanceof SetlistValidationError && err.statusCode === 400,
  )
  assert.throws(
    () => parseAndValidateSetlistInput({ setlist: [{ artist: 'Someone' }] }),
    (err) => err instanceof SetlistValidationError && err.statusCode === 400,
  )
})

test('DB-02: Atomic gig & setlist saving, omitted preservation, FK safety, conflict detection, and full rollback', async () => {
  const env = createTempDb()
  try {
    await migrateDatabase(env.client, { silent: true })
    await env.client.execute('PRAGMA foreign_keys = ON')

    await env.db.insert(schema.songs).values({
      id: 'song-real-1',
      title: 'Gung i Båten',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/abc',
      sortOrder: 0,
    })

    const createdEmpty = await saveGigWithSetlist(env.db, {
      venue: 'Tivoli',
      city: 'Helsingborg',
      date: new Date('2026-08-01T20:00:00Z'),
      parsedSetlist: { mode: 'omit' },
    })

    const populated = await saveGigWithSetlist(env.db, {
      id: createdEmpty.id,
      venue: 'Tivoli',
      city: 'Helsingborg',
      date: new Date('2026-08-01T20:00:00Z'),
      parsedSetlist: parseAndValidateSetlistInput({
        setlist: [
          { title: 'Gung i Båten', isOriginal: true, setName: 'Set 1', sortOrder: 0 },
          { title: 'Egen Jam', artist: 'Custom', songId: 'deleted-song-id', setName: 'Set 2', sortOrder: 1 },
        ],
      }),
    })

    let items = await env.db
      .select()
      .from(schema.gigSetlistItems)
      .where(eq(schema.gigSetlistItems.gigId, createdEmpty.id))
      .orderBy(asc(schema.gigSetlistItems.sortOrder))
    assert.equal(items.length, 2)
    assert.equal(items[0].songId, 'song-real-1')
    assert.equal(items[1].songId, null)

    const updatedInfoOnly = await saveGigWithSetlist(env.db, {
      id: createdEmpty.id,
      venue: 'Tivoli Stora Scen',
      city: 'Helsingborg',
      date: new Date('2026-08-01T20:00:00Z'),
      parsedSetlist: { mode: 'omit' },
    })
    items = await env.db
      .select()
      .from(schema.gigSetlistItems)
      .where(eq(schema.gigSetlistItems.gigId, createdEmpty.id))
    assert.equal(items.length, 2)

    await assert.rejects(
      () =>
        saveGigWithSetlist(env.db, {
          id: createdEmpty.id,
          venue: 'Stale Write',
          city: 'Helsingborg',
          date: new Date('2026-08-01T20:00:00Z'),
          expectedUpdatedAt: populated.updatedAt.getTime() - 5000,
          parsedSetlist: { mode: 'omit' },
        }),
      (err) => err instanceof GigConflictError && err.statusCode === 409,
    )

    await env.client.execute(`
      CREATE TRIGGER fail_on_boom_song
      BEFORE INSERT ON gig_setlist_items
      WHEN NEW.title = '__FORCE_ROLLBACK__'
      BEGIN
        SELECT RAISE(ABORT, 'Simulated mid-transaction failure');
      END;
    `)

    await assert.rejects(() =>
      saveGigWithSetlist(env.db, {
        id: createdEmpty.id,
        venue: 'SHOULD_ROLL_BACK',
        city: 'Helsingborg',
        date: new Date('2026-08-01T20:00:00Z'),
        expectedUpdatedAt: updatedInfoOnly.updatedAt.getTime(),
        parsedSetlist: parseAndValidateSetlistInput({
          setlist: [
            { title: 'Valid First Track', sortOrder: 0 },
            { title: '__FORCE_ROLLBACK__', sortOrder: 1 },
          ],
        }),
      }),
    )

    const gigAfterFailure = await env.db
      .select()
      .from(schema.gigs)
      .where(eq(schema.gigs.id, createdEmpty.id))
    assert.equal(gigAfterFailure[0].venue, 'Tivoli Stora Scen')

    const itemsAfterFailure = await env.db
      .select()
      .from(schema.gigSetlistItems)
      .where(eq(schema.gigSetlistItems.gigId, createdEmpty.id))
      .orderBy(asc(schema.gigSetlistItems.sortOrder))
    assert.equal(itemsAfterFailure.length, 2)
    assert.equal(itemsAfterFailure[0].title, 'Gung i Båten')
    assert.equal(itemsAfterFailure[1].title, 'Egen Jam')

    await saveGigWithSetlist(env.db, {
      id: createdEmpty.id,
      venue: 'Tivoli Stora Scen',
      city: 'Helsingborg',
      date: new Date('2026-08-01T20:00:00Z'),
      parsedSetlist: parseAndValidateSetlistInput({ setlist: null }),
    })
    const itemsAfterClear = await env.db
      .select()
      .from(schema.gigSetlistItems)
      .where(eq(schema.gigSetlistItems.gigId, createdEmpty.id))
    assert.equal(itemsAfterClear.length, 0)
  } finally {
    env.cleanup()
  }
})
