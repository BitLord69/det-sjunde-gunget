import type { db as defaultDb } from '../../../db/client'
import {
  syncYouTubeStatistics,
  type SyncYouTubeStatisticsOptions,
  type YouTubeStatsSyncSummary,
} from '../../youtubeStatsSync'
import { isScheduledJobAutoEnabled } from '../registry'
import { runScheduledJob } from '../runner'
import type { JobAdapterOutcome, RunScheduledJobResult, ScheduledJobTrigger } from '../types'

export function mapYouTubeStatsSummaryToOutcome(summary: YouTubeStatsSyncSummary): JobAdapterOutcome {
  const counters = {
    updatedCount: summary.updatedCount,
    unavailableCount: summary.unavailableCount,
    failedCount: summary.failedCount,
    totalEligible: summary.totalEligible,
    batchCount: summary.batchCount,
    channelUpdated: summary.channelUpdated,
  }

  switch (summary.status) {
    case 'updated':
      return {
        status: 'success',
        summarySv: summary.messageSv,
        counters,
        data: summary,
      }
    case 'partial':
      return {
        status: 'partial',
        summarySv: summary.messageSv,
        counters,
        errorCode: summary.errorCode,
        errorMessage: summary.messageSv,
        data: summary,
      }
    case 'missing_api_key':
      return {
        status: 'skipped',
        summarySv: summary.messageSv,
        counters,
        errorCode: 'MISSING_API_KEY',
        data: summary,
      }
    case 'disabled_cleanup':
      return {
        status: 'skipped',
        occurrenceOutcome: 'completed',
        summarySv: summary.messageSv,
        counters: {
          ...counters,
          autoDisabled: true,
          retentionCleanupRan: true,
          clearedVideoCount: summary.clearedVideoCount ?? 0,
          clearedChannelStats: Boolean(summary.clearedChannelStats),
        },
        errorCode: 'AUTO_DISABLED_RETENTION_CLEANED',
        data: summary,
      }
    case 'in_progress':
      return {
        status: 'busy',
        summarySv: summary.messageSv,
        counters,
        errorCode: 'SYNC_IN_PROGRESS',
        data: summary,
      }
    case 'cooldown':
      return {
        status: 'skipped',
        summarySv: summary.messageSv,
        counters,
        errorCode: 'COOLDOWN_ACTIVE',
        retryAfterMs: summary.retryAfterMs,
        data: summary,
      }
    case 'quota_exceeded':
    case 'invalid_api_key':
    case 'failed':
      return {
        status: 'failed',
        summarySv: summary.messageSv,
        counters,
        errorCode: summary.errorCode || summary.status.toUpperCase(),
        errorMessage: summary.messageSv,
        data: summary,
      }
  }
}

export async function runYouTubeStatsJob(options?: {
  trigger?: ScheduledJobTrigger
  triggeredBy?: string | null
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  syncOptions?: Omit<SyncYouTubeStatisticsOptions, 'db' | 'env' | 'clock' | 'trigger'>
}): Promise<RunScheduledJobResult> {
  const trigger = options?.trigger ?? 'cron'
  return runScheduledJob({
    jobKey: 'sync-youtube-stats',
    trigger,
    triggeredBy: options?.triggeredBy,
    db: options?.db,
    env: options?.env,
    clock: options?.clock,
    // Always enter execute() on cron so 30-day retention cleanup still runs under
    // ownership fencing even when automatic YouTube API collection is disabled (H5).
    ignoreAutoToggle: true,
    execute: async (ctx) => {
      const autoEnabled =
        trigger !== 'cron' ? true : await isScheduledJobAutoEnabled('sync-youtube-stats', ctx.db)

      const summary = await syncYouTubeStatistics({
        ...options?.syncOptions,
        db: ctx.db,
        env: ctx.env,
        clock: ctx.nowMs,
        signal: ctx.signal,
        trigger: trigger === 'manual' ? 'manual' : 'cron',
        retentionCleanupOnly: !autoEnabled,
      })
      return mapYouTubeStatsSummaryToOutcome(summary)
    },
  })
}
