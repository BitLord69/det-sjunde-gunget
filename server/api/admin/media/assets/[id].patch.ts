import { db } from '../../../../db/client'
import { requireAdminAuth } from '../../../../utils/auth'
import { MediaLibraryError, updateLibraryAssetDisplayName } from '../../../../utils/media/library'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  await requireAdminAuth(event)
  const secFetchSite = getHeader(event, 'sec-fetch-site')
  const contentType = getHeader(event, 'content-type')?.split(';')[0]?.trim().toLowerCase()
  if ((secFetchSite && secFetchSite !== 'same-origin') || contentType !== 'application/json') {
    throw createError({
      statusCode: 403,
      message: 'Otillåten begäran.',
      data: { code: 'FORBIDDEN_REQUEST' },
    })
  }

  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<{ displayName?: unknown }>(event)
  if (!body || typeof body !== 'object' || !('displayName' in body)) {
    throw createError({
      statusCode: 400,
      message: 'Ange ett giltigt visningsnamn eller lämna fältet tomt för att återställa.',
      data: { code: 'INVALID_DISPLAY_NAME' },
    })
  }

  try {
    return await updateLibraryAssetDisplayName(db, id, body.displayName)
  } catch (error) {
    const statusCode = error instanceof MediaLibraryError ? error.statusCode : 503
    throw createError({
      statusCode,
      message: statusCode === 400
        ? 'Ogiltigt visningsnamn. Använd högst 120 tecken och undvik /, \\ och @.'
        : statusCode === 403
          ? 'Visningsnamn kan inte ändras för skyddade eller begränsade filer.'
          : statusCode === 404
            ? 'Filen hittades inte.'
            : statusCode === 409
              ? 'Filen uppdaterades nyss. Läs in filen igen och försök på nytt.'
              : 'Medieregistret är inte tillgängligt just nu.',
      data: {
        code: statusCode === 400 ? 'INVALID_DISPLAY_NAME'
          : statusCode === 403 ? 'RENAME_NOT_ALLOWED'
            : statusCode === 404 ? 'MEDIA_ASSET_NOT_FOUND'
              : statusCode === 409 ? 'MEDIA_ASSET_CONFLICT'
                : 'MEDIA_LIBRARY_UNAVAILABLE',
      },
    })
  }
})
