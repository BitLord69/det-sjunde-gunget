import { requireAdminAuth } from '../../../utils/auth'
import { syncYouTubeVideos } from '../../../utils/youtubeSync'
import { getServerErrorMessage } from '../../../utils/error-message'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  try {
    const result = await syncYouTubeVideos({ force: true })
    return {
      ...result,
      syncedCount: result.addedCount,
    }
  } catch (err: unknown) {
    throw createError({
      statusCode: 500,
      statusMessage: 'YouTube Sync Error',
      message: getServerErrorMessage(err, 'Ett fel uppstod vid synkning från YouTube'),
    })
  }
})
