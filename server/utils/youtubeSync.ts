import { db as defaultDb } from '../db/client'
import { siteSettings, videos } from '../db/schema'
import { sanitizeJobErrorMessage } from './jobs/auth'
import { saveSiteSettingsWithMedia, saveVideoWithMedia } from './media/contentTransactions'
import { publishToSocialMedia } from './social'
import { getServerErrorMessage } from './error-message'
import {
  DEFAULT_YOUTUBE_CHANNEL_ID,
  SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR,
  SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED,
  extractYouTubeHandle,
  getConfiguredYouTubeChannelIdFromSettings,
  isValidYouTubeChannelId,
  normalizeYouTubeChannelSetting,
} from './youtubeChannelConfig'

export interface ParsedYouTubeVideo {
  videoId: string
  title: string
  url: string
  publishedAt: number
  description?: string
  thumbnailUrl?: string
}

export interface YouTubeSocialFailure {
  videoId: string
  reason: string
}

export interface SyncYouTubeVideosOptions {
  force?: boolean
  db?: typeof defaultDb
  signal?: AbortSignal
  clock?: () => number
  assertActive?: () => Promise<void>
  runOwnedWrite?: <T>(work: (tx: typeof defaultDb) => Promise<T>) => Promise<T>
  resolveChannelIdImpl?: (input: string) => Promise<string>
  fetchFeedImpl?: (channelId: string, signal?: AbortSignal) => Promise<ParsedYouTubeVideo[]>
  publishSocialImpl?: typeof publishToSocialMedia
}

function unescapeXml(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

export function extractYouTubeId(urlOrId: string): string | null {
  const trimmed = urlOrId.trim()
  // Direct 11-char ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed
  }

  // Matches youtu.be/<id>, watch?v=<id>, embed/<id>, shorts/<id>
  const match = trimmed.match(
    /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([a-zA-Z0-9_-]{11})/,
  )
  return match && match[1] ? match[1] : null
}

async function fetchTextWithSignal(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<string> {
  if (externalSignal?.aborted) {
    throw Object.assign(new Error('YouTube-hämtningen avbröts före nätverksanrop.'), { name: 'AbortError' })
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onExternalAbort = () => controller.abort()
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  try {
    const res = await fetch(url, { headers, signal: controller.signal })
    if (!res.ok) {
      throw new Error(`YouTube svarade med HTTP ${res.status}`)
    }
    return await res.text()
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

export async function resolveChannelId(input: string, signal?: AbortSignal): Promise<string> {
  const trimmed = input.trim()
  if (isValidYouTubeChannelId(trimmed)) {
    return trimmed
  }

  // Handle formats like "@det7egunget", "det7egunget", or full URL "https://youtube.com/@det7egunget"
  const handle = extractYouTubeHandle(trimmed)

  // Pre-configured known channel ID for Det 7:e Gunget
  if (handle.toLowerCase() === 'det7egunget') {
    return DEFAULT_YOUTUBE_CHANNEL_ID
  }

  try {
    const html = await fetchTextWithSignal(
      `https://www.youtube.com/@${handle}`,
      {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'sv-SE,sv;q=0.9,en;q=0.8',
      },
      8000,
      signal,
    )

    const idMatch =
      html.match(/itemprop="channelId"\s+content="(UC[a-zA-Z0-9_-]{22})"/) ||
      html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/) ||
      html.match(/"externalId":"(UC[a-zA-Z0-9_-]{22})"/)

    if (idMatch && idMatch[1]) {
      return idMatch[1]
    }
  } catch (err: unknown) {
    console.warn(
      `[YouTube] Kunde inte slå upp kanal-ID från @${handle}:`,
      sanitizeJobErrorMessage(getServerErrorMessage(err, String(err))),
    )
  }

  // Fallback to raw input if resolution fails
  return trimmed
}

export async function fetchYouTubeFeed(channelId: string, signal?: AbortSignal): Promise<ParsedYouTubeVideo[]> {
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`
  const xml = await fetchTextWithSignal(
    feedUrl,
    {
      'User-Agent': 'DetSjundeGungetBot/1.0',
    },
    10_000,
    signal,
  )

  const entries: ParsedYouTubeVideo[] = []
  const entryMatches = xml.match(/<entry>[\s\S]*?<\/entry>/g) || []

  for (const entryXml of entryMatches) {
    const videoIdMatch = entryXml.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)
    if (!videoIdMatch || !videoIdMatch[1]) continue

    const videoId = videoIdMatch[1].trim()
    const titleMatch = entryXml.match(/<title>([^<]+)<\/title>/)
    const title = titleMatch && titleMatch[1] ? unescapeXml(titleMatch[1].trim()) : 'Ny video'

    const publishedMatch = entryXml.match(/<published>([^<]+)<\/published>/)
    const publishedAt = publishedMatch && publishedMatch[1] ? new Date(publishedMatch[1]).getTime() : Date.now()

    const descMatch = entryXml.match(/<media:description>([\s\S]*?)<\/media:description>/)
    const description = descMatch && descMatch[1] ? unescapeXml(descMatch[1].trim()) : undefined

    const thumbMatch = entryXml.match(/<media:thumbnail\s+[^>]*url="([^"]+)"/)
    const thumbnailUrl = thumbMatch && thumbMatch[1] ? thumbMatch[1] : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`

    entries.push({
      videoId,
      title,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      publishedAt,
      description,
      thumbnailUrl,
    })
  }

  return entries
}

export async function fetchOEmbed(urlOrId: string) {
  const videoId = extractYouTubeId(urlOrId)
  if (!videoId) {
    throw new Error('Ogiltig YouTube-länk eller video-ID')
  }

  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`
  const oEmbedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`

  const data = await $fetch<{
    title: string
    author_name: string
    thumbnail_url: string
    html: string
  }>(oEmbedUrl, { timeout: 6000 })

  return {
    videoId,
    videoUrl,
    title: data.title || 'YouTube-video',
    authorName: data.author_name || 'Det 7:e Gunget',
    thumbnailUrl: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    embedUrl: `https://www.youtube.com/embed/${videoId}`,
  }
}

export async function syncYouTubeVideos(options?: SyncYouTubeVideosOptions) {
  const dbInstance = options?.db ?? defaultDb
  const runOwnedWrite = options?.runOwnedWrite ?? (<T>(work: (tx: typeof defaultDb) => Promise<T>) => work(dbInstance))
  const nowMs = options?.clock ?? (() => Date.now())
  const resolveChannel = options?.resolveChannelIdImpl ?? ((input: string) => resolveChannelId(input, options?.signal))
  const fetchFeed = options?.fetchFeedImpl ?? fetchYouTubeFeed
  const publishSocial = options?.publishSocialImpl ?? publishToSocialMedia

  // 1. Hämta inställningar från site_settings
  const settingsList = await dbInstance.select().from(siteSettings)
  const map: Record<string, string> = {}
  for (const s of settingsList) {
    map[s.key] = s.value
  }

  const rawChannel = normalizeYouTubeChannelSetting(map.youtube_channel_id)
  const autoImport = map.youtube_auto_import !== 'false' // default true
  const autoSocial = map.youtube_auto_social !== 'false' // default true

  if (!options?.force && !autoImport) {
    return {
      success: true,
      skipped: true,
      partial: false,
      message: 'Automatisk YouTube-import är inaktiverad i inställningarna.',
      addedCount: 0,
      totalFound: 0,
      socialPublishedCount: 0,
      socialFailedCount: 0,
      socialFailures: [] as YouTubeSocialFailure[],
    }
  }

  // 2. Slå upp unikt channel ID om det är ett @handle (delad konsekvenslogik)
  let channelId = getConfiguredYouTubeChannelIdFromSettings(map) || ''
  if (!isValidYouTubeChannelId(channelId)) {
    channelId = await resolveChannel(rawChannel)
  }
  if (
    isValidYouTubeChannelId(channelId)
    && (map[SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED] !== channelId
      || map[SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR] !== rawChannel)
  ) {
    await runOwnedWrite((tx) =>
      saveSiteSettingsWithMedia(tx, [
        { key: SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED, value: channelId },
        { key: SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR, value: rawChannel },
      ]),
    )
  }

  if (!isValidYouTubeChannelId(channelId)) {
    throw new Error(`Kunde inte identifiera ett giltigt YouTube-kanal-ID (UC...) för "${rawChannel}".`)
  }

  // 3. Läs kanalens öppna RSS-feed
  const feedVideos = await fetchFeed(channelId, options?.signal)

  // 4. Jämför med befintliga videor i databasen
  const existingRows = await dbInstance.select({ youtubeId: videos.youtubeId }).from(videos)
  const existingIds = new Set(existingRows.map((r) => r.youtubeId))

  const newVideos = feedVideos.filter((v) => !existingIds.has(v.videoId))
  const addedVideos: Array<typeof videos.$inferInsert> = []
  const socialResults: Array<{ videoId: string; socialRes: Awaited<ReturnType<typeof publishToSocialMedia>> }> = []
  const socialFailures: YouTubeSocialFailure[] = []
  let socialPublishedCount = 0

  // 5. Spara nya videor i databasen (atomiskt med medie-referenser)
  // Videon sparas separat från sociala medier-publicering så en avbruten publicering
  // aldrig orsakar dubbletter av sparade videor eller blind omskickning.
  for (const item of newVideos) {
    await options?.assertActive?.()
    if (options?.signal?.aborted) {
      throw Object.assign(new Error('YouTube-videoimporten avbröts efter tidsgränsen.'), { name: 'AbortError' })
    }

    const thumbnailUrl = item.thumbnailUrl || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`
    const saved = await runOwnedWrite((tx) =>
      saveVideoWithMedia(tx, {
        youtubeId: item.videoId,
        title: item.title,
        description: item.description || null,
        url: item.url,
        thumbnailUrl,
        publishedAt: new Date(item.publishedAt),
        isActive: true,
        sortOrder: 0,
      }),
    )
    const newRow = {
      id: saved.id,
      youtubeId: item.videoId,
      title: item.title,
      description: item.description || null,
      url: item.url,
      thumbnailUrl,
      publishedAt: new Date(item.publishedAt),
      isActive: true,
      sortOrder: 0,
      createdAt: saved.updatedAt,
      updatedAt: saved.updatedAt,
    }
    addedVideos.push(newRow)

    // 6. Skicka till sociala medier om aktiverat (registrera utfall separat per video)
    if (autoSocial) {
      await options?.assertActive?.()
      if (options?.signal?.aborted) {
        throw Object.assign(new Error('YouTube-videoimporten avbröts före social publicering.'), { name: 'AbortError' })
      }
      try {
        const socialRes = await publishSocial(
          {
            type: 'video',
            title: item.title,
            videoUrl: item.url,
            embedUrl: `https://www.youtube.com/embed/${item.videoId}`,
            notes: item.description ? item.description.slice(0, 250) : undefined,
          },
          { signal: options?.signal },
        )
        const sanitizedSocialRes = {
          success: socialRes.success,
          simulated: socialRes.simulated,
          facebook: socialRes.facebook
            ? {
                success: socialRes.facebook.success,
                id: socialRes.facebook.id,
                error: socialRes.facebook.error ? sanitizeJobErrorMessage(socialRes.facebook.error) : undefined,
              }
            : undefined,
          instagram: socialRes.instagram
            ? {
                success: socialRes.instagram.success,
                id: socialRes.instagram.id,
                error: socialRes.instagram.error ? sanitizeJobErrorMessage(socialRes.instagram.error) : undefined,
              }
            : undefined,
          webhook: socialRes.webhook
            ? {
                success: socialRes.webhook.success,
                error: socialRes.webhook.error ? sanitizeJobErrorMessage(socialRes.webhook.error) : undefined,
              }
            : undefined,
          previewText: socialRes.previewText,
          message: sanitizeJobErrorMessage(socialRes.message),
        }
        socialResults.push({ videoId: item.videoId, socialRes: sanitizedSocialRes })
        const channelErrors: string[] = []
        if (sanitizedSocialRes.facebook && !sanitizedSocialRes.facebook.success) {
          channelErrors.push(`facebook: ${sanitizedSocialRes.facebook.error || 'fel'}`)
        }
        if (sanitizedSocialRes.instagram && !sanitizedSocialRes.instagram.success) {
          channelErrors.push(`instagram: ${sanitizedSocialRes.instagram.error || 'fel'}`)
        }
        if (sanitizedSocialRes.webhook && !sanitizedSocialRes.webhook.success) {
          channelErrors.push(`webhook: ${sanitizedSocialRes.webhook.error || 'fel'}`)
        }
        if (channelErrors.length > 0 || !sanitizedSocialRes.success) {
          socialFailures.push({
            videoId: item.videoId,
            reason: sanitizeJobErrorMessage(
              channelErrors.length > 0
                ? channelErrors.join('; ')
                : (sanitizedSocialRes.message || 'Social publicering misslyckades'),
            ),
          })
        } else if (!sanitizedSocialRes.simulated) {
          socialPublishedCount += 1
        }
      } catch (err: unknown) {
        if (
          options?.signal?.aborted ||
          (err instanceof Error && (err.name === 'AbortError' || err.name === 'JobOwnershipLostError'))
        ) {
          throw err
        }
        const reason = sanitizeJobErrorMessage(getServerErrorMessage(err, String(err)))
        socialFailures.push({ videoId: item.videoId, reason })
        console.error(`[Social] Fel vid auto-postning av YouTube-video ${item.videoId}:`, reason)
      }
    }
  }

  // 7. Uppdatera tidsstämpel för senaste synk (fenced inside write transaction)
  await options?.assertActive?.()
  const timestampStr = nowMs().toString()
  await runOwnedWrite((tx) => saveSiteSettingsWithMedia(tx, [{ key: 'youtube_last_synced', value: timestampStr }]))

  const socialFailedCount = socialFailures.length

  return {
    success: true,
    skipped: false,
    partial: socialFailedCount > 0,
    addedCount: addedVideos.length,
    totalFound: feedVideos.length,
    channelId,
    newVideos: addedVideos,
    socialResults,
    socialPublishedCount,
    socialFailedCount,
    socialFailures,
    lastSyncedAt: Number(timestampStr),
  }
}
