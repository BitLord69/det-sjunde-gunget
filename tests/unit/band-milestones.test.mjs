import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../../server/db/schema.ts'
import {
  DEFAULT_MILESTONES_CONFIG,
  buildLocalMilestonePreviews,
  computeMilestoneMetrics,
  getAnniversaryYears,
  normalizeMilestonesConfig,
} from '../../server/utils/bandMilestonesLogic.ts'
import {
  evaluateAndDispatchBandMilestones,
  listRecordedMilestones,
  readMilestonesConfig,
  saveMilestonesConfigAndSuppressBaselines,
  writeMilestonesConfig,
} from '../../server/utils/bandMilestones.ts'

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations')

async function applyMigrationsRange(client, minIndex, maxIndex) {
  const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'))
  for (const entry of journal.entries) {
    if (entry.idx < minIndex || entry.idx > maxIndex) continue
    const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8')
    for (const stmt of sqlText.split('--> statement-breakpoint')) {
      const trimmed = stmt.trim()
      if (trimmed) await client.execute(trimmed)
    }
  }
}

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-milestones-'))
  const dbPath = path.join(dir, 'test.db')
  const client = createClient({ url: `file:${dbPath.replace(/\\/g, '/')}` })
  const db = drizzle(client, { schema })
  const cleanup = async () => {
    try {
      client.close()
    } catch {
      // ignore
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // ignore Windows SQLite file lock
    }
  }
  return { client, db, cleanup }
}

test('pure milestone logic handles cancelled gigs, Stockholm anniversaries, leap-day rule, and Swedish previews', () => {
  // Leap-day rule: 2024-02-29 celebrated on 2025-02-28 (non-leap) and 2028-02-29 (leap), not 2028-02-28
  assert.equal(getAnniversaryYears('2024-02-29', '2025-02-28'), 1)
  assert.equal(getAnniversaryYears('2024-02-29', '2025-03-01'), null)
  assert.equal(getAnniversaryYears('2024-02-29', '2028-02-28'), null)
  assert.equal(getAnniversaryYears('2024-02-29', '2028-02-29'), 4)
  assert.equal(getAnniversaryYears('2026-05-10', '2026-05-10'), null) // 0 years

  const metrics = computeMilestoneMetrics({
    stockholmToday: '2026-12-21',
    publishedPhotoCount: 42,
    songs: [{ id: 's1', title: 'Kaffe & Rör', releasedAt: '2025-12-21' }],
    gigs: [
      { id: 'g1', date: '2024-06-01T19:00:00Z', venue: 'Klubb A', city: 'Malmö', status: 'completed' },
      { id: 'g2', date: '2025-06-01T19:00:00Z', venue: 'klubb a ', city: 'malmö', status: 'completed' },
      { id: 'g3', date: '2025-07-01T19:00:00Z', venue: 'Pub B', city: 'Lund', status: 'cancelled' },
      { id: 'g4', date: '2027-01-15T19:00:00Z', venue: 'Scen C', city: 'Ystad', status: 'upcoming' },
    ],
  })

  assert.equal(metrics.completedGigCount, 2)
  assert.equal(metrics.cancelledGigCount, 1)
  assert.equal(metrics.uniqueVenueCount, 1)
  assert.equal(metrics.firstGigDate, '2024-06-01')

  const cfg = normalizeMilestonesConfig({})
  assert.equal(cfg.enabled, false)
  const previews = buildLocalMilestonePreviews(cfg, metrics)
  assert.equal(previews.length, 5)
  assert.ok(previews[0].message.includes('Det 7:e Gunget'))
})

test('DB upgrade 0008->0009, disabled default, first-activation baseline, threshold crossing, retries, ambiguity & concurrency', async () => {
  const { client, db, cleanup } = makeTempDb()
  try {
    // 1. Upgrade from 0008 -> 0009 cleanly
    await applyMigrationsRange(client, 0, 8)
    await applyMigrationsRange(client, 9, 9)

    // Seed 2 historical completed gigs + 1 cancelled gig + 1 song with release date
    const now = new Date('2026-12-21T04:00:00+01:00')
    await db.insert(schema.gigs).values([
      {
        id: 'gig-1',
        date: new Date('2025-12-21T18:00:00Z'),
        venue: 'Blueskällaren',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'gig-2',
        date: new Date('2026-03-10T18:00:00Z'),
        venue: 'Hamnkrogen',
        city: 'Höganäs',
        status: 'completed',
        isFree: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'gig-cancelled',
        date: new Date('2026-04-01T18:00:00Z'),
        venue: 'Inställd Scen',
        city: 'Lund',
        status: 'cancelled',
        isFree: false,
        createdAt: now,
        updatedAt: now,
      },
    ])

    const dispatched = []
    const mockDispatcher = async (_url, payload) => {
      dispatched.push(payload.milestoneKey)
      return { status: 'delivered' }
    }

    // 2. Disabled by default -> skips cleanly, zero dispatches
    const disabledRes = await evaluateAndDispatchBandMilestones({
      db,
      now,
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(disabledRes.skipped, true)
    assert.equal(dispatched.length, 0)

    // 3. Enable with thresholds [1, 2, 3, 5] -> first activation suppresses historical baseline (1, 2, first_gig_anniversary:1)
    await writeMilestonesConfig(
      {
        ...DEFAULT_MILESTONES_CONFIG,
        enabled: true,
        baselineInitializedAt: null,
        thresholds: {
          completed_gigs: [1, 2, 3, 5],
          unique_venues: [1, 2, 3],
          published_photos: [10],
        },
        maxPerRun: 3,
      },
      db,
    )

    const firstActivation = await evaluateAndDispatchBandMilestones({
      db,
      now,
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(firstActivation.skipped, false)
    assert.equal(firstActivation.delivered, 0)
    assert.ok(firstActivation.suppressedBaseline >= 3)
    assert.equal(dispatched.length, 0, 'First activation must NEVER send retroactive Discord messages')

    // 4. Add 3 more completed gigs at once -> crosses both 3 and 5 simultaneously -> bypasses 3, delivers 5!
    await db.insert(schema.gigs).values([
      {
        id: 'gig-3',
        date: new Date('2026-05-01T18:00:00Z'),
        venue: 'Blueskällaren',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'gig-4',
        date: new Date('2026-06-01T18:00:00Z'),
        venue: 'Blueskällaren',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'gig-5',
        date: new Date('2026-07-01T18:00:00Z'),
        venue: 'Blueskällaren',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: now,
        updatedAt: now,
      },
    ])

    const crossRes = await evaluateAndDispatchBandMilestones({
      db,
      now: new Date('2026-12-22T04:00:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(crossRes.delivered, 1)
    assert.equal(crossRes.skippedCount, 1)
    assert.deepEqual(dispatched, ['completed_gigs:5'])

    // 5. Cron retry -> zero duplicates!
    const retryRes = await evaluateAndDispatchBandMilestones({
      db,
      now: new Date('2026-12-22T04:05:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(retryRes.delivered, 0)
    assert.deepEqual(dispatched, ['completed_gigs:5'])

    // 6. Ambiguous delivery outcome -> recorded as ambiguous_delivery and NEVER auto-retried!
    await db.insert(schema.gigs).values({
      id: 'gig-6',
      date: new Date('2026-08-01T18:00:00Z'),
      venue: 'Ny Klubb',
      city: 'Helsingborg',
      status: 'completed',
      isFree: false,
      createdAt: now,
      updatedAt: now,
    })

    let ambiguousCalls = 0
    const ambiguousDispatcher = async () => {
      ambiguousCalls++
      return { status: 'ambiguous_delivery', reason: 'Simulated 502 timeout' }
    }

    const ambRes1 = await evaluateAndDispatchBandMilestones({
      db,
      now: new Date('2026-12-23T04:00:00+01:00'),
      dispatcher: ambiguousDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(ambRes1.ambiguous, 1)
    assert.equal(ambiguousCalls, 1)

    // Subsequent cron run must NOT retry ambiguous_delivery
    const ambRes2 = await evaluateAndDispatchBandMilestones({
      db,
      now: new Date('2026-12-24T04:00:00+01:00'),
      dispatcher: ambiguousDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(ambRes2.ambiguous, 0)
    assert.equal(ambRes2.delivered, 0)
    assert.equal(ambiguousCalls, 1)

    // 7. Concurrent workers -> in-process/DB lock blocks overlapping execution
    const [w1, w2] = await Promise.all([
      evaluateAndDispatchBandMilestones({
        db,
        now: new Date('2026-12-25T04:00:00+01:00'),
        dispatcher: mockDispatcher,
        webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
      }),
      evaluateAndDispatchBandMilestones({
        db,
        now: new Date('2026-12-25T04:00:00+01:00'),
        dispatcher: mockDispatcher,
        webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
      }),
    ])
    assert.ok(w1.skipped || w2.skipped, 'One of two concurrent workers must be blocked by lock')

    const ledger = await listRecordedMilestones(db)
    assert.ok(ledger.some((r) => r.milestoneKey === 'completed_gigs:5' && r.deliveryStatus === 'delivered'))
    assert.ok(ledger.some((r) => r.milestoneKey === 'completed_gigs:3' && r.deliveryStatus === 'skipped'))
    assert.ok(ledger.some((r) => r.milestoneKey === 'unique_venues:3' && r.deliveryStatus === 'ambiguous_delivery'))
  } finally {
    await cleanup()
  }
})

test('M08, M09, M10, A04: photo category filter, two-client config race, stale pending reconciliation, and newly-enabled category baseline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-milestones-r4-'))
  const dbPath = path.join(dir, 'r4.db')
  const url = `file:${dbPath.replace(/\\/g, '/')}`
  const clientA = createClient({ url })
  const clientB = createClient({ url })
  const dbA = drizzle(clientA, { schema })
  const dbB = drizzle(clientB, { schema })

  try {
    await applyMigrationsRange(clientA, 0, 9)
    const t0 = new Date('2026-12-21T04:00:00+01:00')

    // M08: Seed 99 photo rows + 1 video + 1 fan_central (total 101 gallery_items, only 99 photos)
    const photoBatch = Array.from({ length: 99 }, (_, i) => ({
      id: `p-${i}`,
      category: 'photo',
      mediaUrl: `/media/p-${i}.jpg`,
      altTextSv: `Foto ${i}`,
      createdAt: t0,
      updatedAt: t0,
    }))
    await dbA.insert(schema.galleryItems).values([
      ...photoBatch,
      { id: 'vid-row', category: 'video', mediaUrl: '/media/v.mp4', altTextSv: 'Video', createdAt: t0, updatedAt: t0 },
      { id: 'fan-row', category: 'fan_central', mediaUrl: '/media/f.jpg', altTextSv: 'Fan', createdAt: t0, updatedAt: t0 },
    ])

    // M09: Pause baseline seeding on client A while client B disables milestones and edits thresholds
    await writeMilestonesConfig({
      ...DEFAULT_MILESTONES_CONFIG,
      enabled: true,
      baselineInitializedAt: null,
      thresholds: { completed_gigs: [10], unique_venues: [10], published_photos: [100] },
    }, dbA)

    let dispatchedKeys = []
    const mockDispatcher = async (_url, payload) => {
      dispatchedKeys.push(payload.milestoneKey)
      return { status: 'delivered' }
    }

    await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: t0,
      trigger: 'baseline',
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
      onBeforeBaselineWrite: async () => {
        // Concurrent admin on client B disables milestones and changes thresholds!
        await writeMilestonesConfig({
          ...DEFAULT_MILESTONES_CONFIG,
          enabled: false,
          baselineInitializedAt: null,
          categories: { ...DEFAULT_MILESTONES_CONFIG.categories, published_photos: false },
          thresholds: { completed_gigs: [25], unique_venues: [15], published_photos: [100] },
        }, dbB)
      },
    })

    const cfgAfterRace = await readMilestonesConfig(dbB)
    assert.equal(cfgAfterRace.enabled, false, 'Concurrent disable must survive baseline seeding')
    assert.deepEqual(cfgAfterRace.thresholds.completed_gigs, [25], 'Concurrent threshold edit must survive')
    assert.ok(cfgAfterRace.baselineInitializedAt !== null, 'Baseline timestamp must still be recorded')
    assert.equal(dispatchedKeys.length, 0)

    // Re-enable with published_photos enabled -> 99 photos must NOT trigger threshold 100 (M08)
    await writeMilestonesConfig({
      ...cfgAfterRace,
      enabled: true,
      categories: { ...cfgAfterRace.categories, published_photos: true },
    }, dbB)

    const run99 = await evaluateAndDispatchBandMilestones({
      db: dbB,
      now: new Date('2026-12-22T04:00:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(run99.metrics.publishedPhotoCount, 99)
    assert.equal(run99.delivered, 0)
    assert.equal(dispatchedKeys.length, 0)

    // Add 100th real photo -> threshold 100 fires once (M08)
    await dbA.insert(schema.galleryItems).values({
      id: 'p-100',
      category: 'photo',
      mediaUrl: '/media/p-100.jpg',
      altTextSv: 'Foto 100',
      createdAt: t0,
      updatedAt: t0,
    })

    const run100 = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-23T04:00:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(run100.metrics.publishedPhotoCount, 100)
    assert.equal(run100.delivered, 1)
    assert.deepEqual(dispatchedKeys, ['published_photos:100'])

    // M10: Seed one stale pending_delivery (10 min old) and one fresh pending_delivery (10s old)
    const runNow = new Date('2026-12-24T04:00:00+01:00')
    const staleAt = new Date(runNow.getTime() - 10 * 60 * 1000)
    const freshAt = new Date(runNow.getTime() - 10 * 1000)
    await dbA.insert(schema.bandMilestones).values([
      {
        id: 'ms-stale-pending',
        milestoneKey: 'completed_gigs:10',
        category: 'completed_gigs',
        thresholdOrYear: 10,
        title: '10 spelningar',
        message: 'Test',
        deliveryStatus: 'pending_delivery',
        statusReason: 'Skickar till Discord...',
        evaluatedDate: '2026-12-24',
        attemptCount: 1,
        lastAttemptedAt: staleAt,
        createdAt: staleAt,
        updatedAt: staleAt,
      },
      {
        id: 'ms-fresh-pending',
        milestoneKey: 'unique_venues:10',
        category: 'unique_venues',
        thresholdOrYear: 10,
        title: '10 scener',
        message: 'Test',
        deliveryStatus: 'pending_delivery',
        statusReason: 'Skickar till Discord...',
        evaluatedDate: '2026-12-24',
        attemptCount: 1,
        lastAttemptedAt: freshAt,
        createdAt: freshAt,
        updatedAt: freshAt,
      },
    ])

    await evaluateAndDispatchBandMilestones({
      db: dbB,
      now: runNow,
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })

    const ledgerAfter = await listRecordedMilestones(dbA, 50)
    const staleRow = ledgerAfter.find((r) => r.id === 'ms-stale-pending')
    const freshRow = ledgerAfter.find((r) => r.id === 'ms-fresh-pending')
    assert.equal(staleRow?.deliveryStatus, 'ambiguous_delivery', 'Stale pending_delivery must reconcile to ambiguous_delivery')
    assert.equal(freshRow?.deliveryStatus, 'pending_delivery', 'Fresh pending_delivery inside lease must stay untouched')
    assert.equal(dispatchedKeys.length, 1, 'Never auto-resend pending/ambiguous milestones')
  } finally {
    try { clientA.close() } catch { /* ignore */ }
    try { clientB.close() } catch { /* ignore */ }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch { /* ignore */ }
  }
})

test('Milestone concurrency hardening: baseline-before-persist, lock contention, offline category toggle, concurrent cron, and interrupted recovery', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-milestones-conc-'))
  const dbPath = path.join(dir, 'conc.db')
  const url = `file:${dbPath.replace(/\\/g, '/')}`
  const clientA = createClient({ url })
  const clientB = createClient({ url })
  const dbA = drizzle(clientA, { schema })
  const dbB = drizzle(clientB, { schema })

  try {
    await applyMigrationsRange(clientA, 0, 9)
    const t0 = new Date('2026-12-21T04:00:00+01:00')

    // Seed historical data: 3 completed gigs across 2 unique venues + 5 published photos
    await dbA.insert(schema.gigs).values([
      {
        id: 'cg-1',
        date: new Date('2025-06-01T18:00:00Z'),
        venue: 'Klubb Ett',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'cg-2',
        date: new Date('2025-07-01T18:00:00Z'),
        venue: 'Klubb Två',
        city: 'Lund',
        status: 'completed',
        isFree: false,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'cg-3',
        date: new Date('2025-08-01T18:00:00Z'),
        venue: 'Klubb Ett',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: t0,
        updatedAt: t0,
      },
    ])

    await dbA.insert(schema.galleryItems).values(
      Array.from({ length: 5 }, (_, i) => ({
        id: `photo-${i + 1}`,
        category: 'photo',
        mediaUrl: `/media/photo-${i + 1}.jpg`,
        altTextSv: `Foto ${i + 1}`,
        createdAt: t0,
        updatedAt: t0,
      })),
    )

    const dispatched = []
    const mockDispatcher = async (_url, payload) => {
      dispatched.push(payload.milestoneKey)
      return { status: 'delivered' }
    }

    // ------------------------------------------------------------------
    // Scenario 1 & 4: Baseline suppression completes BEFORE config is persisted,
    // and a concurrent cron during category activation is blocked by the lock.
    // ------------------------------------------------------------------
    // Initial activation with ONLY completed_gigs enabled (thresholds [1, 3, 5])
    const initSave = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: true,
        categories: {
          completed_gigs: true,
          unique_venues: false,
          published_photos: false,
          release_anniversary: false,
          first_gig_anniversary: false,
        },
        thresholds: {
          completed_gigs: [1, 3, 5],
          unique_venues: [1, 2, 3],
          published_photos: [1, 5, 6],
        },
      },
      {
        db: dbA,
        now: t0,
        onBeforeBaselineComplete: async () => {
          // Independent clientB checks DB BEFORE baseline finishes: config must NOT yet be enabled!
          const midConfig = await readMilestonesConfig(dbB)
          assert.equal(midConfig.enabled, false, 'Config must not be persisted as enabled before baseline completes')
          // Concurrent cron on independent clientB while admin holds lock must skip cleanly!
          const concurrentCron = await evaluateAndDispatchBandMilestones({
            db: dbB,
            now: t0,
            dispatcher: mockDispatcher,
            webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
          })
          assert.equal(concurrentCron.skipped, true, 'Concurrent cron during initial activation must skip')
        },
      },
    )
    assert.equal(initSave.baselineDeferred, false)
    assert.equal(initSave.baselineSeeded, 2) // completed_gigs:1, completed_gigs:3
    assert.equal(initSave.config.categories.completed_gigs, true)
    assert.ok(initSave.config.categoryBaselines.completed_gigs !== null)
    assert.equal(initSave.config.categoryBaselines.unique_venues, null)
    assert.equal(initSave.config.categoryBaselines.published_photos, null)
    assert.equal(dispatched.length, 0)

    // ------------------------------------------------------------------
    // Scenario 3: Category enabled while globally disabled, followed by global activation
    // ------------------------------------------------------------------
    // Step 3a: Disable globally
    await saveMilestonesConfigAndSuppressBaselines({ enabled: false }, { db: dbA, now: t0 })
    // Step 3b: While globally disabled, enable published_photos
    const offlineToggle = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: false,
        categories: {
          completed_gigs: true,
          unique_venues: false,
          published_photos: true,
          release_anniversary: false,
          first_gig_anniversary: false,
        },
      },
      { db: dbA, now: t0 },
    )
    assert.equal(offlineToggle.config.enabled, false)
    assert.equal(offlineToggle.config.categories.published_photos, true)
    assert.equal(
      offlineToggle.config.categoryBaselines.published_photos,
      null,
      'Category enabled while globally disabled must remain unbaselined',
    )

    // Step 3c: Later globally re-enable -> must suppress historical published_photos (1, 5) with 0 dispatches!
    const globalReactivate = await saveMilestonesConfigAndSuppressBaselines(
      { enabled: true },
      { db: dbB, now: new Date('2026-12-22T04:00:00+01:00') },
    )
    assert.equal(globalReactivate.baselineSeeded, 2, 'Historical published_photos:1 and :5 must be suppressed')
    assert.ok(globalReactivate.config.categoryBaselines.published_photos !== null)
    assert.equal(dispatched.length, 0, 'Global re-activation must never dispatch historical photos')

    // Cron run right after must dispatch 0 historical milestones
    const cronAfterReactivate = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-22T04:05:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronAfterReactivate.delivered, 0)
    assert.equal(dispatched.length, 0)

    // ------------------------------------------------------------------
    // Scenario 2: Baseline seeding when another worker holds the execution lock
    // ------------------------------------------------------------------
    // Simulate Worker A (cron) holding the lock while Admin on clientB enables unique_venues!
    let adminSaveResult = null
    // Trigger a cron run on clientA with an active lock by injecting a pause inside dispatch
    // First insert a 6th photo so cron A enters the dispatch hook while holding the DB lock
    await dbA.insert(schema.galleryItems).values({
      id: 'photo-6',
      category: 'photo',
      mediaUrl: '/media/photo-6.jpg',
      altTextSv: 'Foto 6',
      createdAt: t0,
      updatedAt: t0,
    })

    const cronHoldingLock = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-23T04:00:00+01:00'),
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
      dispatcher: async (_url, payload) => {
        dispatched.push(payload.milestoneKey)
        // While Worker A holds the DB lock, Admin on clientB enables unique_venues!
        adminSaveResult = await saveMilestonesConfigAndSuppressBaselines(
          {
            enabled: true,
            categories: {
              completed_gigs: true,
              unique_venues: true,
              published_photos: true,
              release_anniversary: false,
              first_gig_anniversary: false,
            },
          },
          { db: dbB, now: new Date('2026-12-23T04:00:01+01:00') },
        )
        return { status: 'delivered' }
      },
    })

    assert.equal(cronHoldingLock.delivered, 1)
    assert.deepEqual(dispatched, ['published_photos:6'])
    assert.ok(adminSaveResult, 'Admin save during lock contention should complete')
    assert.equal(adminSaveResult.baselineDeferred, true, 'Baseline must be deferred when lock is held')
    assert.equal(
      adminSaveResult.config.categoryBaselines.unique_venues,
      null,
      'Deferred category must remain unbaselined in DB',
    )

    // Next cron run must suppress historical unique_venues (1, 2) as suppressed_baseline, NOT dispatch them!
    const cronAfterLockContention = await evaluateAndDispatchBandMilestones({
      db: dbB,
      now: new Date('2026-12-24T04:00:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronAfterLockContention.suppressedBaseline, 2)
    assert.equal(cronAfterLockContention.delivered, 0)
    assert.deepEqual(dispatched, ['published_photos:6'], 'Deferred category must never dispatch historical milestones')

    const cfgAfterDeferredRecovery = await readMilestonesConfig(dbA)
    assert.ok(cfgAfterDeferredRecovery.categoryBaselines.unique_venues !== null)

    // Adding a 3rd unique venue afterwards DOES dispatch unique_venues:3!
    await dbA.insert(schema.gigs).values({
      id: 'cg-4',
      date: new Date('2025-09-01T18:00:00Z'),
      venue: 'Klubb Tre',
      city: 'Helsingborg',
      status: 'completed',
      isFree: false,
      createdAt: t0,
      updatedAt: t0,
    })
    const cronNewVenue = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-25T04:00:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronNewVenue.delivered, 1)
    assert.deepEqual(dispatched, ['published_photos:6', 'unique_venues:3'])

    // ------------------------------------------------------------------
    // Scenario 5: Interrupted baseline initialisation and clean recovery
    // ------------------------------------------------------------------
    // Add a song whose 1-year anniversary is 2026-12-26 so release_anniversary has a historical candidate
    await dbA.insert(schema.songs).values({
      id: 'song-anniv',
      title: 'Jubileumslåten',
      embedProvider: 'youtube',
      embedUrl: 'https://youtube.com/watch?v=test',
      releasedAt: '2025-12-26',
      createdAt: t0,
      updatedAt: t0,
    })

    // Simulate an interrupted admin save (throws before baseline completes)
    await assert.rejects(
      () =>
        saveMilestonesConfigAndSuppressBaselines(
          {
            enabled: true,
            categories: {
              completed_gigs: true,
              unique_venues: true,
              published_photos: true,
              release_anniversary: true,
              first_gig_anniversary: false,
            },
          },
          {
            db: dbA,
            now: new Date('2026-12-26T04:00:00+01:00'),
            onBeforeBaselineComplete: async () => {
              throw new Error('Simulated crash mid-baseline')
            },
          },
        ),
      /Simulated crash mid-baseline/,
    )

    // Config must still have release_anniversary disabled because persist never ran!
    const cfgAfterCrash = await readMilestonesConfig(dbB)
    assert.equal(cfgAfterCrash.categories.release_anniversary, false)
    assert.equal(cfgAfterCrash.categoryBaselines.release_anniversary, null)

    // Retry succeeds cleanly, marks category baselined, and dispatches 0 historical notifications
    const recoveredSave = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: true,
        categories: {
          completed_gigs: true,
          unique_venues: true,
          published_photos: true,
          release_anniversary: true,
          first_gig_anniversary: false,
        },
      },
      { db: dbB, now: new Date('2026-12-26T04:01:00+01:00') },
    )
    assert.equal(recoveredSave.config.categories.release_anniversary, true)
    assert.ok(recoveredSave.config.categoryBaselines.release_anniversary !== null)

    // Cron on the same day must NOT dispatch the suppressed anniversary
    const cronAfterRecovery = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-26T04:02:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronAfterRecovery.delivered, 0)
    assert.deepEqual(dispatched, ['published_photos:6', 'unique_venues:3'])

    const ledger = await listRecordedMilestones(dbA, 50)
    assert.ok(
      ledger.some(
        (r) =>
          r.milestoneKey === 'release_anniversary:song-anniv:1' &&
          r.deliveryStatus === 'suppressed_baseline',
      ),
      'Interrupted and recovered anniversary must be suppressed_baseline',
    )
  } finally {
    try { clientA.close() } catch { /* ignore */ }
    try { clientB.close() } catch { /* ignore */ }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch { /* ignore */ }
  }
})

test('Two-client admin save races during baseline seeding: concurrent disable, threshold edit, category edit, and interrupted recovery', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-milestones-admin-race-'))
  const dbPath = path.join(dir, 'admin-race.db')
  const url = `file:${dbPath.replace(/\\/g, '/')}`
  const clientA = createClient({ url })
  const clientB = createClient({ url })
  const dbA = drizzle(clientA, { schema })
  const dbB = drizzle(clientB, { schema })

  try {
    await applyMigrationsRange(clientA, 0, 9)
    const t0 = new Date('2026-12-21T04:00:00+01:00')

    // Seed historical data: 3 completed gigs across 2 unique venues + 5 published photos
    await dbA.insert(schema.gigs).values([
      {
        id: 'race-g1',
        date: new Date('2025-05-01T18:00:00Z'),
        venue: 'Scen Alfa',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'race-g2',
        date: new Date('2025-06-01T18:00:00Z'),
        venue: 'Scen Beta',
        city: 'Lund',
        status: 'completed',
        isFree: false,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'race-g3',
        date: new Date('2025-07-01T18:00:00Z'),
        venue: 'Scen Alfa',
        city: 'Malmö',
        status: 'completed',
        isFree: false,
        createdAt: t0,
        updatedAt: t0,
      },
    ])

    await dbA.insert(schema.galleryItems).values(
      Array.from({ length: 5 }, (_, i) => ({
        id: `race-p-${i + 1}`,
        category: 'photo',
        mediaUrl: `/media/race-p-${i + 1}.jpg`,
        altTextSv: `Race foto ${i + 1}`,
        createdAt: t0,
        updatedAt: t0,
      })),
    )

    const dispatched = []
    const mockDispatcher = async (_url, payload) => {
      dispatched.push(payload.milestoneKey)
      return { status: 'delivered' }
    }

    // ------------------------------------------------------------------
    // Case 1: Concurrent administrator disable during baseline seeding
    // (including same-millisecond timestamp on Client B!)
    // ------------------------------------------------------------------
    await writeMilestonesConfig(
      {
        ...DEFAULT_MILESTONES_CONFIG,
        enabled: false,
        baselineInitializedAt: null,
      },
      dbA,
    )

    const disableRaceRes = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: true,
        categories: {
          completed_gigs: true,
          unique_venues: false,
          published_photos: false,
          release_anniversary: false,
          first_gig_anniversary: false,
        },
        thresholds: {
          completed_gigs: [1, 3, 5],
          unique_venues: [1, 2, 3],
          published_photos: [1, 5, 10],
        },
      },
      {
        db: dbA,
        now: t0,
        onBeforeBaselineComplete: async () => {
          // Admin B concurrently disables automatic milestones via lock-contention fallback
          const bRes = await saveMilestonesConfigAndSuppressBaselines(
            { enabled: false },
            { db: dbB, now: t0 },
          )
          assert.equal(bRes.config.enabled, false)
        },
      },
    )

    assert.equal(disableRaceRes.config.enabled, false, 'Stale Admin A save must NOT reverse Admin B disable')
    const persistedAfterDisableRace = await readMilestonesConfig(dbB)
    assert.equal(persistedAfterDisableRace.enabled, false, 'DB config must remain disabled')

    const cronAfterDisableRace = await evaluateAndDispatchBandMilestones({
      db: dbB,
      now: new Date('2026-12-21T04:05:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronAfterDisableRace.skipped, true, 'Cron must stay skipped after concurrent disable')
    assert.equal(dispatched.length, 0)

    // ------------------------------------------------------------------
    // Case 2: Concurrent administrator threshold changes during baseline seeding
    // Admin A seeds [1, 3, 5]; Admin B concurrently changes thresholds to [1, 2, 3, 10]
    // ------------------------------------------------------------------
    const thresholdRaceRes = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: true,
        categories: {
          completed_gigs: true,
          unique_venues: false,
          published_photos: false,
          release_anniversary: false,
          first_gig_anniversary: false,
        },
        thresholds: {
          completed_gigs: [1, 3, 5],
          unique_venues: [1, 2, 3],
          published_photos: [1, 5, 10],
        },
      },
      {
        db: dbA,
        now: new Date('2026-12-22T04:00:00+01:00'),
        onBeforeBaselineComplete: async () => {
          const bRes = await saveMilestonesConfigAndSuppressBaselines(
            {
              enabled: true,
              categories: {
                completed_gigs: true,
                unique_venues: false,
                published_photos: false,
                release_anniversary: false,
                first_gig_anniversary: false,
              },
              thresholds: {
                completed_gigs: [1, 2, 3, 10],
                unique_venues: [1, 2, 3],
                published_photos: [1, 5, 10],
              },
            },
            { db: dbB, now: new Date('2026-12-22T04:00:01+01:00') },
          )
          assert.deepEqual(bRes.config.thresholds.completed_gigs, [1, 2, 3, 10])
        },
      },
    )

    const persistedAfterThresholdRace = await readMilestonesConfig(dbB)
    assert.deepEqual(
      persistedAfterThresholdRace.thresholds.completed_gigs,
      [1, 2, 3, 10],
      'Admin B threshold edit must NOT be overwritten by Admin A stale snapshot',
    )
    assert.equal(
      persistedAfterThresholdRace.categoryBaselines.completed_gigs,
      null,
      'Category with newly introduced uncovered threshold (2) must remain unbaselined',
    )
    assert.equal(thresholdRaceRes.baselineDeferred, true)

    // Next cron suppresses uncovered historical threshold 2 as suppressed_baseline, 0 dispatches!
    const cronAfterThresholdRace = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-22T04:05:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronAfterThresholdRace.delivered, 0)
    assert.equal(cronAfterThresholdRace.suppressedBaseline, 1, 'Historical threshold completed_gigs:2 must be suppressed')
    assert.equal(dispatched.length, 0)

    const cfgAfterThresholdCron = await readMilestonesConfig(dbA)
    assert.ok(cfgAfterThresholdCron.categoryBaselines.completed_gigs !== null)

    // ------------------------------------------------------------------
    // Case 3: Concurrent administrator category changes during baseline seeding
    // Admin A enables published_photos; Admin B concurrently disables completed_gigs
    // and enables unique_venues instead.
    // ------------------------------------------------------------------
    const categoryRaceRes = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: true,
        categories: {
          completed_gigs: true,
          unique_venues: false,
          published_photos: true,
          release_anniversary: false,
          first_gig_anniversary: false,
        },
      },
      {
        db: dbA,
        now: new Date('2026-12-23T04:00:00+01:00'),
        onBeforeBaselineComplete: async () => {
          await saveMilestonesConfigAndSuppressBaselines(
            {
              enabled: true,
              categories: {
                completed_gigs: false,
                unique_venues: true,
                published_photos: false,
                release_anniversary: false,
                first_gig_anniversary: false,
              },
            },
            { db: dbB, now: new Date('2026-12-23T04:00:01+01:00') },
          )
        },
      },
    )

    const persistedAfterCategoryRace = await readMilestonesConfig(dbB)
    assert.equal(persistedAfterCategoryRace.categories.completed_gigs, false, 'Admin B category disable must survive')
    assert.equal(persistedAfterCategoryRace.categories.published_photos, false, 'Admin B category state must survive')
    assert.equal(persistedAfterCategoryRace.categories.unique_venues, true, 'Admin B newly enabled category must survive')
    assert.equal(
      persistedAfterCategoryRace.categoryBaselines.unique_venues,
      null,
      'Admin B newly enabled category not seeded by A must remain unbaselined',
    )
    assert.equal(categoryRaceRes.baselineDeferred, true)

    // Cron suppresses historical unique_venues (1, 2) without sending retroactive notifications
    const cronAfterCategoryRace = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-23T04:05:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronAfterCategoryRace.suppressedBaseline, 2)
    assert.equal(cronAfterCategoryRace.delivered, 0)
    assert.equal(dispatched.length, 0)

    // ------------------------------------------------------------------
    // Case 4: Interrupted baseline recovery + future live threshold dispatch
    // ------------------------------------------------------------------
    await assert.rejects(
      () =>
        saveMilestonesConfigAndSuppressBaselines(
          {
            enabled: true,
            categories: {
              completed_gigs: false,
              unique_venues: true,
              published_photos: true,
              release_anniversary: false,
              first_gig_anniversary: false,
            },
          },
          {
            db: dbA,
            now: new Date('2026-12-24T04:00:00+01:00'),
            onBeforeBaselineComplete: async () => {
              throw new Error('Simulated worker abort during baseline')
            },
          },
        ),
      /Simulated worker abort during baseline/,
    )

    const cfgAfterInterrupt = await readMilestonesConfig(dbB)
    assert.equal(cfgAfterInterrupt.categories.published_photos, false)

    // Clean recovery succeeds and suppresses historical photos without dispatching
    const recovered = await saveMilestonesConfigAndSuppressBaselines(
      {
        enabled: true,
        categories: {
          completed_gigs: false,
          unique_venues: true,
          published_photos: true,
          release_anniversary: false,
          first_gig_anniversary: false,
        },
      },
      { db: dbB, now: new Date('2026-12-24T04:01:00+01:00') },
    )
    assert.equal(recovered.config.categories.published_photos, true)
    assert.ok(recovered.config.categoryBaselines.published_photos !== null)
    assert.equal(dispatched.length, 0)

    // Crossing a NEW future threshold (3rd unique venue) DOES dispatch once
    await dbA.insert(schema.gigs).values({
      id: 'race-g4',
      date: new Date('2025-08-01T18:00:00Z'),
      venue: 'Scen Gamma',
      city: 'Helsingborg',
      status: 'completed',
      isFree: false,
      createdAt: t0,
      updatedAt: t0,
    })

    const cronLiveDispatch = await evaluateAndDispatchBandMilestones({
      db: dbA,
      now: new Date('2026-12-25T04:00:00+01:00'),
      dispatcher: mockDispatcher,
      webhookUrlOverride: 'https://discord.com/api/webhooks/mock/token',
    })
    assert.equal(cronLiveDispatch.delivered, 1)
    assert.deepEqual(dispatched, ['unique_venues:3'])
  } finally {
    try { clientA.close() } catch { /* ignore */ }
    try { clientB.close() } catch { /* ignore */ }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch { /* ignore */ }
  }
})
