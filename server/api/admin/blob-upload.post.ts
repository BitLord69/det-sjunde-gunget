import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import { BlobUploadHandlerError, processVercelBlobUploadRequest } from '../../utils/blobUploadHandler'
import { DirectUploadValidationError } from '../../utils/directUploadPolicy'

export default defineEventHandler(async (event) => {
  let body: unknown
  try {
    body = await readBody(event)
  } catch {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Kunde inte läsa request body för Blob-uppladdning.',
      data: { code: 'INVALID_UPLOAD_REQUEST' },
    })
  }

  try {
    return await processVercelBlobUploadRequest({
      body,
      request: event.node.req,
      requireAdminAuth: () => requireAdminAuth(event),
      db,
      env: process.env,
    })
  } catch (error: unknown) {
    if (error instanceof DirectUploadValidationError) {
      throw createError({
        statusCode: error.statusCode,
        statusMessage: 'Direct Upload Validation Error',
        message: error.message,
        data: { code: error.code },
      })
    }
    if (error instanceof BlobUploadHandlerError) {
      // Log only safe structured diagnostics (never credentials, tokens, or raw callback signatures)
      if (error.statusCode >= 500) {
        console.error(`[Blob Upload] ${error.code} (${error.statusCode})`)
      }
      throw createError({
        statusCode: error.statusCode,
        statusMessage: error.statusMessage,
        message: error.message,
        data: { code: error.code },
      })
    }

    // Re-throw h3 auth errors (401/403 from requireAdminAuth) intact
    const errObj = error as { statusCode?: number; statusMessage?: string; message?: string }
    if (errObj?.statusCode === 401 || errObj?.statusCode === 403) {
      throw error
    }

    console.error('[Blob Upload] Unexpected error handling direct upload request')
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      message: 'Ett oväntat serverfel uppstod vid hantering av Vercel Blob-uppladdning.',
      data: { code: 'BLOB_UPLOAD_ERROR' },
    })
  }
})
