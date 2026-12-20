import { db } from '../../../db/client'
import { handleVerifyDirectUpload } from '../../../utils/adminUploadHandler'
import { requireAdminAuth } from '../../../utils/auth'
import { BlobConfigError } from '../../../utils/blob'
import { DirectUploadValidationError } from '../../../utils/directUploadPolicy'
import {
  MediaRegistryConfigError,
  MediaRegistryStateError,
  MediaUploadOperationConflictError,
} from '../../../utils/media/registry'
import { ADMIN_UPLOAD_POLICY } from '../../../utils/storage'

/**
 * Authenticated post-direct-upload verification endpoint.
 * Ensures direct browser-to-Blob uploads undergo provider `headObject` metadata validation
 * and (for images) magic-byte & Sharp integrity checks without routing large audio/video
 * payloads through serverless functions.
 *
 * Strictly rejects untrusted URLs (SSRF protection), rejects mismatched/unverified assets
 * from becoming active, and never deletes storage objects.
 */
export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  const body = (await readBody(event)) as Record<string, unknown> | null

  if (!body || typeof body.url !== 'string' || !body.url.trim()) {
    throw createError({ statusCode: 400, message: 'url krävs för verifiering.' })
  }

  try {
    return await handleVerifyDirectUpload(
      {
        url: body.url,
        contentType: typeof body.contentType === 'string' ? body.contentType : undefined,
        sizeBytes: typeof body.sizeBytes === 'number' ? body.sizeBytes : undefined,
        pathname: typeof body.pathname === 'string' ? body.pathname : undefined,
        expectedSha256: typeof body.expectedSha256 === 'string' ? body.expectedSha256 : undefined,
        uploadOperationId: typeof body.uploadOperationId === 'string' ? body.uploadOperationId : undefined,
        ownerUserId: admin.id,
      },
      {
        db,
        env: process.env,
        fetchBuffer: async (trustedUrl) => {
          const response = await fetch(trustedUrl, { method: 'GET', redirect: 'error' })
          if (!response.ok) {
            throw new DirectUploadValidationError(
              'Kunde inte hämta den uppladdade bilden för verifiering.',
              502,
              'VERIFICATION_FETCH_FAILED',
            )
          }
          const contentLen = Number(response.headers.get('content-length') || 0)
          if (contentLen > ADMIN_UPLOAD_POLICY.maxSizeBytes) {
            throw new DirectUploadValidationError('Filen överskrider tillåten storlek.', 413, 'IMAGE_TOO_LARGE')
          }
          const arr = await response.arrayBuffer()
          return {
            buffer: Buffer.from(arr),
            contentType: response.headers.get('content-type') || undefined,
          }
        },
      },
    )
  } catch (err: unknown) {
    if (err instanceof DirectUploadValidationError) {
      throw createError({
        statusCode: err.statusCode,
        statusMessage: 'Upload Verification Failed',
        message: err.message,
        data: { code: err.code },
      })
    }
    if (err instanceof MediaUploadOperationConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: 'Uppladdnings-ID:t tillhör en annan användare eller fil.',
        data: { code: err.code },
      })
    }
    if (err instanceof BlobConfigError) {
      throw createError({
        statusCode: err.statusCode,
        statusMessage: err.code === 'BLOB_NOT_CONFIGURED' ? 'Storage Not Configured' : 'Storage Misconfigured',
        message: err.message,
        data: { code: err.code },
      })
    }
    if (err instanceof MediaRegistryConfigError || err instanceof MediaRegistryStateError) {
      throw createError({
        statusCode: 500,
        statusMessage: 'Media Registry Error',
        message: 'Medieregistret är inte korrekt konfigurerat.',
        data: { code: err.code },
      })
    }
    throw createError({
      statusCode: 500,
      message: 'Kunde inte verifiera den uppladdade filen.',
      data: { code: 'UPLOAD_VERIFICATION_ERROR' },
    })
  }
})
