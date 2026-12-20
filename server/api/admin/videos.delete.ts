import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import { deleteVideoWithMedia } from '../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Video-ID krävs för borttagning',
    })
  }

  await deleteVideoWithMedia(db, String(body.id))

  return { success: true }
})
