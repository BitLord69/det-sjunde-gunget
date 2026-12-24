import type { db as defaultDb } from '../../../db/client'
import { syncYouTubeVideos, type SyncYouTubeVideosOptions } from '../../youtubeSync'
import { runScheduledJob } from '../runner'
import type { JobAdapterOutcome, RunScheduledJobResult, ScheduledJobTrigger } from '../types'

export async function runYouTubeVideosJob(options?: {
  trigger?: ScheduledJobTrigger
  triggeredBy?: string | null
  force?: boolean
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  syncOptions?: Omit<SyncYouTubeVideosOptions, 'db' | 'signal' | 'clock' | 'force'>
}): Promise<RunScheduledJobResult> {
  const trigger = options?.trigger ?? 'cron'
  const force = options?.force ?? trigger === 'manual'

  return runScheduledJob({
    jobKey: 'sync-youtube-videos',
    trigger,
    triggeredBy: options?.triggeredBy,
    db: options?.db,
    env: options?.env,
    clock: options?.clock,
    ignoreAutoToggle: force,
    execute: async (ctx): Promise<JobAdapterOutcome> => {
      const result = await syncYouTubeVideos({
        ...options?.syncOptions,
        force,
        db: ctx.db,
        env: options?.env,
        signal: ctx.signal,
        clock: ctx.nowMs,
        assertActive: ctx.assertLeaseActive,
        runOwnedWrite: ctx.runOwnedMutation,
      })

      const counters = {
        addedCount: result.addedCount,
        totalFound: result.totalFound,
        socialPublishedCount: result.socialPublishedCount ?? 0,
        socialFailedCount: result.socialFailedCount ?? 0,
        discoverySource: 'discoverySource' in result ? (result.discoverySource ?? null) : null,
      }

      if (result.skipped) {
        return {
          status: 'skipped',
          summarySv: result.message || 'Automatisk YouTube-import är avstängd i inställningarna.',
          counters,
          errorCode: 'AUTO_DISABLED',
          data: result,
        }
      }

      if (result.partial) {
        const failureText = (result.socialFailures ?? [])
          .map((f) => `${f.videoId}: ${f.reason}`)
          .join(' | ')
        return {
          status: 'partial',
          summarySv: `Importerade ${result.addedCount} nya videor, men ${result.socialFailedCount} sociala utskick misslyckades (videorna är sparade och skickas inte om automatiskt).`,
          counters,
          errorCode: 'SOCIAL_PUBLISH_PARTIAL',
          errorMessage: failureText || 'Ett eller flera sociala utskick misslyckades.',
          data: result,
        }
      }

      const summarySv =
        result.addedCount > 0
          ? `Importerade ${result.addedCount} nya videor från YouTube (${result.totalFound} i flödet).`
          : `Inga nya YouTube-videor att importera (${result.totalFound} kontrollerade).`

      return {
        status: 'success',
        summarySv,
        counters,
        data: result,
      }
    },
  })
}
