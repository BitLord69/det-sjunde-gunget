import { requireAdminAuth } from '../../../../utils/auth'
import { sanitizeYouTubeError, syncYouTubeStatistics } from '../../../../utils/youtubeStatsSync'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  try {
    const result = await syncYouTubeStatistics({ trigger: 'manual' })

    if (result.status === 'cooldown') {
      const retryAfterSeconds = Math.max(1, Math.ceil((result.retryAfterMs ?? 1000) / 1000))
      setResponseHeader(event, 'Retry-After', retryAfterSeconds)
      throw createError({
        statusCode: 429,
        statusMessage: 'Too Many Requests',
        message: result.messageSv,
        data: {
          code: 'COOLDOWN_ACTIVE',
          retryAfterMs: result.retryAfterMs,
        },
      })
    }

    if (result.status === 'in_progress') {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: result.messageSv,
        data: {
          code: 'SYNC_IN_PROGRESS',
        },
      })
    }

    return {
      success: result.status === 'updated' || result.status === 'partial',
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
