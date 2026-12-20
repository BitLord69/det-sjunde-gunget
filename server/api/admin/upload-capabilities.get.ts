import { requireAdminAuth } from '../../utils/auth'
import { BlobConfigError } from '../../utils/blob'
import { resolveAdminUploadCapabilities } from '../../utils/storage'

/**
 * Authenticated upload capability check for the admin panel (F32B-01).
 * Allows `useAdminUpload` to make an authoritative direct-vs-local decision BEFORE
 * invoking `@vercel/blob/client`, which discards HTTP status codes and response bodies
 * when token retrieval fails.
 */
export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  try {
    return resolveAdminUploadCapabilities(process.env)
  } catch (err: unknown) {
    if (err instanceof BlobConfigError) {
      throw createError({
        statusCode: err.statusCode,
        statusMessage: err.code === 'BLOB_NOT_CONFIGURED' ? 'Storage Not Configured' : 'Storage Misconfigured',
        message: err.code === 'BLOB_NOT_CONFIGURED'
          ? 'Vercel Blob Storage är inte konfigurerat (projektets Blob-token saknas).'
          : 'Vercel Blob Storage är felkonfigurerat (ogiltig eller motstridig konfiguration).',
        data: {
          code: err.code,
          localFallbackAllowed: false,
        },
      })
    }
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      message: 'Kunde inte fastställa uppladdningsläge.',
      data: {
        code: 'UPLOAD_CAPABILITIES_ERROR',
        localFallbackAllowed: false,
      },
    })
  }
})
