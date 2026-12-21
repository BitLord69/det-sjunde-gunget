import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import { reorderGalleryCategories } from '../../../../utils/mediaCategories'
import { ContentBadRequestError, ContentNotFoundError } from '../../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  try {
    const categories = await reorderGalleryCategories(db, body?.orderedIds)
    return { success: true, categories }
  } catch (err) {
    if (err instanceof ContentBadRequestError) {
      throw createError({ statusCode: 400, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    throw err
  }
})
