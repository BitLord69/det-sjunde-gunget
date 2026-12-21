import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import { reorderGalleryCategories } from '../../../../utils/mediaCategories'
import { ContentBadRequestError, ContentConflictError, ContentNotFoundError } from '../../../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../../../utils/optimisticConcurrency'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  try {
    const categories = await reorderGalleryCategories(db, body?.orderedIds, undefined, body?.expectedVersions)
    return { success: true, categories }
  } catch (err) {
    if (err instanceof ContentBadRequestError || err instanceof InvalidConcurrencyTokenError) {
      throw createError({ statusCode: 400, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    if (err instanceof ContentConflictError) {
      throw createError({ statusCode: 409, message: err.message })
    }
    throw err
  }
})
