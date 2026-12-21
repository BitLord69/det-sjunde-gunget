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
