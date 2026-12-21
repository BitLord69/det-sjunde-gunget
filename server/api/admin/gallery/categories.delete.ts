import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { deleteGalleryCategorySafely } from '../../../utils/mediaCategories'
import { ContentBadRequestError, ContentConflictError } from '../../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../../utils/optimisticConcurrency'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body?.id || typeof body.id !== 'string') {
    throw createError({ statusCode: 400, message: 'Kategori-ID krävs.' })
  }

  try {
    const result = await deleteGalleryCategorySafely(db, body.id, undefined, body.expectedUpdatedAt)
    return {
      success: true,
      deleted: result.deleted,
      clearedItemCount: result.clearedItemCount,
    }
  } catch (err) {
    if (err instanceof ContentBadRequestError || err instanceof InvalidConcurrencyTokenError) {
      throw createError({ statusCode: 400, message: err.message })
    }
    if (err instanceof ContentConflictError) {
      throw createError({ statusCode: 409, message: err.message })
    }
    throw err
  }
})
