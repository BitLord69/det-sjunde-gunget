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
import {
  YOUTUBE_STATS_RETENTION_MS,
  chunkYouTubeIds,
  getCachedYouTubeChannelStatistics,
  getYouTubeStatsSyncStatus,
  maskExpiredVideoStats,
  parseChannelStatisticsResponse,
  parseVideosStatisticsResponse,
  parseYouTubeCount,
  sanitizeYouTubeError,
  syncYouTubeStatistics,
} from '../../server/utils/youtubeStatsSync.ts'
import {
  formatYouTubeCount,
  formatYouTubeMetricLabel,
  hasAnyYouTubeStats,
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
  const client = createClient({ url: `file:${dbFile}` })
  await applyMigrationsUpTo(client, 6)
  const db = drizzle(client, { schema })
  return {
    client,
    db,
    cleanup: () => {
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

test('parseVideosStatisticsResponse matches by ID regardless of order and preserves 0 vs null', () => {
  const parsed = parseVideosStatisticsResponse({
    items: [
      { id: 'vid00000002', statistics: { viewCount: '0', likeCount: '0' } }, // comments disabled (omitted)
      { id: 'vid00000001', statistics: { viewCount: '12487', likeCount: '348', commentCount: '27' } },
      { id: 'vid00000003', statistics: { viewCount: 'not-a-number', likeCount: '-10', commentCount: '5' } },
    ],
  })

  assert.equal(parsed.size, 3)
  assert.deepEqual(parsed.get('vid00000001'), {
    videoId: 'vid00000001',
    viewCount: 12487,
    likeCount: 348,
    commentCount: 27,
  })
  assert.deepEqual(parsed.get('vid00000002'), {
    videoId: 'vid00000002',
    viewCount: 0,
    likeCount: 0,
    commentCount: null,
  })
  assert.deepEqual(parsed.get('vid00000003'), {
    videoId: 'vid00000003',
    viewCount: null,
    likeCount: null,
    commentCount: 5,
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

test('frontend formatting, singular/plural labels, sorting, and single vercel.json cron', () => {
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

  // Single cron job preserved in vercel.json
  const vercelCfg = JSON.parse(fs.readFileSync('vercel.json', 'utf8'))
  assert.equal(vercelCfg.crons.length, 1)
  assert.equal(vercelCfg.crons[0].path, '/api/cron/daily-sync')
})
