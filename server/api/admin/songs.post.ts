import { eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { db, tursoClient } from '../../db/client'
import { songs } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import { publishToSocialMedia } from '../../utils/social'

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
  await requireAdminAuth(event)
  await ensureSongCreditColumns()
  const body = await readBody(event)

  if (!body.title || (!body.embedUrl && !body.audioUrl)) {
    throw createError({ statusCode: 400, message: 'Låttitel samt antingen en ljudfil eller en extern länk krävs.' })
  }

  const id = body.id || `song-${nanoid(8)}`
  const now = new Date()
  const embedUrl = body.embedUrl || body.audioUrl || '#'
  const embedProvider = body.embedProvider || (body.audioUrl ? 'fil' : 'spotify')

  if (body.id) {
    await db
      .update(songs)
      .set({
        title: body.title,
        isOriginal: Boolean(body.isOriginal),
        originalArtist: body.originalArtist || null,
        lyricsBy: typeof body.lyricsBy === 'string' && body.lyricsBy.trim() ? body.lyricsBy.trim() : null,
        musicBy: typeof body.musicBy === 'string' && body.musicBy.trim() ? body.musicBy.trim() : null,
        embedProvider,
        embedUrl,
        audioUrl: body.audioUrl || null,
        coverImage: body.coverImage || null,
        duration: body.duration ? parseInt(body.duration, 10) : null,
        lyrics: body.lyrics || null,
        lyricsEn: body.lyricsEn || null,
        chords: body.chords || null,
        updatedAt: now,
      })
      .where(eq(songs.id, body.id))
  } else {
    await db.insert(songs).values({
      id,
      title: body.title,
      isOriginal: Boolean(body.isOriginal),
      originalArtist: body.originalArtist || null,
      lyricsBy: typeof body.lyricsBy === 'string' && body.lyricsBy.trim() ? body.lyricsBy.trim() : null,
      musicBy: typeof body.musicBy === 'string' && body.musicBy.trim() ? body.musicBy.trim() : null,
      embedProvider: body.embedProvider || 'spotify',
      embedUrl: body.embedUrl,
      audioUrl: body.audioUrl || null,
      coverImage: body.coverImage || null,
      duration: body.duration ? parseInt(body.duration, 10) : null,
      lyrics: body.lyrics || null,
      lyricsEn: body.lyricsEn || null,
      chords: body.chords || null,
      createdAt: now,
      updatedAt: now,
    })
  }

  // Cross-post to Facebook & Instagram if requested
  let socialResult = null
  if (body.postToSocials) {
    socialResult = await publishToSocialMedia({
      type: 'song',
      title: body.title,
      subtitle: body.isOriginal ? 'Original' : `Cover av ${body.originalArtist || ''}`,
      embedUrl: body.embedUrl,
      hashtags: body.hashtags,
    })
  }

  return {
    success: true,
    id,
    saved: true,
    social: socialResult,
  }
})
