import type { db as defaultDb } from '../../db/client'
import { sanitizeJobErrorMessage } from './auth'
import { executeScheduledJobByKey } from './executeByKey'
import { SCHEDULED_JOBS } from './registry'
import { getCronResponseStatusCode } from './runner'
import type { RunScheduledJobResult, ScheduledJobKey } from './types'

export interface LegacyDailySyncResult {
  job: 'daily-sync'
  deprecated: true
  httpStatus: 200 | 500 | 504
  timestamp: string
  results: Record<
    ScheduledJobKey,
    {
      runId: string | null
      status: RunScheduledJobResult['status']
      durationMs: number
      summarySv: string
      counters: RunScheduledJobResult['counters']
      errorCode: string | null
      errorMessage: string | null
    }
  >
}

/**
 * Temporary cutover compatibility runner for `/api/cron/daily-sync`.
 * Delegates each job through the shared execution runner, atomic leases, and daily
 * `scheduled_job_occurrences` deduplication. Isolates unexpected per-job exceptions
 * so remaining jobs continue, returning sanitized failure summaries and honest HTTP status.
 */
export async function runLegacyDailySyncCompatibility(options?: {
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  executeJobImpl?: (
    jobKey: ScheduledJobKey,
  ) => Promise<RunScheduledJobResult>
}): Promise<LegacyDailySyncResult> {
  const env = options?.env ?? process.env
  const clock = options?.clock ?? (() => Date.now())
  const secrets = [
    env.YOUTUBE_API_KEY,
    env.CRON_SECRET,
    env.FB_PAGE_ACCESS_TOKEN,
    env.SOCIAL_WEBHOOK_URL,
    env.TURSO_AUTH_TOKEN,
    env.DISCORD_WEBHOOK_URL,
  ]
  const executeJob =
    options?.executeJobImpl ??
    ((jobKey: ScheduledJobKey) =>
      executeScheduledJobByKey(jobKey, {
        trigger: 'cron',
        triggeredBy: 'legacy-daily-sync',
        db: options?.db,
        env,
        clock,
      }))

  const results = {} as LegacyDailySyncResult['results']
  let httpStatus: 200 | 500 | 504 = 200

  for (const def of SCHEDULED_JOBS) {
    const startedAt = clock()
    try {
      const run = await executeJob(def.key)
      const statusCode = getCronResponseStatusCode(run)
      if (statusCode === 504) {
        httpStatus = 504
      } else if (statusCode === 500 && httpStatus !== 504) {
        httpStatus = 500
      }
      results[def.key] = {
        runId: run.runId,
        status: run.status,
        durationMs: run.durationMs,
        summarySv: sanitizeJobErrorMessage(run.summarySv, secrets),
        counters: run.counters,
        errorCode: run.errorCode,
        errorMessage: run.errorMessage ? sanitizeJobErrorMessage(run.errorMessage, secrets) : null,
      }
    } catch (err: unknown) {
      if (httpStatus !== 504) {
        httpStatus = 500
      }
      const safeError = sanitizeJobErrorMessage(err, secrets)
      results[def.key] = {
        runId: null,
        status: 'failed',
        durationMs: Math.max(0, clock() - startedAt),
        summarySv: `${def.titleSv} misslyckades oväntat under legacy-körning.`,
        counters: null,
        errorCode: 'LEGACY_RUNNER_EXCEPTION',
        errorMessage: safeError,
      }
    }
  }

  return {
    job: 'daily-sync',
    deprecated: true,
    httpStatus,
    timestamp: new Date(clock()).toISOString(),
    results,
  }
}
