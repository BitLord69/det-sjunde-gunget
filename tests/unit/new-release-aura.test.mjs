import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import {
  NEW_RELEASE_WINDOW_DAYS,
  getNewReleaseStatus,
  isSongNewRelease,
  normalizeReleaseDate,
} from '../../app/utils/newRelease.ts'
import { ContentBadRequestError, saveSongWithMedia } from '../../server/utils/media/contentTransactions.ts'
import { loadDrizzleJournal, splitDrizzleSqlStatements } from '../../scripts/migrate-database.mjs'

async function applyMigrationsUpTo(client, maxIdx) {
  await client.execute('PRAGMA foreign_keys = ON')
  await client.execute(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at NUMERIC
    )
  `)
  const journal = loadDrizzleJournal()
  for (const entry of journal) {
    if (entry.idx > maxIdx) break
    const rawSql = fs.readFileSync(entry.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(rawSql)) {
      await client.execute(stmt)
    }
    await client.execute({
      sql: 'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
      args: [entry.tag, entry.when],
    })
  }
}

test('normalizeReleaseDate validates strict YYYY-MM-DD and leap years', () => {
  assert.equal(normalizeReleaseDate(null), null)
  assert.equal(normalizeReleaseDate(undefined), null)
  assert.equal(normalizeReleaseDate(''), null)
  assert.equal(normalizeReleaseDate('2026-02-29'), null) // 2026 is not a leap year
  assert.equal(normalizeReleaseDate('2028-02-29'), '2028-02-29') // 2028 is a leap year
  assert.equal(normalizeReleaseDate('2026-04-31'), null)
  assert.equal(normalizeReleaseDate('2026-12-21T12:00:00Z'), null)
  assert.equal(normalizeReleaseDate('2026-12-21'), '2026-12-21')
})

test('new release window: missing, future, release day, day 30 (final), and day 31 (expired)', () => {
  assert.equal(NEW_RELEASE_WINDOW_DAYS, 30)
  const today = '2026-12-21'

  // Missing
  assert.equal(getNewReleaseStatus({ releasedAt: null }, today).state, 'none')
  assert.equal(isSongNewRelease({ releasedAt: undefined }, today), false)

  // Future release
  const future = getNewReleaseStatus({ releasedAt: '2026-12-22' }, today)
  assert.equal(future.state, 'scheduled')
  assert.equal(future.isNew, false)

  // Release day (day 0 -> 30 days remaining)
  const releaseDay = getNewReleaseStatus({ releasedAt: '2026-12-21' }, today)
  assert.equal(releaseDay.state, 'new')
  assert.equal(releaseDay.isNew, true)
  assert.equal(releaseDay.daysSinceRelease, 0)
  assert.equal(releaseDay.daysRemaining, 30)

  // Final qualifying day (29 days ago -> 1 day remaining)
  const finalDay = getNewReleaseStatus({ releasedAt: '2026-11-22' }, today)
  assert.equal(finalDay.state, 'new')
  assert.equal(finalDay.isNew, true)
  assert.equal(finalDay.daysSinceRelease, 29)
  assert.equal(finalDay.daysRemaining, 1)

  // First expired day (30 days ago -> expired)
  const expiredDay = getNewReleaseStatus({ releasedAt: '2026-11-21' }, today)
  assert.equal(expiredDay.state, 'expired')
  assert.equal(expiredDay.isNew, false)
  assert.equal(expiredDay.daysSinceRelease, 30)
  assert.equal(expiredDay.daysRemaining, 0)
})

test('new release handles month/year boundaries, leap years, and Swedish CET/CEST DST transitions', () => {
  // Year boundary: 2025-12-20 + 29 days = 2026-01-18 (final day), 2026-01-19 (expired)
  assert.equal(isSongNewRelease({ releasedAt: '2025-12-20' }, '2026-01-18'), true)
  assert.equal(isSongNewRelease({ releasedAt: '2025-12-20' }, '2026-01-19'), false)

  // Leap year: 2028-02-29 + 29 days = 2028-03-29 (final day), 2028-03-30 (expired)
  assert.equal(isSongNewRelease({ releasedAt: '2028-02-29' }, '2028-03-29'), true)
  assert.equal(isSongNewRelease({ releasedAt: '2028-02-29' }, '2028-03-30'), false)

  // Swedish Spring Forward DST (2026-03-29 is a 23-hour day in Europe/Stockholm)
  // 2026-03-15 + 29 calendar days = 2026-04-13 (final day), 2026-04-14 (expired)
  assert.equal(isSongNewRelease({ releasedAt: '2026-03-15' }, '2026-04-13'), true)
  assert.equal(isSongNewRelease({ releasedAt: '2026-03-15' }, '2026-04-14'), false)

  // Swedish Fall Back DST (2026-10-25 is a 25-hour day in Europe/Stockholm)
  // 2026-10-10 + 29 calendar days = 2026-11-08 (final day), 2026-11-09 (expired)
  assert.equal(isSongNewRelease({ releasedAt: '2026-10-10' }, '2026-11-08'), true)
  assert.equal(isSongNewRelease({ releasedAt: '2026-10-10' }, '2026-11-09'), false)
})

test('new release uses Europe/Stockholm calendar day regardless of UTC/visitor offset and blocks unpublished songs', () => {
  // 2026-12-20T23:30:00Z is 2026-12-21 00:30 CET in Europe/Stockholm!
  const justAfterStockholmMidnight = new Date('2026-12-20T23:30:00.000Z')
  assert.equal(isSongNewRelease({ releasedAt: '2026-12-21' }, justAfterStockholmMidnight), true)

  // 2026-12-20T22:30:00Z is 2026-12-20 23:30 CET in Europe/Stockholm (still before release day)
  const justBeforeStockholmMidnight = new Date('2026-12-20T22:30:00.000Z')
  assert.equal(isSongNewRelease({ releasedAt: '2026-12-21' }, justBeforeStockholmMidnight), false)

  // Unpublished / inactive songs must never activate new-release indicator
  assert.equal(isSongNewRelease({ releasedAt: '2026-12-21', isActive: false }, '2026-12-21'), false)
  assert.equal(isSongNewRelease({ releasedAt: '2026-12-21', isPublished: false }, '2026-12-21'), false)
})

test('0005_song_release_date upgrades 0004 database preserving existing songs and validates releasedAt on save', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-p3-upgrade-'))
  const dbFile = path.join(tmpDir, 'upgrade.db')
  const client = createClient({ url: `file:${dbFile}` })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 4)
    await client.execute({
      sql: `INSERT INTO songs (id, title, is_original, embed_provider, embed_url, sort_order)
            VALUES (?, ?, 1, 'spotify', 'https://open.spotify.com/track/legacy', 0)`,
      args: ['song-legacy-1', 'Befintlig Låt'],
    })

    const journal = loadDrizzleJournal()
    const m0005 = journal.find((e) => e.tag === '0005_song_release_date')
    assert.ok(m0005, '0005_song_release_date must exist in journal')
    const sql0005 = fs.readFileSync(m0005.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(sql0005)) {
      await client.execute(stmt)
    }

    const [legacy] = await db.select().from(schema.songs).where(eq(schema.songs.id, 'song-legacy-1'))
    assert.ok(legacy)
    assert.equal(legacy.title, 'Befintlig Låt')
    assert.equal(legacy.releasedAt, null)

    // Save valid release date
    const updated = await saveSongWithMedia(db, {
      id: legacy.id,
      expectedUpdatedAt: legacy.updatedAt.toISOString(),
      title: legacy.title,
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: legacy.embedUrl,
      releasedAt: '2026-12-21',
    })
    const [afterSet] = await db.select().from(schema.songs).where(eq(schema.songs.id, legacy.id))
    assert.equal(afterSet.releasedAt, '2026-12-21')

    // Clear release date
    await saveSongWithMedia(db, {
      id: legacy.id,
      expectedUpdatedAt: updated.updatedAt.toISOString(),
      title: legacy.title,
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: legacy.embedUrl,
      releasedAt: null,
    })
    const [afterClear] = await db.select().from(schema.songs).where(eq(schema.songs.id, legacy.id))
    assert.equal(afterClear.releasedAt, null)

    // Reject impossible calendar date
    await assert.rejects(
      () =>
        saveSongWithMedia(db, {
          title: 'Bad Date Song',
          isOriginal: true,
          embedProvider: 'spotify',
          embedUrl: 'https://open.spotify.com/track/bad',
          releasedAt: '2026-02-29',
        }),
      ContentBadRequestError,
    )
  } finally {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Windows libSQL handle release may lag briefly
    }
  }
})
