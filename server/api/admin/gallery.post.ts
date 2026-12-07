import { eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { db } from '../../db/client'
import { galleryItems } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import { publishToSocialMedia } from '../../utils/social'
import { isSafeAssetOrHttpUrl } from '../../utils/url-validation'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.mediaUrl || typeof body.mediaUrl !== 'string' || !isSafeAssetOrHttpUrl(body.mediaUrl, true)) {
    throw createError({ statusCode: 400, message: 'Giltig mediaUrl krävs.' })
  }

  const id = body.id || `gal-${nanoid(8)}`
  const now = new Date()

  if (body.id) {
    await db
      .update(galleryItems)
      .set({
        category: body.category || 'photo',
        mediaUrl: body.mediaUrl,
        frameStyle: body.frameStyle || 'random',
        rotation: parseInt(body.rotation || 0),
        captionSv: body.captionSv || null,
        captionEn: body.captionEn || null,
        altTextSv: body.altTextSv || 'Det 7:e Gunget bild',
        altTextEn: body.altTextEn || 'Det 7:e Gunget photo',
        isEpk: Boolean(body.isEpk),
        epkTitleSv: body.epkTitleSv || null,
        epkTitleEn: body.epkTitleEn || null,
        epkResolution: body.epkResolution || null,
        showOnBandPage: Boolean(body.showOnBandPage),
        updatedAt: now,
      })
      .where(eq(galleryItems.id, body.id))
  } else {
    await db.insert(galleryItems).values({
      id,
      category: body.category || 'photo',
      mediaUrl: body.mediaUrl,
      frameStyle: body.frameStyle || 'random',
      rotation: parseInt(body.rotation || 0),
      captionSv: body.captionSv || null,
      captionEn: body.captionEn || null,
      altTextSv: body.altTextSv || 'Det 7:e Gunget bild',
      altTextEn: body.altTextEn || 'Det 7:e Gunget photo',
      isEpk: Boolean(body.isEpk),
      epkTitleSv: body.epkTitleSv || null,
      epkTitleEn: body.epkTitleEn || null,
      epkResolution: body.epkResolution || null,
      showOnBandPage: Boolean(body.showOnBandPage),
      createdAt: now,
      updatedAt: now,
    })
  }

  // Cross-post to Facebook & Instagram if requested
  let socialResult = null
  if (body.postToSocials) {
    socialResult = await publishToSocialMedia({
      type: 'gallery',
      title: body.captionSv || 'Ny bild i galleriet',
      imageUrl: body.mediaUrl,
      notes: body.captionSv,
      hashtags: body.hashtags,
    })
  }

  return {
    success: true,
    id: body.id || id,
    updated: Boolean(body.id),
    social: socialResult,
  }
})
