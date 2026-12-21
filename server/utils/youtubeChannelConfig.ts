export const DEFAULT_YOUTUBE_CHANNEL_SETTING = '@det7egunget'
export const DEFAULT_YOUTUBE_CHANNEL_ID = 'UCFbpKRd0ggDlw4RPIXwIauQ'

export const SETTINGS_KEY_YOUTUBE_CHANNEL_ID = 'youtube_channel_id'
export const SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED = 'youtube_channel_id_resolved'
export const SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR = 'youtube_channel_last_resolved_for'

export function isValidYouTubeChannelId(id: string | null | undefined): id is string {
  if (!id || typeof id !== 'string') return false
  return /^UC[a-zA-Z0-9_-]{22}$/.test(id.trim())
}

export function normalizeYouTubeChannelSetting(raw: string | null | undefined): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  return trimmed || DEFAULT_YOUTUBE_CHANNEL_SETTING
}

export function extractYouTubeHandle(input: string): string {
  const trimmed = input.trim()
  if (trimmed.includes('youtube.com/')) {
    const parts = trimmed.split('youtube.com/')
    const part = parts[1] || ''
    return part.replace(/^\/?@?/, '').split(/[/?#]/)[0] || ''
  }
  return trimmed.replace(/^@/, '')
}

/**
 * Returns the authoritative resolved UC... channel ID for the currently configured
 * `youtube_channel_id` setting without performing any network calls, or null if
 * the current setting has not yet been resolved.
 *
 * Never returns a stale `youtube_channel_id_resolved` belonging to a different
 * previously configured channel.
 */
export function getConfiguredYouTubeChannelIdFromSettings(
  settingsMap: Record<string, string | undefined>,
): string | null {
  const configured = normalizeYouTubeChannelSetting(settingsMap[SETTINGS_KEY_YOUTUBE_CHANNEL_ID])

  if (isValidYouTubeChannelId(configured)) {
    return configured
  }

  const handle = extractYouTubeHandle(configured)
  if (handle.toLowerCase() === 'det7egunget') {
    return DEFAULT_YOUTUBE_CHANNEL_ID
  }

  const resolved = settingsMap[SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED]?.trim() || ''
  const lastResolvedFor = settingsMap[SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR]?.trim() || ''

  if (isValidYouTubeChannelId(resolved) && lastResolvedFor === configured) {
    return resolved
  }

  return null
}
