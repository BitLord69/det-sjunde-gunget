import { db } from '../../db/client'
import { requireAdminAuth } from '../../utils/auth'
import { DirectUploadValidationError } from '../../utils/directUploadPolicy'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
  saveGalleryItemWithMedia,
} from '../../utils/media/contentTransactions'
import { publishToSocialMedia } from '../../utils/social'
import { isSafeAssetOrHttpUrl } from '../../utils/url-validation'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  if (!body.mediaUrl || typeof body.mediaUrl !== 'string' || !isSafeAssetOrHttpUrl(body.mediaUrl, true)) {
    throw createError({ statusCode: 400, message: 'Giltig mediaUrl krävs.' })
  }

  let saved: { id: string; updated: boolean; deduplicated?: boolean }
  try {
    saved = await saveGalleryItemWithMedia(db, {
      expectedUpdatedAt: body.expectedUpdatedAt,
      id: body.id ? String(body.id) : undefined,
      uploadOperationId: typeof body.uploadOperationId === 'string' ? body.uploadOperationId : undefined,
      category: body.category || 'photo',
      ...(body.subcategoryId !== undefined ? { subcategoryId: body.subcategoryId ? String(body.subcategoryId) : null } : {}),
      ...(body.takenAt !== undefined ? { takenAt: body.takenAt } : {}),
      mediaUrl: body.mediaUrl,
      frameStyle: body.frameStyle || 'random',
      rotation: parseInt(body.rotation || 0, 10) || 0,
      captionSv: body.captionSv || null,
      captionEn: body.captionEn || null,
      altTextSv: body.altTextSv || 'Det 7:e Gunget bild',
      altTextEn: body.altTextEn || 'Det 7:e Gunget photo',
      isEpk: Boolean(body.isEpk),
      epkTitleSv: body.epkTitleSv || null,
      epkTitleEn: body.epkTitleEn || null,
      epkResolution: body.epkResolution || null,
      showOnBandPage: Boolean(body.showOnBandPage),
    })
  } catch (err) {
    if (err instanceof DirectUploadValidationError) {
      throw createError({ statusCode: err.statusCode, message: err.message, data: { code: err.code } })
    }
    if (err instanceof ContentConflictError || err instanceof ContentBadRequestError) {
      throw createError({ statusCode: err.statusCode, message: err.message })
    }
    if (err instanceof ContentNotFoundError) {
      throw createError({ statusCode: 404, message: err.message })
    }
    throw err
  }

  // Cross-post to Facebook & Instagram strictly AFTER the DB transaction commits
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
    id: saved.id,
    updated: saved.updated,
    social: socialResult,
  }
})
