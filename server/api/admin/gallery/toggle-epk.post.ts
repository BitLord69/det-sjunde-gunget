import { and, eq } from 'drizzle-orm'
import { computeNextUpdatedAt, parseExpectedUpdatedAtStrict } from '../../../utils/optimisticConcurrency'
import { db } from '../../../db/client'
import { galleryItems } from '../../../db/schema'
import { requireAdminAuth } from '../../../utils/auth'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.id) {
    throw createError({ statusCode: 400, message: 'Item ID is required' })
  }

  const existing = await db
    .select()
    .from(galleryItems)
    .where(eq(galleryItems.id, body.id))
    .limit(1)

  if (!existing || existing.length === 0 || !existing[0]) {
    throw createError({ statusCode: 404, message: 'Gallery item not found' })
  }

  const current = existing[0]
  const version = parseExpectedUpdatedAtStrict(body.expectedUpdatedAt)
  if (version.mode === 'omitted') throw createError({ statusCode: 400, message: 'Versionsuppgift saknas.' })
  if (current.updatedAt.getTime() !== version.timestampMs) throw createError({ statusCode: 409, message: 'Bilden har ändrats. Hämta den igen.' })
  const newStatus = !current.isEpk

  const updateData: { isEpk: boolean; updatedAt: Date; epkResolution?: string } = {
    isEpk: newStatus,
    updatedAt: computeNextUpdatedAt(current.updatedAt, Date.now()),
  }

  if (newStatus && body.resolution && !current.epkResolution) {
    updateData.epkResolution = body.resolution
  }

  const [saved] = await db
    .update(galleryItems)
    .set(updateData)
    .where(and(eq(galleryItems.id, body.id), eq(galleryItems.updatedAt, version.date)))
    .returning({ updatedAt: galleryItems.updatedAt })
  if (!saved) throw createError({ statusCode: 409, message: 'Bilden har ändrats. Hämta den igen.' })

  return {
    updatedAt: saved.updatedAt,
    success: true,
    id: body.id,
    isEpk: newStatus,
    epkResolution: updateData.epkResolution || current.epkResolution || null,
  }
})
