import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import { loadDrizzleJournal, splitDrizzleSqlStatements } from '../../scripts/migrate-database.mjs'
import { saveVideoWithMedia } from '../../server/utils/media/contentTransactions.ts'
import { validateVercelCronConfig } from '../../server/utils/jobs/vercelConfig.ts'
import {
  SETTINGS_KEY_CHANNEL_STATS,
  SETTINGS_KEY_SYNC_LOCK,
  SETTINGS_KEY_SYNC_STATUS,
  YOUTUBE_STATS_RETENTION_MS,
  YouTubeApiRequestError,
  chunkYouTubeIds,
  getCachedYouTubeChannelStatistics,
  getYouTubeStatsSyncStatus,
  maskExpiredVideoStats,
  parseChannelStatisticsResponse,
  parseVideosStatisticsResponse,
  parseVideosStatisticsResponseDetailed,
  parseYouTubeCount,
  sanitizeYouTubeError,
  syncYouTubeStatistics,
} from '../../server/utils/youtubeStatsSync.ts'
import {
  SETTINGS_KEY_YOUTUBE_CHANNEL_ID,
  SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR,
  SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED,
  getConfiguredYouTubeChannelIdFromSettings,
} from '../../server/utils/youtubeChannelConfig.ts'
import {
  compareAdminYouTubeVideos,
  compareNullableNumbers,
  compareVideos,
  formatYouTubeCount,
  formatYouTubeMetricLabel,
  hasAnyYouTubeStats,
  sortAdminYouTubeVideos,
  sortVideos,
} from '../../app/utils/youtubeStats.ts'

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

async function createMigratedTestDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-yt-stats-'))
  const dbFile = path.join(tmpDir, 'test.db')
  const url = `file:${dbFile}`
  const client = createClient({ url })
  await applyMigrationsUpTo(client, 6)
  const db = drizzle(client, { schema })
  const extraClients = []
  return {
    url,
    client,
    db,
    openIndependentConnection: () => {
      const c = createClient({ url })
      extraClients.push(c)
      return { client: c, db: drizzle(c, { schema }) }
    },
    cleanup: () => {
      for (const c of extraClients) {
        try {
          c.close()
        } catch {
          // ignore
        }
      }
      client.close()
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch {
        // Ignore transient Windows SQLite handle release delay in OS temp dir
      }
    },
  }
}

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

test('0006_youtube_statistics upgrades 0005 database preserving existing videos with nullable stats', async () => {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })
  try {
    await applyMigrationsUpTo(client, 5)
    await client.execute({
      sql: `INSERT INTO videos (id, youtube_id, title, url, is_active, sort_order)
            VALUES (?, ?, ?, ?, 1, 2)`,
      args: ['vid-old-1', 'oldVid00001', 'Äldre liveklipp', 'https://www.youtube.com/watch?v=oldVid00001'],
    })

    const journal = loadDrizzleJournal()
    const m0006 = journal.find((e) => e.tag === '0006_youtube_statistics')
    assert.ok(m0006, '0006_youtube_statistics must exist in journal')
    for (const stmt of splitDrizzleSqlStatements(fs.readFileSync(m0006.filePath, 'utf8'))) {
      await client.execute(stmt)
    }

    const [row] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'vid-old-1'))
    assert.ok(row)
    assert.equal(row.title, 'Äldre liveklipp')
    assert.equal(row.sortOrder, 2)
    assert.equal(row.youtubeViewCount, null)
    assert.equal(row.youtubeLikeCount, null)
    assert.equal(row.youtubeCommentCount, null)
    assert.equal(row.youtubeStatsSyncedAt, null)
  } finally {
    client.close()
  }
})

test('parseYouTubeCount, chunkYouTubeIds, and sanitizeYouTubeError handle edge cases safely', () => {
  assert.equal(parseYouTubeCount('0'), 0)
  assert.equal(parseYouTubeCount(0), 0)
  assert.equal(parseYouTubeCount('2500000000'), 2_500_000_000)
  assert.equal(parseYouTubeCount(null), null)
  assert.equal(parseYouTubeCount(undefined), null)
  assert.equal(parseYouTubeCount(''), null)
  assert.equal(parseYouTubeCount('-5'), null)
  assert.equal(parseYouTubeCount('12.5'), null)
  assert.equal(parseYouTubeCount('abc'), null)

  // Deduplication and 50-item batching
  const ids = []
  for (let i = 0; i < 120; i++) {
    ids.push(`vidId${String(i).padStart(6, '0')}`)
  }
  ids.push('vidId000000', 'vidId000001', 'invalid-short')
  const batches = chunkYouTubeIds(ids)
  assert.equal(batches.length, 3)
  assert.equal(batches[0].length, 50)
  assert.equal(batches[1].length, 50)
  assert.equal(batches[2].length, 20)

  // Secret sanitization
  const fakeKey = 'AIzaSyFakeSecretKey1234567890abcd'
  const rawErr = `Request failed for https://www.googleapis.com/youtube/v3/videos?key=${fakeKey}&part=statistics`
  const sanitized = sanitizeYouTubeError(new Error(rawErr), fakeKey)
  assert.ok(!sanitized.includes(fakeKey), 'API key must never appear in sanitized error')
  assert.ok(sanitized.includes('[REDACTED]'))
})

test('parseVideosStatisticsResponse validates envelopes, matches by ID, preserves 0 vs absent, and rejects malformed items', () => {
  // Invalid envelopes throw YouTubeApiRequestError('malformed')
  for (const invalidEnvelope of [
    null,
    undefined,
    'text',
    [],
    {},
    { kind: 'youtube#videoListResponse' },
    { items: null },
    { items: 'not-an-array' },
    { items: {} },
    { kind: 'youtube#wrongType', items: [] },
    { error: { code: 500 }, items: [] },
  ]) {
    assert.throws(
      () => parseVideosStatisticsResponse(invalidEnvelope),
      (err) => err instanceof YouTubeApiRequestError && err.kind === 'malformed',
      `Expected malformed error for envelope: ${JSON.stringify(invalidEnvelope)}`,
    )
  }

  // Valid empty collection
  const emptyDetailed = parseVideosStatisticsResponseDetailed({ kind: 'youtube#videoListResponse', items: [] })
  assert.equal(emptyDetailed.statsById.size, 0)
  assert.equal(emptyDetailed.invalidItemCount, 0)
  assert.equal(emptyDetailed.unidentifiedInvalidItemCount, 0)

  // Mixed valid + malformed items
  const detailed = parseVideosStatisticsResponseDetailed({
    items: [
      { id: 'vid00000002', statistics: { viewCount: '0', likeCount: '0' } }, // comments disabled (omitted)
      { id: 'vid00000001', statistics: { viewCount: '12487', likeCount: '348', commentCount: '27' } },
      { id: 'vid00000003', statistics: { viewCount: 'not-a-number', likeCount: '-10', commentCount: '5' } },
      { id: 'vid00000004', statistics: null },
      { id: 'vid00000005' },
      null,
      { id: 'short', statistics: { viewCount: '10' } },
    ],
  })

  assert.equal(detailed.statsById.size, 2)
  assert.equal(detailed.invalidItemCount, 5)
  assert.equal(detailed.unidentifiedInvalidItemCount, 2)
  assert.ok(detailed.invalidVideoIds.has('vid00000003'))
  assert.ok(detailed.invalidVideoIds.has('vid00000004'))
  assert.ok(detailed.invalidVideoIds.has('vid00000005'))
  assert.deepEqual(detailed.statsById.get('vid00000001'), {
    videoId: 'vid00000001',
    viewCount: 12487,
    likeCount: 348,
    commentCount: 27,
  })
  assert.deepEqual(detailed.statsById.get('vid00000002'), {
    videoId: 'vid00000002',
    viewCount: 0,
    likeCount: 0,
    commentCount: null,
  })
})

test('parseChannelStatisticsResponse respects hiddenSubscriberCount and channel ID matching', () => {
  const hidden = parseChannelStatisticsResponse(
    {
      items: [
        {
          id: 'UCFbpKRd0ggDlw4RPIXwIauQ',
          statistics: {
            viewCount: '99123',
            subscriberCount: '0',
            hiddenSubscriberCount: true,
            videoCount: '22',
          },
        },
      ],
    },
    'UCFbpKRd0ggDlw4RPIXwIauQ',
  )
  assert.ok(hidden)
  assert.equal(hidden.hiddenSubscriberCount, true)
  assert.equal(hidden.subscriberCount, null)
  assert.equal(hidden.viewCount, 99123)
  assert.equal(hidden.videoCount, 22)

  // Mismatched channel ID rejected
  assert.equal(
    parseChannelStatisticsResponse(
      { items: [{ id: 'UCWrongChannelId00000000', statistics: { viewCount: '10' } }] },
      'UCFbpKRd0ggDlw4RPIXwIauQ',
    ),
    null,
  )
})

test('syncYouTubeStatistics batches >50 videos, matches by ID, preserves editorial fields, and allows downward corrections', async () => {
  const { db, cleanup } = await createMigratedTestDb()
  try {
    const fixedNow = Date.UTC(2026, 11, 21, 4, 0, 0)
    const originalUpdatedAt = new Date(fixedNow - 86_400_000)

    // Insert 55 videos (including manually added / older videos)
    for (let i = 0; i < 55; i++) {
      const ytId = `ytVid${String(i).padStart(6, '0')}`
      await db.insert(schema.videos).values({
        id: `vid-${i}`,
        youtubeId: ytId,
        title: `Låt nummer ${i}`,
        description: `Redaktionell text ${i}`,
        url: `https://www.youtube.com/watch?v=${ytId}`,
        isActive: i % 2 === 0,
        sortOrder: i,
        youtubeViewCount: i === 0 ? 5000 : null, // Will decrease to 4800 to test downward correction
        youtubeStatsSyncedAt: i === 0 ? new Date(fixedNow - 10_000) : null,
        createdAt: originalUpdatedAt,
        updatedAt: originalUpdatedAt,
      })
    }

    const calls = []
    const mockFetch = async (urlString) => {
      const url = new URL(urlString)
      calls.push({ pathname: url.pathname, idCount: (url.searchParams.get('id') || '').split(',').filter(Boolean).length })

      if (url.pathname.endsWith('/videos')) {
        const ids = (url.searchParams.get('id') || '').split(',').filter(Boolean)
        // Return in REVERSE order to prove ID matching (never array order)
        const items = [...ids].reverse().map((id) => {
          const idx = Number(id.replace('ytVid', ''))
          return {
            id,
            statistics: {
              viewCount: idx === 0 ? '4800' : String(idx * 100),
              ...(idx === 1 ? {} : { likeCount: String(idx * 5) }), // idx 1 has hidden likes
              commentCount: String(idx),
            },
          }
        })
        return makeJsonResponse({ items })
      }

      if (url.pathname.endsWith('/channels')) {
        return makeJsonResponse({
          items: [
            {
              id: 'UCFbpKRd0ggDlw4RPIXwIauQ',
              statistics: { subscriberCount: '640', hiddenSubscriberCount: false, viewCount: '52000', videoCount: '55' },
            },
          ],
        })
      }
      return makeJsonResponse({}, 404)
    }

    const res = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'test-key-123' },
      clock: () => fixedNow,
      fetchImpl: mockFetch,
      retryDelayMs: 0,
    })

    assert.equal(res.status, 'updated')
    assert.equal(res.updatedCount, 55)
    assert.equal(res.batchCount, 2)
    assert.equal(res.channelUpdated, true)

    // Exactly 2 videos.list calls (50 + 5) and 1 channels.list call
    assert.equal(calls.filter((c) => c.pathname.endsWith('/videos')).length, 2)
    assert.equal(calls[0].idCount, 50)
    assert.equal(calls[1].idCount, 5)
    assert.equal(calls.filter((c) => c.pathname.endsWith('/channels')).length, 1)

    // Verify downward correction + editorial fields untouched (including updatedAt)
    const [v0] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'vid-0'))
    assert.equal(v0.youtubeViewCount, 4800)
    assert.equal(v0.youtubeLikeCount, 0)
    assert.equal(v0.youtubeCommentCount, 0)
    assert.equal(v0.title, 'Låt nummer 0')
    assert.equal(v0.description, 'Redaktionell text 0')
    assert.equal(v0.updatedAt.getTime(), originalUpdatedAt.getTime())

    // Verify hidden likes remain null (not 0)
    const [v1] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'vid-1'))
    assert.equal(v1.youtubeViewCount, 100)
    assert.equal(v1.youtubeLikeCount, null)
    assert.equal(v1.youtubeCommentCount, 1)

    // Verify channel cache
    const channel = await getCachedYouTubeChannelStatistics(db, fixedNow)
    assert.ok(channel)
    assert.equal(channel.subscriberCount, 640)
    assert.equal(channel.viewCount, 52000)
    assert.equal(channel.videoCount, 55)
  } finally {
    cleanup()
  }
})

test('syncYouTubeStatistics handles empty catalogue, missing API key, invalid key, quota exhaustion, retries, and partial batch failure', async () => {
  const { db, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 5, 0, 0)

    // 1. Missing API key skips gracefully without throwing
    const missingRes = await syncYouTubeStatistics({
      db,
      env: {},
      clock: () => t0,
      retryDelayMs: 0,
    })
    assert.equal(missingRes.status, 'missing_api_key')
    assert.equal(missingRes.errorCode, 'MISSING_API_KEY')

    // 2. Empty catalogue succeeds with channel stats only (0 videos.list calls)
    let videoCalls = 0
    const emptyRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 1000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) videoCalls++
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '500', viewCount: '10000', videoCount: '0' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(emptyRes.status, 'updated')
    assert.equal(videoCalls, 0)
    assert.equal(emptyRes.channelUpdated, true)

    // Seed two videos with existing fresh cached stats
    await db.insert(schema.videos).values([
      {
        id: 'v-a',
        youtubeId: 'videoAAA001',
        title: 'Video A',
        url: 'https://www.youtube.com/watch?v=videoAAA001',
        isActive: true,
        youtubeViewCount: 900,
        youtubeLikeCount: 40,
        youtubeCommentCount: 5,
        youtubeStatsSyncedAt: new Date(t0),
      },
      {
        id: 'v-b',
        youtubeId: 'videoBBB002',
        title: 'Video B (Private/Deleted)',
        url: 'https://www.youtube.com/watch?v=videoBBB002',
        isActive: true,
        youtubeViewCount: 300,
        youtubeLikeCount: 10,
        youtubeCommentCount: 2,
        youtubeStatsSyncedAt: new Date(t0),
      },
    ])

    // 3. Quota exhaustion preserves existing valid stats and makes NO retries
    let quotaCalls = 0
    const quotaRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'secret-key-xyz' },
      clock: () => t0 + 5000,
      fetchImpl: async () => {
        quotaCalls++
        return makeJsonResponse({ error: { code: 403, message: 'Quota exceeded', errors: [{ reason: 'quotaExceeded' }] } }, 403)
      },
      retryDelayMs: 0,
    })
    assert.equal(quotaRes.status, 'quota_exceeded')
    assert.equal(quotaCalls, 1, 'Quota error must not retry or call channels.list')
    const [vaAfterQuota] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'v-a'))
    assert.equal(vaAfterQuota.youtubeViewCount, 900, 'Existing valid stats must be preserved on quota failure')

    // 4. Invalid API key fails cleanly with no retries and zero key leakage
    let keyCalls = 0
    const invalidKeyRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'AIzaSyDoNotLeakThisKey9999999999' },
      clock: () => t0 + 10_000,
      fetchImpl: async () => {
        keyCalls++
        return makeJsonResponse({ error: { code: 400, message: 'API key not valid', errors: [{ reason: 'keyInvalid' }] } }, 400)
      },
      retryDelayMs: 0,
    })
    assert.equal(invalidKeyRes.status, 'invalid_api_key')
    assert.equal(keyCalls, 1)
    assert.ok(!invalidKeyRes.messageSv.includes('AIzaSyDoNotLeakThisKey9999999999'))

    // 5. Transient 503 retries and succeeds; missing video (private/deleted) cleared as unavailable
    let transientAttempt = 0
    const retryRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 20_000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          transientAttempt++
          if (transientAttempt === 1) {
            return makeJsonResponse({ error: { code: 503, message: 'Backend Error' } }, 503)
          }
          // Only return videoAAA001; videoBBB002 is private/deleted
          return makeJsonResponse({
            items: [{ id: 'videoAAA001', statistics: { viewCount: '1200', likeCount: '55', commentCount: '8' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '600', viewCount: '20000', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(transientAttempt, 2)
    assert.equal(retryRes.status, 'partial')
    assert.equal(retryRes.updatedCount, 1)
    assert.equal(retryRes.unavailableCount, 1)

    const [vaUpdated] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'v-a'))
    const [vbCleared] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'v-b'))
    assert.equal(vaUpdated.youtubeViewCount, 1200)
    assert.equal(vbCleared.youtubeViewCount, null, 'Private/deleted video stats must be cleared')
    assert.equal(vbCleared.title, 'Video B (Private/Deleted)', 'Editorial title must remain intact')
  } finally {
    cleanup()
  }
})

test('concurrency lock, manual cooldown, stale-write protection, 30-day retention, and YouTube ID replacement', async () => {
  const { db, cleanup } = await createMigratedTestDb()
  try {
    const tNow = Date.UTC(2026, 11, 21, 10, 0, 0)

    const saved = await saveVideoWithMedia(db, {
      youtubeId: 'origId00001',
      title: 'Original Video',
      url: 'https://www.youtube.com/watch?v=origId00001',
      isActive: true,
    })

    // 1. Overlapping concurrent run is blocked with in_progress
    let releaseFirstFetch
    const firstFetchGate = new Promise((resolve) => {
      releaseFirstFetch = resolve
    })

    const firstRunPromise = syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => tNow,
      trigger: 'manual',
      cooldownMs: 60_000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          await firstFetchGate
          return makeJsonResponse({
            items: [{ id: 'origId00001', statistics: { viewCount: '500', likeCount: '20', commentCount: '3' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '640', viewCount: '40000', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })

    // Wait a tick for lock to acquire
    await new Promise((r) => setTimeout(r, 15))

    const overlappingRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => tNow + 50,
      trigger: 'manual',
      bypassCooldown: true,
      retryDelayMs: 0,
    })
    assert.equal(overlappingRes.status, 'in_progress')

    releaseFirstFetch()
    const firstRes = await firstRunPromise
    assert.equal(firstRes.status, 'updated')

    // 2. Manual refresh within cooldown returns cooldown status with retryAfterMs
    const cooldownRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => tNow + 10_000,
      trigger: 'manual',
      cooldownMs: 60_000,
      retryDelayMs: 0,
    })
    assert.equal(cooldownRes.status, 'cooldown')
    assert.equal(cooldownRes.retryAfterMs, 50_000)

    const statusObj = await getYouTubeStatsSyncStatus(db, { YOUTUBE_API_KEY: 'valid-key' }, tNow + 10_000)
    assert.equal(statusObj.hasApiKey, true)
    assert.equal(statusObj.cooldownRemainingMs, 50_000)

    // 3. Stale-write protection: older clock cannot overwrite newer synced stats
    await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => tNow - 5000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'origId00001', statistics: { viewCount: '1', likeCount: '1', commentCount: '1' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '1', viewCount: '1', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })
    const [afterStale] = await db.select().from(schema.videos).where(eq(schema.videos.id, saved.id))
    assert.equal(afterStale.youtubeViewCount, 500, 'Stale sync must not overwrite newer stats')

    // 4. 30-day retention masking on read
    const freshMasked = maskExpiredVideoStats(afterStale, tNow + YOUTUBE_STATS_RETENTION_MS - 1000)
    assert.equal(freshMasked.youtubeViewCount, 500)
    const expiredMasked = maskExpiredVideoStats(afterStale, tNow + YOUTUBE_STATS_RETENTION_MS + 1000)
    assert.equal(expiredMasked.youtubeViewCount, null)
    assert.equal(expiredMasked.youtubeStatsSyncedAt, null)

    // 5. Replacing youtubeId via saveVideoWithMedia resets cached stats to null
    await saveVideoWithMedia(db, {
      id: saved.id,
      expectedUpdatedAt: saved.updatedAt.toISOString(),
      youtubeId: 'newVid00002',
      title: 'Original Video (Ny länk)',
      url: 'https://www.youtube.com/watch?v=newVid00002',
      isActive: true,
    })
    const [afterIdChange] = await db.select().from(schema.videos).where(eq(schema.videos.id, saved.id))
    assert.equal(afterIdChange.youtubeId, 'newVid00002')
    assert.equal(afterIdChange.youtubeViewCount, null)
    assert.equal(afterIdChange.youtubeLikeCount, null)
    assert.equal(afterIdChange.youtubeCommentCount, null)
    assert.equal(afterIdChange.youtubeStatsSyncedAt, null)
  } finally {
    cleanup()
  }
})

test('frontend formatting, singular/plural labels, sorting, and five native vercel.json crons', () => {
  // Formatting
  const sv12487 = formatYouTubeCount(12487, 'sv')
  assert.ok(sv12487 && sv12487.replace(/\s/g, ' ') === '12 487')
  assert.equal(formatYouTubeCount(12487, 'en'), '12,487')
  assert.equal(formatYouTubeCount(0, 'sv'), '0')
  assert.equal(formatYouTubeCount(null, 'sv'), null)

  // Singular / plural labels
  assert.equal(formatYouTubeMetricLabel('views', 1, 'sv'), '1 visning')
  assert.equal(formatYouTubeMetricLabel('views', 2, 'sv'), '2 visningar')
  assert.equal(formatYouTubeMetricLabel('likes', 1, 'sv'), '1 gilla-markering')
  assert.equal(formatYouTubeMetricLabel('likes', 0, 'sv'), '0 gilla-markeringar')
  assert.equal(formatYouTubeMetricLabel('comments', 1, 'en'), '1 comment')
  assert.equal(formatYouTubeMetricLabel('comments', 27, 'en'), '27 comments')

  assert.equal(hasAnyYouTubeStats({ youtubeViewCount: null, youtubeLikeCount: null, youtubeCommentCount: null }), false)
  assert.equal(hasAnyYouTubeStats({ youtubeViewCount: 0, youtubeLikeCount: null, youtubeCommentCount: null }), true)

  // Sorting & deterministic tie-breaking
  const sample = [
    { id: 'v1', title: 'Alpha', publishedAt: '2026-01-10T00:00:00Z', sortOrder: 0, youtubeViewCount: null },
    { id: 'v2', title: 'Beta', publishedAt: '2026-06-15T00:00:00Z', sortOrder: 1, youtubeViewCount: 0 },
    { id: 'v3', title: 'Gamma', publishedAt: '2026-03-01T00:00:00Z', sortOrder: 2, youtubeViewCount: 1500 },
    { id: 'v4', title: 'Delta', publishedAt: '2026-09-01T00:00:00Z', sortOrder: 3, youtubeViewCount: 1500 },
  ]

  assert.deepEqual(sortVideos(sample, 'default').map((v) => v.id), ['v1', 'v2', 'v3', 'v4'])
  assert.deepEqual(sortVideos(sample, 'most_viewed').map((v) => v.id), ['v4', 'v3', 'v2', 'v1'])
  assert.deepEqual(sortVideos(sample, 'newest').map((v) => v.id), ['v4', 'v2', 'v3', 'v1'])
  assert.deepEqual(sortVideos(sample, 'oldest').map((v) => v.id), ['v1', 'v3', 'v2', 'v4'])

  // Strict vercel.json cutover stage validation (both Stage 1 & Stage 2 pass normal CI; mixed/invalid fail)
  const vercelCfg = JSON.parse(fs.readFileSync('vercel.json', 'utf8'))
  const cronValidation = validateVercelCronConfig(vercelCfg)
  assert.equal(cronValidation.valid, true, `Invalid vercel.json crons: ${cronValidation.errors.join('; ')}`)
  if (process.env.CRON_CUTOVER_STAGE === 'stage1') {
    assert.equal(cronValidation.stage, 'stage1_legacy')
  } else if (process.env.CRON_CUTOVER_STAGE === 'stage2') {
    assert.equal(cronValidation.stage, 'stage2_native_option_a')
  } else {
    assert.ok(cronValidation.stage === 'stage1_legacy' || cronValidation.stage === 'stage2_native_option_a')
  }
})

test('Phase 5: public and CMS sorting comparators are reflexive, antisymmetric, deterministic on ties, and place nulls last', () => {
  // compareNullableNumbers invariants
  assert.equal(compareNullableNumbers(100, 100, 'desc'), 0)
  assert.equal(compareNullableNumbers(100, 100, 'asc'), 0)
  assert.equal(compareNullableNumbers(0, 0, 'desc'), 0)
  assert.equal(compareNullableNumbers(null, null, 'desc'), 0)
  assert.equal(compareNullableNumbers(null, null, 'asc'), 0)
  assert.equal(compareNullableNumbers(0, null, 'desc'), -1)
  assert.equal(compareNullableNumbers(0, null, 'asc'), -1)
  assert.equal(compareNullableNumbers(null, 0, 'desc'), 1)
  assert.equal(compareNullableNumbers(null, 0, 'asc'), 1)

  const tiedDataset = [
    {
      id: 'id-4',
      title: 'Älgblues',
      publishedAt: '2026-05-01T12:00:00Z',
      sortOrder: 1,
      youtubeViewCount: 500,
      youtubeLikeCount: 10,
      youtubeCommentCount: 0,
      youtubeStatsSyncedAt: '2026-12-20T10:00:00Z',
    },
    {
      id: 'id-2',
      title: 'Blues i natten',
      publishedAt: '2026-05-01T12:00:00Z',
      sortOrder: 1,
      youtubeViewCount: 500,
      youtubeLikeCount: 10,
      youtubeCommentCount: 0,
      youtubeStatsSyncedAt: '2026-12-20T10:00:00Z',
    },
    {
      id: 'id-1',
      title: 'Blues i natten',
      publishedAt: '2026-05-01T12:00:00Z',
      sortOrder: 1,
      youtubeViewCount: 500,
      youtubeLikeCount: 10,
      youtubeCommentCount: 0,
      youtubeStatsSyncedAt: '2026-12-20T10:00:00Z',
    },
    {
      id: 'id-3',
      title: 'Akustisk demo',
      publishedAt: '2026-05-01T12:00:00Z',
      sortOrder: 0,
      youtubeViewCount: 0,
      youtubeLikeCount: 0,
      youtubeCommentCount: null,
      youtubeStatsSyncedAt: null,
    },
    {
      id: 'id-5',
      title: 'Okänd video B',
      publishedAt: null,
      sortOrder: 2,
      youtubeViewCount: null,
      youtubeLikeCount: null,
      youtubeCommentCount: null,
      youtubeStatsSyncedAt: null,
    },
    {
      id: 'id-6',
      title: 'Okänd video A',
      publishedAt: null,
      sortOrder: 2,
      youtubeViewCount: null,
      youtubeLikeCount: null,
      youtubeCommentCount: null,
      youtubeStatsSyncedAt: null,
    },
  ]

  // Reflexivity & antisymmetry across ALL public sort modes
  for (const mode of ['most_viewed', 'newest', 'oldest']) {
    for (const a of tiedDataset) {
      assert.equal(compareVideos(a, a, mode), 0, `Public ${mode}: cmp(a, a) must be 0`)
      for (const b of tiedDataset) {
        const ab = Math.sign(compareVideos(a, b, mode))
        const ba = Math.sign(compareVideos(b, a, mode))
        assert.equal(ab + ba, 0, `Public ${mode}: cmp(${a.id}, ${b.id}) must be opposite of cmp(${b.id}, ${a.id})`)
      }
    }
    const sortedForward = sortVideos(tiedDataset, mode).map((v) => v.id)
    const sortedReversed = sortVideos([...tiedDataset].reverse(), mode).map((v) => v.id)
    assert.deepEqual(sortedForward, sortedReversed, `Public ${mode} must be independent of input order`)
  }

  // Exact tie-breaking on equal views + equal publishedAt -> Swedish title -> id
  assert.deepEqual(
    sortVideos(tiedDataset, 'most_viewed').map((v) => v.id),
    ['id-1', 'id-2', 'id-4', 'id-3', 'id-6', 'id-5'],
  )
  // Exact tie-breaking on equal publishedAt -> sortOrder -> Swedish title -> id, nulls last
  assert.deepEqual(
    sortVideos(tiedDataset, 'newest').map((v) => v.id),
    ['id-3', 'id-1', 'id-2', 'id-4', 'id-6', 'id-5'],
  )
  assert.deepEqual(
    sortVideos(tiedDataset, 'oldest').map((v) => v.id),
    ['id-3', 'id-1', 'id-2', 'id-4', 'id-6', 'id-5'],
  )

  // Reflexivity, antisymmetry, and determinism across ALL CMS admin sort keys and directions
  for (const key of ['views', 'likes', 'comments', 'publishedAt', 'syncedAt', 'title']) {
    for (const dir of ['desc', 'asc']) {
      for (const a of tiedDataset) {
        assert.equal(compareAdminYouTubeVideos(a, a, key, dir), 0, `Admin ${key}/${dir}: cmp(a, a) must be 0`)
        for (const b of tiedDataset) {
          const ab = Math.sign(compareAdminYouTubeVideos(a, b, key, dir))
          const ba = Math.sign(compareAdminYouTubeVideos(b, a, key, dir))
          assert.equal(ab + ba, 0, `Admin ${key}/${dir}: antisymmetry failed for ${a.id} vs ${b.id}`)
        }
      }
      const fwd = sortAdminYouTubeVideos(tiedDataset, key, dir).map((v) => v.id)
      const rev = sortAdminYouTubeVideos([...tiedDataset].reverse(), key, dir).map((v) => v.id)
      assert.deepEqual(fwd, rev, `Admin ${key}/${dir} must be deterministic regardless of initial order`)
    }
  }

  // Missing values stay last in both asc and desc for numeric/date columns
  const ascViews = sortAdminYouTubeVideos(tiedDataset, 'views', 'asc').map((v) => v.id)
  assert.deepEqual(ascViews, ['id-3', 'id-1', 'id-2', 'id-4', 'id-6', 'id-5'])
  const descLikes = sortAdminYouTubeVideos(tiedDataset, 'likes', 'desc').map((v) => v.id)
  assert.deepEqual(descLikes, ['id-1', 'id-2', 'id-4', 'id-3', 'id-6', 'id-5'])
})

test('Phase 1: malformed video and channel API responses preserve cached stats and lastSucceededAt', async () => {
  const { db, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 8, 0, 0)
    await db.insert(schema.videos).values([
      {
        id: 'v-keep-1',
        youtubeId: 'keepVid0001',
        title: 'Keep 1',
        url: 'https://www.youtube.com/watch?v=keepVid0001',
        isActive: true,
        youtubeViewCount: 1234,
        youtubeLikeCount: 56,
        youtubeCommentCount: 7,
        youtubeStatsSyncedAt: new Date(t0),
      },
      {
        id: 'v-keep-2',
        youtubeId: 'keepVid0002',
        title: 'Keep 2',
        url: 'https://www.youtube.com/watch?v=keepVid0002',
        isActive: true,
        youtubeViewCount: 500,
        youtubeLikeCount: 25,
        youtubeCommentCount: 3,
        youtubeStatsSyncedAt: new Date(t0),
      },
      {
        id: 'v-keep-3',
        youtubeId: 'keepVid0003',
        title: 'Keep 3',
        url: 'https://www.youtube.com/watch?v=keepVid0003',
        isActive: true,
        youtubeViewCount: 750,
        youtubeLikeCount: 30,
        youtubeCommentCount: 4,
        youtubeStatsSyncedAt: new Date(t0),
      },
    ])

    // Seed an initial valid sync & channel cache
    await db.insert(schema.siteSettings).values([
      {
        key: SETTINGS_KEY_CHANNEL_STATS,
        value: JSON.stringify({
          channelId: 'UCFbpKRd0ggDlw4RPIXwIauQ',
          subscriberCount: 640,
          hiddenSubscriberCount: false,
          viewCount: 48000,
          videoCount: 18,
          syncedAt: t0,
        }),
        createdAt: new Date(t0),
        updatedAt: new Date(t0),
      },
      {
        key: SETTINGS_KEY_SYNC_STATUS,
        value: JSON.stringify({
          status: 'updated',
          trigger: 'cron',
          lastAttemptedAt: t0,
          lastSucceededAt: t0,
          updatedCount: 3,
          unavailableCount: 0,
          failedCount: 0,
          totalEligible: 3,
          batchCount: 1,
          channelUpdated: true,
          messageSv: 'OK',
          errorCode: null,
        }),
        createdAt: new Date(t0),
        updatedAt: new Date(t0),
      },
    ])

    // 1. HTTP 200 with empty object {}, missing items, null items, non-array items
    for (const [idx, badBody] of [{}, { kind: 'youtube#videoListResponse' }, { items: null }, { items: 'bad' }].entries()) {
      const res = await syncYouTubeStatistics({
        db,
        env: { YOUTUBE_API_KEY: 'valid-key' },
        clock: () => t0 + (idx + 1) * 1000,
        fetchImpl: async () => makeJsonResponse(badBody, 200),
        retryDelayMs: 0,
      })
      assert.equal(res.status, 'failed')
      assert.equal(res.updatedCount, 0)
      assert.equal(res.unavailableCount, 0, 'Malformed payload must never mark videos unavailable')
      assert.equal(res.failedCount, 3)
      assert.equal(res.lastSucceededAt, t0, 'lastSucceededAt must not advance on failed sync')

      const rows = await db.select().from(schema.videos)
      assert.equal(rows.find((r) => r.id === 'v-keep-1').youtubeViewCount, 1234)
      assert.equal(rows.find((r) => r.id === 'v-keep-2').youtubeViewCount, 500)
      assert.equal(rows.find((r) => r.id === 'v-keep-3').youtubeViewCount, 750)
      const ch = await getCachedYouTubeChannelStatistics(db, t0 + (idx + 1) * 1000)
      assert.equal(ch.viewCount, 48000, 'Channel cache must be preserved after malformed channel response')
    }

    // 2. Partially malformed batch: 1 valid (with 0 counts), 1 malformed statistics, 1 unidentified null item
    const partialMalformedRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 10_000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'keepVid0001', statistics: { viewCount: '0', likeCount: '0' } }, // legitimate 0 + absent commentCount
              { id: 'keepVid0002', statistics: { viewCount: 'corrupt', likeCount: '10' } }, // malformed item
              null, // unidentified corrupt item -> must protect absent keepVid0003!
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { viewCount: 'not-a-num' } }],
        })
      },
      retryDelayMs: 0,
    })

    assert.equal(partialMalformedRes.status, 'partial')
    assert.equal(partialMalformedRes.updatedCount, 1)
    assert.equal(partialMalformedRes.unavailableCount, 0, 'Unidentified corrupt item must protect absent video from deletion')
    assert.equal(partialMalformedRes.failedCount, 2)
    assert.equal(partialMalformedRes.channelUpdated, false)

    const afterPartial = await db.select().from(schema.videos)
    const v1 = afterPartial.find((r) => r.id === 'v-keep-1')
    const v2 = afterPartial.find((r) => r.id === 'v-keep-2')
    const v3 = afterPartial.find((r) => r.id === 'v-keep-3')
    assert.equal(v1.youtubeViewCount, 0)
    assert.equal(v1.youtubeLikeCount, 0)
    assert.equal(v1.youtubeCommentCount, null)
    assert.equal(v2.youtubeViewCount, 500, 'Malformed item must preserve previous cached stats')
    assert.equal(v3.youtubeViewCount, 750, 'Absent video in batch with unidentified corrupt item must preserve cached stats')

    // 3. Valid empty result collection { items: [] } confirms all videos unavailable per YouTube API contract
    const emptyValidRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 20_000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({ kind: 'youtube#videoListResponse', items: [] })
        }
        return makeJsonResponse({
          kind: 'youtube#channelListResponse',
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '645', viewCount: '49000', videoCount: '18' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(emptyValidRes.status, 'partial')
    assert.equal(emptyValidRes.unavailableCount, 3)
    assert.equal(emptyValidRes.failedCount, 0)
    assert.equal(emptyValidRes.channelUpdated, true)
    const afterEmpty = await db.select().from(schema.videos)
    assert.ok(afterEmpty.every((r) => r.youtubeViewCount === null))
  } finally {
    cleanup()
  }
})

test('Phase 2: atomic distributed lock across independent DB connections, ownership fencing, lease renewal, and error cleanup', async () => {
  const { db, openIndependentConnection, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 12, 0, 0)
    await db.insert(schema.videos).values({
      id: 'v-lock-1',
      youtubeId: 'lockVid0001',
      title: 'Lock Video',
      url: 'https://www.youtube.com/watch?v=lockVid0001',
      isActive: true,
    })

    const connA = openIndependentConnection()
    const connB = openIndependentConnection()

    // 1. Simultaneous manual requests on two independent connections (simulating two serverless instances)
    let releaseA
    const gateA = new Promise((resolve) => {
      releaseA = resolve
    })
    let fetchCalls = 0

    const runA = syncYouTubeStatistics({
      db: connA.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0,
      trigger: 'manual',
      bypassCooldown: true,
      fetchImpl: async (url) => {
        fetchCalls++
        if (url.includes('/videos')) {
          await gateA
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '100', likeCount: '10', commentCount: '1' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '100', viewCount: '1000', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })

    await new Promise((r) => setTimeout(r, 25))

    const runB = await syncYouTubeStatistics({
      db: connB.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 10,
      trigger: 'manual',
      bypassCooldown: true,
      fetchImpl: async () => {
        fetchCalls++
        throw new Error('Second overlapping sync must never call YouTube API')
      },
      retryDelayMs: 0,
    })
    assert.equal(runB.status, 'in_progress')

    // Cron request also respects active manual lock
    const runCron = await syncYouTubeStatistics({
      db: connB.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 20,
      trigger: 'cron',
      fetchImpl: async () => {
        throw new Error('Overlapping cron must never call YouTube API')
      },
      retryDelayMs: 0,
    })
    assert.equal(runCron.status, 'in_progress')

    releaseA()
    const resA = await runA
    assert.equal(resA.status, 'updated')
    assert.equal(fetchCalls, 2) // 1 videos + 1 channel

    // 2. Expired lock recovery after interrupted sync
    await db.insert(schema.siteSettings).values({
      key: SETTINGS_KEY_SYNC_LOCK,
      value: JSON.stringify({ runId: 'crashed-run-id', trigger: 'cron', lockedAt: t0 - 300_000, expiresAt: t0 - 1000 }),
      createdAt: new Date(t0 - 300_000),
      updatedAt: new Date(t0 - 300_000),
    })

    const recovered = await syncYouTubeStatistics({
      db: connA.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 5000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '200', likeCount: '20', commentCount: '2' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '110', viewCount: '1100', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(recovered.status, 'updated')

    // 3. Ownership takeover & fencing: Run 1 stalls past TTL; Run 2 takes over & writes newer stats; Run 1 finishes late and MUST NOT overwrite Run 2's stats or release Run 2's lock
    let releaseStalled
    const stalledGate = new Promise((resolve) => {
      releaseStalled = resolve
    })
    let nowStalled = t0 + 10_000

    const stalledRunPromise = syncYouTubeStatistics({
      db: connA.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => nowStalled,
      lockTtlMs: 1000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          await stalledGate
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '99999', likeCount: '99', commentCount: '9' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '999', viewCount: '99999', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })

    await new Promise((r) => setTimeout(r, 25))

    // Advance time past TTL so connB takes over lock while connA is stalled in HTTP fetch
    let releaseNewOwner
    const newOwnerGate = new Promise((resolve) => {
      releaseNewOwner = resolve
    })
    const newOwnerPromise = syncYouTubeStatistics({
      db: connB.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 15_000,
      lockTtlMs: 60_000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          await newOwnerGate
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '350', likeCount: '35', commentCount: '5' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '150', viewCount: '1500', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })

    await new Promise((r) => setTimeout(r, 25))

    // Let stalled run finish while newOwner STILL holds the lock
    nowStalled = t0 + 16_000
    releaseStalled()
    const stalledResult = await stalledRunPromise
    assert.equal(stalledResult.errorCode, 'LOCK_LOST')

    // Confirm newOwner's lock is STILL intact in DB!
    const [lockAfterStalled] = await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, SETTINGS_KEY_SYNC_LOCK))
    assert.ok(lockAfterStalled, 'Stalled run must NEVER delete the new owner lock')

    releaseNewOwner()
    const newOwnerResult = await newOwnerPromise
    assert.equal(newOwnerResult.status, 'updated')

    const [finalVid] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'v-lock-1'))
    assert.equal(finalVid.youtubeViewCount, 350, 'Newer owner stats must win and not be overwritten by stalled run')

    // 4. DB failure during lock acquisition MUST release in-process lock so subsequent sync succeeds
    let failInsert = true
    const faultyDb = new Proxy(connA.db, {
      get(target, prop, receiver) {
        if (prop === 'insert' && failInsert) {
          return () => {
            throw new Error('Simulated SQLITE_BUSY during lock acquisition')
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })

    await assert.rejects(
      () => syncYouTubeStatistics({
        db: faultyDb,
        env: { YOUTUBE_API_KEY: 'valid-key' },
        clock: () => t0 + 30_000,
        trigger: 'cron',
        retryDelayMs: 0,
      }),
      /SQLITE_BUSY/,
    )

    failInsert = false
    const afterDbFailure = await syncYouTubeStatistics({
      db: faultyDb,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 31_000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '400', likeCount: '40', commentCount: '6' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '160', viewCount: '1600', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(afterDbFailure.status, 'updated', 'In-process lock must be released after DB acquisition failure')

    // 5. DB failure during lock release cleanup is handled safely and does not leave in-process lock stuck
    let failDelete = true
    const faultyReleaseDb = new Proxy(connA.db, {
      get(target, prop, receiver) {
        if (prop === 'delete' && failDelete) {
          return () => {
            throw new Error('Simulated DB disconnect during lock release')
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })

    const releaseFailRes = await syncYouTubeStatistics({
      db: faultyReleaseDb,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 40_000,
      lockTtlMs: 1000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '410', likeCount: '41', commentCount: '7' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '165', viewCount: '1650', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(releaseFailRes.status, 'updated')

    // After TTL expires, next run on same db object succeeds cleanly
    failDelete = false
    const afterReleaseFail = await syncYouTubeStatistics({
      db: faultyReleaseDb,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 45_000,
      trigger: 'cron',
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'lockVid0001', statistics: { viewCount: '420', likeCount: '42', commentCount: '8' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '170', viewCount: '1700', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(afterReleaseFail.status, 'updated')
  } finally {
    cleanup()
  }
})

test('Phase 4: YouTube channel configuration consistency, stale resolved IDs, auto-import disabled, and failed resolution', async () => {
  const { db, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 14, 0, 0)
    const oldChannelId = 'UCFbpKRd0ggDlw4RPIXwIauQ'
    const newChannelId = 'UCNewBandChannel00000001'
    const explicitChannelId = 'UCExplicitChannel0000002'

    await db.insert(schema.videos).values({
      id: 'v-ch-1',
      youtubeId: 'chanVid0001',
      title: 'Channel Video',
      url: 'https://www.youtube.com/watch?v=chanVid0001',
      isActive: true,
    })

    // Seed stale resolved ID + cached stats belonging to old channel, while config has changed to @newband and auto_import=false
    await db.insert(schema.siteSettings).values([
      { key: SETTINGS_KEY_YOUTUBE_CHANNEL_ID, value: '@newband', createdAt: new Date(t0), updatedAt: new Date(t0) },
      { key: SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED, value: oldChannelId, createdAt: new Date(t0), updatedAt: new Date(t0) },
      { key: SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR, value: '@det7egunget', createdAt: new Date(t0), updatedAt: new Date(t0) },
      { key: 'youtube_auto_import', value: 'false', createdAt: new Date(t0), updatedAt: new Date(t0) },
      {
        key: SETTINGS_KEY_CHANNEL_STATS,
        value: JSON.stringify({
          channelId: oldChannelId,
          subscriberCount: 640,
          hiddenSubscriberCount: false,
          viewCount: 48000,
          videoCount: 18,
          syncedAt: t0,
        }),
        createdAt: new Date(t0),
        updatedAt: new Date(t0),
      },
    ])

    // 1. Stale resolved channel ID must NOT match @newband, and cached stats from old channel must NOT be returned
    assert.equal(
      getConfiguredYouTubeChannelIdFromSettings({
        youtube_channel_id: '@newband',
        youtube_channel_id_resolved: oldChannelId,
        youtube_channel_last_resolved_for: '@det7egunget',
      }),
      null,
    )
    assert.equal(
      await getCachedYouTubeChannelStatistics(db, t0 + 1000),
      null,
      'Cached stats belonging to a previous channel must never be displayed',
    )

    // 2. Failed channel resolution must NOT revert to oldChannelId, and MUST preserve independent video stats sync
    const requestedChannelIds = []
    const failedResolveRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 2000,
      trigger: 'manual',
      bypassCooldown: true,
      resolveChannelIdImpl: async () => '@newband', // failed to resolve to UC...
      fetchImpl: async (url) => {
        const u = new URL(url)
        if (u.pathname.endsWith('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'chanVid0001', statistics: { viewCount: '777', likeCount: '77', commentCount: '7' } }],
          })
        }
        requestedChannelIds.push(u.searchParams.get('id'))
        return makeJsonResponse({ items: [] })
      },
      retryDelayMs: 0,
    })

    assert.equal(requestedChannelIds.length, 0, 'Must never fetch channel stats for stale old channel')
    assert.equal(failedResolveRes.status, 'partial')
    assert.equal(failedResolveRes.updatedCount, 1, 'Video stats sync must still succeed independently')
    assert.equal(failedResolveRes.channelUpdated, false)
    assert.equal(await getCachedYouTubeChannelStatistics(db, t0 + 2000), null)

    // 3. Successful handle resolution works even with youtube_auto_import=false, persists resolution, and caches new channel stats
    let resolveCalls = 0
    const resolvedRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 5000,
      trigger: 'manual',
      bypassCooldown: true,
      resolveChannelIdImpl: async (input) => {
        resolveCalls++
        assert.equal(input, '@newband')
        return newChannelId
      },
      fetchImpl: async (url) => {
        const u = new URL(url)
        if (u.pathname.endsWith('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'chanVid0001', statistics: { viewCount: '800', likeCount: '80', commentCount: '8' } }],
          })
        }
        requestedChannelIds.push(u.searchParams.get('id'))
        return makeJsonResponse({
          items: [{ id: newChannelId, statistics: { subscriberCount: '900', viewCount: '90000', videoCount: '9' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(resolveCalls, 1)
    assert.equal(resolvedRes.status, 'updated')
    assert.equal(resolvedRes.channelUpdated, true)
    assert.deepEqual(requestedChannelIds, [newChannelId])
    const cachedNew = await getCachedYouTubeChannelStatistics(db, t0 + 5000)
    assert.ok(cachedNew)
    assert.equal(cachedNew.channelId, newChannelId)
    assert.equal(cachedNew.subscriberCount, 900)

    // 4. Subsequent sync with unchanged handle reuses persisted resolution (0 extra resolve calls!)
    await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 10_000,
      trigger: 'cron',
      resolveChannelIdImpl: async () => {
        resolveCalls++
        return newChannelId
      },
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'chanVid0001', statistics: { viewCount: '810', likeCount: '81', commentCount: '8' } }],
          })
        }
        return makeJsonResponse({
          items: [{ id: newChannelId, statistics: { subscriberCount: '905', viewCount: '90500', videoCount: '9' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(resolveCalls, 1, 'Matching persisted resolution must avoid unnecessary resolve calls')

    // 5. Switching to an explicit UC... channel ID immediately hides old cached stats and syncs the explicit ID without calling resolver
    await db
      .update(schema.siteSettings)
      .set({ value: explicitChannelId, updatedAt: new Date(t0 + 12_000) })
      .where(eq(schema.siteSettings.key, SETTINGS_KEY_YOUTUBE_CHANNEL_ID))

    assert.equal(await getCachedYouTubeChannelStatistics(db, t0 + 12_000), null)

    const explicitRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 15_000,
      trigger: 'manual',
      bypassCooldown: true,
      resolveChannelIdImpl: async () => {
        throw new Error('Explicit UC channel ID should never invoke handle resolver')
      },
      fetchImpl: async (url) => {
        const u = new URL(url)
        if (u.pathname.endsWith('/videos')) {
          return makeJsonResponse({
            items: [{ id: 'chanVid0001', statistics: { viewCount: '820', likeCount: '82', commentCount: '8' } }],
          })
        }
        assert.equal(u.searchParams.get('id'), explicitChannelId)
        return makeJsonResponse({
          items: [{ id: explicitChannelId, statistics: { subscriberCount: '1234', viewCount: '123456', videoCount: '12' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(explicitRes.status, 'updated')
    assert.equal(explicitRes.channelUpdated, true)
    const cachedExplicit = await getCachedYouTubeChannelStatistics(db, t0 + 15_000)
    assert.equal(cachedExplicit.channelId, explicitChannelId)
    assert.equal(cachedExplicit.subscriberCount, 1234)
  } finally {
    cleanup()
  }
})

test('Pre-commit Phase 1: semantic validation rejects empty/unknown-only stats and unexpected IDs while preserving cached counts and valid zeros', async () => {
  const { db, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 16, 0, 0)
    await db.insert(schema.videos).values([
      {
        id: 'v-sem-1',
        youtubeId: 'semVid00001',
        title: 'Semantic 1',
        url: 'https://www.youtube.com/watch?v=semVid00001',
        isActive: true,
        youtubeViewCount: 1500,
        youtubeLikeCount: 60,
        youtubeCommentCount: 8,
        youtubeStatsSyncedAt: new Date(t0),
      },
      {
        id: 'v-sem-2',
        youtubeId: 'semVid00002',
        title: 'Semantic 2',
        url: 'https://www.youtube.com/watch?v=semVid00002',
        isActive: true,
        youtubeViewCount: 800,
        youtubeLikeCount: 30,
        youtubeCommentCount: 4,
        youtubeStatsSyncedAt: new Date(t0),
      },
    ])

    await db.insert(schema.siteSettings).values([
      {
        key: SETTINGS_KEY_CHANNEL_STATS,
        value: JSON.stringify({
          channelId: 'UCFbpKRd0ggDlw4RPIXwIauQ',
          subscriberCount: 640,
          hiddenSubscriberCount: false,
          viewCount: 50000,
          videoCount: 20,
          syncedAt: t0,
        }),
        createdAt: new Date(t0),
        updatedAt: new Date(t0),
      },
      {
        key: SETTINGS_KEY_SYNC_STATUS,
        value: JSON.stringify({
          status: 'updated',
          trigger: 'cron',
          lastAttemptedAt: t0,
          lastSucceededAt: t0,
          updatedCount: 2,
          unavailableCount: 0,
          failedCount: 0,
          totalEligible: 2,
          batchCount: 1,
          channelUpdated: true,
          messageSv: 'OK',
          errorCode: null,
        }),
        createdAt: new Date(t0),
        updatedAt: new Date(t0),
      },
    ])

    // Direct parser checks for empty & unknown-only channel statistics
    assert.equal(
      parseChannelStatisticsResponse(
        { items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: {} }] },
        'UCFbpKRd0ggDlw4RPIXwIauQ',
      ),
      null,
      'Empty channel statistics object must be rejected',
    )
    assert.equal(
      parseChannelStatisticsResponse(
        { items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { unexpectedMetric: '123' } }] },
        'UCFbpKRd0ggDlw4RPIXwIauQ',
      ),
      null,
      'Channel statistics with unknown fields only must be rejected',
    )

    // 1. Empty video statistics {}, unknown-fields-only video statistics, and empty channel statistics
    const emptyStatsRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 5000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'semVid00001', statistics: {} },
              { id: 'semVid00002', statistics: { bogusCount: '999' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: {} }],
        })
      },
      retryDelayMs: 0,
    })

    assert.equal(emptyStatsRes.status, 'failed')
    assert.equal(emptyStatsRes.updatedCount, 0)
    assert.equal(emptyStatsRes.unavailableCount, 0)
    assert.equal(emptyStatsRes.failedCount, 2)
    assert.equal(emptyStatsRes.channelUpdated, false)
    assert.equal(emptyStatsRes.lastSucceededAt, t0, 'lastSucceededAt must not advance on semantic failure')

    const rowsAfterEmpty = await db.select().from(schema.videos)
    const s1AfterEmpty = rowsAfterEmpty.find((r) => r.id === 'v-sem-1')
    const s2AfterEmpty = rowsAfterEmpty.find((r) => r.id === 'v-sem-2')
    assert.equal(s1AfterEmpty.youtubeViewCount, 1500)
    assert.equal(s1AfterEmpty.youtubeStatsSyncedAt.getTime(), t0, 'Per-record syncedAt must not advance for invalid record')
    assert.equal(s2AfterEmpty.youtubeViewCount, 800)
    assert.equal(s2AfterEmpty.youtubeStatsSyncedAt.getTime(), t0)
    assert.equal((await getCachedYouTubeChannelStatistics(db, t0 + 5000)).viewCount, 50000)

    // 2. Completely unrelated returned IDs must NOT clear requested videos
    const unrelatedRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 10_000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'unrelated01', statistics: { viewCount: '123', likeCount: '4', commentCount: '1' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { unknownOnly: '5' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(unrelatedRes.status, 'failed')
    assert.equal(unrelatedRes.updatedCount, 0)
    assert.equal(unrelatedRes.unavailableCount, 0, 'Unrelated returned IDs must never clear requested videos')
    assert.equal(unrelatedRes.failedCount, 2)
    const rowsAfterUnrelated = await db.select().from(schema.videos)
    assert.equal(rowsAfterUnrelated.find((r) => r.id === 'v-sem-1').youtubeViewCount, 1500)
    assert.equal(rowsAfterUnrelated.find((r) => r.id === 'v-sem-2').youtubeViewCount, 800)

    // 3. Mixed expected (legitimate partial stats + genuine zero) and unexpected ID:
    //    expected video updates; absent requested video is preserved (failedCount, NOT cleared as unavailable!)
    const mixedRes = await syncYouTubeStatistics({
      db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0 + 15_000,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'semVid00001', statistics: { viewCount: '0' } }, // legitimate partial + genuine 0
              { id: 'unrelated99', statistics: { viewCount: '9999' } }, // unexpected ID
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { hiddenSubscriberCount: true, viewCount: '0', videoCount: '0' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(mixedRes.status, 'partial')
    assert.equal(mixedRes.updatedCount, 1)
    assert.equal(mixedRes.unavailableCount, 0, 'Unexpected ID in batch must protect absent requested video')
    assert.equal(mixedRes.failedCount, 1)
    assert.equal(mixedRes.channelUpdated, true)

    const rowsAfterMixed = await db.select().from(schema.videos)
    const s1Mixed = rowsAfterMixed.find((r) => r.id === 'v-sem-1')
    const s2Mixed = rowsAfterMixed.find((r) => r.id === 'v-sem-2')
    assert.equal(s1Mixed.youtubeViewCount, 0)
    assert.equal(s1Mixed.youtubeLikeCount, null)
    assert.equal(s1Mixed.youtubeCommentCount, null)
    assert.equal(s1Mixed.youtubeStatsSyncedAt.getTime(), t0 + 15_000)
    assert.equal(s2Mixed.youtubeViewCount, 800, 'Absent requested video must retain cached stats when batch contains unexpected IDs')
    assert.equal(s2Mixed.youtubeStatsSyncedAt.getTime(), t0)

    const chZero = await getCachedYouTubeChannelStatistics(db, t0 + 15_000)
    assert.equal(chZero.hiddenSubscriberCount, true)
    assert.equal(chZero.subscriberCount, null)
    assert.equal(chZero.viewCount, 0)
    assert.equal(chZero.videoCount, 0)
  } finally {
    cleanup()
  }
})

test('Pre-commit Phase 2: atomic ownership protection at DB write boundary blocks post-check takeover race for updates, cache clears, and finalization', async () => {
  const { db, openIndependentConnection, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 18, 0, 0)
    await db.insert(schema.videos).values([
      {
        id: 'v-race-1',
        youtubeId: 'raceVid0001',
        title: 'Race Video 1',
        url: 'https://www.youtube.com/watch?v=raceVid0001',
        isActive: true,
        youtubeViewCount: 100,
        youtubeLikeCount: 5,
        youtubeCommentCount: 1,
        youtubeStatsSyncedAt: new Date(t0 - 10_000),
      },
      {
        id: 'v-race-2',
        youtubeId: 'raceVid0002',
        title: 'Race Video 2',
        url: 'https://www.youtube.com/watch?v=raceVid0002',
        isActive: true,
        youtubeViewCount: 200,
        youtubeLikeCount: 10,
        youtubeCommentCount: 2,
        youtubeStatsSyncedAt: new Date(t0 - 10_000),
      },
    ])

    const connA = openIndependentConnection()
    const connB = openIndependentConnection()

    // Simulate exact 6-step race:
    // 1. Worker A acquires ownership (TTL = 1000ms)
    // 2. Worker A completes its preliminary ownership check before write
    // 3. Worker A pauses in onBeforePersist('videos') (trying to update raceVid0001 to 111 and CLEAR raceVid0002 as unavailable!)
    // 4. Lease expires; Worker B acquires ownership and persists newer results (raceVid0001=5555, raceVid0002=6666)
    // 5. Worker A resumes -> atomic DB write boundary MUST reject Worker A's write!
    let nowA = t0
    let signalWorkerAPaused
    const workerAPaused = new Promise((resolve) => {
      signalWorkerAPaused = resolve
    })
    let resumeWorkerA
    const workerAResumeGate = new Promise((resolve) => {
      resumeWorkerA = resolve
    })

    const workerAPromise = syncYouTubeStatistics({
      db: connA.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => nowA,
      lockTtlMs: 1000,
      trigger: 'cron',
      onBeforePersist: async (stage) => {
        if (stage === 'videos') {
          signalWorkerAPaused()
          await workerAResumeGate
        }
      },
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          // Worker A would update raceVid0001 to 111 and CLEAR raceVid0002 as unavailable!
          return makeJsonResponse({
            items: [
              { id: 'raceVid0001', statistics: { viewCount: '111', likeCount: '1', commentCount: '0' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '11', viewCount: '111', videoCount: '1' } }],
        })
      },
      retryDelayMs: 0,
    })

    // Wait until Worker A has passed its preliminary ownership check and is poised right before the DB write
    await workerAPaused

    // Advance time past Worker A's 1000ms lease; Worker B takes over and completes cleanly
    const tB = t0 + 5000
    const workerBResult = await syncYouTubeStatistics({
      db: connB.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => tB,
      lockTtlMs: 60_000,
      trigger: 'manual',
      bypassCooldown: true,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'raceVid0001', statistics: { viewCount: '5555', likeCount: '55', commentCount: '5' } },
              { id: 'raceVid0002', statistics: { viewCount: '6666', likeCount: '66', commentCount: '6' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '777', viewCount: '77777', videoCount: '2' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(workerBResult.status, 'updated')

    // Resume Worker A (even with a newer clock tick, Worker A's lease was lost/expired!)
    nowA = tB + 1000
    resumeWorkerA()
    const workerAResult = await workerAPromise
    assert.equal(workerAResult.status, 'failed')
    assert.equal(workerAResult.errorCode, 'LOCK_LOST')

    // Verify Worker B's video stats (including raceVid0002 which Worker A wanted to clear!) and channel stats are 100% intact
    const finalRows = await db.select().from(schema.videos)
    assert.equal(finalRows.find((r) => r.id === 'v-race-1').youtubeViewCount, 5555, 'Stale Worker A must NOT overwrite Worker B update')
    assert.equal(finalRows.find((r) => r.id === 'v-race-2').youtubeViewCount, 6666, 'Stale Worker A must NOT clear Worker B video cache')
    const finalCh = await getCachedYouTubeChannelStatistics(db, tB + 1000)
    assert.equal(finalCh.subscriberCount, 777)

    // Also test ownership loss right before final status write -> must return LOCK_LOST, never misleading 'updated'
    let nowFinal = tB + 20_000
    let signalFinalPaused
    const finalPaused = new Promise((resolve) => {
      signalFinalPaused = resolve
    })
    let resumeFinal
    const finalResumeGate = new Promise((resolve) => {
      resumeFinal = resolve
    })

    const finalRacePromise = syncYouTubeStatistics({
      db: connA.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => nowFinal,
      lockTtlMs: 1000,
      trigger: 'cron',
      onBeforePersist: async (stage) => {
        if (stage === 'status') {
          signalFinalPaused()
          await finalResumeGate
        }
      },
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'raceVid0001', statistics: { viewCount: '5600', likeCount: '56', commentCount: '5' } },
              { id: 'raceVid0002', statistics: { viewCount: '6700', likeCount: '67', commentCount: '6' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '780', viewCount: '78000', videoCount: '2' } }],
        })
      },
      retryDelayMs: 0,
    })

    await finalPaused
    nowFinal = tB + 25_000 // Lease expired before status transaction!
    resumeFinal()
    const finalRaceRes = await finalRacePromise
    assert.equal(finalRaceRes.status, 'failed')
    assert.equal(finalRaceRes.errorCode, 'LOCK_LOST', 'Lost ownership during finalization must never report misleading success')
  } finally {
    cleanup()
  }
})

test('Pre-commit final: missing-API-key worker cannot interfere with active valid-key worker or overwrite newer status/cache', async () => {
  const { db, openIndependentConnection, cleanup } = await createMigratedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 21, 19, 0, 0)
    const expiredSyncedAt = new Date(t0 - YOUTUBE_STATS_RETENTION_MS - 60_000)
    const freshSyncedAt = new Date(t0 - 10_000)

    await db.insert(schema.videos).values([
      {
        id: 'v-mk-fresh',
        youtubeId: 'mkFresh0001',
        title: 'Fresh Video',
        url: 'https://www.youtube.com/watch?v=mkFresh0001',
        isActive: true,
        youtubeViewCount: 500,
        youtubeLikeCount: 25,
        youtubeCommentCount: 3,
        youtubeStatsSyncedAt: freshSyncedAt,
      },
      {
        id: 'v-mk-expired',
        youtubeId: 'mkExpir0002',
        title: 'Expired Video',
        url: 'https://www.youtube.com/watch?v=mkExpir0002',
        isActive: true,
        youtubeViewCount: 99,
        youtubeLikeCount: 4,
        youtubeCommentCount: 1,
        youtubeStatsSyncedAt: expiredSyncedAt,
      },
    ])

    const connValid = openIndependentConnection()
    const connMissing = openIndependentConnection()

    // Scenario A: Valid-key worker holds the distributed lock and is mid-sync.
    // Missing-key worker on an independent connection must NOT mutate DB or overwrite status.
    let signalValidPaused
    const validPaused = new Promise((resolve) => {
      signalValidPaused = resolve
    })
    let resumeValid
    const validResumeGate = new Promise((resolve) => {
      resumeValid = resolve
    })

    const validWorkerPromise = syncYouTubeStatistics({
      db: connValid.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => t0,
      lockTtlMs: 60_000,
      trigger: 'cron',
      onBeforePersist: async (stage) => {
        if (stage === 'videos') {
          signalValidPaused()
          await validResumeGate
        }
      },
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'mkFresh0001', statistics: { viewCount: '1500', likeCount: '75', commentCount: '9' } },
              { id: 'mkExpir0002', statistics: { viewCount: '250', likeCount: '12', commentCount: '2' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '680', viewCount: '52000', videoCount: '19' } }],
        })
      },
      retryDelayMs: 0,
    })

    await validPaused

    let missingWorkerFetchCalls = 0
    const concurrentMissingRes = await syncYouTubeStatistics({
      db: connMissing.db,
      env: {}, // Missing YOUTUBE_API_KEY
      clock: () => t0 + 1000,
      lockTtlMs: 60_000,
      trigger: 'cron',
      fetchImpl: async () => {
        missingWorkerFetchCalls += 1
        throw new Error('Missing-key worker must never call external YouTube API')
      },
    })

    assert.equal(concurrentMissingRes.status, 'in_progress')
    assert.equal(concurrentMissingRes.errorCode, 'SYNC_IN_PROGRESS')
    assert.equal(missingWorkerFetchCalls, 0)

    // Resume valid-key worker and verify clean completion
    resumeValid()
    const validWorkerRes = await validWorkerPromise
    assert.equal(validWorkerRes.status, 'updated')
    assert.equal(validWorkerRes.updatedCount, 2)

    const afterAStatus = (await getYouTubeStatsSyncStatus(db, t0 + 2000)).lastSync
    assert.equal(afterAStatus.status, 'updated')
    const afterARows = await db.select().from(schema.videos)
    assert.equal(afterARows.find((r) => r.id === 'v-mk-fresh').youtubeViewCount, 1500)
    assert.equal(afterARows.find((r) => r.id === 'v-mk-expired').youtubeViewCount, 250)

    // Scenario B: Missing-key worker acquires lock, pauses at write boundary, lease expires,
    // valid-key worker takes over and commits newer stats; stale missing-key worker MUST be blocked.
    let nowMissing = t0 + 10_000
    let signalMissingPaused
    const missingPaused = new Promise((resolve) => {
      signalMissingPaused = resolve
    })
    let resumeMissing
    const missingResumeGate = new Promise((resolve) => {
      resumeMissing = resolve
    })

    const staleMissingPromise = syncYouTubeStatistics({
      db: connMissing.db,
      env: {}, // Missing YOUTUBE_API_KEY
      clock: () => nowMissing,
      lockTtlMs: 1000,
      trigger: 'cron',
      onBeforePersist: async (stage) => {
        if (stage === 'missing_api_key') {
          signalMissingPaused()
          await missingResumeGate
        }
      },
      fetchImpl: async () => {
        missingWorkerFetchCalls += 1
        throw new Error('Missing-key worker must never call external YouTube API')
      },
    })

    await missingPaused

    // Advance past missing-key worker's 1s lease; valid-key worker takes over and updates stats
    const tTakeover = t0 + 15_000
    const takeoverValidRes = await syncYouTubeStatistics({
      db: connValid.db,
      env: { YOUTUBE_API_KEY: 'valid-key' },
      clock: () => tTakeover,
      lockTtlMs: 60_000,
      trigger: 'manual',
      bypassCooldown: true,
      fetchImpl: async (url) => {
        if (url.includes('/videos')) {
          return makeJsonResponse({
            items: [
              { id: 'mkFresh0001', statistics: { viewCount: '2222', likeCount: '88', commentCount: '11' } },
              { id: 'mkExpir0002', statistics: { viewCount: '333', likeCount: '15', commentCount: '3' } },
            ],
          })
        }
        return makeJsonResponse({
          items: [{ id: 'UCFbpKRd0ggDlw4RPIXwIauQ', statistics: { subscriberCount: '700', viewCount: '55000', videoCount: '20' } }],
        })
      },
      retryDelayMs: 0,
    })
    assert.equal(takeoverValidRes.status, 'updated')

    // Resume stale missing-key worker -> atomic DB write boundary must reject with LOCK_LOST
    nowMissing = tTakeover + 1000
    resumeMissing()
    const staleMissingRes = await staleMissingPromise
    assert.equal(staleMissingRes.status, 'failed')
    assert.equal(staleMissingRes.errorCode, 'LOCK_LOST')
    assert.equal(missingWorkerFetchCalls, 0)

    const afterBStatus = (await getYouTubeStatsSyncStatus(db, tTakeover + 2000)).lastSync
    assert.equal(afterBStatus.status, 'updated', 'Stale missing-key worker must not overwrite newer updated status')
    assert.equal(afterBStatus.lastAttemptedAt, tTakeover)
    const afterBRows = await db.select().from(schema.videos)
    assert.equal(afterBRows.find((r) => r.id === 'v-mk-fresh').youtubeViewCount, 2222)
    assert.equal(afterBRows.find((r) => r.id === 'v-mk-expired').youtubeViewCount, 333)
    const afterBCh = await getCachedYouTubeChannelStatistics(db, tTakeover + 2000)
    assert.equal(afterBCh.subscriberCount, 700)

    // Scenario C: Standalone missing-key worker with no contention still enforces 30-day retention gracefully
    // Mark v-mk-expired back to expired timestamp while keeping v-mk-fresh valid
    await db
      .update(schema.videos)
      .set({ youtubeStatsSyncedAt: expiredSyncedAt })
      .where(eq(schema.videos.id, 'v-mk-expired'))

    const tGraceful = tTakeover + 10_000
    const gracefulMissingRes = await syncYouTubeStatistics({
      db: connMissing.db,
      env: {},
      clock: () => tGraceful,
      trigger: 'cron',
      fetchImpl: async () => {
        missingWorkerFetchCalls += 1
        throw new Error('Missing-key worker must never call external YouTube API')
      },
    })
    assert.equal(gracefulMissingRes.status, 'missing_api_key')
    assert.equal(gracefulMissingRes.errorCode, 'MISSING_API_KEY')
    assert.equal(gracefulMissingRes.lastSucceededAt, tTakeover, 'Must preserve previous lastSucceededAt')
    assert.equal(missingWorkerFetchCalls, 0)

    const afterCRows = await db.select().from(schema.videos)
    assert.equal(afterCRows.find((r) => r.id === 'v-mk-fresh').youtubeViewCount, 2222, 'Fresh cached stats must remain intact')
    assert.equal(afterCRows.find((r) => r.id === 'v-mk-expired').youtubeViewCount, null, 'Expired (>30d) cached stats must be cleared')
  } finally {
    cleanup()
  }
})
