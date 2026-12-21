import crypto from 'node:crypto'
import { desc, eq, sql } from 'drizzle-orm'
import { db as defaultDb } from '../db/client'
import { bandMilestones, galleryItems, gigs, siteSettings, songs } from '../db/schema'
import {
  DEFAULT_MILESTONES_CONFIG,
  evaluateMilestoneCandidates,
  formatStockholmIsoDate,
  normalizeMilestonesConfig,
  type BandMilestonesConfig,
  type CurrentMilestoneMetrics,
  type MilestoneDeliveryStatus,
} from './bandMilestonesLogic'

export const SETTINGS_KEY_MILESTONES_CONFIG = 'milestones_config'
export const SETTINGS_KEY_MILESTONES_LOCK = 'milestones_sync_lock'
const LOCK_TTL_MS = 120_000
const DISCORD_TIMEOUT_MS = 10_000
const DEFAULT_AVATAR = 'https://sjundegunget.se/favicon.ico'

export type DiscordDispatchOutcome =
  | { status: 'delivered' }
  | { status: 'failed'; reason: string }
  | { status: 'ambiguous_delivery'; reason: string }

export type MilestoneDispatcherFn = (
  webhookUrl: string,
  payload: { title: string; description: string; milestoneKey: string },
) => Promise<DiscordDispatchOutcome>

export interface MilestoneEvaluationResult {
  skipped: boolean
  reason?: string
  baselineSeeded?: number
  delivered: number
  suppressedBaseline: number
  skippedCount: number
  failed: number
  ambiguous: number
  alreadyRecorded: number
  evaluatedDate: string
  metrics: CurrentMilestoneMetrics
}

const inProcessMilestoneLocks = new WeakSet<object>()

/**
 * Default Discord dispatcher with explicit ambiguity classification:
 * - E2E_SKIP_DISCORD=1 (non-prod) returns delivered without any outbound HTTP call.
 * - HTTP 2xx -> 'delivered'
 * - HTTP 4xx or invalid webhook URL -> 'failed' (definitive rejection)
 * - HTTP 5xx, timeout/AbortError, or network reset -> 'ambiguous_delivery'
 *   (NEVER auto-retried on subsequent crons to prevent duplicate Discord posts).
 */
export async function dispatchMilestoneToDiscord(
  webhookUrl: string,
  payload: { title: string; description: string; milestoneKey: string },
): Promise<DiscordDispatchOutcome> {
  if (
    (process.env.E2E_SKIP_DISCORD === '1' || process.env.E2E_SKIP_EMAIL === '1') &&
    process.env.NODE_ENV !== 'production'
  ) {
    return { status: 'delivered' }
  }

  if (!webhookUrl || !webhookUrl.startsWith('https://discord.com/api/webhooks/')) {
    return { status: 'failed', reason: 'Ogiltig eller saknad Discord Webhook URL' }
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DISCORD_TIMEOUT_MS)

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        username: 'Det 7:e Gunget Milstolpar',
        avatar_url: DEFAULT_AVATAR,
        embeds: [
          {
            title: payload.title,
            description: payload.description,
            color: 0xe2bd72,
            url: 'https://sjundegunget.se/gigs',
            footer: {
              text: 'Det 7:e Gunget • Automatiska milstolpar',
              icon_url: DEFAULT_AVATAR,
            },
            timestamp: new Date().toISOString(),
          },
        ],
      }),
    })

    if (res.ok) {
      return { status: 'delivered' }
    }

    const errText = await res.text().catch(() => '')
    if (res.status >= 500) {
      return {
        status: 'ambiguous_delivery',
        reason: `Discord svarade med serverfel HTTP ${res.status} — leveransstatus osäker (skickas ej om automatiskt)`,
      }
    }
    return {
      status: 'failed',
      reason: `Discord avvisade anropet med HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
    }
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      status: 'ambiguous_delivery',
      reason: isAbort
        ? 'Tidsgräns överskriden vid anrop till Discord — leveransstatus osäker (skickas ej om automatiskt)'
        : `Nätverksfel vid anrop till Discord (${err instanceof Error ? err.message : 'okänt fel'}) — leveransstatus osäker`,
    }
  } finally {
    clearTimeout(timeout)
  }
}

export async function readMilestonesConfig(dbInstance: typeof defaultDb = defaultDb): Promise<BandMilestonesConfig> {
  const [row] = await dbInstance
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, SETTINGS_KEY_MILESTONES_CONFIG))
    .limit(1)

  if (!row?.value) return { ...DEFAULT_MILESTONES_CONFIG }
  try {
    return normalizeMilestonesConfig(JSON.parse(row.value))
  } catch {
    return { ...DEFAULT_MILESTONES_CONFIG }
  }
}

export async function writeMilestonesConfig(
  config: BandMilestonesConfig,
  dbInstance: typeof defaultDb = defaultDb,
): Promise<BandMilestonesConfig> {
  const normalized = normalizeMilestonesConfig(config)
  const serialized = JSON.stringify(normalized)
  const now = new Date()

  await dbInstance
    .insert(siteSettings)
    .values({
      key: SETTINGS_KEY_MILESTONES_CONFIG,
      value: serialized,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value: serialized, updatedAt: now },
    })

  return normalized
}

async function acquireMilestoneLock(
  dbInstance: typeof defaultDb,
  runId: string,
  nowMs: number,
): Promise<boolean> {
  const expiresAt = nowMs + LOCK_TTL_MS
  const lockValue = JSON.stringify({ runId, acquiredAt: nowMs, expiresAt })
  const nowDate = new Date(nowMs)

  const rows = await dbInstance
    .insert(siteSettings)
    .values({
      key: SETTINGS_KEY_MILESTONES_LOCK,
      value: lockValue,
      createdAt: nowDate,
      updatedAt: nowDate,
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value: lockValue, updatedAt: nowDate },
      setWhere: sql`COALESCE(json_extract(${siteSettings.value}, '$.expiresAt'), 0) <= ${nowMs}`,
    })
    .returning({ key: siteSettings.key })

  return rows.length > 0
}

async function releaseMilestoneLock(dbInstance: typeof defaultDb, runId: string): Promise<void> {
  await dbInstance
    .delete(siteSettings)
    .where(
      sql`${siteSettings.key} = ${SETTINGS_KEY_MILESTONES_LOCK} AND json_extract(${siteSettings.value}, '$.runId') = ${runId}`,
    )
    .catch(() => {})
}

export async function loadMilestoneSnapshot(
  dbInstance: typeof defaultDb = defaultDb,
  now: Date = new Date(),
) {
  const stockholmToday = formatStockholmIsoDate(now) || now.toISOString().slice(0, 10)

  const [allGigs, photoCountRows, allSongs] = await Promise.all([
    dbInstance
      .select({
        id: gigs.id,
        date: gigs.date,
        venue: gigs.venue,
        city: gigs.city,
        status: gigs.status,
      })
      .from(gigs),
    dbInstance.select({ count: sql<number>`count(*)` }).from(galleryItems),
    dbInstance
      .select({
        id: songs.id,
        title: songs.title,
        releasedAt: songs.releasedAt,
      })
      .from(songs),
  ])

  return {
    gigs: allGigs,
    publishedPhotoCount: Number(photoCountRows[0]?.count ?? 0),
    songs: allSongs,
    stockholmToday,
  }
}

/**
 * Evaluates first-party band milestones and dispatches eligible newly-crossed
 * milestones to Discord using durable ledger rows, atomic distributed locking,
 * first-activation baseline suppression, flood protection, and ambiguity safety.
 */
export async function evaluateAndDispatchBandMilestones(options?: {
  db?: typeof defaultDb
  now?: Date
  trigger?: 'cron' | 'baseline'
  dispatcher?: MilestoneDispatcherFn
  webhookUrlOverride?: string
}): Promise<MilestoneEvaluationResult> {
  const dbInstance = options?.db ?? defaultDb
  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  const dispatcher = options?.dispatcher ?? dispatchMilestoneToDiscord
  const trigger = options?.trigger ?? 'cron'

  const config = await readMilestonesConfig(dbInstance)
  const snapshot = await loadMilestoneSnapshot(dbInstance, now)
  const { metrics, candidates } = evaluateMilestoneCandidates(snapshot, config)

  if (!config.enabled) {
    return {
      skipped: true,
      reason: 'Automatiska milstolpar är avstängda i inställningar',
      delivered: 0,
      suppressedBaseline: 0,
      skippedCount: 0,
      failed: 0,
      ambiguous: 0,
      alreadyRecorded: 0,
      evaluatedDate: snapshot.stockholmToday,
      metrics,
    }
  }

  if (inProcessMilestoneLocks.has(dbInstance)) {
    return {
      skipped: true,
      reason: 'Milstolpskontroll pågår redan i denna process',
      delivered: 0,
      suppressedBaseline: 0,
      skippedCount: 0,
      failed: 0,
      ambiguous: 0,
      alreadyRecorded: 0,
      evaluatedDate: snapshot.stockholmToday,
      metrics,
    }
  }

  inProcessMilestoneLocks.add(dbInstance)
  const runId = crypto.randomUUID()
  let lockAcquired = false

  try {
    lockAcquired = await acquireMilestoneLock(dbInstance, runId, nowMs)
    if (!lockAcquired) {
      return {
        skipped: true,
        reason: 'En annan arbetare utvärderar redan milstolpar',
        delivered: 0,
        suppressedBaseline: 0,
        skippedCount: 0,
        failed: 0,
        ambiguous: 0,
        alreadyRecorded: 0,
        evaluatedDate: snapshot.stockholmToday,
        metrics,
      }
    }

    const existingRows = await dbInstance
      .select({
        milestoneKey: bandMilestones.milestoneKey,
        deliveryStatus: bandMilestones.deliveryStatus,
      })
      .from(bandMilestones)

    const existingKeys = new Set(existingRows.map((r) => r.milestoneKey))

    let suppressedBaseline = 0
    let delivered = 0
    let skippedCount = 0
    let failed = 0
    let ambiguous = 0
    let alreadyRecorded = 0

    // First-activation baseline suppression: record all currently achieved milestones
    // without sending retroactive Discord notifications!
    if (config.baselineInitializedAt === null || trigger === 'baseline') {
      for (const c of candidates) {
        if (existingKeys.has(c.milestoneKey)) {
          alreadyRecorded++
          continue
        }
        const inserted = await dbInstance
          .insert(bandMilestones)
          .values({
            id: crypto.randomUUID(),
            milestoneKey: c.milestoneKey,
            category: c.category,
            thresholdOrYear: c.thresholdOrYear,
            subjectId: c.subjectId,
            title: c.title,
            message: c.message,
            deliveryStatus: 'suppressed_baseline',
            statusReason: 'Historisk milstolpe registrerad vid första aktivering — skickas ej retroaktivt',
            evaluatedDate: snapshot.stockholmToday,
            attemptCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: bandMilestones.milestoneKey })
          .returning({ id: bandMilestones.id })

        if (inserted.length > 0) {
          suppressedBaseline++
          existingKeys.add(c.milestoneKey)
        } else {
          alreadyRecorded++
        }
      }

      if (config.baselineInitializedAt === null) {
        await writeMilestonesConfig({ ...config, baselineInitializedAt: nowMs }, dbInstance)
      }

      return {
        skipped: false,
        baselineSeeded: suppressedBaseline,
        delivered: 0,
        suppressedBaseline,
        skippedCount: 0,
        failed: 0,
        ambiguous: 0,
        alreadyRecorded,
        evaluatedDate: snapshot.stockholmToday,
        metrics,
      }
    }

    // Resolve Discord webhook URL (never returned to callers)
    let webhookUrl = (options?.webhookUrlOverride ?? '').trim()
    if (!webhookUrl) {
      const [webhookRow] = await dbInstance
        .select({ value: siteSettings.value })
        .from(siteSettings)
        .where(eq(siteSettings.key, 'discord_webhook_url'))
        .limit(1)
      webhookUrl = (webhookRow?.value || '').trim()
    }

    let dispatchedThisRun = 0

    for (const c of candidates) {
      if (existingKeys.has(c.milestoneKey)) {
        alreadyRecorded++
        continue
      }

      // If multiple count thresholds were crossed at once, record lower ones as skipped
      if (c.bypassedByHigherThreshold) {
        const inserted = await dbInstance
          .insert(bandMilestones)
          .values({
            id: crypto.randomUUID(),
            milestoneKey: c.milestoneKey,
            category: c.category,
            thresholdOrYear: c.thresholdOrYear,
            subjectId: c.subjectId,
            title: c.title,
            message: c.message,
            deliveryStatus: 'skipped',
            statusReason: 'Passerad samtidigt som ett högre tröskelvärde — endast det högsta skickas',
            evaluatedDate: snapshot.stockholmToday,
            attemptCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: bandMilestones.milestoneKey })
          .returning({ id: bandMilestones.id })

        if (inserted.length > 0) {
          skippedCount++
          existingKeys.add(c.milestoneKey)
        }
        continue
      }

      // Flood protection
      if (dispatchedThisRun >= config.maxPerRun) {
        const inserted = await dbInstance
          .insert(bandMilestones)
          .values({
            id: crypto.randomUUID(),
            milestoneKey: c.milestoneKey,
            category: c.category,
            thresholdOrYear: c.thresholdOrYear,
            subjectId: c.subjectId,
            title: c.title,
            message: c.message,
            deliveryStatus: 'skipped',
            statusReason: `Överskred max antal notiser per körning (${config.maxPerRun}) för att undvika översvämning`,
            evaluatedDate: snapshot.stockholmToday,
            attemptCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: bandMilestones.milestoneKey })
          .returning({ id: bandMilestones.id })

        if (inserted.length > 0) {
          skippedCount++
          existingKeys.add(c.milestoneKey)
        }
        continue
      }

      // Missing webhook URL -> record as skipped with clear reason (do not crash cron)
      if (!webhookUrl) {
        const inserted = await dbInstance
          .insert(bandMilestones)
          .values({
            id: crypto.randomUUID(),
            milestoneKey: c.milestoneKey,
            category: c.category,
            thresholdOrYear: c.thresholdOrYear,
            subjectId: c.subjectId,
            title: c.title,
            message: c.message,
            deliveryStatus: 'skipped',
            statusReason: 'Ingen Discord Webhook URL konfigurerad',
            evaluatedDate: snapshot.stockholmToday,
            attemptCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: bandMilestones.milestoneKey })
          .returning({ id: bandMilestones.id })

        if (inserted.length > 0) {
          skippedCount++
          existingKeys.add(c.milestoneKey)
        }
        continue
      }

      // Atomic durable claim BEFORE outbound Discord call
      const rowId = crypto.randomUUID()
      const claimed = await dbInstance
        .insert(bandMilestones)
        .values({
          id: rowId,
          milestoneKey: c.milestoneKey,
          category: c.category,
          thresholdOrYear: c.thresholdOrYear,
          subjectId: c.subjectId,
          title: c.title,
          message: c.message,
          deliveryStatus: 'pending_delivery',
          statusReason: 'Skickar till Discord...',
          evaluatedDate: snapshot.stockholmToday,
          attemptCount: 1,
          lastAttemptedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: bandMilestones.milestoneKey })
        .returning({ id: bandMilestones.id })

      if (claimed.length === 0) {
        alreadyRecorded++
        existingKeys.add(c.milestoneKey)
        continue
      }

      existingKeys.add(c.milestoneKey)
      dispatchedThisRun++

      let outcome: DiscordDispatchOutcome
      try {
        outcome = await dispatcher(webhookUrl, {
          title: c.title,
          description: c.message,
          milestoneKey: c.milestoneKey,
        })
      } catch (err: unknown) {
        outcome = {
          status: 'ambiguous_delivery',
          reason: `Oväntat fel vid Discord-utskick (${err instanceof Error ? err.message : 'okänt fel'}) — leveransstatus osäker`,
        }
      }

      const finalStatus: MilestoneDeliveryStatus = outcome.status
      const finishedAt = new Date()

      await dbInstance
        .update(bandMilestones)
        .set({
          deliveryStatus: finalStatus,
          statusReason: outcome.status === 'delivered' ? 'Levererad till Discord' : outcome.reason,
          deliveredAt: outcome.status === 'delivered' ? finishedAt : null,
          updatedAt: finishedAt,
        })
        .where(eq(bandMilestones.id, rowId))

      if (outcome.status === 'delivered') delivered++
      else if (outcome.status === 'ambiguous_delivery') ambiguous++
      else failed++
    }

    return {
      skipped: false,
      delivered,
      suppressedBaseline,
      skippedCount,
      failed,
      ambiguous,
      alreadyRecorded,
      evaluatedDate: snapshot.stockholmToday,
      metrics,
    }
  } finally {
    if (lockAcquired) {
      await releaseMilestoneLock(dbInstance, runId)
    }
    inProcessMilestoneLocks.delete(dbInstance)
  }
}

export async function listRecordedMilestones(dbInstance: typeof defaultDb = defaultDb, limit = 50) {
  return dbInstance
    .select()
    .from(bandMilestones)
    .orderBy(desc(bandMilestones.createdAt))
    .limit(limit)
}
