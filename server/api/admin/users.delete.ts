import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  ContentBadRequestError,
  deleteAdminUserWithMedia,
} from '../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  const currentAdmin = await requireAdminAuth(event)
  const body = await readBody(event)
  const idToDelete = body.id

  if (!idToDelete) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'ID krävs för borttagning',
    })
  }

  // Guard: Cannot delete self
  if (idToDelete === currentAdmin.id) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Du kan inte ta bort ditt eget administratörskonto',
    })
  }

  try {
    await deleteAdminUserWithMedia(db, String(idToDelete))
  } catch (err) {
    if (err instanceof ContentBadRequestError) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        message: err.message,
      })
    }
    throw err
  }

  return {
    success: true,
    message: 'Administratören har tagits bort',
  }
})
