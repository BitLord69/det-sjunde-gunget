import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
  saveBandMemberWithMedia,
} from '../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.id || !body.name || !body.role) {
    throw createError({ statusCode: 400, message: 'ID, name and role are required' })
  }

  try {
    await saveBandMemberWithMedia(db, {
      expectedUpdatedAt: body.expectedUpdatedAt,
      id: String(body.id),
      name: String(body.name),
      role: String(body.role),
      roleEn: body.roleEn || null,
      bioSv: body.bioSv || '',
      bioEn: body.bioEn || '',
      photoUrl: body.photoUrl || null,
      gearSv: body.gearSv || null,
      gearEn: body.gearEn || null,
      favoriteChord: body.favoriteChord || null,
      favoriteChordEn: body.favoriteChordEn || null,
      weaknessSv: body.weaknessSv || null,
      weaknessEn: body.weaknessEn || null,
      coffeeConsumption: body.coffeeConsumption || null,
      coffeeConsumptionEn: body.coffeeConsumptionEn || null,
    })
  } catch (err) {
    if (err instanceof ContentConflictError || err instanceof ContentBadRequestError) {
      throw createError({ statusCode: err.statusCode, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    throw err
  }

  return { success: true, id: body.id, updated: true }
})
