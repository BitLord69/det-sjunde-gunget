import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import { deleteGalleryItemWithMedia } from '../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.id) {
    throw createError({ statusCode: 400, message: 'ID is required' })
  }

  await deleteGalleryItemWithMedia(db, String(body.id))

  return { success: true, deleted: body.id }
})
