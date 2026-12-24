import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../../server/db/schema.ts'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import {
  discoverYouTubeVideos,
  syncYouTubeVideos,
} from '../../server/utils/youtubeSync.ts'
import { runYouTubeVideosJob } from '../../server/utils/jobs/adapters/youtubeVideos.ts'

const CHANNEL_ID = 'UCFbpKRd0ggDlw4RPIXwIauQ'
const UPLOADS_PLAYLIST_ID = 'UUFbpKRd0ggDlw4RPIXwIauQ'
const TEST_SECRET_KEY = 'YT_SECRET_TEST_KEY_DO_NOT_LEAK_98765'

async function createIsolatedTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-yt-discovery-'))
  const dbPath = path.join(dir, 'test.db')
  const client = createClient({ url: pathToFileURL(dbPath).href })
  await migrateDatabase(client, { silent: true })
  const db = drizzle(client, { schema })
  return {
    db,
    client,
    cleanup() {
      client.close()
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // Windows SQLite handle release delay
      }
    },
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function textResponse(status, text) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  }
}

const SAMPLE_RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <entry>
    <yt:videoId>RssVideo123</yt:videoId>
    <title>Blues i Halmstad &amp; Live</title>
    <published>2026-12-20T18:00:00Z</published>
    <media:description>Liveklipp från spelningen</media:description>
    <media:thumbnail url="https://i.ytimg.com/vi/RssVideo123/hqdefault.jpg" />
  </entry>
</feed>`

test('Primary Data API v3 discovery resolves uploads playlist via channels.list, imports, deduplicates, and skips RSS', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const requestedUrls = []
    let socialCalls = 0

    const mockFetch = async (url) => {
      requestedUrls.push(url)
      if (url.includes('/youtube/v3/channels')) {
        assert.ok(url.includes(`id=${CHANNEL_ID}`))
        assert.ok(url.includes('part=contentDetails'))
        return jsonResponse(200, {
          items: [
            {
              id: CHANNEL_ID,
              contentDetails: { relatedPlaylists: { uploads: UPLOADS_PLAYLIST_ID } },
            },
          ],
        })
      }
      if (url.includes('/youtube/v3/playlistItems')) {
        assert.ok(url.includes(`playlistId=${UPLOADS_PLAYLIST_ID}`))
        return jsonResponse(200, {
          items: [
            {
              snippet: {
                title: 'Nya Låten Live',
                description: 'Inspelad i replokalen',
                publishedAt: '2026-12-22T12:00:00Z',
                resourceId: { videoId: 'ApiVid00001' },
                thumbnails: { high: { url: 'https://i.ytimg.com/vi/ApiVid00001/hqdefault.jpg' } },
              },
              contentDetails: {
                videoId: 'ApiVid00001',
                videoPublishedAt: '2026-12-22T12:00:00Z',
              },
            },
            // Duplicate within the same payload must be deduplicated
            {
              snippet: { title: 'Duplicate entry', resourceId: { videoId: 'ApiVid00001' } },
              contentDetails: { videoId: 'ApiVid00001' },
            },
          ],
        })
      }
      throw new Error(`Unexpected URL called: ${url}`)
    }

    const first = await runYouTubeVideosJob({
      trigger: 'cron',
      db: ctx.db,
      env: { YOUTUBE_API_KEY: TEST_SECRET_KEY },
      syncOptions: {
        fetchImpl: mockFetch,
        retryDelayMs: 0,
        publishSocialImpl: async () => {
          socialCalls += 1
          return { success: true, webhook: { success: true }, previewText: 'ok', message: 'ok' }
        },
      },
    })

    assert.equal(first.status, 'success')
    assert.equal(first.counters?.addedCount, 1)
    assert.equal(first.counters?.totalFound, 1)
    assert.equal(first.counters?.discoverySource, 'data_api')
    assert.equal(socialCalls, 1)
    assert.equal(requestedUrls.length, 2)
    assert.ok(requestedUrls.every((u) => !u.includes('/feeds/videos.xml')))

    // Lock must be cleaned up
    const locks = await ctx.db.select().from(schema.scheduledJobLocks)
    assert.equal(locks.length, 0)

    // Second run deduplicates against DB without re-saving or re-publishing
    const second = await runYouTubeVideosJob({
      trigger: 'manual',
      db: ctx.db,
      env: { YOUTUBE_API_KEY: TEST_SECRET_KEY },
      syncOptions: {
        fetchImpl: mockFetch,
        retryDelayMs: 0,
        publishSocialImpl: async () => {
          socialCalls += 1
          return { success: true, webhook: { success: true }, previewText: 'ok', message: 'ok' }
        },
      },
    })

    assert.equal(second.status, 'success')
    assert.equal(second.counters?.addedCount, 0)
    assert.equal(second.counters?.discoverySource, 'data_api')
    assert.equal(socialCalls, 1)

    const savedVideos = await ctx.db.select().from(schema.videos)
    assert.equal(savedVideos.length, 1)
    assert.equal(savedVideos[0].youtubeId, 'ApiVid00001')
  } finally {
    ctx.cleanup()
  }
})

test('Falls back to bounded RSS discovery when Data API v3 fails (e.g. quotaExceeded 403) and retries transient RSS 503 once', async () => {
  const calls = []
  let rssAttempts = 0

  const mockFetch = async (url) => {
    calls.push(url)
    if (url.includes('/youtube/v3/channels')) {
      return jsonResponse(403, {
        error: { errors: [{ reason: 'quotaExceeded' }], message: 'Quota exceeded' },
      })
    }
    if (url.includes('/feeds/videos.xml')) {
      rssAttempts += 1
      if (rssAttempts === 1) {
        return textResponse(503, 'Service Unavailable')
      }
      return textResponse(200, SAMPLE_RSS_XML)
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const result = await discoverYouTubeVideos(CHANNEL_ID, {
    apiKey: TEST_SECRET_KEY,
    fetchImpl: mockFetch,
    retryDelayMs: 0,
  })

  assert.equal(result.source, 'rss_fallback')
  assert.equal(result.videos.length, 1)
  assert.equal(result.videos[0].videoId, 'RssVideo123')
  assert.equal(result.videos[0].title, 'Blues i Halmstad & Live')
  // 1 non-retryable 403 on channels.list + 2 bounded RSS attempts = 3 total calls
  assert.equal(calls.length, 3)
  assert.equal(rssAttempts, 2)
})

test('Missing YOUTUBE_API_KEY uses bounded RSS discovery directly', async () => {
  const calls = []
  const result = await discoverYouTubeVideos(CHANNEL_ID, {
    apiKey: '',
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      calls.push(url)
      assert.ok(url.includes('/feeds/videos.xml'))
      return textResponse(200, SAMPLE_RSS_XML)
    },
  })

  assert.equal(result.source, 'rss')
  assert.equal(result.videos.length, 1)
  assert.equal(calls.length, 1)
})

test('Valid empty Data API v3 playlistItems response does NOT trigger RSS fallback', async () => {
  const calls = []
  const result = await discoverYouTubeVideos(CHANNEL_ID, {
    apiKey: TEST_SECRET_KEY,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      calls.push(url)
      if (url.includes('/youtube/v3/channels')) {
        return jsonResponse(200, {
          items: [{ id: CHANNEL_ID, contentDetails: { relatedPlaylists: { uploads: UPLOADS_PLAYLIST_ID } } }],
        })
      }
      if (url.includes('/youtube/v3/playlistItems')) {
        return jsonResponse(200, { items: [] })
      }
      throw new Error(`RSS should not be called: ${url}`)
    },
  })

  assert.equal(result.source, 'data_api')
  assert.deepEqual(result.videos, [])
  assert.equal(calls.length, 2)
})

test('When both Data API v3 and RSS fail, retries remain bounded and YOUTUBE_API_KEY is never leaked in errors', async () => {
  let apiAttempts = 0
  let rssAttempts = 0

  const mockFetch = async (url) => {
    if (url.includes('/youtube/v3/channels')) {
      apiAttempts += 1
      throw new Error(`Network failure requesting ${url}`)
    }
    if (url.includes('/feeds/videos.xml')) {
      rssAttempts += 1
      return textResponse(503, 'Service Unavailable')
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  await assert.rejects(
    () =>
      discoverYouTubeVideos(CHANNEL_ID, {
        apiKey: TEST_SECRET_KEY,
        fetchImpl: mockFetch,
        retryDelayMs: 0,
      }),
    (err) => {
      assert.ok(err instanceof Error)
      assert.ok(!err.message.includes(TEST_SECRET_KEY), `API key leaked in error: ${err.message}`)
      assert.ok(err.message.includes('[REDACTED]'))
      assert.ok(err.message.includes('HTTP 503'))
      return true
    },
  )

  // Bounded: 2 attempts for API + 2 attempts for RSS
  assert.equal(apiAttempts, 2)
  assert.equal(rssAttempts, 2)
})

test('External AbortSignal cancels Data API v3 discovery immediately without falling back to RSS or writing to DB', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const controller = new AbortController()
    let rssCalled = false

    const mockFetch = async (url) => {
      if (url.includes('/youtube/v3/channels')) {
        controller.abort()
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
      }
      if (url.includes('/feeds/videos.xml')) {
        rssCalled = true
        return textResponse(200, SAMPLE_RSS_XML)
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    await assert.rejects(
      () =>
        syncYouTubeVideos({
          force: true,
          db: ctx.db,
          env: { YOUTUBE_API_KEY: TEST_SECRET_KEY },
          signal: controller.signal,
          fetchImpl: mockFetch,
          retryDelayMs: 0,
        }),
      (err) => err instanceof Error && err.name === 'AbortError',
    )

    assert.equal(rssCalled, false)
    const saved = await ctx.db.select().from(schema.videos)
    assert.equal(saved.length, 0)
  } finally {
    ctx.cleanup()
  }
})
