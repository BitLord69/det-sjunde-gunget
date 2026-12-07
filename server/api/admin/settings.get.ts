import { db } from '../../db/client'
import { siteSettings } from '../../db/schema'
import { requireAdminAuth } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)
  const list = await db.select().from(siteSettings)
  const map: Record<string, string> = {}
  for (const s of list) {
    map[s.key] = s.value
  }

  const isMockDefault = process.env.SOCIAL_MOCK_MODE === 'true' || process.env.SOCIAL_DRY_RUN === 'true'
  const validRanges = ['today', '7d', '30d', '90d', 'all']
  const savedRange = map.discord_stats_range || '7d'

  return {
    newsletterEnabled: map.newsletter_enabled === 'true',
    landingSongCount: map.landing_song_count ? Math.max(2, Math.min(10, parseInt(map.landing_song_count, 10))) : 4,
    landingMerchCount: map.landing_merch_count ? Math.max(2, Math.min(8, parseInt(map.landing_merch_count, 10))) : 4,
    lastMerchSync: map.last_merch_sync ? parseInt(map.last_merch_sync, 10) : null,
    geminiApiKey: map.gemini_api_key || '',
    hasEnvGeminiKey: Boolean(process.env.GEMINI_API_KEY),
    customCoverPrompt: map.custom_cover_prompt || '',
    discordWebhookUrl: map.discord_webhook_url || '',
    discordNotifyBookings: map.discord_notify_bookings !== 'false',
    discordNotifyFanPhotos: map.discord_notify_fan_photos === 'true',
    discordNotifyGuestbook: map.discord_notify_guestbook === 'true',
    discordNotifyDailyStats: map.discord_notify_daily_stats !== 'false',
    discordStatsRange: validRanges.includes(savedRange) ? savedRange : '7d',
    notificationEmail: map.notification_email || process.env.BREVO_CONTACT_EMAIL || 'info@det7egunget.se',
    socialMockMode: map.social_mock_mode !== undefined ? map.social_mock_mode === 'true' : isMockDefault,
    youtubeChannelId: map.youtube_channel_id || '@det7egunget',
    youtubeChannelIdResolved: map.youtube_channel_id_resolved || 'UCFbpKRd0ggDlw4RPIXwIauQ',
    youtubeAutoImport: map.youtube_auto_import !== 'false',
    youtubeAutoSocial: map.youtube_auto_social !== 'false',
    youtubeLastSynced: map.youtube_last_synced ? parseInt(map.youtube_last_synced, 10) : null,
    settings: map,
  }
})
