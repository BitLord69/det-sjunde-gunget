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

export type YouTubeDiscoverySource = 'data_api' | 'rss_fallback' | 'rss' | 'custom'

export interface YouTubeDiscoveryFetchResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
  json?: () => Promise<unknown>
}

export type YouTubeDiscoveryFetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<YouTubeDiscoveryFetchResponse>

export interface YouTubeDiscoveryResult {
  videos: ParsedYouTubeVideo[]
  source: YouTubeDiscoverySource
}

export interface SyncYouTubeVideosOptions {
  force?: boolean
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  clock?: () => number
  retryDelayMs?: number
  assertActive?: () => Promise<void>
  runOwnedWrite?: <T>(work: (tx: typeof defaultDb) => Promise<T>) => Promise<T>
  resolveChannelIdImpl?: (input: string) => Promise<string>
  fetchFeedImpl?: (channelId: string, signal?: AbortSignal) => Promise<ParsedYouTubeVideo[]>
  fetchImpl?: YouTubeDiscoveryFetchLike
  publishSocialImpl?: typeof publishToSocialMedia
}

const YOUTUBE_DATA_API_BASE_URL = 'https://www.googleapis.com/youtube/v3'
const YOUTUBE_DISCOVERY_API_TIMEOUT_MS = 8_000
const YOUTUBE_DISCOVERY_API_MAX_RETRIES = 1
const YOUTUBE_RSS_TIMEOUT_MS = 8_000
const YOUTUBE_RSS_MAX_RETRIES = 1
const YOUTUBE_DISCOVERY_MAX_RESULTS = 15
const DEFAULT_DISCOVERY_RETRY_DELAY_MS = 300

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

function isAbortOrOwnershipError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return true
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'JobOwnershipLostError')) {
    return true
  }
  return false
}

function createAbortError(message: string): Error {
  return Object.assign(new Error(message), { name: 'AbortError' })
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError('YouTube-hämtningen avbröts under väntetid.')
  }
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(createAbortError('YouTube-hämtningen avbröts under väntetid.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

async function fetchTextWithSignal(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
  fetchImpl: YouTubeDiscoveryFetchLike = fetch,
  secretsToRedact: Array<string | undefined | null> = [],
): Promise<string> {
  if (externalSignal?.aborted) {
    throw createAbortError('YouTube-hämtningen avbröts före nätverksanrop.')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onExternalAbort = () => controller.abort()
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal })
    if (!res.ok) {
      throw Object.assign(new Error(`YouTube svarade med HTTP ${res.status}`), {
        httpStatus: res.status,
      })
    }
    return await res.text()
  } catch (err: unknown) {
    if (externalSignal?.aborted) {
      throw createAbortError('YouTube-hämtningen avbröts efter tidsgränsen.')
    }
    if (err instanceof Error && 'httpStatus' in err) {
      throw err
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw Object.assign(new Error('Tidsgränsen överskreds vid anrop till YouTube.'), {
        retryable: true,
      })
    }
    throw Object.assign(
      new Error(sanitizeJobErrorMessage(getServerErrorMessage(err, String(err)), secretsToRedact)),
      { retryable: true },
    )
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

async function fetchJsonWithRetries(
  url: string,
  apiKey: string,
  options: {
    timeoutMs?: number
    maxRetries?: number
    retryDelayMs?: number
    signal?: AbortSignal
    fetchImpl?: YouTubeDiscoveryFetchLike
  } = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? YOUTUBE_DISCOVERY_API_TIMEOUT_MS
  const maxRetries = options.maxRetries ?? YOUTUBE_DISCOVERY_API_MAX_RETRIES
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_DISCOVERY_RETRY_DELAY_MS
  const fetchImpl = options.fetchImpl ?? fetch

  let lastError: Error | null = null
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw createAbortError('YouTube Data API-anropet avbröts före nätverksanrop.')
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onExternalAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onExternalAbort, { once: true })

    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })

      let parsedBody: unknown = null
      try {
        parsedBody = typeof res.json === 'function' ? await res.json() : JSON.parse(await res.text())
      } catch {
        if (res.ok) {
          throw new Error('Ogiltigt JSON-svar från YouTube Data API v3.')
        }
      }

      if (!res.ok) {
        const apiErrorMessage = extractYouTubeApiErrorReason(parsedBody, apiKey)
        const err = new Error(
          apiErrorMessage
            ? `YouTube Data API v3 svarade med HTTP ${res.status} (${apiErrorMessage})`
            : `YouTube Data API v3 svarade med HTTP ${res.status}`,
        )
        if (isRetryableHttpStatus(res.status) && attempt < maxRetries) {
          lastError = err
          await sleepWithAbort(retryDelayMs * (attempt + 1), options.signal)
          continue
        }
        throw err
      }

      if (!parsedBody || typeof parsedBody !== 'object') {
        throw new Error('Oväntat svarsformat från YouTube Data API v3.')
      }
      return parsedBody
    } catch (err: unknown) {
      if (isAbortOrOwnershipError(err, options.signal)) {
        throw createAbortError('YouTube Data API-anropet avbröts efter tidsgränsen.')
      }
      const isTimeoutAbort = err instanceof Error && err.name === 'AbortError'
      const normalizedError = isTimeoutAbort
        ? new Error('Tidsgränsen överskreds vid anrop till YouTube Data API v3.')
        : new Error(sanitizeJobErrorMessage(getServerErrorMessage(err, String(err)), [apiKey]))

      const isAlreadyClassifiedHttpError =
        err instanceof Error && err.message.startsWith('YouTube Data API v3 svarade med HTTP ')
      if (!isAlreadyClassifiedHttpError && attempt < maxRetries) {
        lastError = normalizedError
        await sleepWithAbort(retryDelayMs * (attempt + 1), options.signal)
        continue
      }
      throw normalizedError
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  throw lastError ?? new Error('YouTube Data API v3 misslyckades.')
}

function extractYouTubeApiErrorReason(payload: unknown, apiKey: string): string | null {
  if (!payload || typeof payload !== 'object') return null
  const errObj = (payload as { error?: unknown }).error
  if (!errObj || typeof errObj !== 'object') return null
  const errors = (errObj as { errors?: unknown }).errors
  if (Array.isArray(errors) && errors[0] && typeof errors[0] === 'object') {
    const reason = (errors[0] as { reason?: unknown }).reason
    if (typeof reason === 'string' && reason.trim()) {
      return sanitizeJobErrorMessage(reason.trim(), [apiKey])
    }
  }
  const message = (errObj as { message?: unknown }).message
  if (typeof message === 'string' && message.trim()) {
    return sanitizeJobErrorMessage(message.trim(), [apiKey])
  }
  return null
}

export function buildChannelUploadsPlaylistUrl(channelId: string, apiKey: string): string {
  const url = new URL(`${YOUTUBE_DATA_API_BASE_URL}/channels`)
  url.searchParams.set('part', 'contentDetails')
  url.searchParams.set('id', channelId)
  url.searchParams.set('fields', 'items(id,contentDetails/relatedPlaylists/uploads)')
  url.searchParams.set('key', apiKey)
  return url.toString()
}

export function buildPlaylistItemsUrl(
  playlistId: string,
  apiKey: string,
  maxResults: number = YOUTUBE_DISCOVERY_MAX_RESULTS,
): string {
  const url = new URL(`${YOUTUBE_DATA_API_BASE_URL}/playlistItems`)
  url.searchParams.set('part', 'snippet,contentDetails')
  url.searchParams.set('playlistId', playlistId)
  url.searchParams.set('maxResults', String(maxResults))
  url.searchParams.set(
    'fields',
    'items(snippet(title,description,publishedAt,thumbnails(high/url,medium/url,default/url),resourceId/videoId),contentDetails(videoId,videoPublishedAt))',
  )
  url.searchParams.set('key', apiKey)
  return url.toString()
}

export function parseUploadsPlaylistId(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Oväntat channels.list-svar från YouTube Data API v3.')
  }
  const items = (payload as { items?: unknown }).items
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('YouTube Data API v3 hittade ingen kanal för angivet kanal-ID.')
  }
  const first = items[0] as {
    contentDetails?: { relatedPlaylists?: { uploads?: unknown } }
  }
  const uploads = first?.contentDetails?.relatedPlaylists?.uploads
  if (typeof uploads !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(uploads.trim())) {
    throw new Error('YouTube Data API v3 saknar giltig uploads-spellista för kanalen.')
  }
  return uploads.trim()
}

export function parsePlaylistItemsResponse(
  payload: unknown,
  nowMs: () => number = () => Date.now(),
): ParsedYouTubeVideo[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Oväntat playlistItems.list-svar från YouTube Data API v3.')
  }
  const items = (payload as { items?: unknown }).items
  if (!Array.isArray(items)) {
    throw new Error('YouTube Data API v3 playlistItems.list-svaret saknar giltig items-lista.')
  }

  const entries: ParsedYouTubeVideo[] = []
  const seenIds = new Set<string>()

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as {
      snippet?: {
        title?: unknown
        description?: unknown
        publishedAt?: unknown
        resourceId?: { videoId?: unknown }
        thumbnails?: {
          high?: { url?: unknown }
          medium?: { url?: unknown }
          default?: { url?: unknown }
        }
      }
      contentDetails?: {
        videoId?: unknown
        videoPublishedAt?: unknown
      }
    }

    const rawVideoId =
      typeof item.contentDetails?.videoId === 'string'
        ? item.contentDetails.videoId.trim()
        : typeof item.snippet?.resourceId?.videoId === 'string'
          ? item.snippet.resourceId.videoId.trim()
          : ''

    if (!/^[a-zA-Z0-9_-]{11}$/.test(rawVideoId) || seenIds.has(rawVideoId)) {
      continue
    }
    seenIds.add(rawVideoId)

    const rawTitle = typeof item.snippet?.title === 'string' ? item.snippet.title.trim() : ''
    const title = rawTitle || 'Ny video'

    const rawPublished =
      typeof item.contentDetails?.videoPublishedAt === 'string' && item.contentDetails.videoPublishedAt.trim()
        ? item.contentDetails.videoPublishedAt.trim()
        : typeof item.snippet?.publishedAt === 'string' && item.snippet.publishedAt.trim()
          ? item.snippet.publishedAt.trim()
          : ''
    const parsedTime = rawPublished ? Date.parse(rawPublished) : Number.NaN
    const publishedAt = Number.isFinite(parsedTime) ? parsedTime : nowMs()

    const rawDesc = typeof item.snippet?.description === 'string' ? item.snippet.description.trim() : ''
    const description = rawDesc || undefined

    const thumbUrl =
      (typeof item.snippet?.thumbnails?.high?.url === 'string' && item.snippet.thumbnails.high.url.trim()) ||
      (typeof item.snippet?.thumbnails?.medium?.url === 'string' && item.snippet.thumbnails.medium.url.trim()) ||
      (typeof item.snippet?.thumbnails?.default?.url === 'string' && item.snippet.thumbnails.default.url.trim()) ||
      `https://i.ytimg.com/vi/${rawVideoId}/hqdefault.jpg`

    entries.push({
      videoId: rawVideoId,
      title,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      publishedAt,
      description,
      thumbnailUrl: thumbUrl,
    })
  }

  return entries
}

export async function fetchYouTubeVideosViaDataApi(
  channelId: string,
  apiKey: string,
  options: {
    signal?: AbortSignal
    fetchImpl?: YouTubeDiscoveryFetchLike
    retryDelayMs?: number
    clock?: () => number
  } = {},
): Promise<ParsedYouTubeVideo[]> {
  const channelsUrl = buildChannelUploadsPlaylistUrl(channelId, apiKey)
  const channelsPayload = await fetchJsonWithRetries(channelsUrl, apiKey, {
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    retryDelayMs: options.retryDelayMs,
  })
  const uploadsPlaylistId = parseUploadsPlaylistId(channelsPayload)

  const playlistItemsUrl = buildPlaylistItemsUrl(uploadsPlaylistId, apiKey)
  const playlistPayload = await fetchJsonWithRetries(playlistItemsUrl, apiKey, {
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    retryDelayMs: options.retryDelayMs,
  })

  return parsePlaylistItemsResponse(playlistPayload, options.clock)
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

export function parseYouTubeFeedXml(
  xml: string,
  nowMs: () => number = () => Date.now(),
): ParsedYouTubeVideo[] {
  const entries: ParsedYouTubeVideo[] = []
  const seenIds = new Set<string>()
  const entryMatches = xml.match(/<entry>[\s\S]*?<\/entry>/g) || []

  for (const entryXml of entryMatches) {
    const videoIdMatch = entryXml.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)
    if (!videoIdMatch || !videoIdMatch[1]) continue

    const videoId = videoIdMatch[1].trim()
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId) || seenIds.has(videoId)) continue
    seenIds.add(videoId)

    const titleMatch = entryXml.match(/<title>([^<]+)<\/title>/)
    const title = titleMatch && titleMatch[1] ? unescapeXml(titleMatch[1].trim()) : 'Ny video'

    const publishedMatch = entryXml.match(/<published>([^<]+)<\/published>/)
    const parsedTime = publishedMatch && publishedMatch[1] ? new Date(publishedMatch[1]).getTime() : Number.NaN
    const publishedAt = Number.isFinite(parsedTime) ? parsedTime : nowMs()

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

export async function fetchYouTubeFeed(
  channelId: string,
  signal?: AbortSignal,
  options: {
    fetchImpl?: YouTubeDiscoveryFetchLike
    maxRetries?: number
    retryDelayMs?: number
    timeoutMs?: number
    clock?: () => number
  } = {},
): Promise<ParsedYouTubeVideo[]> {
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`
  const maxRetries = options.maxRetries ?? YOUTUBE_RSS_MAX_RETRIES
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_DISCOVERY_RETRY_DELAY_MS
  const timeoutMs = options.timeoutMs ?? YOUTUBE_RSS_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? fetch

  let lastError: Error | null = null
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const xml = await fetchTextWithSignal(
        feedUrl,
        {
          'User-Agent': 'DetSjundeGungetBot/1.0',
        },
        timeoutMs,
        signal,
        fetchImpl,
      )
      return parseYouTubeFeedXml(xml, options.clock)
    } catch (err: unknown) {
      if (isAbortOrOwnershipError(err, signal)) {
        throw err
      }
      const httpStatus =
        err && typeof err === 'object' && 'httpStatus' in err
          ? Number((err as { httpStatus?: unknown }).httpStatus)
          : null
      const retryableFlag = Boolean(
        err && typeof err === 'object' && 'retryable' in err && (err as { retryable?: unknown }).retryable,
      )
      const shouldRetry =
        attempt < maxRetries && (retryableFlag || (httpStatus !== null && isRetryableHttpStatus(httpStatus)))

      lastError = err instanceof Error ? err : new Error(String(err))
      if (shouldRetry) {
        await sleepWithAbort(retryDelayMs * (attempt + 1), signal)
        continue
      }
      throw lastError
    }
  }

  throw lastError ?? new Error('YouTube RSS-hämtning misslyckades.')
}

export async function discoverYouTubeVideos(
  channelId: string,
  options: {
    apiKey?: string
    signal?: AbortSignal
    fetchImpl?: YouTubeDiscoveryFetchLike
    retryDelayMs?: number
    clock?: () => number
  } = {},
): Promise<YouTubeDiscoveryResult> {
  const apiKey = options.apiKey?.trim() || ''
  let dataApiErrorReason: string | null = null

  if (apiKey) {
    try {
      const apiVideos = await fetchYouTubeVideosViaDataApi(channelId, apiKey, {
        signal: options.signal,
        fetchImpl: options.fetchImpl,
        retryDelayMs: options.retryDelayMs,
        clock: options.clock,
      })
      return { videos: apiVideos, source: 'data_api' }
    } catch (err: unknown) {
      if (isAbortOrOwnershipError(err, options.signal)) {
        throw err
      }
      dataApiErrorReason = sanitizeJobErrorMessage(getServerErrorMessage(err, String(err)), [apiKey])
      console.warn(
        `[YouTube] Data API v3-upptäckt misslyckades (${dataApiErrorReason}); faller tillbaka på begränsad RSS-feed.`,
      )
    }
  }

  try {
    const rssVideos = await fetchYouTubeFeed(channelId, options.signal, {
      fetchImpl: options.fetchImpl,
      retryDelayMs: options.retryDelayMs,
      clock: options.clock,
    })
    return {
      videos: rssVideos,
      source: dataApiErrorReason ? 'rss_fallback' : 'rss',
    }
  } catch (rssErr: unknown) {
    if (isAbortOrOwnershipError(rssErr, options.signal)) {
      throw rssErr
    }
    const rssReason = sanitizeJobErrorMessage(getServerErrorMessage(rssErr, String(rssErr)), [apiKey])
    if (dataApiErrorReason) {
      throw new Error(
        sanitizeJobErrorMessage(
          `YouTube Data API v3 misslyckades (${dataApiErrorReason}) och RSS-reserv misslyckades (${rssReason})`,
          [apiKey],
        ),
        { cause: rssErr },
      )
    }
    throw new Error(rssReason, { cause: rssErr })
  }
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
  const env = options?.env ?? process.env
  const runOwnedWrite = options?.runOwnedWrite ?? (<T>(work: (tx: typeof defaultDb) => Promise<T>) => work(dbInstance))
  const nowMs = options?.clock ?? (() => Date.now())
  const resolveChannel = options?.resolveChannelIdImpl ?? ((input: string) => resolveChannelId(input, options?.signal))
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

  // 3. Upptäck kanalens senaste videor (YouTube Data API v3 primärt, begränsad RSS-feed som reserv)
  let discoverySource: YouTubeDiscoverySource = 'custom'
  let feedVideos: ParsedYouTubeVideo[]
  if (options?.fetchFeedImpl) {
    feedVideos = await options.fetchFeedImpl(channelId, options?.signal)
  } else {
    const discovered = await discoverYouTubeVideos(channelId, {
      apiKey: env.YOUTUBE_API_KEY?.trim() || '',
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
      retryDelayMs: options?.retryDelayMs,
      clock: nowMs,
    })
    feedVideos = discovered.videos
    discoverySource = discovered.source
  }

  // Deduplicera upptäckta videor inom samma körning
  const uniqueFeedVideos: ParsedYouTubeVideo[] = []
  const seenFeedIds = new Set<string>()
  for (const v of feedVideos) {
    if (!v.videoId || seenFeedIds.has(v.videoId)) continue
    seenFeedIds.add(v.videoId)
    uniqueFeedVideos.push(v)
  }
  feedVideos = uniqueFeedVideos

  await options?.assertActive?.()
  if (options?.signal?.aborted) {
    throw createAbortError('YouTube-videoimporten avbröts före databasjämförelse.')
  }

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
    discoverySource,
    channelId,
    newVideos: addedVideos,
    socialResults,
    socialPublishedCount,
    socialFailedCount,
    socialFailures,
    lastSyncedAt: Number(timestampStr),
  }
}
