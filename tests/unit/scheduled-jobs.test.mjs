import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../../server/db/schema.ts'
import { checkDatabaseSchema } from '../../scripts/check-db.mjs'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import { isCronRequestAuthorized, sanitizeJobErrorMessage } from '../../server/utils/jobs/auth.ts'
import {
  SCHEDULED_JOBS,
  isScheduledJobAutoEnabled,
  setScheduledJobAutoEnabled,
} from '../../server/utils/jobs/registry.ts'
import { formatFixedDailyStockholmSchedule } from '../../server/utils/jobs/scheduleTime.ts'
import {
  acquireScheduledJobLock,
  listScheduledJobRuns,
  pruneExpiredJobRuns,
  reconcileAbandonedRuns,
  releaseScheduledJobLock,
  runScheduledJob,
} from '../../server/utils/jobs/runner.ts'
import { runYouTubeStatsJob } from '../../server/utils/jobs/adapters/youtubeStats.ts'
import { runMerchSyncJob } from '../../server/utils/jobs/adapters/merch.ts'
import { runYouTubeVideosJob } from '../../server/utils/jobs/adapters/youtubeVideos.ts'
import {
  computeDestinationFingerprint,
  runDiscordReportsJob,
} from '../../server/utils/jobs/adapters/discordReports.ts'
import { runMilestonesJob } from '../../server/utils/jobs/adapters/milestones.ts'
import { validateVercelCronConfig } from '../../server/utils/jobs/vercelConfig.ts'
import { runLegacyDailySyncCompatibility } from '../../server/utils/jobs/legacyDailySync.ts'
import { publishToSocialMedia } from '../../server/utils/social.ts'
import { sendDiscordAnalyticsReport, sendDiscordWebhook } from '../../server/utils/discord.ts'

async function createIsolatedTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-jobs-test-'))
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

test('Migration 0010: fresh initialization, idempotency, and schema verification pass', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-mig-0010-'))
  const dbPath = path.join(dir, 'fresh.db')
  const client = createClient({ url: pathToFileURL(dbPath).href })
  try {
    const first = await migrateDatabase(client, { silent: true })
    assert.equal(first.verified, true)
    assert.ok(first.sqlMigrationsApplied.includes('0010_scheduled_jobs'))
    assert.ok(first.sqlMigrationsApplied.includes('0011_scheduled_job_occurrences'))

    const second = await migrateDatabase(client, { silent: true })
    assert.equal(second.sqlMigrationsApplied.length, 0)
    assert.equal(second.verified, true)

    const check = await checkDatabaseSchema(client)
    assert.equal(check.ok, true)
    assert.ok('scheduled_job_runs' in check.tableRowCounts)
    assert.ok('scheduled_job_locks' in check.tableRowCounts)
    assert.ok('scheduled_job_occurrences' in check.tableRowCounts)
    assert.ok('scheduled_report_deliveries' in check.tableRowCounts)
  } finally {
    client.close()
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows SQLite handle release delay
    }
  }
})

test('Option A: vercel.json passes strict stage validation, rejects mixed/invalid schedules, formats Stockholm DST, and keeps legacy compatibility route', () => {
  const vercelCfg = JSON.parse(fs.readFileSync('vercel.json', 'utf8'))
  const activeCheck = validateVercelCronConfig(vercelCfg)
  assert.equal(activeCheck.valid, true, `Unexpected vercel.json errors: ${activeCheck.errors.join('; ')}`)
  if (process.env.CRON_CUTOVER_STAGE === 'stage1') {
    assert.equal(activeCheck.stage, 'stage1_legacy')
  } else if (process.env.CRON_CUTOVER_STAGE === 'stage2') {
    assert.equal(activeCheck.stage, 'stage2_native_option_a')
  } else {
    assert.ok(activeCheck.stage === 'stage1_legacy' || activeCheck.stage === 'stage2_native_option_a')
  }

  // Stage 2 Option A validation succeeds independently
  const stage2Check = validateVercelCronConfig({
    crons: SCHEDULED_JOBS.map((j) => ({ path: j.cronPath, schedule: j.cronSchedule })),
  })
  assert.equal(stage2Check.valid, true)
  assert.equal(stage2Check.stage, 'stage2_native_option_a')

  // Stage 1 single-legacy validation succeeds independently
  const stage1Check = validateVercelCronConfig({
    crons: [{ path: '/api/cron/daily-sync', schedule: '0 4 * * *' }],
  })
  assert.equal(stage1Check.valid, true)
  assert.equal(stage1Check.stage, 'stage1_legacy')

  // Mixed legacy + native schedules MUST be rejected
  const mixedCheck = validateVercelCronConfig({
    crons: [
      { path: '/api/cron/daily-sync', schedule: '0 4 * * *' },
      { path: '/api/cron/sync-merch', schedule: '0 4 * * *' },
    ],
  })
  assert.equal(mixedCheck.valid, false)
  assert.equal(mixedCheck.stage, 'invalid')

  // Partial or unintended schedules MUST be rejected
  const partialCheck = validateVercelCronConfig({
    crons: [{ path: '/api/cron/sync-merch', schedule: '0 4 * * *' }],
  })
  assert.equal(partialCheck.valid, false)

  const wrongScheduleCheck = validateVercelCronConfig({
    crons: SCHEDULED_JOBS.map((j, idx) => ({
      path: j.cronPath,
      schedule: idx === 0 ? '*/15 * * * *' : j.cronSchedule,
    })),
  })
  assert.equal(wrongScheduleCheck.valid, false)

  // Verify Europe/Stockholm CET (winter) and CEST (summer) DST presentation
  const winter = formatFixedDailyStockholmSchedule(4, 0, new Date(Date.UTC(2026, 0, 15, 12, 0, 0)))
  assert.equal(winter.stockholmCurrentTime, '05:00')
  assert.equal(winter.stockholmTimeZoneAbbr, 'CET')
  assert.equal(winter.stockholmWinterTime, '05:00')
  assert.equal(winter.stockholmSummerTime, '06:00')

  const summer = formatFixedDailyStockholmSchedule(8, 0, new Date(Date.UTC(2026, 6, 15, 12, 0, 0)))
  assert.equal(summer.stockholmCurrentTime, '10:00')
  assert.equal(summer.stockholmTimeZoneAbbr, 'CEST')
  assert.equal(summer.stockholmWinterTime, '09:00')
  assert.equal(summer.stockholmSummerTime, '10:00')

  assert.equal(fs.existsSync('server/api/cron/daily-sync.get.ts'), true)
})

test('Cron auth & error sanitization fail closed without CRON_SECRET in every environment and redact secrets', () => {
  // M4: fail closed in production, development, and test when CRON_SECRET is missing or blank
  assert.equal(isCronRequestAuthorized(undefined, { NODE_ENV: 'production' }), false)
  assert.equal(isCronRequestAuthorized(undefined, { NODE_ENV: 'development' }), false)
  assert.equal(isCronRequestAuthorized(undefined, { NODE_ENV: 'test', CRON_SECRET: '   ' }), false)
  assert.equal(isCronRequestAuthorized('Bearer wrong', { NODE_ENV: 'production', CRON_SECRET: 's3cr3t' }), false)
  assert.equal(isCronRequestAuthorized('Bearer s3cr3t', { NODE_ENV: 'production', CRON_SECRET: 's3cr3t' }), true)
  assert.equal(isCronRequestAuthorized(undefined, { NODE_ENV: 'development', CRON_SECRET: 's3cr3t' }), false)
  assert.equal(isCronRequestAuthorized('Bearer s3cr3t', { NODE_ENV: 'development', CRON_SECRET: 's3cr3t' }), true)

  const raw =
    'Failed calling https://www.googleapis.com/youtube/v3/videos?key=AIzaSySecret1234567890123456789&access_token=fbTok999 with Bearer my-cron-token and https://discord.com/api/webhooks/1234567890/AbCdEfGhIjKlMnOpQrStUvWxYz'
  const sanitized = sanitizeJobErrorMessage(raw, ['my-cron-token'])
  assert.equal(sanitized.includes('AIzaSySecret'), false)
  assert.equal(sanitized.includes('fbTok999'), false)
  assert.equal(sanitized.includes('my-cron-token'), false)
  assert.equal(sanitized.includes('AbCdEfGhIjKlMnOpQrStUvWxYz'), false)
  assert.ok(sanitized.includes('[REDACTED]'))
})

test('Shared runner: disabled cron toggle skips execution and records durable skipped run', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    await setScheduledJobAutoEnabled('sync-merch', false, ctx.db)
    assert.equal(await isScheduledJobAutoEnabled('sync-merch', ctx.db), false)

    let executed = false
    const result = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      execute: async () => {
        executed = true
        return { status: 'success', summarySv: 'Should not run' }
      },
    })

    assert.equal(executed, false)
    assert.equal(result.status, 'skipped')
    assert.equal(result.errorCode, 'AUTO_DISABLED')

    const history = await listScheduledJobRuns({ db: ctx.db, jobKey: 'sync-merch' })
    assert.equal(history.length, 1)
    assert.equal(history[0].status, 'skipped')
  } finally {
    ctx.cleanup()
  }
})

test('Shared runner: atomic distributed lock prevents concurrent overlap and fences owner release', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const t0 = 1_700_000_000_000
    const acquired1 = await acquireScheduledJobLock(ctx.db, 'sync-merch', 'owner-A', 'cron', t0, 60_000)
    const acquired2 = await acquireScheduledJobLock(ctx.db, 'sync-merch', 'owner-B', 'manual', t0 + 1000, 60_000)
    assert.equal(acquired1, true)
    assert.equal(acquired2, false)

    // Wrong owner cannot release owner-A's lease
    await releaseScheduledJobLock(ctx.db, 'sync-merch', 'owner-B')
    const acquired3 = await acquireScheduledJobLock(ctx.db, 'sync-merch', 'owner-C', 'manual', t0 + 2000, 60_000)
    assert.equal(acquired3, false)

    // Running through runner while locked returns busy
    const busyRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => t0 + 3000,
      execute: async () => ({ status: 'success', summarySv: 'Should not run' }),
    })
    assert.equal(busyRun.status, 'busy')
    assert.equal(busyRun.errorCode, 'JOB_BUSY')

    // After lease expires, another owner can take over
    const acquiredAfterExpiry = await acquireScheduledJobLock(
      ctx.db,
      'sync-merch',
      'owner-D',
      'cron',
      t0 + 61_000,
      60_000,
    )
    assert.equal(acquiredAfterExpiry, true)
  } finally {
    ctx.cleanup()
  }
})

test('Shared runner: interrupted running rows are reconciled to abandoned and timeouts are recorded', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const t0 = 1_700_000_000_000
    await ctx.db.insert(schema.scheduledJobRuns).values({
      id: 'interrupted-run-1',
      jobKey: 'sync-youtube-stats',
      trigger: 'cron',
      triggeredBy: 'vercel-cron',
      status: 'running',
      startedAt: new Date(t0),
      finishedAt: null,
      durationMs: null,
      summarySv: 'Pågår…',
      leaseOwnerId: 'dead-worker',
      createdAt: new Date(t0),
    })

    const reconciled = await reconcileAbandonedRuns(ctx.db, t0 + 180_000, 'sync-youtube-stats')
    assert.equal(reconciled, 1)

    const [row] = await ctx.db
      .select()
      .from(schema.scheduledJobRuns)
      .where(eq(schema.scheduledJobRuns.id, 'interrupted-run-1'))
    assert.equal(row.status, 'abandoned')
    assert.equal(row.errorCode, 'RUN_ABANDONED')

    // Timeout enforcement
    const timeoutRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      timeoutMs: 30,
      execute: async ({ signal }) => {
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
          })
        })
        return { status: 'success', summarySv: 'Unreachable' }
      },
    })
    assert.equal(timeoutRun.status, 'timeout')
    assert.equal(timeoutRun.errorCode, 'JOB_TIMEOUT')

    // 90-day retention pruning
    const oldTs = Date.now() - 95 * 24 * 60 * 60 * 1000
    await ctx.db.insert(schema.scheduledJobRuns).values({
      id: 'very-old-run',
      jobKey: 'sync-merch',
      trigger: 'cron',
      triggeredBy: 'vercel-cron',
      status: 'success',
      startedAt: new Date(oldTs),
      finishedAt: new Date(oldTs + 1000),
      durationMs: 1000,
      summarySv: 'Old run',
      createdAt: new Date(oldTs),
    })
    const pruned = await pruneExpiredJobRuns(ctx.db, Date.now())
    assert.ok(pruned >= 1)
  } finally {
    ctx.cleanup()
  }
})

test('Pilot sync-youtube-stats: missing API key still purges expired 30-day stats and records skipped run', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const nowMs = Date.now()
    const expiredDate = new Date(nowMs - 35 * 24 * 60 * 60 * 1000)

    await ctx.db.insert(schema.videos).values({
      id: 'vid-expired',
      youtubeId: 'dQw4w9WgXcQ',
      title: 'Expired Stats Video',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      isActive: true,
      youtubeViewCount: 999,
      youtubeLikeCount: 50,
      youtubeCommentCount: 5,
      youtubeStatsSyncedAt: expiredDate,
    })

    const run = await runYouTubeStatsJob({
      trigger: 'cron',
      db: ctx.db,
      env: { NODE_ENV: 'test' },
      clock: () => nowMs,
    })

    assert.equal(run.status, 'skipped')
    assert.equal(run.errorCode, 'MISSING_API_KEY')

    const [video] = await ctx.db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, 'vid-expired'))
    assert.equal(video.youtubeViewCount, null)
    assert.equal(video.youtubeStatsSyncedAt, null)
  } finally {
    ctx.cleanup()
  }
})

test('sync-merch: partial/truncated Spreadshop feed protects existing active products from deactivation', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    // Seed 6 existing active merch items
    for (let i = 1; i <= 6; i++) {
      await ctx.db.insert(schema.merchProducts).values({
        id: `item-${i}`,
        productTypeId: '6',
        name: `Det 7:e gunget #${i}`,
        typeSv: 'T-shirt herr',
        typeEn: 'T-Shirt',
        price: '250 kr',
        priceAmount: 250,
        imageUrl: `https://example.com/${i}.jpg`,
        productUrl: `https://example.com/p/${i}`,
        isActive: true,
      })
    }

    // Feed returns only 2 items (< 50% of 6) -> partial feed guard must skip deactivation
    const run = await runMerchSyncJob({
      trigger: 'cron',
      db: ctx.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            sellables: [
              { sellableId: 'item-1', productTypeId: '6', name: 'Updated 1', price: { amount: 260 }, previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'item-2', productTypeId: '6', name: 'Updated 2', price: { amount: 260 }, previewImage: { url: 'https://example.com/2.jpg' } },
            ],
          }
        },
      },
    })

    assert.equal(run.status, 'partial')
    assert.equal(run.errorCode, 'COMPLETENESS_UNCONFIRMED')

    const activeAfter = await ctx.db
      .select()
      .from(schema.merchProducts)
      .where(eq(schema.merchProducts.isActive, true))
    assert.equal(activeAfter.length, 6)
  } finally {
    ctx.cleanup()
  }
})

test('sync-youtube-videos: saved video with failed social post reports partial and never duplicates on retry', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    let socialCalls = 0
    const feed = [
      {
        videoId: 'AbCdEfGhIjK',
        title: 'Live i Ängelholm',
        url: 'https://www.youtube.com/watch?v=AbCdEfGhIjK',
        publishedAt: Date.now() - 10_000,
        description: 'Gött gung live!',
        thumbnailUrl: 'https://i.ytimg.com/vi/AbCdEfGhIjK/hqdefault.jpg',
      },
    ]

    const first = await runYouTubeVideosJob({
      trigger: 'cron',
      db: ctx.db,
      syncOptions: {
        resolveChannelIdImpl: async () => 'UCFbpKRd0ggDlw4RPIXwIauQ',
        fetchFeedImpl: async () => feed,
        publishSocialImpl: async () => {
          socialCalls += 1
          return {
            success: false,
            webhook: { success: false, error: 'Webhook timeout' },
            previewText: 'Live i Ängelholm',
            message: 'Webhook timeout',
          }
        },
      },
    })

    assert.equal(first.status, 'partial')
    assert.equal(first.errorCode, 'SOCIAL_PUBLISH_PARTIAL')
    assert.equal(first.counters?.addedCount, 1)
    assert.equal(first.counters?.socialFailedCount, 1)
    assert.equal(socialCalls, 1)

    // Second run must NOT re-save or blindly re-publish the already saved video
    // (use manual trigger to verify domain-level deduplication independently of cron occurrence dedupe)
    const second = await runYouTubeVideosJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        resolveChannelIdImpl: async () => 'UCFbpKRd0ggDlw4RPIXwIauQ',
        fetchFeedImpl: async () => feed,
        publishSocialImpl: async () => {
          socialCalls += 1
          return {
            success: true,
            webhook: { success: true },
            previewText: 'Live i Ängelholm',
            message: 'OK',
          }
        },
      },
    })

    assert.equal(second.status, 'success')
    assert.equal(second.counters?.addedCount, 0)
    assert.equal(socialCalls, 1)
  } finally {
    ctx.cleanup()
  }
})

test('dispatch-reports: deduplicates daily cron delivery, quarantines ambiguous delivery, and keeps manual sends separate', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const webhookUrl = 'https://discord.com/api/webhooks/123456789/test-token-secret'
    await ctx.db.insert(schema.siteSettings).values([
      { key: 'discord_notify_daily_stats', value: 'true' },
      { key: 'discord_stats_range', value: '7d' },
      { key: 'discord_webhook_url', value: webhookUrl },
    ])

    let dispatchCount = 0
    const fixedTime = Date.UTC(2026, 11, 22, 4, 15, 0)

    // 1. First scheduled run delivers once
    const run1 = await runDiscordReportsJob({
      trigger: 'cron',
      db: ctx.db,
      clock: () => fixedTime,
      dispatchImpl: async () => {
        dispatchCount += 1
        return { success: true, deliveryStatus: 'delivered', range: '7d' }
      },
    })
    assert.equal(run1.status, 'success')
    assert.equal(dispatchCount, 1)

    // Verify stored fingerprint never contains raw webhook URL/token
    const deliveries = await ctx.db.select().from(schema.scheduledReportDeliveries)
    assert.equal(deliveries.length, 1)
    assert.equal(deliveries[0].destinationFingerprint, computeDestinationFingerprint(webhookUrl))
    assert.equal(deliveries[0].destinationFingerprint.includes('test-token'), false)

    // 2. Second scheduled run same day is deduplicated at occurrence level before dispatch
    const run2 = await runDiscordReportsJob({
      trigger: 'cron',
      db: ctx.db,
      clock: () => fixedTime + 60_000,
      dispatchImpl: async () => {
        dispatchCount += 1
        return { success: true, deliveryStatus: 'delivered', range: '7d' }
      },
    })
    assert.equal(run2.status, 'skipped')
    assert.ok(run2.errorCode === 'DUPLICATE_OCCURRENCE' || run2.errorCode === 'ALREADY_DELIVERED')
    assert.equal(dispatchCount, 1)

    // 3. Intentional manual send still works on the same day
    const manualRun = await runDiscordReportsJob({
      trigger: 'manual',
      forceSend: true,
      db: ctx.db,
      clock: () => fixedTime + 120_000,
      dispatchImpl: async () => {
        dispatchCount += 1
        return { success: true, deliveryStatus: 'delivered', range: '7d' }
      },
    })
    assert.equal(manualRun.status, 'success')
    assert.equal(dispatchCount, 2)

    // 4. Next day: ambiguous delivery is quarantined and NOT auto-retried
    const nextDayTime = fixedTime + 24 * 60 * 60 * 1000
    const ambiguousRun = await runDiscordReportsJob({
      trigger: 'cron',
      db: ctx.db,
      clock: () => nextDayTime,
      dispatchImpl: async () => {
        dispatchCount += 1
        return { success: false, deliveryStatus: 'ambiguous_delivery', error: 'HTTP 502 Bad Gateway', range: '7d' }
      },
    })
    assert.equal(ambiguousRun.status, 'uncertain')
    assert.equal(ambiguousRun.errorCode, 'AMBIGUOUS_DELIVERY')
    assert.equal(dispatchCount, 3)

    const retryAfterAmbiguous = await runDiscordReportsJob({
      trigger: 'cron',
      db: ctx.db,
      clock: () => nextDayTime + 60_000,
      dispatchImpl: async () => {
        dispatchCount += 1
        return { success: true, deliveryStatus: 'delivered', range: '7d' }
      },
    })
    assert.equal(retryAfterAmbiguous.status, 'uncertain')
    assert.ok(
      retryAfterAmbiguous.errorCode === 'OCCURRENCE_QUARANTINED' ||
        retryAfterAmbiguous.errorCode === 'AMBIGUOUS_DELIVERY_QUARANTINED',
    )
    assert.equal(dispatchCount, 3)
  } finally {
    ctx.cleanup()
  }
})

test('evaluate-milestones: toggling enabled initializes baseline without retro-dispatch and records run history', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const toggleRes = await setScheduledJobAutoEnabled('evaluate-milestones', true, ctx.db)
    assert.equal(toggleRes.enabled, true)

    const run = await runMilestonesJob({
      trigger: 'cron',
      db: ctx.db,
      dispatcher: async () => ({ status: 'delivered' }),
    })

    assert.equal(run.status, 'success')
    const history = await listScheduledJobRuns({ db: ctx.db, jobKey: 'evaluate-milestones' })
    assert.equal(history.length, 1)
    assert.equal(history[0].status, 'success')
  } finally {
    ctx.cleanup()
  }
})

test('H1: timeout retains lease until delayed work settles and ownership fence blocks late writes', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    let releaseDelayedWork = null
    let lateWriteAttempted = false
    let fenceCaught = false

    const timedOutRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      timeoutMs: 30,
      abortGraceMs: 10,
      execute: async (jobCtx) => {
        await new Promise((resolve) => {
          releaseDelayedWork = resolve
        })
        try {
          await jobCtx.assertLeaseActive()
          lateWriteAttempted = true
        } catch (err) {
          if (err instanceof Error && err.name === 'JobOwnershipLostError') {
            fenceCaught = true
          }
          throw err
        }
        return { status: 'success', summarySv: 'Should never commit late write' }
      },
    })

    assert.equal(timedOutRun.status, 'timeout')
    assert.equal(timedOutRun.errorCode, 'JOB_TIMEOUT')

    // While delayed work is STILL unsettled, another worker MUST see 'busy' (lease retained!)
    const overlappingRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      execute: async () => ({ status: 'success', summarySv: 'Should not overlap' }),
    })
    assert.equal(overlappingRun.status, 'busy')
    assert.equal(overlappingRun.errorCode, 'JOB_BUSY')

    // Now let delayed work resume: assertLeaseActive MUST block late writes, then release lease
    releaseDelayedWork()
    await new Promise((resolve) => setTimeout(resolve, 60))

    assert.equal(lateWriteAttempted, false)
    assert.equal(fenceCaught, true)

    // After delayed work has settled, a new worker can cleanly acquire the lease
    const afterSettledRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      execute: async () => ({ status: 'success', summarySv: 'Clean run after settle' }),
    })
    assert.equal(afterSettledRun.status, 'success')
  } finally {
    ctx.cleanup()
  }
})

test('H1: ownership loss blocks late YouTube video save and late social publication', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    let socialCalled = false
    const run = await runYouTubeVideosJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        resolveChannelIdImpl: async () => 'UCFbpKRd0ggDlw4RPIXwIauQ',
        fetchFeedImpl: async () => {
          // Simulate external lease loss / takeover before video save & social publish
          await ctx.db
            .delete(schema.scheduledJobLocks)
            .where(eq(schema.scheduledJobLocks.jobKey, 'sync-youtube-videos'))
          return [
            {
              videoId: 'LateVid1234',
              title: 'Late Video',
              url: 'https://www.youtube.com/watch?v=LateVid1234',
              publishedAt: Date.now(),
            },
          ]
        },
        publishSocialImpl: async () => {
          socialCalled = true
          return { success: true, previewText: 'Late', message: 'OK' }
        },
      },
    })

    assert.equal(run.status, 'abandoned')
    assert.equal(run.errorCode, 'LEASE_LOST')
    assert.equal(socialCalled, false)

    const savedVideos = await ctx.db.select().from(schema.videos)
    assert.equal(savedVideos.length, 0)
  } finally {
    ctx.cleanup()
  }
})

test('H2: sequential duplicate cron invocations deduplicate, failed retries safely, uncertain quarantines, manual/public preserved', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const day1 = Date.UTC(2026, 11, 22, 4, 0, 0)
    let executions = 0

    // 1. First cron attempt fails definitively -> safe to retry
    const attempt1 = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => day1,
      execute: async () => {
        executions += 1
        return { status: 'failed', summarySv: 'Upstream 503', errorCode: 'UPSTREAM_503' }
      },
    })
    assert.equal(attempt1.status, 'failed')
    assert.equal(executions, 1)

    // 2. Retry after definite failure succeeds
    const attempt2 = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => day1 + 60_000,
      execute: async () => {
        executions += 1
        return { status: 'success', summarySv: 'Synkade 12 artiklar' }
      },
    })
    assert.equal(attempt2.status, 'success')
    assert.equal(executions, 2)

    // 3. Sequential duplicate cron invocation same UTC day is skipped without executing adapter
    const duplicateCron = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => day1 + 120_000,
      execute: async () => {
        executions += 1
        return { status: 'success', summarySv: 'Should not run twice' }
      },
    })
    assert.equal(duplicateCron.status, 'skipped')
    assert.equal(duplicateCron.errorCode, 'DUPLICATE_OCCURRENCE')
    assert.equal(executions, 2)

    // 4. Manual and public_fallback triggers are preserved on the same day
    const manualRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => day1 + 180_000,
      execute: async () => {
        executions += 1
        return { status: 'success', summarySv: 'Manual OK' }
      },
    })
    assert.equal(manualRun.status, 'success')
    assert.equal(executions, 3)

    const publicRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'public_fallback',
      db: ctx.db,
      clock: () => day1 + 240_000,
      execute: async () => {
        executions += 1
        return { status: 'success', summarySv: 'Public fallback OK' }
      },
    })
    assert.equal(publicRun.status, 'success')
    assert.equal(executions, 4)

    // 5. Next UTC day: uncertain outcome quarantines occurrence against blind cron retry
    const day2 = day1 + 24 * 60 * 60 * 1000
    const uncertainAttempt = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => day2,
      execute: async () => {
        executions += 1
        return { status: 'uncertain', summarySv: 'Osäkert läge', errorCode: 'UNCERTAIN' }
      },
    })
    assert.equal(uncertainAttempt.status, 'uncertain')
    assert.equal(executions, 5)

    const quarantinedRetry = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => day2 + 60_000,
      execute: async () => {
        executions += 1
        return { status: 'success', summarySv: 'Should be quarantined' }
      },
    })
    assert.equal(quarantinedRetry.status, 'uncertain')
    assert.equal(quarantinedRetry.errorCode, 'OCCURRENCE_QUARANTINED')
    assert.equal(executions, 5)
  } finally {
    ctx.cleanup()
  }
})

test('M1: atomic reconciliation leaves active workers untouched and late workers cannot overwrite abandoned history', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 22, 6, 0, 0)
    let currentNow = t0

    const lateRun = await runScheduledJob({
      jobKey: 'sync-youtube-stats',
      trigger: 'cron',
      db: ctx.db,
      clock: () => currentNow,
      leaseTtlMs: 5_000,
      execute: async () => {
        // While lease is STILL active (t0 + 1s), reconciliation MUST NOT mark this run abandoned
        const reconciledWhileActive = await reconcileAbandonedRuns(
          ctx.db,
          t0 + 1_000,
          'sync-youtube-stats',
        )
        assert.equal(reconciledWhileActive, 0)

        // Advance time past lease expiry (t0 + 10s) and reconcile -> marks run 'abandoned'
        currentNow = t0 + 10_000
        const reconciledAfterExpiry = await reconcileAbandonedRuns(
          ctx.db,
          currentNow,
          'sync-youtube-stats',
        )
        assert.equal(reconciledAfterExpiry, 1)

        // Now this delayed worker attempts to return 'success'
        return { status: 'success', summarySv: 'Late completion must not overwrite abandoned' }
      },
    })

    // Runner must report abandoned late completion instead of overwriting DB history
    assert.equal(lateRun.status, 'abandoned')
    assert.equal(lateRun.errorCode, 'RUN_ABANDONED_LATE_COMPLETION')

    const [persistedRun] = await ctx.db
      .select()
      .from(schema.scheduledJobRuns)
      .where(eq(schema.scheduledJobRuns.id, lateRun.runId))
    assert.equal(persistedRun.status, 'abandoned')
    assert.equal(persistedRun.errorCode, 'RUN_ABANDONED')

    // And the cron occurrence tied to the abandoned run must be quarantined ('uncertain')
    const [occ] = await ctx.db
      .select()
      .from(schema.scheduledJobOccurrences)
      .where(eq(schema.scheduledJobOccurrences.jobKey, 'sync-youtube-stats'))
    assert.equal(occ.status, 'uncertain')
    assert.equal(occ.lastRunStatus, 'abandoned')
  } finally {
    ctx.cleanup()
  }
})

test('Follow-up 1: social cancellation aborts active provider and prevents subsequent sends; already-aborted Discord signal fails cleanly without dispatch', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const controller = new AbortController()
    const calledUrls = []

    await assert.rejects(
      async () => {
        await publishToSocialMedia(
          {
            type: 'video',
            title: 'Ny livevideo',
            videoUrl: 'https://www.youtube.com/watch?v=AbCdEfGhIjK',
            imageUrl: 'https://i.ytimg.com/vi/AbCdEfGhIjK/hqdefault.jpg',
          },
          {
            db: ctx.db,
            signal: controller.signal,
            skipEnvFile: true,
            env: {
              NODE_ENV: 'production',
              FB_PAGE_ACCESS_TOKEN: 'test-fb-token',
              FB_PAGE_ID: '123456',
              INSTAGRAM_ACCOUNT_ID: '987654',
              SOCIAL_WEBHOOK_URL: 'https://example.invalid/webhook',
            },
            fetchImpl: async (url, init) => {
              calledUrls.push(String(url))
              assert.ok(init?.signal, 'Social fetch must receive AbortSignal')
              // Abort during first provider (Facebook)
              controller.abort()
              assert.equal(init.signal.aborted, true)
              throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
            },
          },
        )
      },
      (err) => err instanceof Error && err.name === 'AbortError',
    )

    // Only the first provider (Facebook) was called; Instagram and Webhook were NEVER invoked
    assert.equal(calledUrls.length, 1)
    assert.ok(calledUrls[0].includes('graph.facebook.com'))

    // Already-aborted Discord signal returns definitive 'failed' immediately without sending
    const preAborted = new AbortController()
    preAborted.abort()
    const discordRes = await sendDiscordWebhook(
      'https://discord.com/api/webhooks/123456789/valid-shape-token',
      {
        title: 'Should not send',
        signal: preAborted.signal,
      },
    )
    assert.equal(discordRes.success, false)
    assert.equal(discordRes.deliveryStatus, 'failed')
  } finally {
    ctx.cleanup()
  }
})

test('Follow-up 2: orphaned running occurrence without run row or active lease is reconciled to uncertain and never blindly replayed', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const dayTs = Date.UTC(2026, 11, 23, 4, 0, 0)
    const occDate = '2026-12-23'
    const nowDate = new Date(dayTs)

    // Seed an orphaned 'running' occurrence (no scheduled_job_runs row, no active lock)
    await ctx.db.insert(schema.scheduledJobOccurrences).values({
      id: 'orphan-occ-1',
      occurrenceKey: `sync-merch:${occDate}`,
      jobKey: 'sync-merch',
      occurrenceDate: occDate,
      status: 'running',
      activeRunId: 'missing-run-id',
      activeOwnerId: 'dead-owner-id',
      attemptCount: 1,
      lastRunStatus: 'running',
      completedAt: null,
      createdAt: nowDate,
      updatedAt: nowDate,
    })

    let executed = false
    const res = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => dayTs + 60_000,
      execute: async () => {
        executed = true
        return { status: 'success', summarySv: 'Should not replay orphaned occurrence' }
      },
    })

    assert.equal(executed, false)
    assert.equal(res.status, 'uncertain')
    assert.equal(res.errorCode, 'OCCURRENCE_QUARANTINED')

    const [occ] = await ctx.db
      .select()
      .from(schema.scheduledJobOccurrences)
      .where(eq(schema.scheduledJobOccurrences.id, 'orphan-occ-1'))
    assert.equal(occ.status, 'uncertain')
    assert.equal(occ.lastRunStatus, 'abandoned')
  } finally {
    ctx.cleanup()
  }
})

test('Follow-up 3: transactional lease fence blocks stale DB mutation and blocks stale run/occurrence finalization after lease takeover', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const t0 = Date.UTC(2026, 11, 23, 5, 0, 0)
    let mutationRejected = false

    const displacedRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => t0,
      execute: async (jobCtx) => {
        // Simulate another worker taking over the distributed lease in DB
        await ctx.db
          .update(schema.scheduledJobLocks)
          .set({
            ownerId: 'new-owner-worker-B',
            expiresAt: new Date(t0 + 120_000),
            updatedAt: new Date(t0 + 1000),
          })
          .where(eq(schema.scheduledJobLocks.jobKey, 'sync-merch'))

        // Stale worker attempts transactional DB write -> MUST fail inside write tx and roll back
        try {
          await jobCtx.runOwnedMutation(async (tx) => {
            await tx.insert(schema.siteSettings).values({
              key: 'stale_write_marker',
              value: 'should_never_persist',
            })
          })
        } catch (err) {
          if (err instanceof Error && err.name === 'JobOwnershipLostError') {
            mutationRejected = true
          }
        }

        // Even if the stale worker swallows the error and returns 'success',
        // finalization MUST be rejected at the SQLite lease boundary!
        return { status: 'success', summarySv: 'Stale worker should not finalize' }
      },
    })

    assert.equal(mutationRejected, true)
    assert.equal(displacedRun.status, 'abandoned')
    assert.equal(displacedRun.errorCode, 'RUN_ABANDONED_LATE_COMPLETION')

    // Zero stale writes persisted
    const staleRows = await ctx.db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, 'stale_write_marker'))
    assert.equal(staleRows.length, 0)

    // The displaced worker did NOT mark the occurrence 'completed'
    const [occ] = await ctx.db
      .select()
      .from(schema.scheduledJobOccurrences)
      .where(eq(schema.scheduledJobOccurrences.jobKey, 'sync-merch'))
    assert.notEqual(occ.status, 'completed')

    // And the new owner's lease was NOT deleted by the displaced worker's finally block
    const [lock] = await ctx.db
      .select()
      .from(schema.scheduledJobLocks)
      .where(eq(schema.scheduledJobLocks.jobKey, 'sync-merch'))
    assert.equal(lock.ownerId, 'new-owner-worker-B')
  } finally {
    ctx.cleanup()
  }
})

test('Final follow-up 1: social.ts keeps timeout and abort active through stalled JSON body consumption', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const calledUrls = []

    // 1. Stalled response body hits bounded timeoutMs during res.json()
    const timeoutRes = await publishToSocialMedia(
      {
        type: 'video',
        title: 'Stalled Body Test',
        videoUrl: 'https://www.youtube.com/watch?v=AbCdEfGhIjK',
      },
      {
        db: ctx.db,
        timeoutMs: 40,
        skipEnvFile: true,
        env: {
          NODE_ENV: 'production',
          FB_PAGE_ACCESS_TOKEN: 'test-fb-token',
          FB_PAGE_ID: '123456',
          INSTAGRAM_ACCOUNT_ID: '987654',
        },
        fetchImpl: async (url) => {
          calledUrls.push(String(url))
          return {
            ok: true,
            status: 200,
            json: () => new Promise(() => {}), // Stalls forever
          }
        },
      },
    )

    assert.equal(timeoutRes.success, false)
    assert.equal(timeoutRes.facebook?.success, false)
    assert.ok(timeoutRes.facebook?.error?.includes('tidsgränsen') || timeoutRes.facebook?.error?.includes('avbröts'))
    assert.equal(calledUrls.length, 1)

    // 2. External abort during stalled res.json() stops immediately and skips subsequent providers
    const controller = new AbortController()
    const abortUrls = []
    await assert.rejects(
      async () => {
        await publishToSocialMedia(
          {
            type: 'video',
            title: 'Abort During Body Test',
            videoUrl: 'https://www.youtube.com/watch?v=AbCdEfGhIjK',
            imageUrl: 'https://i.ytimg.com/vi/AbCdEfGhIjK/hqdefault.jpg',
          },
          {
            db: ctx.db,
            signal: controller.signal,
            timeoutMs: 5_000,
            skipEnvFile: true,
            env: {
              NODE_ENV: 'production',
              FB_PAGE_ACCESS_TOKEN: 'test-fb-token',
              FB_PAGE_ID: '123456',
              INSTAGRAM_ACCOUNT_ID: '987654',
              SOCIAL_WEBHOOK_URL: 'https://example.invalid/webhook',
            },
            fetchImpl: async (url) => {
              abortUrls.push(String(url))
              return {
                ok: true,
                status: 200,
                json: () =>
                  new Promise(() => {
                    setTimeout(() => controller.abort(), 15)
                  }),
              }
            },
          },
        )
      },
      (err) => err instanceof Error && err.name === 'AbortError',
    )
    assert.equal(abortUrls.length, 1)
  } finally {
    ctx.cleanup()
  }
})

test('Final follow-up 2: background settlement waits for timeout finalization and permanently hung work cannot block in-process guard past leaseTtlMs', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    // Part A: Background work settles right after grace period while timeout finalization commits
    const t0 = Date.UTC(2026, 11, 23, 6, 0, 0)
    const fastSettleTimeout = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => t0,
      timeoutMs: 25,
      abortGraceMs: 5,
      leaseTtlMs: 5_000,
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 35))
        return { status: 'success', summarySv: 'Settled right after grace' }
      },
    })

    // Must finalize cleanly as 'timeout' (NOT RUN_ABANDONED_LATE_COMPLETION)
    assert.equal(fastSettleTimeout.status, 'timeout')
    assert.equal(fastSettleTimeout.errorCode, 'JOB_TIMEOUT')

    const [persistedTimeout] = await ctx.db
      .select()
      .from(schema.scheduledJobRuns)
      .where(eq(schema.scheduledJobRuns.id, fastSettleTimeout.runId))
    assert.equal(persistedTimeout.status, 'timeout')
    assert.equal(persistedTimeout.errorCode, 'JOB_TIMEOUT')

    // Wait briefly for deferred cleanup after both promises settle
    await new Promise((resolve) => setTimeout(resolve, 40))

    // Part B: Permanently unsettled promise blocks during leaseTtlMs, then expires cleanly
    const t1 = Date.UTC(2026, 11, 23, 7, 0, 0)
    const hungRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => t1,
      timeoutMs: 25,
      abortGraceMs: 5,
      leaseTtlMs: 1_000,
      execute: () => new Promise(() => {}), // Permanently unsettled
    })
    assert.equal(hungRun.status, 'timeout')

    // Before leaseTtlMs expires: blocked as busy
    const whileLeased = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => t1 + 200,
      execute: async () => ({ status: 'success', summarySv: 'Should be busy' }),
    })
    assert.equal(whileLeased.status, 'busy')

    // After leaseTtlMs expires: in-process guard and DB lease both expire, allowing recovery
    const afterExpiry = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => t1 + 2_000,
      execute: async () => ({ status: 'success', summarySv: 'Recovered after lease expiry' }),
    })
    assert.equal(afterExpiry.status, 'success')
  } finally {
    ctx.cleanup()
  }
})

test('H3: merch completeness blocks deactivation on >50% truncated feeds, small catalogues without count, duplicates, and malformed items, while allowing authoritative removals', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    // Seed 3 active items (small catalogue where old >=4 / 50% heuristic gave ZERO protection)
    for (let i = 1; i <= 3; i++) {
      await ctx.db.insert(schema.merchProducts).values({
        id: `small-${i}`,
        productTypeId: '6',
        name: `Shirt #${i}`,
        typeSv: 'T-shirt herr',
        typeEn: 'T-Shirt',
        price: '250 kr',
        priceAmount: 250,
        imageUrl: `https://example.com/${i}.jpg`,
        productUrl: `https://example.com/p/${i}`,
        isActive: true,
      })
    }

    // 1. Truncated feed returning 2 of 3 (67% > 50%, count=3): MUST NOT deactivate small-3
    const truncated = await runMerchSyncJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            count: 3,
            offset: 0,
            limit: 2,
            sellables: [
              { sellableId: 'small-1', productTypeId: '6', name: 'Updated 1', price: { amount: 260 }, previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'small-2', productTypeId: '6', name: 'Updated 2', price: { amount: 260 }, previewImage: { url: 'https://example.com/2.jpg' } },
            ],
          }
        },
      },
    })
    assert.equal(truncated.status, 'partial')
    assert.equal(truncated.errorCode, 'COMPLETENESS_UNCONFIRMED')
    assert.equal(truncated.counters?.upsertedCount, 2)
    assert.equal(truncated.counters?.deactivatedCount, 0)
    assert.equal(truncated.counters?.deactivationSkipped, true)

    // 2. Duplicate ID + malformed item in feed: safe upserts preserved, deactivation blocked
    const anomalies = await runMerchSyncJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            count: 4,
            offset: 0,
            sellables: [
              { sellableId: 'small-1', productTypeId: '6', name: 'Dup 1', price: { amount: 270 }, previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'small-1', productTypeId: '6', name: 'Dup 1 again', price: { amount: 270 }, previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'bad-item', productTypeId: '6', name: 'Missing image', price: { amount: -10 } },
              { sellableId: 'small-2', productTypeId: '6', name: 'Valid 2', price: { amount: 270 }, previewImage: { url: 'https://example.com/2.jpg' } },
            ],
          }
        },
      },
    })
    assert.equal(anomalies.status, 'partial')
    assert.equal(anomalies.counters?.upsertedCount, 2)
    assert.equal(anomalies.counters?.duplicateIdCount, 1)
    assert.equal(anomalies.counters?.malformedCount, 1)
    assert.equal(anomalies.counters?.deactivatedCount, 0)

    // All 3 items still active after both uncertain runs
    const activeBeforeAuthoritative = await ctx.db
      .select()
      .from(schema.merchProducts)
      .where(eq(schema.merchProducts.isActive, true))
    assert.equal(activeBeforeAuthoritative.length, 3)

    // 3. Authoritative complete feed (count=2, offset=0, 0 malformed, 0 duplicates):
    //    legitimate removal of small-3 deactivates cleanly and returns 'success'
    const authoritative = await runMerchSyncJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            count: 2,
            offset: 0,
            sellables: [
              { sellableId: 'small-1', productTypeId: '6', name: 'Final 1', price: { amount: 280 }, previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'small-2', productTypeId: '6', name: 'Final 2', price: { amount: 280 }, previewImage: { url: 'https://example.com/2.jpg' } },
            ],
          }
        },
      },
    })
    assert.equal(authoritative.status, 'success')
    assert.equal(authoritative.counters?.completenessVerified, true)
    assert.equal(authoritative.counters?.deactivatedCount, 1)

    const activeAfter = await ctx.db
      .select()
      .from(schema.merchProducts)
      .where(eq(schema.merchProducts.isActive, true))
    assert.equal(activeAfter.length, 2)
  } finally {
    ctx.cleanup()
  }
})

test('H5: disabled automatic YouTube stats still runs ownership-protected 30-day retention cleanup without upstream API calls', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const nowMs = Date.UTC(2026, 11, 23, 6, 0, 0)
    const expiredDate = new Date(nowMs - 35 * 24 * 60 * 60 * 1000)
    const freshDate = new Date(nowMs - 5 * 24 * 60 * 60 * 1000)

    await setScheduledJobAutoEnabled('sync-youtube-stats', false, ctx.db)

    await ctx.db.insert(schema.videos).values([
      {
        id: 'yt-expired-disabled',
        youtubeId: 'dQw4w9WgXcQ',
        title: 'Expired Video',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        isActive: true,
        youtubeViewCount: 1200,
        youtubeLikeCount: 80,
        youtubeCommentCount: 10,
        youtubeStatsSyncedAt: expiredDate,
      },
      {
        id: 'yt-fresh-disabled',
        youtubeId: 'AbCdEfGhIjK',
        title: 'Fresh Video',
        url: 'https://www.youtube.com/watch?v=AbCdEfGhIjK',
        isActive: true,
        youtubeViewCount: 500,
        youtubeLikeCount: 25,
        youtubeCommentCount: 2,
        youtubeStatsSyncedAt: freshDate,
      },
    ])

    await ctx.db.insert(schema.siteSettings).values({
      key: 'youtube_channel_stats_json',
      value: JSON.stringify({
        channelId: 'UCFbpKRd0ggDlw4RPIXwIauQ',
        subscriberCount: 640,
        hiddenSubscriberCount: false,
        viewCount: 48250,
        videoCount: 18,
        syncedAt: expiredDate.getTime(),
      }),
    })

    let upstreamFetchCalled = false
    const run = await runYouTubeStatsJob({
      trigger: 'cron',
      db: ctx.db,
      env: { NODE_ENV: 'test', YOUTUBE_API_KEY: 'AIzaSyFakeKeyForDisabledTest1234567890' },
      clock: () => nowMs,
      syncOptions: {
        fetchImpl: async () => {
          upstreamFetchCalled = true
          throw new Error('Upstream YouTube API must not be called when disabled')
        },
      },
    })

    assert.equal(upstreamFetchCalled, false)
    assert.equal(run.status, 'skipped')
    assert.equal(run.errorCode, 'AUTO_DISABLED_RETENTION_CLEANED')
    assert.equal(run.counters?.retentionCleanupRan, true)
    assert.equal(run.counters?.clearedVideoCount, 1)
    assert.equal(run.counters?.clearedChannelStats, true)

    const [expiredAfter] = await ctx.db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, 'yt-expired-disabled'))
    assert.equal(expiredAfter.youtubeViewCount, null)
    assert.equal(expiredAfter.youtubeStatsSyncedAt, null)

    const [freshAfter] = await ctx.db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, 'yt-fresh-disabled'))
    assert.equal(freshAfter.youtubeViewCount, 500)

    const channelRow = await ctx.db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, 'youtube_channel_stats_json'))
    assert.equal(channelRow.length, 0)

    // Verify occurrence is marked 'completed' (NOT retryable 'failed') while preserving skipped run status
    const [ytOcc] = await ctx.db
      .select()
      .from(schema.scheduledJobOccurrences)
      .where(eq(schema.scheduledJobOccurrences.jobKey, 'sync-youtube-stats'))
    assert.equal(ytOcc.status, 'completed')
    assert.equal(ytOcc.lastRunStatus, 'skipped')

    // Sequential duplicate cron call same UTC day is deduplicated cleanly
    const dupDisabledRun = await runYouTubeStatsJob({
      trigger: 'cron',
      db: ctx.db,
      env: { NODE_ENV: 'test', YOUTUBE_API_KEY: 'AIzaSyFakeKeyForDisabledTest1234567890' },
      clock: () => nowMs + 60_000,
    })
    assert.equal(dupDisabledRun.status, 'skipped')
    assert.equal(dupDisabledRun.errorCode, 'DUPLICATE_OCCURRENCE')

    // Verify ownership protection on next UTC day: if YouTube stats lock is taken over before cleanup persists,
    // displaced worker aborts with LOCK_LOST and writes nothing
    const nextDayMs = nowMs + 24 * 60 * 60 * 1000
    await ctx.db.insert(schema.videos).values({
      id: 'yt-expired-lock-test',
      youtubeId: 'ZxCvBnMlKjH',
      title: 'Expired Lock Test',
      url: 'https://www.youtube.com/watch?v=ZxCvBnMlKjH',
      isActive: true,
      youtubeViewCount: 777,
      youtubeStatsSyncedAt: expiredDate,
    })

    const lockLostRun = await runYouTubeStatsJob({
      trigger: 'cron',
      db: ctx.db,
      env: { NODE_ENV: 'test', YOUTUBE_API_KEY: 'AIzaSyFakeKeyForDisabledTest1234567890' },
      clock: () => nextDayMs,
      syncOptions: {
        onBeforePersist: async () => {
          await ctx.db
            .update(schema.siteSettings)
            .set({
              value: JSON.stringify({
                runId: 'other-owner-run',
                trigger: 'manual',
                lockedAt: nextDayMs,
                expiresAt: nextDayMs + 120_000,
              }),
            })
            .where(eq(schema.siteSettings.key, 'youtube_stats_sync_lock_json'))
        },
      },
    })

    assert.equal(lockLostRun.status, 'failed')
    assert.equal(lockLostRun.errorCode, 'LOCK_LOST')

    const [untouched] = await ctx.db
      .select()
      .from(schema.videos)
      .where(eq(schema.videos.id, 'yt-expired-lock-test'))
    assert.equal(untouched.youtubeViewCount, 777)
  } finally {
    ctx.cleanup()
  }
})

test('Batch 2 follow-up: contradictory pagination blocks deactivation and malformed product fields never overwrite valid prices or crash remaining items', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    await ctx.db.insert(schema.merchProducts).values([
      {
        id: 'p-1',
        productTypeId: '6',
        name: 'Shirt 1',
        typeSv: 'T-shirt herr',
        typeEn: 'T-Shirt',
        price: '299 kr',
        priceAmount: 299,
        imageUrl: 'https://example.com/1.jpg',
        productUrl: 'https://example.com/p/1',
        isActive: true,
      },
      {
        id: 'p-2',
        productTypeId: '6',
        name: 'Shirt 2',
        typeSv: 'T-shirt herr',
        typeEn: 'T-Shirt',
        price: '349 kr',
        priceAmount: 349,
        imageUrl: 'https://example.com/2.jpg',
        productUrl: 'https://example.com/p/2',
        isActive: true,
      },
    ])

    // 1. Conflicting count vs totalCount + invalid offset/hasMore MUST block deactivation
    const contradictory = await runMerchSyncJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            count: 1,
            totalCount: 5,
            offset: -1,
            hasMore: 'yes',
            sellables: [
              { sellableId: 'p-1', productTypeId: '6', name: 'Shirt 1', price: { amount: 299 }, previewImage: { url: 'https://example.com/1.jpg' } },
            ],
          }
        },
      },
    })
    assert.equal(contradictory.status, 'partial')
    assert.equal(contradictory.counters?.completenessVerified, false)
    assert.equal(contradictory.counters?.deactivatedCount, 0)

    // 2. Missing price on p-1 (must NOT overwrite 299 kr with 0 kr), non-string name on p-bad,
    //    malformed URL on p-bad-url, while valid p-2 still updates cleanly without interruption
    const malformedItems = await runMerchSyncJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            count: 4,
            offset: 0,
            sellables: [
              { sellableId: 'p-1', productTypeId: '6', name: 'Shirt 1', previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'p-bad-name', productTypeId: '6', name: { bad: true }, price: { amount: 200 }, previewImage: { url: 'https://example.com/x.jpg' } },
              { sellableId: 'p-bad-url', productTypeId: '6', name: 'Bad URL', price: { amount: 200 }, previewImage: { url: 'https://invalid host/x.jpg' } },
              { sellableId: 'p-2', productTypeId: '6', name: 'Shirt 2 Updated', price: { amount: 359 }, previewImage: { url: 'https://example.com/2.jpg' } },
            ],
          }
        },
      },
    })
    assert.equal(malformedItems.status, 'partial')
    assert.equal(malformedItems.counters?.malformedCount, 3)
    assert.equal(malformedItems.counters?.upsertedCount, 1)
    assert.equal(malformedItems.counters?.deactivatedCount, 0)

    const [p1After] = await ctx.db.select().from(schema.merchProducts).where(eq(schema.merchProducts.id, 'p-1'))
    const [p2After] = await ctx.db.select().from(schema.merchProducts).where(eq(schema.merchProducts.id, 'p-2'))
    assert.equal(p1After.priceAmount, 299)
    assert.equal(p1After.isActive, true)
    assert.equal(p2After.priceAmount, 359)
    assert.equal(p2After.name, 'Shirt 2 Updated')
  } finally {
    ctx.cleanup()
  }
})

test('Batch 3: merch blocks deactivation when rawCount > limit, M2 sanitizes summaries/counters/deliveries, and M3 isolates Discord analytics across separate DBs', async () => {
  const ctxA = await createIsolatedTestDb()
  const ctxB = await createIsolatedTestDb()
  try {
    // 1. Carry-over: rawCount (2) > limit (1) MUST block deactivation
    await ctxA.db.insert(schema.merchProducts).values([
      { id: 'lim-1', productTypeId: '6', name: 'L1', typeSv: 'T-shirt', typeEn: 'Tee', price: '200 kr', priceAmount: 200, imageUrl: 'https://example.com/1.jpg', productUrl: 'https://example.com/1', isActive: true },
      { id: 'lim-2', productTypeId: '6', name: 'L2', typeSv: 'T-shirt', typeEn: 'Tee', price: '200 kr', priceAmount: 200, imageUrl: 'https://example.com/2.jpg', productUrl: 'https://example.com/2', isActive: true },
      { id: 'lim-3', productTypeId: '6', name: 'L3', typeSv: 'T-shirt', typeEn: 'Tee', price: '200 kr', priceAmount: 200, imageUrl: 'https://example.com/3.jpg', productUrl: 'https://example.com/3', isActive: true },
    ])
    const overLimit = await runMerchSyncJob({
      trigger: 'manual',
      db: ctxA.db,
      syncOptions: {
        fetchImpl: async (url) => {
          if (url.includes('productTypes')) return { productTypes: [] }
          return {
            count: 2,
            limit: 1,
            offset: 0,
            sellables: [
              { sellableId: 'lim-1', productTypeId: '6', name: 'L1', price: { amount: 200 }, previewImage: { url: 'https://example.com/1.jpg' } },
              { sellableId: 'lim-2', productTypeId: '6', name: 'L2', price: { amount: 200 }, previewImage: { url: 'https://example.com/2.jpg' } },
            ],
          }
        },
      },
    })
    assert.equal(overLimit.status, 'partial')
    assert.equal(overLimit.counters?.completenessVerified, false)
    assert.equal(overLimit.counters?.deactivatedCount, 0)

    // 2. M2: Runner sanitizes secrets from summarySv, errorMessage, and string counters
    const secretVal = 'super-secret-token-xyz987'
    const sanitizedRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctxA.db,
      extraSecrets: [secretVal],
      execute: async () => ({
        status: 'failed',
        summarySv: `Fel vid anrop med ${secretVal} och https://discord.com/api/webhooks/111/abcSecretToken`,
        counters: { note: `access_token=${secretVal}` },
        errorCode: 'LEAK_TEST',
        errorMessage: `Bearer ${secretVal}`,
      }),
    })
    assert.equal(sanitizedRun.summarySv.includes(secretVal), false)
    assert.equal(sanitizedRun.summarySv.includes('abcSecretToken'), false)
    assert.equal(String(sanitizedRun.counters?.note).includes(secretVal), false)
    assert.equal(String(sanitizedRun.errorMessage).includes(secretVal), false)

    // 3. M3: Discord analytics report reads ONLY from injected DB (isolated across ctxA vs ctxB)
    const nowDate = new Date()
    await ctxA.db.insert(schema.siteSettings).values({
      key: 'discord_webhook_url',
      value: 'https://discord.com/api/webhooks/111111/tokenA',
    })
    await ctxA.db.insert(schema.analyticsEvents).values([
      { id: 'ev-a1', eventType: 'pageview', path: '/music', visitorHash: 'vis-a1', createdAt: nowDate },
      { id: 'ev-a2', eventType: 'pageview', path: '/music', visitorHash: 'vis-a2', createdAt: nowDate },
    ])

    await ctxB.db.insert(schema.siteSettings).values({
      key: 'discord_webhook_url',
      value: 'https://discord.com/api/webhooks/222222/tokenB',
    })
    await ctxB.db.insert(schema.analyticsEvents).values([
      { id: 'ev-b1', eventType: 'pageview', path: '/gigs', visitorHash: 'vis-b1', createdAt: nowDate },
    ])

    const capturedA = []
    const capturedB = []
    const resA = await sendDiscordAnalyticsReport({
      db: ctxA.db,
      forceSend: true,
      range: '7d',
      sendWebhookImpl: async (_url, opts) => {
        capturedA.push(opts)
        return { success: true, deliveryStatus: 'delivered' }
      },
    })
    const resB = await sendDiscordAnalyticsReport({
      db: ctxB.db,
      forceSend: true,
      range: '7d',
      sendWebhookImpl: async (_url, opts) => {
        capturedB.push(opts)
        return { success: true, deliveryStatus: 'delivered' }
      },
    })

    assert.equal(resA.success, true)
    assert.equal(resB.success, true)
    assert.ok(capturedA[0].fields[0].value.includes('**2** unika besökare'))
    assert.ok(capturedB[0].fields[0].value.includes('**1** unika besökare'))
  } finally {
    ctxA.cleanup()
    ctxB.cleanup()
  }
})

test('Batch 3 M2 follow-up: sanitizes IG lookup logs, nested YouTube social responses, and persisted milestone delivery reasons', async () => {
  const ctx = await createIsolatedTestDb()
  const origWarn = console.warn
  const origErr = console.error
  const capturedLogs = []
  console.warn = (...args) => capturedLogs.push(args.map(String).join(' '))
  console.error = (...args) => capturedLogs.push(args.map(String).join(' '))

  try {
    // 1. social.ts IG lookup exception log must redact access_token
    await publishToSocialMedia(
      {
        type: 'video',
        title: 'Log Sanitize Test',
        videoUrl: 'https://www.youtube.com/watch?v=AbCdEfGhIjK',
      },
      {
        db: ctx.db,
        skipEnvFile: true,
        env: {
          NODE_ENV: 'production',
          FB_PAGE_ACCESS_TOKEN: 'fbSecretToken999',
          FB_PAGE_ID: '123456',
        },
        fetchImpl: async (url) => {
          if (String(url).includes('instagram_business_account')) {
            throw new Error(`Lookup failed for ${String(url)}`)
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 'post-1' }),
          }
        },
      },
    )
    assert.ok(capturedLogs.some((l) => l.includes('instagram_business_account')))
    assert.equal(capturedLogs.some((l) => l.includes('fbSecretToken999')), false)

    // 2. youtubeSync nested socialResults + socialFailures must redact secrets
    const ytRun = await runYouTubeVideosJob({
      trigger: 'manual',
      db: ctx.db,
      syncOptions: {
        resolveChannelIdImpl: async () => 'UCFbpKRd0ggDlw4RPIXwIauQ',
        fetchFeedImpl: async () => [
          {
            videoId: 'SanitizeV12',
            title: 'Sanitize Video',
            url: 'https://www.youtube.com/watch?v=SanitizeV12',
            publishedAt: Date.now(),
          },
        ],
        publishSocialImpl: async () => ({
          success: false,
          facebook: { success: false, error: 'Failed with Bearer secretBearer123' },
          webhook: { success: false, error: 'Failed https://discord.com/api/webhooks/777/secretHook2' },
          previewText: 'Preview',
          message: 'Error access_token=nestedLeak456',
        }),
      },
    })
    const serializedYt = JSON.stringify(ytRun)
    assert.equal(serializedYt.includes('secretBearer123'), false)
    assert.equal(serializedYt.includes('secretHook2'), false)
    assert.equal(serializedYt.includes('nestedLeak456'), false)

    // 3. bandMilestones persisted status_reason must redact thrown webhook URLs
    const hookUrl = 'https://discord.com/api/webhooks/999/milestoneSecretHook'
    await setScheduledJobAutoEnabled('evaluate-milestones', true, ctx.db)
    await ctx.db.insert(schema.siteSettings).values({
      key: 'discord_webhook_url',
      value: hookUrl,
    })
    // Add 10 completed gigs to cross default threshold (10) after baseline was initialized at 0
    for (let i = 1; i <= 10; i++) {
      await ctx.db.insert(schema.gigs).values({
        id: `m2-gig-${i}`,
        date: new Date(Date.UTC(2026, 0, i)),
        venue: `Venue ${i}`,
        city: 'Ängelholm',
        status: 'completed',
      })
    }

    const msRun = await runMilestonesJob({
      trigger: 'manual',
      db: ctx.db,
      dispatcher: async () => {
        throw new Error(`Socket reset posting to ${hookUrl}`)
      },
    })
    assert.equal(msRun.status, 'uncertain')

    const persistedMilestones = await ctx.db.select().from(schema.bandMilestones)
    assert.ok(persistedMilestones.length >= 1)
    for (const row of persistedMilestones) {
      assert.equal(String(row.statusReason || '').includes('milestoneSecretHook'), false)
    }
  } finally {
    console.warn = origWarn
    console.error = origErr
    ctx.cleanup()
  }
})

test('Batch 4: legacy daily-sync compatibility shares occurrence dedupe/quarantine and late finalization sanitizes counters', async () => {
  const ctx = await createIsolatedTestDb()
  try {
    const dayTs = Date.UTC(2026, 11, 24, 4, 0, 0)
    await setScheduledJobAutoEnabled('evaluate-milestones', true, ctx.db)

    // 1. Pre-complete sync-merch via individual cron endpoint on same UTC day
    const merchIndividual = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'cron',
      db: ctx.db,
      clock: () => dayTs,
      execute: async () => ({ status: 'success', summarySv: 'Merch klar' }),
    })
    assert.equal(merchIndividual.status, 'success')

    // 2. Pre-quarantine dispatch-reports via uncertain outcome on same UTC day
    const reportsUncertain = await runScheduledJob({
      jobKey: 'dispatch-reports',
      trigger: 'cron',
      db: ctx.db,
      clock: () => dayTs + 10_000,
      execute: async () => ({ status: 'uncertain', summarySv: 'Osäker leverans', errorCode: 'AMBIGUOUS_DELIVERY' }),
    })
    assert.equal(reportsUncertain.status, 'uncertain')

    // 3. Legacy daily-sync compatibility runs all 5 via shared runner:
    //    sync-merch deduplicates (DUPLICATE_OCCURRENCE), dispatch-reports stays quarantined
    //    (OCCURRENCE_QUARANTINED -> HTTP 500), and remaining jobs execute once cleanly
    const executedKeys = []
    const legacyRes = await runLegacyDailySyncCompatibility({
      db: ctx.db,
      clock: () => dayTs + 20_000,
      executeJobImpl: async (jobKey) =>
        runScheduledJob({
          jobKey,
          trigger: 'cron',
          triggeredBy: 'legacy-daily-sync',
          db: ctx.db,
          clock: () => dayTs + 20_000,
          execute: async () => {
            executedKeys.push(jobKey)
            return { status: 'success', summarySv: `${jobKey} OK` }
          },
        }),
    })

    assert.equal(legacyRes.job, 'daily-sync')
    assert.equal(legacyRes.deprecated, true)
    assert.equal(legacyRes.httpStatus, 500)
    assert.equal(legacyRes.results['sync-merch'].status, 'skipped')
    assert.equal(legacyRes.results['sync-merch'].errorCode, 'DUPLICATE_OCCURRENCE')
    assert.equal(legacyRes.results['dispatch-reports'].status, 'uncertain')
    assert.equal(legacyRes.results['dispatch-reports'].errorCode, 'OCCURRENCE_QUARANTINED')
    assert.equal(executedKeys.includes('sync-merch'), false)
    assert.equal(executedKeys.includes('dispatch-reports'), false)
    assert.deepEqual(executedKeys, ['sync-youtube-videos', 'sync-youtube-stats', 'evaluate-milestones'])

    // 4. Carry-over: late finalization after lease takeover returns sanitized counters
    const secretVal = 'late-counter-secret-999'
    const lateRun = await runScheduledJob({
      jobKey: 'sync-merch',
      trigger: 'manual',
      db: ctx.db,
      clock: () => dayTs + 60_000,
      extraSecrets: [secretVal],
      execute: async () => {
        await ctx.db
          .update(schema.scheduledJobLocks)
          .set({ ownerId: 'other-owner', expiresAt: new Date(dayTs + 180_000) })
          .where(eq(schema.scheduledJobLocks.jobKey, 'sync-merch'))
        return {
          status: 'success',
          summarySv: 'Late',
          counters: { detail: `token=${secretVal}` },
        }
      },
    })
    assert.equal(lateRun.status, 'abandoned')
    assert.equal(String(lateRun.counters?.detail).includes(secretVal), false)

    // 5. Batch 4 follow-up: unexpected exception in one job is isolated so remaining jobs continue,
    //    error message is sanitized, and aggregate HTTP status reflects 500/504 accurately
    const seenAfterThrow = []
    const isolatedRes = await runLegacyDailySyncCompatibility({
      db: ctx.db,
      env: { NODE_ENV: 'test', CRON_SECRET: 'cronSecretLeak42' },
      clock: () => dayTs + 120_000,
      executeJobImpl: async (jobKey) => {
        seenAfterThrow.push(jobKey)
        if (jobKey === 'sync-merch') {
          throw new Error('Unexpected crash with Bearer cronSecretLeak42')
        }
        if (jobKey === 'sync-youtube-videos') {
          return {
            runId: 'timeout-run',
            jobKey,
            trigger: 'cron',
            status: 'timeout',
            startedAt: dayTs,
            finishedAt: dayTs + 100,
            durationMs: 100,
            summarySv: 'Timeout',
            counters: null,
            errorCode: 'JOB_TIMEOUT',
            errorMessage: 'Timeout',
          }
        }
        return {
          runId: `ok-${jobKey}`,
          jobKey,
          trigger: 'cron',
          status: 'success',
          startedAt: dayTs,
          finishedAt: dayTs + 10,
          durationMs: 10,
          summarySv: 'OK',
          counters: null,
          errorCode: null,
          errorMessage: null,
        }
      },
    })

    assert.equal(seenAfterThrow.length, 5)
    assert.equal(isolatedRes.httpStatus, 504)
    assert.equal(isolatedRes.results['sync-merch'].status, 'failed')
    assert.equal(isolatedRes.results['sync-merch'].errorCode, 'LEGACY_RUNNER_EXCEPTION')
    assert.equal(String(isolatedRes.results['sync-merch'].errorMessage).includes('cronSecretLeak42'), false)
    assert.equal(isolatedRes.results['dispatch-reports'].status, 'success')
  } finally {
    ctx.cleanup()
  }
})
