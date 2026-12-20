import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { createVoiceMemoWithMedia } from '../../../utils/media/contentTransactions'

export default defineEventHandler(async (event) => {
  const admin = await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.title || !body.audioUrl) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Titel och ljudfil/URL krävs för att spara en idé.',
    })
  }

  try {
    const created = await createVoiceMemoWithMedia(db, {
      id: body.id ? String(body.id) : undefined,
      title: String(body.title).trim(),
      audioUrl: String(body.audioUrl),
      duration: body.duration ? parseInt(body.duration, 10) : 0,
      key: body.key?.trim() || null,
      bpm: body.bpm ? parseInt(body.bpm, 10) : null,
      tags: body.tags?.trim() || null,
      notes: body.notes?.trim() || null,
      recordedBy: body.recordedBy?.trim() || admin.name || null,
      linkedSongId: body.linkedSongId || null,
    })

    return {
      success: true,
      id: created.id,
    }
  } catch (error: unknown) {
    console.error('[Ideas API] Error saving voice memo:', error)
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      message: 'Kunde inte spara röstmemot i databasen.',
    })
  }
})
