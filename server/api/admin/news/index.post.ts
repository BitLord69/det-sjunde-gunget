import { eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { db } from '../../../db/client'
import { newsPosts } from '../../../db/schema'
import { requireAdminAuth } from '../../../utils/auth'
import { publishToSocialMedia } from '../../../utils/social'
import { isSafeAssetOrHttpUrl } from '../../../utils/url-validation'

const newsSchema = z.object({
  id: z.string().trim().max(100).optional(),
  titleSv: z.string().trim().min(1, 'Svensk rubrik krävs.').max(200),
  titleEn: z.string().trim().max(200).optional().nullable(),
  bodySv: z.string().trim().min(1, 'Svensk brödtext krävs.').max(15000),
  bodyEn: z.string().trim().max(15000).optional().nullable(),
  coverImageUrl: z.string().trim().max(1000).optional().nullable(),
  isPublished: z.boolean().optional(),
  publishedAt: z.string().optional().nullable(),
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
  if (body.coverImageUrl && !isSafeAssetOrHttpUrl(body.coverImageUrl, true)) {
    throw createError({ statusCode: 400, message: 'Ogiltig bild-URL.' })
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

  const values = {
    titleSv: body.titleSv,
    titleEn: body.titleEn || null,
    bodySv: body.bodySv,
    bodyEn: body.bodyEn || null,
    coverImageUrl: body.coverImageUrl || null,
    publishedAt,
    updatedAt: now,
  }

  const isUpdate = Boolean(body.id)
  const id = body.id || `news-${nanoid(8)}`

  if (isUpdate) {
    const existing = await db.select({ id: newsPosts.id }).from(newsPosts).where(eq(newsPosts.id, id)).limit(1)
    if (!existing[0]) {
      throw createError({ statusCode: 404, message: 'Nyhetsinlägget hittades inte.' })
    }
    await db
      .update(newsPosts)
      .set(values)
      .where(eq(newsPosts.id, id))
  } else {
    await db.insert(newsPosts).values({
      id,
      ...values,
      createdAt: now,
    })
  }

  let socialResult = null
  const isLiveNow = Boolean(publishedAt && publishedAt.getTime() <= Date.now())
  if (body.postToSocials && isLiveNow) {
    try {
      socialResult = await publishToSocialMedia({
        type: 'news',
        title: body.titleSv,
        notes: body.bodySv,
        imageUrl: values.coverImageUrl || undefined,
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
    id,
    updated: isUpdate,
    social: socialResult,
  }
})
