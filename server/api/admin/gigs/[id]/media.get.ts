import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import { getAdminGigMedia } from '../../../../utils/gigMediaLinks'
import { ContentNotFoundError } from '../../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const id = getRouterParam(event, 'id')?.trim()
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Spelnings-ID saknas.' })
  }

  try {
    return await getAdminGigMedia(db, id)
  } catch (err) {
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, statusMessage: err.message })
    }
    throw err
  }
})
