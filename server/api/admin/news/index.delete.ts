import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { deleteNewsPostWithMedia } from '../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const query = getQuery(event)
  let id = typeof query.id === 'string' ? query.id.trim() : ''

  if (!id) {
    const body = await readBody(event).catch(() => ({}))
    if (body && typeof body.id === 'string') {
      id = body.id.trim()
    }
  }

  if (!id) {
    throw createError({ statusCode: 400, message: 'News post ID is required' })
  }

  await deleteNewsPostWithMedia(db, id)

  return { success: true, id }
})
