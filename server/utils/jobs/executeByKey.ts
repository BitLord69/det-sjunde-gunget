import type { db as defaultDb } from '../../db/client'
import { runDiscordReportsJob } from './adapters/discordReports'
import { runMerchSyncJob } from './adapters/merch'
import { runMilestonesJob } from './adapters/milestones'
import { runYouTubeStatsJob } from './adapters/youtubeStats'
import { runYouTubeVideosJob } from './adapters/youtubeVideos'
import type { RunScheduledJobResult, ScheduledJobKey, ScheduledJobTrigger } from './types'

export async function executeScheduledJobByKey(
  jobKey: ScheduledJobKey,
  options?: {
    trigger?: ScheduledJobTrigger
    triggeredBy?: string | null
    db?: typeof defaultDb
    env?: NodeJS.ProcessEnv
    clock?: () => number
  },
): Promise<RunScheduledJobResult> {
  const trigger = options?.trigger ?? 'manual'
  const common = {
    trigger,
    triggeredBy: options?.triggeredBy,
    db: options?.db,
    env: options?.env,
    clock: options?.clock,
  }

  switch (jobKey) {
    case 'sync-merch':
      return runMerchSyncJob(common)
    case 'sync-youtube-videos':
      return runYouTubeVideosJob({ ...common, force: trigger === 'manual' })
    case 'sync-youtube-stats':
      return runYouTubeStatsJob(common)
    case 'dispatch-reports':
      return runDiscordReportsJob({ ...common, forceSend: trigger === 'manual' })
    case 'evaluate-milestones':
      return runMilestonesJob(common)
  }
}
