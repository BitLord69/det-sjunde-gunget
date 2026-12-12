import { eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { admins, adminSessions } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'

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

  // Atomically guard against removing the final administrator and clean up sessions
  await db.transaction(async (tx) => {
    const allAdmins = await tx.select({ id: admins.id }).from(admins)
    if (allAdmins.length <= 1) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        message: 'Det måste finnas minst en administratör kvar i systemet',
      })
    }

    await tx.delete(adminSessions).where(eq(adminSessions.userId, idToDelete))
    await tx.delete(admins).where(eq(admins.id, idToDelete))
  })

  return {
    success: true,
    message: 'Administratören har tagits bort',
  }
})
