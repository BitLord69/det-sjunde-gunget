import { db } from '../../db/client'
import { generateSalt, hashPassword, requireAdminAuth } from '../../utils/auth'
import {
  ContentConflictError,
  createAdminUserWithMedia,
} from '../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  const name = (body.name || '').trim()
  const email = (body.email || '').trim().toLowerCase()
  const username = (body.username || email.split('@')[0] || '').trim().toLowerCase()
  const role = (body.role || 'Administratör').trim()
  const password = body.password || ''

  if (!name || !email || !password) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Namn, e-postadress och lösenord krävs',
    })
  }

  if (password.length < 6) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Lösenordet måste vara minst 6 tecken långt',
    })
  }

  const salt = generateSalt()
  const passwordHash = hashPassword(password, salt)
  const avatarUrl = body.avatarUrl || '/media/brand/Logotyp_mini.webp'

  let created: { id: string; createdAt: Date }
  try {
    created = await createAdminUserWithMedia(db, {
      name,
      email,
      username,
      role,
      passwordHash,
      salt,
      avatarUrl,
    })
  } catch (err) {
    if (err instanceof ContentConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: err.message,
      })
    }
    throw err
  }

  return {
    success: true,
    user: {
      id: created.id,
      name,
      email,
      username,
      role,
      provider: 'credentials',
      avatarUrl,
      createdAt: created.createdAt,
    },
  }
})
