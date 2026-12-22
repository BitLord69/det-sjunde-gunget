import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import { replaceGalleryItemGigLinks } from '../../../../utils/gigMediaLinks'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
} from '../../../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../../../utils/optimisticConcurrency'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const id = getRouterParam(event, 'id')?.trim()
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Bild-ID saknas.' })
  }

  const body = await readBody(event)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createError({ statusCode: 400, statusMessage: 'Ogiltig förfrågan.' })
  }

  const payload = body as Record<string, unknown>
  if (!Array.isArray(payload.gigIds)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Fältet gigIds måste skickas som en lista.',
    })
  }

  try {
    const result = await replaceGalleryItemGigLinks(db, {
      galleryItemId: id,
      gigIds: payload.gigIds,
      expectedUpdatedAt: payload.expectedUpdatedAt,
    })

    return {
      success: true,
      galleryItemId: result.galleryItemId,
      gigIds: result.gigIds,
      updatedAt: result.updatedAt.toISOString(),
    }
  } catch (err) {
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, statusMessage: err.message })
    }
    if (err instanceof ContentConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: err.message,
        data: { code: 'CONFLICT', currentUpdatedAt: err.currentUpdatedAt },
      })
    }
    if (err instanceof ContentBadRequestError || err instanceof InvalidConcurrencyTokenError) {
      throw createError({ statusCode: 400, statusMessage: err.message })
    }
    throw err
  }
})
