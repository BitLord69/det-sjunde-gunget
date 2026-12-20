import { z } from 'zod'
import { db } from '../../../db/client'
import { requireAdminAuth } from '../../../utils/auth'
import { isPermanentMediaReference } from '../../../utils/imageIntegrity'
import {
  ContentConflictError,
  ContentNotFoundError,
  saveNewsPostWithMedia,
} from '../../../utils/media/contentTransactions'
import { InvalidConcurrencyTokenError } from '../../../utils/optimisticConcurrency'
import { publishToSocialMedia } from '../../../utils/social'

const newsSchema = z.object({
  id: z.string().trim().max(100).optional(),
  titleSv: z.string().trim().min(1, 'Svensk rubrik krävs.').max(200),
  titleEn: z.string().trim().max(200).optional().nullable(),
  bodySv: z.string().trim().min(1, 'Svensk brödtext krävs.').max(15000),
  bodyEn: z.string().trim().max(15000).optional().nullable(),
  coverImageUrl: z.string().trim().max(1000).optional().nullable(),
  isPublished: z.boolean().optional(),
  publishedAt: z.string().optional().nullable(),
  expectedUpdatedAt: z.union([z.number(), z.string()]).optional().nullable(),
  postToSocials: z.boolean().optional(),
  hashtags: z.array(z.string().trim().max(64)).max(30).optional(),
})

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const rawBody = await readBody(event)
  const parsed = newsSchema.safeParse(rawBody)

  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Ogiltig indata för nyhetsinlägg.',
    })
  }

  const body = parsed.data
  if (body.coverImageUrl && !isPermanentMediaReference(body.coverImageUrl)) {
    throw createError({
      statusCode: 400,
      message: 'Ogiltig bild-URL. Tillfälliga förhandsvisningar kan inte sparas direkt i databasen.',
    })
  }

  const now = new Date()
  let publishedAt: Date | null = null
  if (body.isPublished !== false) {
    if (body.publishedAt) {
      const parsedDate = new Date(body.publishedAt)
      if (Number.isNaN(parsedDate.getTime())) {
        throw createError({ statusCode: 400, message: 'Ogiltigt publiceringsdatum.' })
      }
      publishedAt = parsedDate
    } else {
      publishedAt = now
    }
  }

  let saved: { id: string; updatedAt: Date; updated: boolean }
  try {
    saved = await saveNewsPostWithMedia(db, {
      id: body.id,
      titleSv: body.titleSv,
      titleEn: body.titleEn || null,
      bodySv: body.bodySv,
      bodyEn: body.bodyEn || null,
      coverImageUrl: body.coverImageUrl || null,
      publishedAt,
      expectedUpdatedAt: body.expectedUpdatedAt,
    })
  } catch (err) {
    if (err instanceof InvalidConcurrencyTokenError) {
      throw createError({ statusCode: 400, message: err.message, data: { code: err.code } })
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

  // Publish to social media strictly AFTER the DB transaction commits
  let socialResult = null
  const isLiveNow = Boolean(publishedAt && publishedAt.getTime() <= Date.now())
  if (body.postToSocials && isLiveNow) {
    try {
      socialResult = await publishToSocialMedia({
        type: 'news',
        title: body.titleSv,
        notes: body.bodySv,
        imageUrl: body.coverImageUrl || undefined,
        hashtags: body.hashtags,
      })
    } catch (socialErr: unknown) {
      socialResult = {
        success: false,
        message: socialErr instanceof Error ? socialErr.message : 'Kunde inte dela till sociala medier.',
      }
    }
  }

  return {
    success: true,
    id: saved.id,
    updatedAt: saved.updatedAt.toISOString(),
    updated: saved.updated,
    social: socialResult,
  }
})
