import { asc } from 'drizzle-orm'
import { db, tursoClient } from '../db/client'
import { bandMembers } from '../db/schema'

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
  const isAdminOrNoCache = getCookie(event, 'gunget_session') || getHeader(event, 'cache-control')?.includes('no-cache')
  if (isAdminOrNoCache) {
    setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  } else {
    setHeader(event, 'Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600')
  }
  await ensureBandMemberTranslationColumns()
  const members = await db
    .select()
    .from(bandMembers)
    .orderBy(asc(bandMembers.sortOrder))

  return members
})
