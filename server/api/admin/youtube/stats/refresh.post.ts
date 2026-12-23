import { requireAdminAuth } from '../../../../utils/auth'
import { runYouTubeStatsJob } from '../../../../utils/jobs/adapters/youtubeStats'
import { sanitizeYouTubeError, type YouTubeStatsSyncSummary } from '../../../../utils/youtubeStatsSync'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  try {
    const run = await runYouTubeStatsJob({
      trigger: 'manual',
      triggeredBy: admin.username || admin.name || admin.id,
    })

    if (run.errorCode === 'COOLDOWN_ACTIVE') {
      const retryAfterSeconds = Math.max(1, Math.ceil((run.retryAfterMs ?? 1000) / 1000))
      setResponseHeader(event, 'Retry-After', retryAfterSeconds)
      throw createError({
        statusCode: 429,
        statusMessage: 'Too Many Requests',
        message: run.summarySv,
        data: {
          code: 'COOLDOWN_ACTIVE',
          retryAfterMs: run.retryAfterMs,
        },
      })
    }

    if (run.status === 'busy') {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: run.summarySv,
        data: {
          code: 'SYNC_IN_PROGRESS',
        },
      })
    }

    const result = run.data as YouTubeStatsSyncSummary | undefined

    return {
      success: run.status === 'success' || run.status === 'partial',
      runId: run.runId,
      result,
    }
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'statusCode' in err) {
      throw err
    }
    throw createError({
      statusCode: 500,
      statusMessage: 'YouTube Statistics Sync Error',
      message: sanitizeYouTubeError(err, process.env.YOUTUBE_API_KEY),
    })
  }
})
