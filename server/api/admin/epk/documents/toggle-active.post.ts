import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import {
  ContentNotFoundError,
  toggleEpkDocumentActiveWithMedia,
} from '../../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body?.id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Dokument-ID saknas.',
    })
  }

  try {
    const result = await toggleEpkDocumentActiveWithMedia(db, String(body.id))
    return {
      success: true,
      id: result.id,
      isActive: result.isActive,
    }
  } catch (err) {
    if (err instanceof ContentNotFoundError) {
      throw createError({
        statusCode: 404,
        statusMessage: err.message,
      })
    }
    throw err
  }
})
