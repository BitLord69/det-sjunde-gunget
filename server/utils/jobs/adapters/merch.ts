import type { db as defaultDb } from '../../../db/client'
import { syncMerchFromSpreadshop, type SyncMerchOptions, type SyncResult } from '../../merchSync'
import { runScheduledJob } from '../runner'
import type { JobAdapterOutcome, RunScheduledJobResult, ScheduledJobTrigger } from '../types'

export function mapMerchSyncResultToOutcome(result: SyncResult): JobAdapterOutcome {
  const counters = {
    totalItems: result.totalItems,
    upsertedCount: result.upsertedCount,
    deactivatedCount: result.deactivatedCount,
    deactivationSkipped: Boolean(result.deactivationSkipped),
    completenessVerified: result.completenessVerified,
    malformedCount: result.malformedCount,
    duplicateIdCount: result.duplicateIdCount,
    writeFailures: result.writeFailures,
    cleanupErrors: result.cleanupErrors,
  }

  if (!result.success) {
    return {
      status: 'failed',
      summarySv: result.error || 'Merch-synkroniseringen misslyckades.',
      counters,
      errorCode: 'MERCH_SYNC_FAILED',
      errorMessage: result.error || 'Merch-synkroniseringen misslyckades.',
      data: result,
    }
  }

  if (result.partial) {
    return {
      status: 'partial',
      summarySv:
        result.warning ||
        `Merch-synk delvis klar (${result.upsertedCount} sparade, ${result.writeFailures} fel).`,
      counters,
      errorCode: result.deactivationSkipped
        ? 'COMPLETENESS_UNCONFIRMED'
        : result.writeFailures > 0 || result.cleanupErrors > 0
          ? 'PARTIAL_WRITE'
          : 'FEED_ANOMALIES',
      errorMessage: result.warning || null,
      data: result,
    }
  }

  return {
    status: 'success',
    summarySv: `Synkade ${result.upsertedCount} merch-artiklar (${result.deactivatedCount} inaktiverade).`,
    counters,
    data: result,
  }
}

export async function runMerchSyncJob(options?: {
  trigger?: ScheduledJobTrigger
  triggeredBy?: string | null
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  syncOptions?: Omit<SyncMerchOptions, 'db' | 'signal' | 'clock'>
}): Promise<RunScheduledJobResult> {
  return runScheduledJob({
    jobKey: 'sync-merch',
    trigger: options?.trigger ?? 'cron',
    triggeredBy: options?.triggeredBy,
    db: options?.db,
    env: options?.env,
    clock: options?.clock,
    execute: async (ctx) => {
      const result = await syncMerchFromSpreadshop({
        ...options?.syncOptions,
        db: ctx.db,
        signal: ctx.signal,
        clock: ctx.nowMs,
        assertActive: ctx.assertLeaseActive,
        runOwnedWrite: ctx.runOwnedMutation,
      })
      return mapMerchSyncResultToOutcome(result)
    },
  })
}
