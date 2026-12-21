import { inArray } from 'drizzle-orm'
import { db } from '../../db/client'
import { siteSettings } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'
import { saveSiteSettingsWithMedia } from '../../utils/media/contentTransactions'
import {
  SETTINGS_KEY_YOUTUBE_CHANNEL_ID,
  SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR,
  SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED,
  normalizeYouTubeChannelSetting,
} from '../../utils/youtubeChannelConfig'
import { SETTINGS_KEY_CHANNEL_STATS } from '../../utils/youtubeStatsSync'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const body = await readBody(event)

  const entries: Array<{ key: string; value: string }> = []

  if (body.newsletterEnabled !== undefined) {
    entries.push({ key: 'newsletter_enabled', value: body.newsletterEnabled ? 'true' : 'false' })
  }

  if (body.landingSongCount !== undefined) {
    const songCountVal = String(Math.max(2, Math.min(10, parseInt(body.landingSongCount, 10) || 4)))
    entries.push({ key: 'landing_song_count', value: songCountVal })
  }

  if (body.landingMerchCount !== undefined) {
    const merchCountVal = String(Math.max(2, Math.min(8, parseInt(body.landingMerchCount, 10) || 4)))
    entries.push({ key: 'landing_merch_count', value: merchCountVal })
  }

  if (body.geminiApiKey !== undefined) {
    entries.push({ key: 'gemini_api_key', value: body.geminiApiKey.trim() })
  }

  if (body.customCoverPrompt !== undefined) {
    entries.push({ key: 'custom_cover_prompt', value: body.customCoverPrompt.trim() })
  }

  if (body.discordWebhookUrl !== undefined) {
    entries.push({ key: 'discord_webhook_url', value: body.discordWebhookUrl.trim() })
  }

  if (body.discordNotifyBookings !== undefined) {
    entries.push({ key: 'discord_notify_bookings', value: body.discordNotifyBookings ? 'true' : 'false' })
  }

  if (body.discordNotifyFanPhotos !== undefined) {
    entries.push({ key: 'discord_notify_fan_photos', value: body.discordNotifyFanPhotos ? 'true' : 'false' })
  }

  if (body.discordNotifyGuestbook !== undefined) {
    entries.push({ key: 'discord_notify_guestbook', value: body.discordNotifyGuestbook ? 'true' : 'false' })
  }

  if (body.discordNotifyDailyStats !== undefined) {
    entries.push({ key: 'discord_notify_daily_stats', value: body.discordNotifyDailyStats ? 'true' : 'false' })
  }

  if (body.discordStatsRange !== undefined) {
    const validRanges = ['today', '7d', '30d', '90d', 'all']
    const cleanRange = validRanges.includes(String(body.discordStatsRange)) ? String(body.discordStatsRange) : '7d'
    entries.push({ key: 'discord_stats_range', value: cleanRange })
  }

  if (body.notificationEmail !== undefined) {
    entries.push({ key: 'notification_email', value: body.notificationEmail.trim() })
  }

  if (body.socialMockMode !== undefined) {
    entries.push({ key: 'social_mock_mode', value: body.socialMockMode ? 'true' : 'false' })
  }

  let youtubeChannelChanged = false
  if (body.youtubeChannelId !== undefined) {
    const nextChannelValue = String(body.youtubeChannelId).trim()
    const [existingChannelRow] = await db
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(inArray(siteSettings.key, [SETTINGS_KEY_YOUTUBE_CHANNEL_ID]))
      .limit(1)
    const prevNormalized = normalizeYouTubeChannelSetting(existingChannelRow?.value)
    const nextNormalized = normalizeYouTubeChannelSetting(nextChannelValue)
    youtubeChannelChanged = prevNormalized !== nextNormalized
    entries.push({ key: SETTINGS_KEY_YOUTUBE_CHANNEL_ID, value: nextChannelValue })
  }

  if (body.youtubeAutoImport !== undefined) {
    entries.push({ key: 'youtube_auto_import', value: body.youtubeAutoImport ? 'true' : 'false' })
  }

  if (body.youtubeAutoSocial !== undefined) {
    entries.push({ key: 'youtube_auto_social', value: body.youtubeAutoSocial ? 'true' : 'false' })
  }

  if (entries.length > 0) {
    await saveSiteSettingsWithMedia(db, entries)
  }

  if (youtubeChannelChanged) {
    await db
      .delete(siteSettings)
      .where(
        inArray(siteSettings.key, [
          SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED,
          SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR,
          SETTINGS_KEY_CHANNEL_STATS,
        ]),
      )
  }

  return { success: true }
})
