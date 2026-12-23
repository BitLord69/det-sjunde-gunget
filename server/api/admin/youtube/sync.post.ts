import { requireAdminAuth } from '../../../utils/auth'
import { sanitizeJobErrorMessage } from '../../../utils/jobs/auth'
import { runYouTubeVideosJob } from '../../../utils/jobs/adapters/youtubeVideos'
import { getServerErrorMessage } from '../../../utils/error-message'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  try {
    const run = await runYouTubeVideosJob({
      trigger: 'manual',
      triggeredBy: admin.username || admin.name || admin.id,
      force: true,
    })

    if (run.status === 'busy') {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: run.summarySv,
        data: { code: 'JOB_BUSY' },
      })
    }

    if (
      run.status === 'failed' ||
      run.status === 'timeout' ||
      run.status === 'abandoned' ||
      run.status === 'uncertain'
    ) {
      throw createError({
        statusCode: run.status === 'timeout' ? 504 : 500,
        statusMessage: 'YouTube Sync Error',
        message: sanitizeJobErrorMessage(run.errorMessage || run.summarySv),
        data: { code: run.errorCode || run.status.toUpperCase() },
      })
    }

    const raw = (run.data && typeof run.data === 'object' ? run.data : {}) as {
      success?: boolean
      skipped?: boolean
      partial?: boolean
      addedCount?: number
      totalFound?: number
      channelId?: string
      socialPublishedCount?: number
      socialFailedCount?: number
      socialFailures?: Array<{ videoId: string; reason: string }>
      lastSyncedAt?: number
    }

    const safeSocialFailures = Array.isArray(raw.socialFailures)
      ? raw.socialFailures.map((f) => ({
          videoId: f.videoId,
          reason: sanitizeJobErrorMessage(f.reason),
        }))
      : []

    return {
      success: raw.success ?? true,
      skipped: Boolean(raw.skipped),
      partial: Boolean(raw.partial),
      runId: run.runId,
      status: run.status,
      addedCount: typeof raw.addedCount === 'number' ? raw.addedCount : 0,
      syncedCount: typeof raw.addedCount === 'number' ? raw.addedCount : 0,
      totalFound: typeof raw.totalFound === 'number' ? raw.totalFound : 0,
      channelId: raw.channelId,
      socialPublishedCount: typeof raw.socialPublishedCount === 'number' ? raw.socialPublishedCount : 0,
      socialFailedCount: typeof raw.socialFailedCount === 'number' ? raw.socialFailedCount : 0,
      socialFailures: safeSocialFailures,
      lastSyncedAt: raw.lastSyncedAt ?? run.finishedAt,
    }
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'statusCode' in err) {
      throw err
    }
    throw createError({
      statusCode: 500,
      statusMessage: 'YouTube Sync Error',
      message: sanitizeJobErrorMessage(getServerErrorMessage(err, 'Ett fel uppstod vid synkning från YouTube')),
    })
  }
})
