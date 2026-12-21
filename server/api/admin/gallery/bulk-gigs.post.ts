import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { bulkAssociateGalleryItemsToGig } from '../../../utils/gigMediaLinks'
import {
  ContentBadRequestError,
  ContentNotFoundError,
} from '../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const body = await readBody(event)
  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, statusMessage: 'Ogiltig förfrågan.' })
  }

  const gigId = typeof (body as Record<string, unknown>).gigId === 'string'
    ? ((body as Record<string, unknown>).gigId as string).trim()
    : ''

  if (!gigId) {
    throw createError({ statusCode: 400, statusMessage: 'Välj en spelning.' })
  }

  try {
    const result = await bulkAssociateGalleryItemsToGig(db, {
      gigId,
      galleryItemIds: (body as Record<string, unknown>).galleryItemIds ?? [],
    })

    return {
      success: true,
      ...result,
      updatedAt: result.updatedAt.toISOString(),
    }
  } catch (err) {
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, statusMessage: err.message })
    }
    if (err instanceof ContentBadRequestError) {
      throw createError({ statusCode: 400, statusMessage: err.message })
    }
    throw err
  }
})
