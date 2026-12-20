import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  ContentConflictError,
  ContentNotFoundError,
  updateAdminProfileWithMedia,
} from '../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  const currentAdmin = await requireAdminAuth(event)
  const body = await readBody(event)

  const name = (body.name || currentAdmin.name || '').trim()
  const email = (body.email || '').trim().toLowerCase()
  const username = (body.username || currentAdmin.username || '').trim().toLowerCase()
  const avatarUrl = body.avatarUrl !== undefined ? body.avatarUrl : currentAdmin.avatarUrl

  if (!email) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Vänligen ange en giltig e-postadress',
    })
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  if (!emailRegex.test(email)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Ogiltigt e-postformat',
    })
  }

  try {
    await updateAdminProfileWithMedia(db, {
      id: currentAdmin.id,
      name,
      email,
      username,
      avatarUrl: avatarUrl || null,
    })
  } catch (err) {
    if (err instanceof ContentConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: err.message,
      })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        message: err.message,
      })
    }
    throw err
  }

  const updatedAdmin = {
    id: currentAdmin.id,
    name,
    email,
    username,
    role: currentAdmin.role,
    provider: currentAdmin.provider,
    avatarUrl,
    createdAt: currentAdmin.createdAt,
  }

  return {
    success: true,
    user: updatedAdmin,
    message: 'Din profil och e-postadress har uppdaterats!',
  }
})
