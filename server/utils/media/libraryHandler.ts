import { db } from '../../db/client'
import type { requireAdminAuth } from '../auth'
import { getLibraryAsset, getLibraryUsage, listLibraryAssets, MediaLibraryError } from './library'

export function mediaLibraryHandler(action: 'list' | 'detail' | 'usage', authenticate: typeof requireAdminAuth) {
  return defineEventHandler(async (event) => {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
    await authenticate(event)
    try {
      const query = getQuery(event)
      if (action === 'list') return await listLibraryAssets(db, query)
      if (Object.keys(query).length) throw new MediaLibraryError(400)
      const id = getRouterParam(event, 'id') ?? ''
      return action === 'usage' ? await getLibraryUsage(db, id) : await getLibraryAsset(db, id)
    } catch (error) {
      const statusCode = error instanceof MediaLibraryError ? error.statusCode : 503
      throw createError({
        statusCode,
        message: statusCode === 400 ? 'Ogiltig sökning eller filkod.'
          : statusCode === 404 ? 'Filen hittades inte.' : 'Medieregistret är inte tillgängligt just nu.',
        data: { code: statusCode === 400 ? 'INVALID_LIBRARY_REQUEST'
          : statusCode === 404 ? 'MEDIA_ASSET_NOT_FOUND' : 'MEDIA_LIBRARY_UNAVAILABLE' },
      })
    }
  })
}
