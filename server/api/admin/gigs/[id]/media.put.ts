import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import { replaceGigMediaLinks } from '../../../../utils/gigMediaLinks'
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
    throw createError({ statusCode: 400, statusMessage: 'Spelnings-ID saknas.' })
  }

  const body = await readBody(event)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createError({ statusCode: 400, statusMessage: 'Ogiltig förfrågan.' })
  }

  const payload = body as Record<string, unknown>
  if (!Array.isArray(payload.galleryItemIds) || !Array.isArray(payload.videoIds)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Både galleryItemIds och videoIds måste skickas som listor.',
    })
  }

  try {
    const result = await replaceGigMediaLinks(db, {
      gigId: id,
      galleryItemIds: payload.galleryItemIds,
      videoIds: payload.videoIds,
      expectedUpdatedAt: payload.expectedUpdatedAt,
    })

    return {
      success: true,
      gigId: result.gigId,
      photoCount: result.photoCount,
      videoCount: result.videoCount,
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
