import { asc } from 'drizzle-orm'
import { db, tursoClient } from '../db/client'
import { songs } from '../db/schema'

let ensuredSongCredits = false
async function ensureSongCreditColumns() {
  if (ensuredSongCredits) return
  for (const col of ['lyrics_by', 'music_by']) {
    try {
      await tursoClient.execute(`ALTER TABLE songs ADD COLUMN ${col} TEXT`)
    } catch { /* Column already exists */ }
  }
  ensuredSongCredits = true
}

export default defineEventHandler(async (event) => {
  const isAdminOrNoCache = getCookie(event, 'gunget_session') || getHeader(event, 'cache-control')?.includes('no-cache')
  if (isAdminOrNoCache) {
    setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')
  } else {
    setHeader(event, 'Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600')
  }
  try {
    await ensureSongCreditColumns()
    return await db
      .select()
      .from(songs)
      .orderBy(asc(songs.sortOrder))
  } catch (err: unknown) {
    console.error('[songs.get] Error fetching songs:', err)
    return []
  }
})
