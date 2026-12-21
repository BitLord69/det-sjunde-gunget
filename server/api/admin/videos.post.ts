import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
  saveVideoWithMedia,
} from '../../utils/media/contentTransactions'
import { publishToSocialMedia } from '../../utils/social'
import { extractYouTubeId } from '../../utils/youtubeSync'
import { getServerErrorMessage } from '../../utils/error-message'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.title || !body.url) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Titel och video-URL krävs',
    })
  }

  const youtubeId = body.youtubeId || extractYouTubeId(body.url)
  if (!youtubeId) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Kunde inte identifiera ett giltigt YouTube-ID från länken',
    })
  }

  const now = new Date()
  const publishedAt = body.publishedAt ? new Date(body.publishedAt) : now
  const thumbnailUrl = body.thumbnailUrl || `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`
  const cleanUrl = `https://www.youtube.com/watch?v=${youtubeId}`

  const data = {
    ...(body.categoryId !== undefined ? { categoryId: body.categoryId ? String(body.categoryId) : null } : {}),
    title: body.title.trim(),
    description: body.description?.trim() || null,
    descriptionEn: body.descriptionEn?.trim() || null,
    url: cleanUrl,
    youtubeId,
    thumbnailUrl,
    publishedAt,
    isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
    sortOrder: typeof body.sortOrder === 'number' ? body.sortOrder : 0,
  }

  let saved: { id: string; updated: boolean; updatedAt: Date }
  try {
    saved = await saveVideoWithMedia(db, {
      expectedUpdatedAt: body.expectedUpdatedAt,
      id: body.id ? String(body.id) : undefined,
      ...data,
    })
  } catch (err) {
    if (err instanceof ContentConflictError || err instanceof ContentBadRequestError) {
      throw createError({ statusCode: err.statusCode, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Not Found',
        message: err.message,
      })
    }
    throw err
  }

  // Om användaren valt att posta till sociala medier (strictly AFTER commit)
  let socialResult = null
  if (body.postToSocials) {
    try {
      socialResult = await publishToSocialMedia({
        type: 'video',
        title: data.title,
        videoUrl: data.url,
        embedUrl: `https://www.youtube.com/embed/${youtubeId}`,
        notes: data.description ? data.description.slice(0, 250) : undefined,
        hashtags: body.hashtags,
      })
    } catch (err: unknown) {
      console.error('[Social] Error posting video to social media:', getServerErrorMessage(err, String(err)))
    }
  }

  return {
    success: true,
    id: saved.id,
    video: { id: saved.id, ...data, updatedAt: saved.updatedAt },
    social: socialResult,
  }
})
