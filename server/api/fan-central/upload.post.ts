import type { MultiPartData } from 'h3'
import { db } from '../../db/client'
import { siteSettings } from '../../db/schema'
import { sendDiscordFanPhotoAlert } from '../../utils/discord'
import { FanUploadError, handleFanCentralUpload } from '../../utils/fanUploadHandler'

export default defineEventHandler(async (event) => {
  // Rate limiting: Maximum 5 fan photo uploads per 10 minutes per IP
  await enforceRateLimit(event, {
    scope: 'fan-upload',
    maxRequests: 5,
    windowMs: 10 * 60 * 1000,
    errorMessage: 'För många uppladdningar på kort tid. Vänligen vänta några minuter innan du laddar upp fler bilder.',
  })

  const multipartData = await readMultipartFormData(event)
  if (!multipartData || multipartData.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Ingen information skickades med formuläret.',
      data: { code: 'NO_DATA' },
    })
  }

  // Extract fields
  let fileItem: MultiPartData | null = null
  let email = ''
  let caption = ''
  let location = ''
  let takenWhen = ''
  let uploaderName = ''
  let rulesAccepted = false
  let uploadOperationId: string | undefined

  for (const item of multipartData) {
    const fieldName = item.name
    if ((fieldName === 'file' || fieldName === 'photo' || item.filename) && item.data && item.data.length > 0) {
      fileItem = item
    } else if (fieldName === 'email' && item.data) {
      email = item.data.toString('utf-8').trim().toLowerCase()
    } else if (fieldName === 'caption' && item.data) {
      caption = item.data.toString('utf-8').trim()
    } else if (fieldName === 'location' && item.data) {
      location = item.data.toString('utf-8').trim()
    } else if (fieldName === 'takenWhen' && item.data) {
      takenWhen = item.data.toString('utf-8').trim()
    } else if (fieldName === 'uploaderName' && item.data) {
      uploaderName = item.data.toString('utf-8').trim()
    } else if (fieldName === 'rulesAccepted' && item.data) {
      const val = item.data.toString('utf-8').trim()
      rulesAccepted = val === 'true' || val === '1' || val === 'on'
    } else if (fieldName === 'uploadOperationId' && item.data) {
      const val = item.data.toString('utf-8').trim()
      if (val) uploadOperationId = val
    }
  }

  let result
  try {
    result = await handleFanCentralUpload(
      {
        fileData: fileItem?.data ?? Buffer.alloc(0),
        filename: fileItem?.filename,
        contentType: fileItem?.type,
        email,
        caption,
        location,
        takenWhen,
        uploaderName,
        rulesAccepted,
        uploadOperationId,
      },
      {
        db,
        env: process.env,
      },
    )
  } catch (err: unknown) {
    if (err instanceof FanUploadError) {
      if (err.statusCode >= 500) {
        console.error(`[Fan Upload] ${err.code} (${err.statusCode})`)
      }
      throw createError({
        statusCode: err.statusCode,
        statusMessage: err.statusMessage,
        message: err.message,
        data: {
          code: err.code,
          retryable: err.retryable,
          outcome: err.outcome,
        },
      })
    }
    console.error('[Fan Upload] Unexpected error during upload')
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      message: 'Kunde inte spara bildfilen på servern.',
      data: { code: 'UPLOAD_SAVE_FAILED' },
    })
  }

  // Check Discord notification setting (non-fatal)
  try {
    const settingsList = await db.select().from(siteSettings)
    const settingsMap: Record<string, string> = {}
    for (const s of settingsList) {
      settingsMap[s.key] = s.value
    }

    const discordWebhookUrl = settingsMap.discord_webhook_url
    const discordNotifyFanPhotos = settingsMap.discord_notify_fan_photos === 'true'

    if (discordWebhookUrl && discordNotifyFanPhotos) {
      const host = getRequestHeader(event, 'host') || 'www.sjundegunget.se'
      const protocol = host.includes('localhost') ? 'http' : 'https'
      const adminUrl = `${protocol}://${host}/admin/fancentral`

      await sendDiscordFanPhotoAlert(
        discordWebhookUrl,
        {
          id: result.submissionId,
          email,
          name: uploaderName,
          caption,
          location,
          takenWhen,
          mediaUrl: result.mediaUrl,
        },
        adminUrl,
      )
    }
  } catch (err: unknown) {
    console.error('[Fan Upload] Failed to send Discord notification:', err instanceof Error ? err.message : String(err))
    // Non-fatal, do not fail the upload
  }

  return {
    success: true,
    message: result.message,
  }
})
