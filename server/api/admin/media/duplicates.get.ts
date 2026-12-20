import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { findDuplicateLibraryImages, MediaLibraryError } from '../../../utils/media/library'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  await requireAdminAuth(event)
  const query = getQuery(event)
  try {
    return await findDuplicateLibraryImages(db, query.sha256)
  } catch (error) {
    const statusCode = error instanceof MediaLibraryError ? error.statusCode : 503
    throw createError({
      statusCode,
      message: statusCode === 400
        ? 'Ogiltig filkontrollsumma.'
        : 'Kunde inte kontrollera dubbletter i medieregistret just nu.',
      data: {
        code: statusCode === 400 ? 'INVALID_DUPLICATE_QUERY' : 'MEDIA_DUPLICATE_CHECK_UNAVAILABLE',
      },
    })
  }
})
