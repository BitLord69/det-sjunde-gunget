import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { saveGalleryCategory } from '../../../utils/mediaCategories'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
} from '../../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../../utils/optimisticConcurrency'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, message: 'Ogiltig förfrågan.' })
  }

  try {
    const result = await saveGalleryCategory(db, {
      id: body.id ? String(body.id) : undefined,
      nameSv: body.nameSv,
      nameEn: body.nameEn,
      slug: body.slug,
      sortOrder: body.sortOrder,
      expectedUpdatedAt: body.expectedUpdatedAt,
    })

    return {
      success: true,
      updated: result.updated,
      category: result.category,
    }
  } catch (err) {
    if (err instanceof InvalidConcurrencyTokenError || err instanceof ContentBadRequestError) {
      throw createError({ statusCode: 400, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    if (err instanceof ContentConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: err.message,
        data: { code: err.code, currentUpdatedAt: err.currentUpdatedAt },
      })
    }
    throw err
  }
})
