import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { deleteEpkDocumentWithMedia } from '../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body?.id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Dokument-ID saknas.',
    })
  }

  await deleteEpkDocumentWithMedia(db, String(body.id))
  return { success: true }
})
