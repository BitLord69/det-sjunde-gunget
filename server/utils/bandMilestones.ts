import crypto from 'node:crypto'
import { and, desc, eq, lte, sql } from 'drizzle-orm'
import { db as defaultDb } from '../db/client'
import { bandMilestones, galleryItems, gigs, siteSettings, songs } from '../db/schema'
import { sanitizeJobErrorMessage } from './jobs/auth'
import {
  ALL_MILESTONE_CATEGORIES,
  DEFAULT_MILESTONES_CONFIG,
  evaluateMilestoneCandidates,
  formatStockholmIsoDate,
  normalizeMilestonesConfig,
  type BandMilestonesConfig,
  type CurrentMilestoneMetrics,
  type EvaluatedMilestoneCandidate,
  type MilestoneCategory,
  type MilestoneDeliveryStatus,
} from './bandMilestonesLogic'

export const SETTINGS_KEY_MILESTONES_CONFIG = 'milestones_config'
export const SETTINGS_KEY_MILESTONES_LOCK = 'milestones_sync_lock'
const LOCK_TTL_MS = 120_000
const DISCORD_TIMEOUT_MS = 10_000
export const STALE_PENDING_LEASE_MS = 5 * 60 * 1000
const DEFAULT_AVATAR = 'https://sjundegunget.se/favicon.ico'

const EMPTY_MILESTONE_METRICS: CurrentMilestoneMetrics = {
  completedGigCount: 0,
  cancelledGigCount: 0,
  uniqueVenueCount: 0,
  publishedPhotoCount: 0,
  firstGigDate: null,
  firstGigVenue: null,
  firstGigCity: null,
  firstGigId: null,
  songsWithReleaseDateCount: 0,
}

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
  externalSignal?: AbortSignal,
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

  if (externalSignal?.aborted) {
    return { status: 'failed', reason: 'Milstolpsutskicket avbröts före anrop till Discord' }
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DISCORD_TIMEOUT_MS)
  const onExternalAbort = () => controller.abort()
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })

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

    if (res.status >= 500) {
      return {
        status: 'ambiguous_delivery',
        reason: `Discord svarade med serverfel HTTP ${res.status} — leveransstatus osäker (skickas ej om automatiskt)`,
      }
    }
    return {
      status: 'failed',
      reason: `Discord avvisade anropet med HTTP ${res.status}`,
    }
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    const safeErr = sanitizeJobErrorMessage(err, [webhookUrl])
    return {
      status: 'ambiguous_delivery',
      reason: isAbort
        ? 'Tidsgräns överskriden vid anrop till Discord — leveransstatus osäker (skickas ej om automatiskt)'
        : `Nätverksfel vid anrop till Discord (${safeErr}) — leveransstatus osäker`,
    }
  } finally {
    clearTimeout(timeout)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

type MilestonesDbExecutor = Pick<typeof defaultDb, 'select' | 'insert'>

function parseMilestonesConfigValue(rawValue: string | null | undefined): BandMilestonesConfig {
  if (!rawValue) return { ...DEFAULT_MILESTONES_CONFIG }
  try {
    return normalizeMilestonesConfig(JSON.parse(rawValue))
  } catch {
    return { ...DEFAULT_MILESTONES_CONFIG }
  }
}

async function readMilestonesConfigRow(
  executor: MilestonesDbExecutor,
): Promise<{ value: string; updatedAt: Date } | null> {
  const [row] = await executor
    .select({ value: siteSettings.value, updatedAt: siteSettings.updatedAt })
    .from(siteSettings)
    .where(eq(siteSettings.key, SETTINGS_KEY_MILESTONES_CONFIG))
    .limit(1)

  return row ?? null
}

async function upsertMilestonesConfigInTx(
  executor: MilestonesDbExecutor,
  config: BandMilestonesConfig,
  now: Date,
  existingUpdatedAtMs: number | null,
): Promise<BandMilestonesConfig> {
  const normalized = normalizeMilestonesConfig(config)
  const serialized = JSON.stringify(normalized)
  // Monotonically advance updatedAt so even same-millisecond concurrent saves
  // are deterministically detected by optimistic concurrency checks.
  const nextUpdatedAt = new Date(
    existingUpdatedAtMs !== null ? Math.max(now.getTime(), existingUpdatedAtMs + 1) : now.getTime(),
  )

  await executor
    .insert(siteSettings)
    .values({
      key: SETTINGS_KEY_MILESTONES_CONFIG,
      value: serialized,
      createdAt: nextUpdatedAt,
      updatedAt: nextUpdatedAt,
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value: serialized, updatedAt: nextUpdatedAt },
    })

  return normalized
}

function areThresholdsCoveredBySeed(
  category: MilestoneCategory,
  latestConfig: BandMilestonesConfig,
  seededConfig: BandMilestonesConfig,
): boolean {
  if (
    category === 'completed_gigs' ||
    category === 'unique_venues' ||
    category === 'published_photos'
  ) {
    const seededSet = new Set(seededConfig.thresholds[category])
    return latestConfig.thresholds[category].every((t) => seededSet.has(t))
  }
  return true
}

export async function readMilestonesConfig(dbInstance: typeof defaultDb = defaultDb): Promise<BandMilestonesConfig> {
  const row = await readMilestonesConfigRow(dbInstance)
  return parseMilestonesConfigValue(row?.value)
}

export async function writeMilestonesConfig(
  config: BandMilestonesConfig,
  dbInstance: typeof defaultDb = defaultDb,
): Promise<BandMilestonesConfig> {
  let saved: BandMilestonesConfig = normalizeMilestonesConfig(config)
  await dbInstance.transaction(async (tx) => {
    const existingRow = await readMilestonesConfigRow(tx)
    saved = await upsertMilestonesConfigInTx(
      tx,
      config,
      new Date(),
      existingRow?.updatedAt ? existingRow.updatedAt.getTime() : null,
    )
  })
  return saved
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

export async function markMilestonesBaselineInitialized(
  baselineTimestampMs: number,
  dbInstance: typeof defaultDb = defaultDb,
  baselinedCategories?: readonly MilestoneCategory[],
): Promise<BandMilestonesConfig> {
  let result: BandMilestonesConfig = { ...DEFAULT_MILESTONES_CONFIG }
  await dbInstance.transaction(async (tx) => {
    const row = await readMilestonesConfigRow(tx)
    const current = parseMilestonesConfigValue(row?.value)

    const targetCategories = baselinedCategories ?? ALL_MILESTONE_CATEGORIES
    const nextCategoryBaselines: Record<MilestoneCategory, number | null> = {
      ...current.categoryBaselines,
    }
    let changed = false

    for (const cat of targetCategories) {
      // Only mark categories that are STILL enabled in DB; never clobber a concurrent disable.
      if (current.categories[cat] && nextCategoryBaselines[cat] === null) {
        nextCategoryBaselines[cat] = baselineTimestampMs
        changed = true
      }
    }

    const nextBaselineInitializedAt = current.baselineInitializedAt ?? baselineTimestampMs
    if (nextBaselineInitializedAt !== current.baselineInitializedAt) {
      changed = true
    }

    if (!changed) {
      result = current
      return
    }

    const updated: BandMilestonesConfig = {
      ...current,
      baselineInitializedAt: nextBaselineInitializedAt,
      categoryBaselines: nextCategoryBaselines,
    }
    result = await upsertMilestonesConfigInTx(
      tx,
      updated,
      new Date(),
      row?.updatedAt ? row.updatedAt.getTime() : null,
    )
  })
  return result
}

function getUnbaselinedEnabledCategories(config: BandMilestonesConfig): MilestoneCategory[] {
  return ALL_MILESTONE_CATEGORIES.filter(
    (cat) =>
      config.categories[cat] &&
      (config.baselineInitializedAt === null || config.categoryBaselines[cat] === null),
  )
}

function mergeAdminMilestonesPatch(
  current: BandMilestonesConfig,
  rawPatch: unknown,
): BandMilestonesConfig {
  const patchObj = (rawPatch && typeof rawPatch === 'object' ? rawPatch : {}) as Record<string, unknown>
  const requested = normalizeMilestonesConfig({
    ...current,
    ...patchObj,
    // Never accept client-supplied baseline markers
    baselineInitializedAt: current.baselineInitializedAt,
    categoryBaselines: current.categoryBaselines,
  })

  const mergedCategoryBaselines: Record<MilestoneCategory, number | null> = {
    completed_gigs: null,
    unique_venues: null,
    published_photos: null,
    release_anniversary: null,
    first_gig_anniversary: null,
  }

  for (const cat of ALL_MILESTONE_CATEGORIES) {
    if (!requested.categories[cat]) {
      mergedCategoryBaselines[cat] = null
    } else if (!current.categories[cat]) {
      // Newly enabled category MUST undergo baseline suppression before any dispatch
      mergedCategoryBaselines[cat] = null
    } else {
      mergedCategoryBaselines[cat] = current.categoryBaselines[cat]
    }
  }

  return {
    ...requested,
    baselineInitializedAt: current.baselineInitializedAt,
    categoryBaselines: mergedCategoryBaselines,
  }
}

async function insertSuppressedBaselineCandidates(
  dbInstance: typeof defaultDb,
  candidates: EvaluatedMilestoneCandidate[],
  existingKeys: Set<string>,
  stockholmToday: string,
  now: Date,
): Promise<{ suppressedBaseline: number; alreadyRecorded: number }> {
  let suppressedBaseline = 0
  let alreadyRecorded = 0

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
        statusReason: 'Historisk milstolpe registrerad vid aktivering — skickas ej retroaktivt',
        evaluatedDate: stockholmToday,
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

  return { suppressedBaseline, alreadyRecorded }
}

export interface SaveMilestonesConfigResult {
  config: BandMilestonesConfig
  baselineSeeded: number
  baselineDeferred: boolean
}

/**
 * Atomically saves admin milestone settings while guaranteeing that historical
 * baseline suppression completes BEFORE newly enabled categories (or first global
 * activation) are persisted as baselined/active.
 *
 * If another worker currently holds the distributed milestone execution lock, the
 * settings are persisted with `categoryBaselines[cat] = null` for every unbaselined
 * enabled category (`baselineDeferred: true`), so neither the active worker nor the
 * next cron run can ever dispatch historical milestones for those categories.
 */
export async function saveMilestonesConfigAndSuppressBaselines(
  patch: unknown,
  options?: {
    db?: typeof defaultDb
    now?: Date
    onBeforeBaselineComplete?: () => Promise<void>
  },
): Promise<SaveMilestonesConfigResult> {
  const dbInstance = options?.db ?? defaultDb
  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  const runId = crypto.randomUUID()

  let inProcessAcquired = false
  let dbLockAcquired = false

  if (!inProcessMilestoneLocks.has(dbInstance)) {
    inProcessMilestoneLocks.add(dbInstance)
    inProcessAcquired = true
  }

  try {
    if (inProcessAcquired) {
      dbLockAcquired = await acquireMilestoneLock(dbInstance, runId, nowMs)
    }

    if (dbLockAcquired) {
      const initialRow = await readMilestonesConfigRow(dbInstance)
      const current = parseMilestonesConfigValue(initialRow?.value)
      const candidateNext = mergeAdminMilestonesPatch(current, patch)
      const categoriesNeedingBaseline = candidateNext.enabled
        ? getUnbaselinedEnabledCategories(candidateNext)
        : []

      let baselineSeeded = 0

      if (candidateNext.enabled && categoriesNeedingBaseline.length > 0) {
        const snapshot = await loadMilestoneSnapshot(dbInstance, now)
        const { candidates: allCandidates } = evaluateMilestoneCandidates(snapshot, candidateNext)
        const targetSet = new Set<MilestoneCategory>(categoriesNeedingBaseline)
        const targetCandidates = allCandidates.filter((c) => targetSet.has(c.category))

        const existingRows = await dbInstance
          .select({ milestoneKey: bandMilestones.milestoneKey })
          .from(bandMilestones)
        const existingKeys = new Set(existingRows.map((r) => r.milestoneKey))

        const res = await insertSuppressedBaselineCandidates(
          dbInstance,
          targetCandidates,
          existingKeys,
          snapshot.stockholmToday,
          now,
        )
        baselineSeeded = res.suppressedBaseline

        if (options?.onBeforeBaselineComplete) {
          await options.onBeforeBaselineComplete()
        }
      }

      // Atomically reconcile & commit inside a transaction so a stale snapshot
      // can NEVER overwrite a newer concurrent admin save (e.g. disable, threshold,
      // or category edit persisted via the lock-contention fallback).
      let saved: BandMilestonesConfig = candidateNext
      await dbInstance.transaction(async (tx) => {
        const latestRow = await readMilestonesConfigRow(tx)
        const initialRaw = initialRow?.value ?? null
        const initialUpdatedAtMs = initialRow?.updatedAt ? initialRow.updatedAt.getTime() : null
        const latestRaw = latestRow?.value ?? null
        const latestUpdatedAtMs = latestRow?.updatedAt ? latestRow.updatedAt.getTime() : null
        const concurrentlyModified =
          latestRaw !== initialRaw || latestUpdatedAtMs !== initialUpdatedAtMs

        if (!concurrentlyModified) {
          const finalConfig: BandMilestonesConfig = {
            ...candidateNext,
            categoryBaselines: { ...candidateNext.categoryBaselines },
          }
          if (candidateNext.enabled && categoriesNeedingBaseline.length > 0) {
            for (const cat of categoriesNeedingBaseline) {
              finalConfig.categoryBaselines[cat] = nowMs
            }
            finalConfig.baselineInitializedAt = finalConfig.baselineInitializedAt ?? nowMs
          }
          saved = await upsertMilestonesConfigInTx(tx, finalConfig, now, latestUpdatedAtMs)
          return
        }

        // A concurrent admin save persisted newer settings while we were seeding
        // baselines: preserve those newer settings verbatim and only mark baseline
        // completion for categories we actually seeded that remain enabled with
        // compatible thresholds.
        const latestConfig = parseMilestonesConfigValue(latestRaw)
        const nextCategoryBaselines: Record<MilestoneCategory, number | null> = {
          ...latestConfig.categoryBaselines,
        }
        let baselineChanged = false

        if (latestConfig.enabled && categoriesNeedingBaseline.length > 0) {
          for (const cat of categoriesNeedingBaseline) {
            if (
              latestConfig.categories[cat] &&
              nextCategoryBaselines[cat] === null &&
              areThresholdsCoveredBySeed(cat, latestConfig, candidateNext)
            ) {
              nextCategoryBaselines[cat] = nowMs
              baselineChanged = true
            }
          }
        }

        const allEnabledCovered =
          latestConfig.enabled &&
          ALL_MILESTONE_CATEGORIES.every(
            (cat) => !latestConfig.categories[cat] || nextCategoryBaselines[cat] !== null,
          )
        const nextBaselineInitializedAt =
          latestConfig.baselineInitializedAt ??
          (baselineChanged || allEnabledCovered ? nowMs : null)
        if (nextBaselineInitializedAt !== latestConfig.baselineInitializedAt) {
          baselineChanged = true
        }

        if (!baselineChanged) {
          saved = latestConfig
          return
        }

        const reconciled: BandMilestonesConfig = {
          ...latestConfig,
          baselineInitializedAt: nextBaselineInitializedAt,
          categoryBaselines: nextCategoryBaselines,
        }
        saved = await upsertMilestonesConfigInTx(tx, reconciled, now, latestUpdatedAtMs)
      })

      const baselineDeferred =
        saved.enabled && getUnbaselinedEnabledCategories(saved).length > 0

      return {
        config: saved,
        baselineSeeded,
        baselineDeferred,
      }
    }

    // Lock is currently held by another worker (e.g. concurrent cron run or another
    // admin seeding baselines): persist the requested config inside a transaction
    // while keeping all newly enabled / unbaselined categories marked `null` in
    // `categoryBaselines`. The active worker will detect the newer write and preserve
    // it, and the next run will suppress any unbaselined historical thresholds as
    // `suppressed_baseline` before dispatching anything.
    let deferredConfig: BandMilestonesConfig = { ...DEFAULT_MILESTONES_CONFIG }
    await dbInstance.transaction(async (tx) => {
      const row = await readMilestonesConfigRow(tx)
      const current = parseMilestonesConfigValue(row?.value)
      const nextConfig = mergeAdminMilestonesPatch(current, patch)
      deferredConfig = await upsertMilestonesConfigInTx(
        tx,
        nextConfig,
        now,
        row?.updatedAt ? row.updatedAt.getTime() : null,
      )
    })

    const baselineDeferred =
      deferredConfig.enabled && getUnbaselinedEnabledCategories(deferredConfig).length > 0

    return {
      config: deferredConfig,
      baselineSeeded: 0,
      baselineDeferred,
    }
  } finally {
    if (dbLockAcquired) {
      await releaseMilestoneLock(dbInstance, runId)
    }
    if (inProcessAcquired) {
      inProcessMilestoneLocks.delete(dbInstance)
    }
  }
}

async function reconcileStalePendingDeliveries(
  dbInstance: typeof defaultDb,
  now: Date,
  leaseMs: number = STALE_PENDING_LEASE_MS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - leaseMs)
  const updated = await dbInstance
    .update(bandMilestones)
    .set({
      deliveryStatus: 'ambiguous_delivery',
      statusReason:
        'Arbetaren avbröts under Discord-utskick — kontrollera Discord manuellt (skickas ej om automatiskt)',
      updatedAt: now,
    })
    .where(
      and(
        eq(bandMilestones.deliveryStatus, 'pending_delivery'),
        lte(bandMilestones.updatedAt, cutoff),
      ),
    )
    .returning({ id: bandMilestones.id })
  return updated.length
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
    dbInstance
      .select({ count: sql<number>`count(*)` })
      .from(galleryItems)
      .where(eq(galleryItems.category, 'photo')),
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
  onlyCategories?: MilestoneCategory[]
  dispatcher?: MilestoneDispatcherFn
  webhookUrlOverride?: string
  stalePendingLeaseMs?: number
  signal?: AbortSignal
  assertActive?: () => Promise<void>
  onBeforeBaselineWrite?: () => Promise<void>
}): Promise<MilestoneEvaluationResult> {
  const dbInstance = options?.db ?? defaultDb
  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  const dispatcher: MilestoneDispatcherFn =
    options?.dispatcher ??
    ((url, payload) => dispatchMilestoneToDiscord(url, payload, options?.signal))
  const trigger = options?.trigger ?? 'cron'
  const stockholmTodayFallback = formatStockholmIsoDate(now) || now.toISOString().slice(0, 10)

  // Fast-path short-circuit BEFORE loading gigs/songs/photos when disabled (L03)
  const initialConfig = await readMilestonesConfig(dbInstance)
  if (!initialConfig.enabled) {
    return {
      skipped: true,
      reason: 'Automatiska milstolpar är avstängda i inställningar',
      delivered: 0,
      suppressedBaseline: 0,
      skippedCount: 0,
      failed: 0,
      ambiguous: 0,
      alreadyRecorded: 0,
      evaluatedDate: stockholmTodayFallback,
      metrics: { ...EMPTY_MILESTONE_METRICS },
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
      evaluatedDate: stockholmTodayFallback,
      metrics: { ...EMPTY_MILESTONE_METRICS },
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
        evaluatedDate: stockholmTodayFallback,
        metrics: { ...EMPTY_MILESTONE_METRICS },
      }
    }

    // Re-read authoritative config AFTER lock acquisition (M09)
    const config = await readMilestonesConfig(dbInstance)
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
        evaluatedDate: stockholmTodayFallback,
        metrics: { ...EMPTY_MILESTONE_METRICS },
      }
    }

    // Reconcile abandoned pending_delivery rows past the safe lease window to ambiguous_delivery (M10)
    await reconcileStalePendingDeliveries(
      dbInstance,
      now,
      options?.stalePendingLeaseMs ?? STALE_PENDING_LEASE_MS,
    )

    const snapshot = await loadMilestoneSnapshot(dbInstance, now)
    const { metrics, candidates: allCandidates } = evaluateMilestoneCandidates(snapshot, config)
    const categoryFilter = options?.onlyCategories ? new Set(options.onlyCategories) : null
    const candidates = categoryFilter
      ? allCandidates.filter((c) => categoryFilter.has(c.category))
      : allCandidates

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

    // First-activation or explicit baseline trigger:
    // suppress all targeted enabled categories without dispatching anything.
    const unbaselinedCategories = getUnbaselinedEnabledCategories(config)
    if (config.baselineInitializedAt === null || trigger === 'baseline') {
      const targetCategories =
        options?.onlyCategories ??
        ALL_MILESTONE_CATEGORIES.filter((cat) => config.categories[cat])
      const targetSet = new Set<MilestoneCategory>(targetCategories)
      const baselineCandidates = candidates.filter((c) => targetSet.has(c.category))

      const baselineRes = await insertSuppressedBaselineCandidates(
        dbInstance,
        baselineCandidates,
        existingKeys,
        snapshot.stockholmToday,
        now,
      )
      suppressedBaseline += baselineRes.suppressedBaseline
      alreadyRecorded += baselineRes.alreadyRecorded

      if (options?.onBeforeBaselineWrite) {
        await options.onBeforeBaselineWrite()
      }

      // Safely update ONLY baselineInitializedAt + baselined categories without clobbering concurrent admin saves (M09)
      await markMilestonesBaselineInitialized(nowMs, dbInstance, targetCategories)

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

    // Per-category baseline recovery during cron runs:
    // if any enabled category still lacks a completed baseline (e.g. enabled while globally disabled,
    // enabled while another worker held the lock, or recovered after an interrupted baseline),
    // suppress its historical thresholds as suppressed_baseline BEFORE evaluating dispatches.
    const unbaselinedSet = new Set<MilestoneCategory>(unbaselinedCategories)
    if (unbaselinedCategories.length > 0) {
      const catBaselineCandidates = candidates.filter((c) => unbaselinedSet.has(c.category))
      const baselineRes = await insertSuppressedBaselineCandidates(
        dbInstance,
        catBaselineCandidates,
        existingKeys,
        snapshot.stockholmToday,
        now,
      )
      suppressedBaseline += baselineRes.suppressedBaseline
      alreadyRecorded += baselineRes.alreadyRecorded

      if (options?.onBeforeBaselineWrite) {
        await options.onBeforeBaselineWrite()
      }

      await markMilestonesBaselineInitialized(nowMs, dbInstance, unbaselinedCategories)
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
      await options?.assertActive?.()
      if (options?.signal?.aborted) {
        throw Object.assign(new Error('Milstolpsutvärderingen avbröts efter tidsgränsen.'), { name: 'AbortError' })
      }
      if (unbaselinedSet.has(c.category)) {
        continue
      }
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

      // Re-check enabled flag and category baseline status before initiating any outbound Discord delivery (M09)
      const latestConfig = await readMilestonesConfig(dbInstance)
      if (!latestConfig.enabled) {
        break
      }
      if (!latestConfig.categories[c.category] || latestConfig.categoryBaselines[c.category] === null) {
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
        const safeErr = sanitizeJobErrorMessage(err, [webhookUrl])
        outcome = {
          status: 'ambiguous_delivery',
          reason: `Oväntat fel vid Discord-utskick (${safeErr}) — leveransstatus osäker`,
        }
      }

      const finalStatus: MilestoneDeliveryStatus = outcome.status
      const safeStatusReason =
        outcome.status === 'delivered'
          ? 'Levererad till Discord'
          : sanitizeJobErrorMessage(outcome.reason, [webhookUrl])
      const finishedAt = new Date()

      await dbInstance
        .update(bandMilestones)
        .set({
          deliveryStatus: finalStatus,
          statusReason: safeStatusReason,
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
