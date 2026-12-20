import { db } from '../../../db/client'
import { getAdminUploadOperationStatus } from '../../../utils/adminUploadHandler'
import { requireAdminAuth } from '../../../utils/auth'
import { DirectUploadValidationError } from '../../../utils/directUploadPolicy'
import {
  MediaRegistryConfigError,
  MediaRegistryStateError,
  MediaUploadOperationConflictError,
} from '../../../utils/media/registry'

/**
 * Authenticated read-only endpoint returning the server-side state of an admin upload
 * operation (`storage_not_attempted`, `storage_uncertain`, `stored_awaiting_verification`,
 * `verified_awaiting_attachment`, or `failed`) so the client can safely resume verification
 * or recover lost responses without creating duplicate stored objects (F32B1-01).
 */
export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  const query = getQuery(event)
  const rawId = typeof query.uploadOperationId === 'string' ? query.uploadOperationId : ''

  try {
    return await getAdminUploadOperationStatus(
      {
        uploadOperationId: rawId,
        ownerUserId: admin.id,
      },
      {
        db,
        env: process.env,
      },
    )
  } catch (err: unknown) {
    if (err instanceof DirectUploadValidationError) {
      throw createError({
        statusCode: err.statusCode,
        statusMessage: 'Bad Request',
        message: err.message,
        data: { code: err.code },
      })
    }
    if (err instanceof MediaUploadOperationConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: 'Uppladdnings-ID:t tillhör en annan användare eller kontext.',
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
      message: 'Kunde inte kontrollera uppladdningsstatus.',
      data: { code: 'UPLOAD_STATUS_ERROR' },
    })
  }
})
