import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { isPermanentMediaReference } from '../../../utils/imageIntegrity'
import {
  ContentConflictError,
  ContentNotFoundError,
  saveGigPosterWithMedia,
} from '../../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../../utils/optimisticConcurrency'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body?.gigId || !body?.posterUrl) {
    throw createError({ statusCode: 400, message: 'gigId och posterUrl krävs' })
  }

  if (!isPermanentMediaReference(String(body.posterUrl))) {
    throw createError({
      statusCode: 400,
      message: 'Ogiltig affisch-URL. Tillfälliga förhandsvisningar kan inte sparas direkt i databasen.',
    })
  }

  try {
    const saved = await saveGigPosterWithMedia(db, {
      gigId: String(body.gigId),
      posterUrl: String(body.posterUrl),
      expectedUpdatedAt: body.expectedUpdatedAt,
    })

    return {
      success: true,
      gigId: saved.gigId,
      posterUrl: saved.posterUrl,
      updatedAt: saved.updatedAt.toISOString(),
    }
  } catch (err) {
    if (err instanceof InvalidConcurrencyTokenError) {
      throw createError({ statusCode: 400, message: err.message, data: { code: err.code } })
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
