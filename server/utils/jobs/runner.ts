import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm'
import { db as defaultDb } from '../../db/client'
import { scheduledJobLocks, scheduledJobOccurrences, scheduledJobRuns } from '../../db/schema'
import { sanitizeJobCounters, sanitizeJobErrorMessage } from './auth'
import { getScheduledJobDefinition, isScheduledJobAutoEnabled } from './registry'
import type {
  JobAdapterOutcome,
  JobExecutionContext,
  RunScheduledJobResult,
  ScheduledJobKey,
  ScheduledJobRunRecord,
  ScheduledJobStatus,
  ScheduledJobTrigger,
} from './types'

export const SCHEDULED_JOB_HISTORY_RETENTION_DAYS = 90
export const SCHEDULED_JOB_HISTORY_RETENTION_MS = SCHEDULED_JOB_HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000

interface InProcessLockEntry {
  ownerId: string
  expiresAt: number
}

const inProcessJobLocks = new WeakMap<object, Map<ScheduledJobKey, InProcessLockEntry>>()

function getInProcessLockMap(dbInstance: object): Map<ScheduledJobKey, InProcessLockEntry> {
  let map = inProcessJobLocks.get(dbInstance)
  if (!map) {
    map = new Map<ScheduledJobKey, InProcessLockEntry>()
    inProcessJobLocks.set(dbInstance, map)
  }
  return map
}

export class JobOwnershipLostError extends Error {
  readonly code: 'JOB_ABORTED' | 'LEASE_LOST'

  constructor(code: 'JOB_ABORTED' | 'LEASE_LOST', message: string) {
    super(message)
    this.name = 'JobOwnershipLostError'
    this.code = code
  }
}

class JobTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Jobbet överskred tidsbudgeten på ${Math.round(timeoutMs / 1000)} sekunder.`)
    this.name = 'JobTimeoutError'
  }
}

/**
 * Computes the deterministic daily UTC occurrence key for native Vercel Cron invocations.
 */
export function buildScheduledOccurrenceKey(jobKey: ScheduledJobKey, timestampMs: number): {
  occurrenceKey: string
  occurrenceDate: string
} {
  const occurrenceDate = new Date(timestampMs).toISOString().slice(0, 10)
  return {
    occurrenceKey: `${jobKey}:${occurrenceDate}`,
    occurrenceDate,
  }
}

/**
 * Acquires an atomic, owned distributed lease in `scheduled_job_locks`.
 * Uses conditional `ON CONFLICT DO UPDATE ... WHERE expires_at <= nowMs` so two
 * competing workers can never both claim the same job simultaneously.
 */
export async function acquireScheduledJobLock(
  dbInstance: typeof defaultDb,
  jobKey: ScheduledJobKey,
  ownerId: string,
  trigger: ScheduledJobTrigger,
  nowMs: number,
  leaseTtlMs: number,
): Promise<boolean> {
  const nowDate = new Date(nowMs)
  const expiresDate = new Date(nowMs + leaseTtlMs)

  const rows = await dbInstance
    .insert(scheduledJobLocks)
    .values({
      jobKey,
      ownerId,
      trigger,
      acquiredAt: nowDate,
      expiresAt: expiresDate,
      updatedAt: nowDate,
    })
    .onConflictDoUpdate({
      target: scheduledJobLocks.jobKey,
      set: {
        ownerId,
        trigger,
        acquiredAt: nowDate,
        expiresAt: expiresDate,
        updatedAt: nowDate,
      },
      setWhere: lte(scheduledJobLocks.expiresAt, nowDate),
    })
    .returning({ jobKey: scheduledJobLocks.jobKey })

  return rows.length > 0
}

/**
 * Verifies at the database boundary that `ownerId` still holds an unexpired lease for `jobKey`.
 */
export async function isScheduledJobLeaseOwned(
  dbInstance: typeof defaultDb,
  jobKey: ScheduledJobKey,
  ownerId: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const rows = await dbInstance
    .select({ jobKey: scheduledJobLocks.jobKey })
    .from(scheduledJobLocks)
    .where(
      and(
        eq(scheduledJobLocks.jobKey, jobKey),
        eq(scheduledJobLocks.ownerId, ownerId),
        gt(scheduledJobLocks.expiresAt, new Date(nowMs)),
      ),
    )
    .limit(1)
  return rows.length > 0
}

/**
 * Releases the distributed lease ONLY if this worker still owns it.
 */
export async function releaseScheduledJobLock(
  dbInstance: typeof defaultDb,
  jobKey: ScheduledJobKey,
  ownerId: string,
): Promise<void> {
  await dbInstance
    .delete(scheduledJobLocks)
    .where(and(eq(scheduledJobLocks.jobKey, jobKey), eq(scheduledJobLocks.ownerId, ownerId)))
    .catch(() => {})
}

/**
 * Checks whether a job currently has an unexpired lease in `scheduled_job_locks`.
 */
export async function getActiveScheduledJobLocks(
  dbInstance: typeof defaultDb = defaultDb,
  nowMs: number = Date.now(),
): Promise<Map<ScheduledJobKey, { ownerId: string; trigger: string; acquiredAt: number; expiresAt: number }>> {
  const rows = await dbInstance.select().from(scheduledJobLocks)
  const active = new Map<ScheduledJobKey, { ownerId: string; trigger: string; acquiredAt: number; expiresAt: number }>()
  for (const row of rows) {
    const expiresAt = row.expiresAt.getTime()
    if (expiresAt > nowMs) {
      active.set(row.jobKey as ScheduledJobKey, {
        ownerId: row.ownerId,
        trigger: row.trigger,
        acquiredAt: row.acquiredAt.getTime(),
        expiresAt,
      })
    }
  }
  return active
}

/**
 * Atomically reconciles interrupted `running` records whose distributed lease no longer exists
 * or has expired into `'abandoned'`, without any read-then-write race against newly started workers.
 *
 * In the same transaction, reconciles BOTH:
 * - `scheduled_job_occurrences` tied to those abandoned runs, AND
 * - any orphaned `running` `scheduled_job_occurrences` whose lease no longer exists or has expired,
 * transitioning them to `'uncertain'` so interrupted runs are quarantined rather than blindly replayed.
 */
export async function reconcileAbandonedRuns(
  dbInstance: typeof defaultDb = defaultDb,
  nowMs: number = Date.now(),
  jobKey?: ScheduledJobKey,
): Promise<number> {
  const nowDate = new Date(nowMs)

  let reconciledCount = 0

  await dbInstance.transaction(async (tx) => {
    const baseConditions = [
      eq(scheduledJobRuns.status, 'running'),
      sql`NOT EXISTS (
        SELECT 1 FROM scheduled_job_locks l
        WHERE l.job_key = ${scheduledJobRuns.jobKey}
          AND l.owner_id = ${scheduledJobRuns.leaseOwnerId}
          AND l.expires_at > ${nowMs}
      )`,
    ]

    if (jobKey) {
      baseConditions.push(eq(scheduledJobRuns.jobKey, jobKey))
    }

    const updatedRuns = await tx
      .update(scheduledJobRuns)
      .set({
        status: 'abandoned',
        finishedAt: nowDate,
        durationMs: sql`MAX(0, ${nowMs} - ${scheduledJobRuns.startedAt})`,
        summarySv: 'Körningen avbröts oväntat innan den hann avslutas (t.ex. timeout eller omstart).',
        errorCode: 'RUN_ABANDONED',
        errorMessage: 'Arbetaren tappade sitt körningslås eller avbröts innan slutförande.',
      })
      .where(and(...baseConditions))
      .returning({ id: scheduledJobRuns.id })

    reconciledCount = updatedRuns.length

    // Quarantine occurrences tied to abandoned runs OR orphaned 'running' occurrences without an active lease
    const occOrphanCondition = sql`NOT EXISTS (
      SELECT 1 FROM scheduled_job_locks l
      WHERE l.job_key = ${scheduledJobOccurrences.jobKey}
        AND l.owner_id = ${scheduledJobOccurrences.activeOwnerId}
        AND l.expires_at > ${nowMs}
    )`

    const occConditions = [eq(scheduledJobOccurrences.status, 'running')]
    if (jobKey) {
      occConditions.push(eq(scheduledJobOccurrences.jobKey, jobKey))
    }
    if (updatedRuns.length > 0) {
      const abandonedIds = updatedRuns.map((r) => r.id)
      occConditions.push(sql`(${inArray(scheduledJobOccurrences.activeRunId, abandonedIds)} OR ${occOrphanCondition})`)
    } else {
      occConditions.push(occOrphanCondition)
    }

    await tx
      .update(scheduledJobOccurrences)
      .set({
        status: 'uncertain',
        lastRunStatus: 'abandoned',
        updatedAt: nowDate,
      })
      .where(and(...occConditions))
  })

  return reconciledCount
}

/**
 * Prunes durable run history older than 90 days (best-effort, non-fatal).
 */
export async function pruneExpiredJobRuns(
  dbInstance: typeof defaultDb = defaultDb,
  nowMs: number = Date.now(),
): Promise<number> {
  const cutoff = new Date(nowMs - SCHEDULED_JOB_HISTORY_RETENTION_MS)
  try {
    const deleted = await dbInstance
      .delete(scheduledJobRuns)
      .where(lt(scheduledJobRuns.startedAt, cutoff))
      .returning({ id: scheduledJobRuns.id })
    return deleted.length
  } catch {
    return 0
  }
}

function parseCountersJson(raw: string | null): Record<string, number | string | boolean | null> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, number | string | boolean | null>)
      : null
  } catch {
    return null
  }
}

export function mapRunRowToRecord(row: typeof scheduledJobRuns.$inferSelect): ScheduledJobRunRecord {
  return {
    id: row.id,
    jobKey: row.jobKey as ScheduledJobKey,
    trigger: row.trigger as ScheduledJobTrigger,
    triggeredBy: row.triggeredBy,
    status: row.status as ScheduledJobStatus,
    startedAt: row.startedAt.getTime(),
    finishedAt: row.finishedAt ? row.finishedAt.getTime() : null,
    durationMs: row.durationMs,
    summarySv: row.summarySv,
    counters: parseCountersJson(row.countersJson),
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
  }
}

export async function listScheduledJobRuns(options?: {
  db?: typeof defaultDb
  jobKey?: ScheduledJobKey
  limit?: number
}): Promise<ScheduledJobRunRecord[]> {
  const dbInstance = options?.db ?? defaultDb
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50))

  const rows = options?.jobKey
    ? await dbInstance
        .select()
        .from(scheduledJobRuns)
        .where(eq(scheduledJobRuns.jobKey, options.jobKey))
        .orderBy(desc(scheduledJobRuns.startedAt))
        .limit(limit)
    : await dbInstance
        .select()
        .from(scheduledJobRuns)
        .orderBy(desc(scheduledJobRuns.startedAt))
        .limit(limit)

  return rows.map(mapRunRowToRecord)
}

type OccurrenceClaimResult =
  | { claimed: true; occurrenceKey: string; occurrenceDate: string }
  | {
      claimed: false
      status: 'skipped' | 'busy' | 'uncertain'
      errorCode: string
      summarySv: string
      occurrenceKey: string
      occurrenceDate: string
    }

type DbExecutor = Pick<typeof defaultDb, 'select' | 'insert' | 'update'>

async function claimCronOccurrence(
  executor: DbExecutor,
  jobKey: ScheduledJobKey,
  runId: string,
  leaseOwnerId: string,
  nowMs: number,
): Promise<OccurrenceClaimResult> {
  const { occurrenceKey, occurrenceDate } = buildScheduledOccurrenceKey(jobKey, nowMs)
  const nowDate = new Date(nowMs)

  const inserted = await executor
    .insert(scheduledJobOccurrences)
    .values({
      id: randomUUID(),
      occurrenceKey,
      jobKey,
      occurrenceDate,
      status: 'running',
      activeRunId: runId,
      activeOwnerId: leaseOwnerId,
      attemptCount: 1,
      lastRunStatus: 'running',
      completedAt: null,
      createdAt: nowDate,
      updatedAt: nowDate,
    })
    .onConflictDoNothing({ target: scheduledJobOccurrences.occurrenceKey })
    .returning({ id: scheduledJobOccurrences.id })

  if (inserted.length > 0) {
    return { claimed: true, occurrenceKey, occurrenceDate }
  }

  const [existing] = await executor
    .select()
    .from(scheduledJobOccurrences)
    .where(eq(scheduledJobOccurrences.occurrenceKey, occurrenceKey))
    .limit(1)

  if (!existing) {
    return {
      claimed: false,
      status: 'busy',
      errorCode: 'OCCURRENCE_CONFLICT',
      summarySv: 'Kunde inte reservera dagens schemalagda körning på grund av samtidig uppdatering.',
      occurrenceKey,
      occurrenceDate,
    }
  }

  if (existing.status === 'completed') {
    return {
      claimed: false,
      status: 'skipped',
      errorCode: 'DUPLICATE_OCCURRENCE',
      summarySv: `Dagens schemalagda körning (${occurrenceDate}) har redan slutförts.`,
      occurrenceKey,
      occurrenceDate,
    }
  }

  if (existing.status === 'uncertain') {
    return {
      claimed: false,
      status: 'uncertain',
      errorCode: 'OCCURRENCE_QUARANTINED',
      summarySv: `Dagens schemalagda körning (${occurrenceDate}) har osäkert utfall och körs inte om automatiskt.`,
      occurrenceKey,
      occurrenceDate,
    }
  }

  if (existing.status === 'running') {
    return {
      claimed: false,
      status: 'busy',
      errorCode: 'OCCURRENCE_IN_PROGRESS',
      summarySv: `Dagens schemalagda körning (${occurrenceDate}) pågår redan.`,
      occurrenceKey,
      occurrenceDate,
    }
  }

  // Safe retry: only a definitively failed occurrence may be atomically reclaimed
  const reclaimed = await executor
    .update(scheduledJobOccurrences)
    .set({
      status: 'running',
      activeRunId: runId,
      activeOwnerId: leaseOwnerId,
      attemptCount: sql`${scheduledJobOccurrences.attemptCount} + 1`,
      lastRunStatus: 'running',
      updatedAt: nowDate,
    })
    .where(
      and(
        eq(scheduledJobOccurrences.occurrenceKey, occurrenceKey),
        eq(scheduledJobOccurrences.status, 'failed'),
      ),
    )
    .returning({ id: scheduledJobOccurrences.id })

  if (reclaimed.length === 0) {
    return {
      claimed: false,
      status: 'busy',
      errorCode: 'OCCURRENCE_CONFLICT',
      summarySv: `En annan arbetare tog över dagens schemalagda körning (${occurrenceDate}).`,
      occurrenceKey,
      occurrenceDate,
    }
  }

  return { claimed: true, occurrenceKey, occurrenceDate }
}

function mapOutcomeToOccurrenceStatus(
  status: ScheduledJobStatus,
  override?: 'completed' | 'failed' | 'uncertain',
): 'completed' | 'failed' | 'uncertain' {
  if (override) return override
  if (status === 'success' || status === 'partial') return 'completed'
  if (status === 'failed' || status === 'skipped' || status === 'busy') return 'failed'
  return 'uncertain'
}

export interface RunScheduledJobOptions {
  jobKey: ScheduledJobKey
  trigger: ScheduledJobTrigger
  triggeredBy?: string | null
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  timeoutMs?: number
  /** Bounded grace period after AbortController fires to let cancelled I/O settle cleanly. */
  abortGraceMs?: number
  leaseTtlMs?: number
  /** Set true to skip the automatic-enablement check (used for manual runs or explicit bypass). */
  ignoreAutoToggle?: boolean
  /** Optional extra secret values to redact from error messages. */
  extraSecrets?: Array<string | undefined | null>
  execute: (ctx: JobExecutionContext) => Promise<JobAdapterOutcome>
}

/**
 * Shared execution wrapper for all five native Vercel Cron jobs and their manual/fallback triggers.
 *
 * Guarantees:
 * - Atomically reconciles expired/interrupted `running` records to `abandoned` (no read-then-write race).
 * - Honors automatic enablement for `cron` triggers (recording a durable `skipped` run).
 * - Coordinates concurrent triggers with an atomic owned lease in `scheduled_job_locks` + in-process guard.
 * - Deduplicates sequential duplicate `cron` invocations per UTC day via `scheduled_job_occurrences`
 *   with safe retry after `failed` and quarantine after `uncertain`/`timeout`/`abandoned`, while
 *   preserving `manual` and `public_fallback` triggers.
 * - Enforces an `AbortController` time budget and retains the lease until timed-out work actually
 *   settles (or lease TTL expires), preventing overlap with runaway background work.
 * - Fences run-history and occurrence finalization so late workers can never overwrite `abandoned` history.
 */
export async function runScheduledJob(options: RunScheduledJobOptions): Promise<RunScheduledJobResult> {
  const dbInstance = options.db ?? defaultDb
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => Date.now())
  const def = getScheduledJobDefinition(options.jobKey)
  const timeoutMs = options.timeoutMs ?? def.timeoutMs
  const abortGraceMs = options.abortGraceMs ?? Math.min(500, Math.max(25, timeoutMs))
  const leaseTtlMs = options.leaseTtlMs ?? def.leaseTtlMs
  const triggeredBy =
    options.triggeredBy ??
    (options.trigger === 'cron' ? 'vercel-cron' : options.trigger === 'public_fallback' ? 'public-merch' : 'admin')

  const startedAt = clock()
  const runId = randomUUID()
  const leaseOwnerId = randomUUID()

  // 1. Atomically reconcile any interrupted runs for this job before evaluating locks/occurrences
  await reconcileAbandonedRuns(dbInstance, startedAt, options.jobKey).catch(() => {})

  // 2. For cron triggers, check automatic enablement before acquiring lease or claiming occurrence
  if (options.trigger === 'cron' && !options.ignoreAutoToggle) {
    const autoEnabled = await isScheduledJobAutoEnabled(options.jobKey, dbInstance)
    if (!autoEnabled) {
      const finishedAt = clock()
      const durationMs = Math.max(0, finishedAt - startedAt)
      const summarySv = `${def.titleSv} är avstängd för automatisk körning.`
      await dbInstance.insert(scheduledJobRuns).values({
        id: runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        triggeredBy,
        status: 'skipped',
        startedAt: new Date(startedAt),
        finishedAt: new Date(finishedAt),
        durationMs,
        summarySv,
        countersJson: null,
        errorCode: 'AUTO_DISABLED',
        errorMessage: null,
        leaseOwnerId: null,
        createdAt: new Date(startedAt),
      })
      return {
        runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        status: 'skipped',
        startedAt,
        finishedAt,
        durationMs,
        summarySv,
        counters: null,
        errorCode: 'AUTO_DISABLED',
        errorMessage: null,
      }
    }
  }

  // 3. Acquire in-process guard (bounded by leaseTtlMs so permanently hung promises cannot
  // block indefinitely beyond lease expiry) + atomic distributed lease
  const inProcessMap = getInProcessLockMap(dbInstance)
  let inProcessAcquired = false
  let dbLockAcquired = false
  let deferLeaseReleaseToBackground = false
  let markFinalizationDone: () => void = () => {}
  const finalizationDone = new Promise<void>((resolve) => {
    markFinalizationDone = resolve
  })

  const existingInProcess = inProcessMap.get(options.jobKey)
  if (!existingInProcess || existingInProcess.expiresAt <= startedAt) {
    inProcessMap.set(options.jobKey, {
      ownerId: leaseOwnerId,
      expiresAt: startedAt + leaseTtlMs,
    })
    inProcessAcquired = true
  }

  try {
    if (inProcessAcquired) {
      dbLockAcquired = await acquireScheduledJobLock(
        dbInstance,
        options.jobKey,
        leaseOwnerId,
        options.trigger,
        startedAt,
        leaseTtlMs,
      )
    }

    if (!inProcessAcquired || !dbLockAcquired) {
      const finishedAt = clock()
      const durationMs = Math.max(0, finishedAt - startedAt)
      const summarySv = `${def.titleSv} pågår redan i en annan körning.`
      await dbInstance.insert(scheduledJobRuns).values({
        id: runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        triggeredBy,
        status: 'busy',
        startedAt: new Date(startedAt),
        finishedAt: new Date(finishedAt),
        durationMs,
        summarySv,
        countersJson: null,
        errorCode: 'JOB_BUSY',
        errorMessage: null,
        leaseOwnerId: null,
        createdAt: new Date(startedAt),
      })
      return {
        runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        status: 'busy',
        startedAt,
        finishedAt,
        durationMs,
        summarySv,
        counters: null,
        errorCode: 'JOB_BUSY',
        errorMessage: null,
      }
    }

    // 4 & 5. Atomically claim daily cron occurrence AND insert the `running` run record
    // in a single write transaction so no interruption can leave an orphaned occurrence.
    let claimedOccurrenceKey: string | null = null
    let rejectedOccurrence: Extract<OccurrenceClaimResult, { claimed: false }> | null = null

    await dbInstance.transaction(async (tx) => {
      if (options.trigger === 'cron') {
        const occ = await claimCronOccurrence(tx, options.jobKey, runId, leaseOwnerId, startedAt)
        if (!occ.claimed) {
          rejectedOccurrence = occ
          const finishedAt = clock()
          const durationMs = Math.max(0, finishedAt - startedAt)
          await tx.insert(scheduledJobRuns).values({
            id: runId,
            jobKey: options.jobKey,
            trigger: options.trigger,
            triggeredBy,
            status: occ.status,
            startedAt: new Date(startedAt),
            finishedAt: new Date(finishedAt),
            durationMs,
            summarySv: occ.summarySv,
            countersJson: JSON.stringify({ occurrenceDate: occ.occurrenceDate }),
            errorCode: occ.errorCode,
            errorMessage: occ.status === 'uncertain' ? occ.summarySv : null,
            leaseOwnerId: null,
            createdAt: new Date(startedAt),
          })
          return
        }
        claimedOccurrenceKey = occ.occurrenceKey
      }

      await tx.insert(scheduledJobRuns).values({
        id: runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        triggeredBy,
        status: 'running',
        startedAt: new Date(startedAt),
        finishedAt: null,
        durationMs: null,
        summarySv: `${def.titleSv} pågår…`,
        countersJson: null,
        errorCode: null,
        errorMessage: null,
        leaseOwnerId,
        createdAt: new Date(startedAt),
      })
    })

    if (rejectedOccurrence) {
      const rejected = rejectedOccurrence as Extract<OccurrenceClaimResult, { claimed: false }>
      const finishedAt = clock()
      const durationMs = Math.max(0, finishedAt - startedAt)
      return {
        runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        status: rejected.status,
        startedAt,
        finishedAt,
        durationMs,
        summarySv: rejected.summarySv,
        counters: { occurrenceDate: rejected.occurrenceDate },
        errorCode: rejected.errorCode,
        errorMessage: rejected.status === 'uncertain' ? rejected.summarySv : null,
      }
    }

    // 6. Execute adapter within cancellable time budget + transactional ownership fencing
    const controller = new AbortController()
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null
    let executionSettled = false

    const assertLeaseActive = async (): Promise<void> => {
      if (controller.signal.aborted) {
        throw new JobOwnershipLostError('JOB_ABORTED', 'Körningen avbröts på grund av tidsgräns.')
      }
      const stillOwned = await isScheduledJobLeaseOwned(dbInstance, options.jobKey, leaseOwnerId, clock())
      if (!stillOwned) {
        throw new JobOwnershipLostError(
          'LEASE_LOST',
          'Körningslåset har löpt ut eller övertagits av en annan arbetare.',
        )
      }
    }

    const runOwnedMutation = async <T>(work: (tx: typeof defaultDb) => Promise<T>): Promise<T> => {
      if (controller.signal.aborted) {
        throw new JobOwnershipLostError('JOB_ABORTED', 'Körningen avbröts på grund av tidsgräns.')
      }
      return dbInstance.transaction(async (tx) => {
        if (controller.signal.aborted) {
          throw new JobOwnershipLostError('JOB_ABORTED', 'Körningen avbröts på grund av tidsgräns.')
        }
        const txNowDate = new Date(clock())
        // First statement inside tx acquires SQLite's write lock and atomically verifies
        // active, unexpired lease ownership at the exact database mutation boundary.
        const owned = await tx
          .update(scheduledJobLocks)
          .set({ updatedAt: txNowDate })
          .where(
            and(
              eq(scheduledJobLocks.jobKey, options.jobKey),
              eq(scheduledJobLocks.ownerId, leaseOwnerId),
              gt(scheduledJobLocks.expiresAt, txNowDate),
            ),
          )
          .returning({ jobKey: scheduledJobLocks.jobKey })

        if (owned.length === 0) {
          throw new JobOwnershipLostError(
            'LEASE_LOST',
            'Körningslåset har löpt ut eller övertagits av en annan arbetare.',
          )
        }
        return work(tx as unknown as typeof defaultDb)
      })
    }

    const executePromise = Promise.resolve().then(() =>
      options.execute({
        db: dbInstance,
        runId,
        leaseOwnerId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        triggeredBy,
        signal: controller.signal,
        nowMs: clock,
        env,
        assertLeaseActive,
        runOwnedMutation,
      }),
    )

    const trackedExecutePromise = executePromise.finally(() => {
      executionSettled = true
    })
    // Prevent unhandled rejection if timeoutPromise wins the race
    trackedExecutePromise.catch(() => {})

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort()
        reject(new JobTimeoutError(timeoutMs))
      }, timeoutMs)
    })

    let outcome: Omit<JobAdapterOutcome, 'status'> & { status: Exclude<ScheduledJobStatus, 'running'> }
    try {
      outcome = await Promise.race([trackedExecutePromise, timeoutPromise])
    } catch (err: unknown) {
      const secrets = [env.YOUTUBE_API_KEY, env.CRON_SECRET, ...(options.extraSecrets ?? [])]
      const sanitized = sanitizeJobErrorMessage(err, secrets)

      if (err instanceof JobTimeoutError) {
        // Give cancelled I/O a short bounded grace window to exit cleanly
        if (!executionSettled && abortGraceMs > 0) {
          await Promise.race([
            trackedExecutePromise.catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, abortGraceMs)),
          ])
        }
        // CRITICAL (H1): If underlying work is STILL running after timeout + grace,
        // retain the lease until BOTH timeout finalization AND the background promise settle
        // (or lease TTL expires), so background settlement can never release the lease
        // before timeout finalization commits.
        if (!executionSettled) {
          deferLeaseReleaseToBackground = true
          Promise.allSettled([trackedExecutePromise, finalizationDone])
            .then(() => {
              if (inProcessMap.get(options.jobKey)?.ownerId === leaseOwnerId) {
                inProcessMap.delete(options.jobKey)
              }
              return releaseScheduledJobLock(dbInstance, options.jobKey, leaseOwnerId)
            })
            .catch(() => {})
        }
        outcome = {
          status: 'timeout',
          summarySv: `${def.titleSv} avbröts efter tidsgränsen (${Math.round(timeoutMs / 1000)} s).`,
          errorCode: 'JOB_TIMEOUT',
          errorMessage: sanitized,
        }
      } else if (err instanceof JobOwnershipLostError) {
        outcome = {
          status: err.code === 'JOB_ABORTED' ? 'timeout' : 'abandoned',
          summarySv:
            err.code === 'JOB_ABORTED'
              ? `${def.titleSv} avbröts efter tidsgränsen (${Math.round(timeoutMs / 1000)} s).`
              : `${def.titleSv} tappade sitt körningslås innan slutförande.`,
          errorCode: err.code,
          errorMessage: sanitized,
        }
      } else {
        const isAbort =
          controller.signal.aborted && err instanceof Error && err.name === 'AbortError'
        outcome = {
          status: isAbort ? 'timeout' : 'failed',
          summarySv: isAbort
            ? `${def.titleSv} avbröts efter tidsgränsen (${Math.round(timeoutMs / 1000)} s).`
            : `${def.titleSv} misslyckades.`,
          errorCode: isAbort ? 'JOB_TIMEOUT' : 'UNHANDLED_ERROR',
          errorMessage: sanitized,
        }
      }
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle)
    }

    const finishedAt = clock()
    const finishedDate = new Date(finishedAt)
    const durationMs = Math.max(0, finishedAt - startedAt)
    const secrets = [
      env.YOUTUBE_API_KEY,
      env.CRON_SECRET,
      env.FB_PAGE_ACCESS_TOKEN,
      env.SOCIAL_WEBHOOK_URL,
      env.TURSO_AUTH_TOKEN,
      env.DISCORD_WEBHOOK_URL,
      ...(options.extraSecrets ?? []),
    ]
    const safeSummarySv = sanitizeJobErrorMessage(outcome.summarySv, secrets)
    const safeErrorMessage = outcome.errorMessage
      ? sanitizeJobErrorMessage(outcome.errorMessage, secrets)
      : null
    const safeCounters = sanitizeJobCounters(outcome.counters, secrets)
    const countersJson = safeCounters ? JSON.stringify(safeCounters) : null

    // 7 & 8. Atomic, lease-fenced finalization of BOTH `scheduled_job_runs` AND
    // `scheduled_job_occurrences` inside a single write transaction.
    // A late or displaced worker can NEVER finalize after lease takeover or overwrite `abandoned` history.
    let finalized = false
    await dbInstance.transaction(async (tx) => {
      const requireUnexpiredLease = outcome.status !== 'abandoned'
      const leasePredicate = requireUnexpiredLease
        ? sql`EXISTS (
            SELECT 1 FROM scheduled_job_locks l
            WHERE l.job_key = ${options.jobKey}
              AND l.owner_id = ${leaseOwnerId}
              AND l.expires_at > ${finishedAt}
          )`
        : sql`1 = 1`

      const finalizedRows = await tx
        .update(scheduledJobRuns)
        .set({
          status: outcome.status,
          finishedAt: finishedDate,
          durationMs,
          summarySv: safeSummarySv,
          countersJson,
          errorCode: outcome.errorCode ?? null,
          errorMessage: safeErrorMessage,
        })
        .where(
          and(
            eq(scheduledJobRuns.id, runId),
            eq(scheduledJobRuns.leaseOwnerId, leaseOwnerId),
            eq(scheduledJobRuns.status, 'running'),
            leasePredicate,
          ),
        )
        .returning({ id: scheduledJobRuns.id })

      if (finalizedRows.length === 0) {
        finalized = false
        return
      }

      finalized = true

      if (claimedOccurrenceKey) {
        const nextOccStatus = mapOutcomeToOccurrenceStatus(outcome.status, outcome.occurrenceOutcome)
        await tx
          .update(scheduledJobOccurrences)
          .set({
            status: nextOccStatus,
            lastRunStatus: outcome.status,
            completedAt: nextOccStatus === 'completed' ? finishedDate : null,
            updatedAt: finishedDate,
          })
          .where(
            and(
              eq(scheduledJobOccurrences.occurrenceKey, claimedOccurrenceKey),
              eq(scheduledJobOccurrences.activeRunId, runId),
              eq(scheduledJobOccurrences.activeOwnerId, leaseOwnerId),
              eq(scheduledJobOccurrences.status, 'running'),
            ),
          )
      }
    })

    if (!finalized) {
      // Run was already reconciled to 'abandoned' or lease was taken over before finalization
      return {
        runId,
        jobKey: options.jobKey,
        trigger: options.trigger,
        status: 'abandoned',
        startedAt,
        finishedAt,
        durationMs,
        summarySv: 'Körningen markerades som avbruten eller tappade sitt lås innan resultatet hann sparas.',
        counters: safeCounters,
        errorCode: 'RUN_ABANDONED_LATE_COMPLETION',
        errorMessage: 'Sent avslut från arbetare ignorerades för att bevara körhistorik och ägarskap.',
      }
    }

    // 9. Best-effort 90-day retention cleanup
    await pruneExpiredJobRuns(dbInstance, finishedAt)

    return {
      runId,
      jobKey: options.jobKey,
      trigger: options.trigger,
      status: outcome.status,
      startedAt,
      finishedAt,
      durationMs,
      summarySv: safeSummarySv,
      counters: safeCounters,
      errorCode: outcome.errorCode ?? null,
      errorMessage: safeErrorMessage,
      retryAfterMs: outcome.retryAfterMs,
      data: outcome.data,
    }
  } finally {
    markFinalizationDone()
    if (!deferLeaseReleaseToBackground) {
      if (dbLockAcquired) {
        await releaseScheduledJobLock(dbInstance, options.jobKey, leaseOwnerId)
      }
      if (inProcessAcquired && inProcessMap.get(options.jobKey)?.ownerId === leaseOwnerId) {
        inProcessMap.delete(options.jobKey)
      }
    }
  }
}

/**
 * Computes an honest HTTP status code for native Vercel Cron responses so failures and timeouts
 * are never hidden behind HTTP 200.
 */
export function getCronResponseStatusCode(result: RunScheduledJobResult): 200 | 500 | 504 {
  if (result.status === 'timeout') return 504
  if (result.status === 'failed' || result.status === 'uncertain' || result.status === 'abandoned') return 500
  return 200
}
