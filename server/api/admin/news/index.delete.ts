import { eq } from 'drizzle-orm'
import { db } from '../../../db/client'
import { newsPosts } from '../../../db/schema'
import { requireAdminAuth } from '../../../utils/auth'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const query = getQuery(event)
  let id = typeof query.id === 'string' ? query.id.trim() : ''

  if (!id) {
    const body = await readBody(event).catch(() => ({}))
    if (body && typeof body.id === 'string') {
      id = body.id.trim()
    }
  }

  if (!id) {
    throw createError({ statusCode: 400, message: 'News post ID is required' })
  }

  await db.delete(newsPosts).where(eq(newsPosts.id, id))

  return { success: true, id }
})
