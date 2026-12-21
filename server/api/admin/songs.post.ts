import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import { isPermanentMediaReference } from '../../utils/imageIntegrity'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
  saveSongWithMedia,
} from '../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../utils/optimisticConcurrency'
import { publishToSocialMedia } from '../../utils/social'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body || typeof body !== 'object') {
    throw createError({ statusCode: 400, message: 'Ogiltig förfrågan.' })
  }

  if (!body.title || (!body.embedUrl && !body.audioUrl)) {
    throw createError({ statusCode: 400, message: 'Låttitel samt antingen en ljudfil eller en extern länk krävs.' })
  }

  if (body.coverImage && !isPermanentMediaReference(String(body.coverImage))) {
    throw createError({
      statusCode: 400,
      message: 'Ogiltig omslagsbild-URL. Tillfälliga förhandsvisningar kan inte sparas direkt i databasen.',
    })
  }

  if (body.audioUrl && !isPermanentMediaReference(String(body.audioUrl))) {
    throw createError({
      statusCode: 400,
      message: 'Ogiltig ljudfils-URL.',
    })
  }

  const embedUrl = body.embedUrl || body.audioUrl || '#'
  const embedProvider = (body.embedProvider || 'spotify') as 'spotify' | 'bandcamp' | 'youtube'

  let saved: { id: string; updatedAt: Date; updated: boolean }
  try {
    saved = await saveSongWithMedia(db, {
      id: body.id ? String(body.id) : undefined,
      title: String(body.title),
      isOriginal: Boolean(body.isOriginal),
      originalArtist: body.originalArtist || null,
      lyricsBy: typeof body.lyricsBy === 'string' && body.lyricsBy.trim() ? body.lyricsBy.trim() : null,
      musicBy: typeof body.musicBy === 'string' && body.musicBy.trim() ? body.musicBy.trim() : null,
      embedProvider,
      embedUrl: String(embedUrl),
      audioUrl: body.audioUrl || null,
      coverImage: body.coverImage || null,
      duration: body.duration ? parseInt(body.duration, 10) : null,
      lyrics: body.lyrics || null,
      lyricsEn: body.lyricsEn || null,
      chords: body.chords || null,
      ...(body.releasedAt !== undefined ? { releasedAt: body.releasedAt } : {}),
      expectedUpdatedAt: body.expectedUpdatedAt,
    })
  } catch (err) {
    if (err instanceof InvalidConcurrencyTokenError || err instanceof ContentBadRequestError) {
      throw createError({ statusCode: 400, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    if (err instanceof ContentConflictError) {
      throw createError({
        statusCode: 409,
        statusMessage: 'Conflict',
        message: err.message,
        data: {
          code: err.code,
          currentUpdatedAt: err.currentUpdatedAt,
        },
      })
    }
    throw err
  }

  // Cross-post to Facebook & Instagram strictly AFTER the DB transaction commits
  let socialResult = null
  if (body.postToSocials) {
    socialResult = await publishToSocialMedia({
      type: 'song',
      title: body.title,
      subtitle: body.isOriginal ? 'Original' : `Cover av ${body.originalArtist || ''}`,
      embedUrl,
      hashtags: body.hashtags,
    })
  }

  return {
    success: true,
    id: saved.id,
    updatedAt: saved.updatedAt.toISOString(),
    saved: true,
    social: socialResult,
  }
})
