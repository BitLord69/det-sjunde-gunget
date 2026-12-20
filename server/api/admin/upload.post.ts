import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import { AdminUploadError, handleAdminServerUpload } from '../../utils/adminUploadHandler'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)

  let multipartData
  try {
    multipartData = await readMultipartFormData(event)
  } catch (parseError: unknown) {
    console.error('[Upload] Multipart parse error:', parseError)
    const errMsg = parseError instanceof Error ? parseError.message : 'Ogiltigt format'
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: `Kunde inte läsa uppladdad fil: ${errMsg}`,
    })
  }

  if (!multipartData || multipartData.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Ingen fil skickades med.',
    })
  }

  const fileItem = multipartData.find((item) => item.name === 'file' || item.filename)
  if (!fileItem || !fileItem.data || fileItem.data.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Ingen giltig fil skickades med.',
    })
  }

  const opItem = multipartData.find((item) => item.name === 'uploadOperationId')
  const uploadOperationId = opItem?.data ? opItem.data.toString('utf-8').trim() : undefined

  try {
    return await handleAdminServerUpload(
      {
        data: fileItem.data,
        filename: fileItem.filename,
        contentType: fileItem.type,
        uploadOperationId,
        ownerUserId: admin.id,
        uploadContext: 'admin-upload',
      },
      {
        db,
        env: process.env,
      },
    )
  } catch (err: unknown) {
    if (err instanceof AdminUploadError) {
      if (err.statusCode >= 500) {
        console.error(`[Upload] ${err.code} (${err.statusCode})`)
      }
      throw createError({
        statusCode: err.statusCode,
        statusMessage: err.statusMessage,
        message: err.message,
        data: {
          code: err.code,
          retryable: err.retryable,
          outcome: err.outcome,
          uploadOperationId: err.uploadOperationId,
        },
      })
    }
    console.error('[Upload] Unexpected error during admin upload')
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      message: 'Filen kunde inte sparas. Försök igen.',
      data: { code: 'ADMIN_UPLOAD_ERROR' },
    })
  }
})
