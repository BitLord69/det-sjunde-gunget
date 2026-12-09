import { eq } from 'drizzle-orm'
import { db, tursoClient } from '../../db/client'
import { bandMembers } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'

let ensuredBandColumns = false
async function ensureBandMemberTranslationColumns() {
  if (ensuredBandColumns) return
  for (const col of ['role_en', 'favorite_chord_en', 'weakness_en', 'coffee_consumption_en']) {
    try {
      await tursoClient.execute(`ALTER TABLE band_members ADD COLUMN ${col} TEXT`)
    } catch { /* Column already exists */ }
  }
  ensuredBandColumns = true
}

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  await ensureBandMemberTranslationColumns()
  const body = await readBody(event)

  if (!body.id || !body.name || !body.role) {
    throw createError({ statusCode: 400, message: 'ID, name and role are required' })
  }

  await db
    .update(bandMembers)
    .set({
      name: body.name,
      role: body.role,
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
      updatedAt: new Date(),
    })
    .where(eq(bandMembers.id, body.id))

  return { success: true, id: body.id, updated: true }
})
