import { randomUUID } from 'node:crypto'
import { and, eq, isNull, lte, or } from 'drizzle-orm'
import { db as defaultDb } from '../db/client'
import { siteSettings, videos } from '../db/schema'
import { resolveChannelId } from './youtubeSync'

export const YOUTUBE_DATA_API_BASE_URL = 'https://www.googleapis.com/youtube/v3'
export const YOUTUBE_VIDEOS_BATCH_LIMIT = 50
export const YOUTUBE_STATS_RETENTION_DAYS = 30
export const YOUTUBE_STATS_RETENTION_MS = YOUTUBE_STATS_RETENTION_DAYS * 24 * 60 * 60 * 1000
export const YOUTUBE_STATS_MANUAL_COOLDOWN_MS = 60 * 1000
export const YOUTUBE_STATS_LOCK_TTL_MS = 2 * 60 * 1000
export const YOUTUBE_API_TIMEOUT_MS = 8000
export const YOUTUBE_API_MAX_RETRIES = 2

export const SETTINGS_KEY_CHANNEL_STATS = 'youtube_channel_stats_json'
export const SETTINGS_KEY_SYNC_STATUS = 'youtube_stats_sync_status_json'
export const SETTINGS_KEY_SYNC_LOCK = 'youtube_stats_sync_lock_json'
export const SETTINGS_KEY_MANUAL_COOLDOWN = 'youtube_stats_manual_cooldown_until'

export type YouTubeStatsSyncStatusCode =
  | 'updated'
  | 'partial'
  | 'missing_api_key'
  | 'quota_exceeded'
  | 'invalid_api_key'
  | 'failed'
  | 'in_progress'
  | 'cooldown'

export interface YouTubeChannelStatistics {
  channelId: string
  subscriberCount: number | null
  hiddenSubscriberCount: boolean
  viewCount: number | null
  videoCount: number | null
  syncedAt: number
}

export interface YouTubeStatsSyncSummary {
  status: YouTubeStatsSyncStatusCode
  trigger: 'cron' | 'manual'
  lastAttemptedAt: number
  lastSucceededAt: number | null
  updatedCount: number
  unavailableCount: number
  failedCount: number
  totalEligible: number
  batchCount: number
  channelUpdated: boolean
  messageSv: string
  errorCode: string | null
  retryAfterMs?: number
}

export interface ParsedVideoStatistics {
  videoId: string
  viewCount: number | null
  likeCount: number | null
  commentCount: number | null
}

export interface ParsedChannelStatistics {
  channelId: string
  subscriberCount: number | null
  hiddenSubscriberCount: boolean
  viewCount: number | null
  videoCount: number | null
}

export interface YouTubeFetchResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

export type YouTubeFetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<YouTubeFetchResponse>

export interface SyncYouTubeStatisticsOptions {
  db?: typeof defaultDb
  env?: NodeJS.ProcessEnv
  clock?: () => number
  fetchImpl?: YouTubeFetchLike
  trigger?: 'cron' | 'manual'
  retryDelayMs?: number
  cooldownMs?: number
  bypassCooldown?: boolean
}

const inProcessLocks = new WeakMap<object, boolean>()

export function isValidYouTubeVideoId(id: string | null | undefined): boolean {
  if (!id || typeof id !== 'string') return false
  return /^[a-zA-Z0-9_-]{11}$/.test(id.trim())
}

export function isValidYouTubeChannelId(id: string | null | undefined): boolean {
  if (!id || typeof id !== 'string') return false
  return /^UC[a-zA-Z0-9_-]{22}$/.test(id.trim())
}

/**
 * Parses a YouTube Data API count string or integer into a safe non-negative integer,
 * preserving 0 while returning null for missing, hidden, negative, or malformed values.
 */
export function parseYouTubeCount(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

export function toTimestampMs(value: Date | number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? ms : null
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const asNum = Number(trimmed)
    if (Number.isFinite(asNum) && /^\d+$/.test(trimmed)) return asNum
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function isYouTubeStatsFresh(
  syncedAt: Date | number | string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const ts = toTimestampMs(syncedAt)
  if (ts === null) return false
  return nowMs - ts <= YOUTUBE_STATS_RETENTION_MS
}

export function maskExpiredVideoStats<
  T extends {
    youtubeViewCount?: number | null
    youtubeLikeCount?: number | null
    youtubeCommentCount?: number | null
    youtubeStatsSyncedAt?: Date | string | number | null
  },
>(video: T, nowMs: number = Date.now()): T {
  if (isYouTubeStatsFresh(video.youtubeStatsSyncedAt, nowMs)) {
    return video
  }
  if (
    video.youtubeViewCount === null
    && video.youtubeLikeCount === null
    && video.youtubeCommentCount === null
    && video.youtubeStatsSyncedAt === null
  ) {
    return video
  }
  return {
    ...video,
    youtubeViewCount: null,
    youtubeLikeCount: null,
    youtubeCommentCount: null,
    youtubeStatsSyncedAt: null,
  }
}

export function sanitizeYouTubeError(raw: unknown, apiKey?: string): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? 'Okänt fel')
  if (apiKey && apiKey.trim().length > 0) {
    msg = msg.split(apiKey.trim()).join('[REDACTED]')
  }
  msg = msg
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
  return msg.slice(0, 300)
}

export function chunkYouTubeIds(ids: string[], batchSize: number = YOUTUBE_VIDEOS_BATCH_LIMIT): string[][] {
  const size = Math.max(1, Math.min(YOUTUBE_VIDEOS_BATCH_LIMIT, batchSize))
  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of ids) {
    const trimmed = raw.trim()
    if (!isValidYouTubeVideoId(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    unique.push(trimmed)
  }
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += size) {
    chunks.push(unique.slice(i, i + size))
  }
  return chunks
}

export function buildVideosStatisticsUrl(videoIds: string[], apiKey: string): string {
  const url = new URL(`${YOUTUBE_DATA_API_BASE_URL}/videos`)
  url.searchParams.set('part', 'statistics')
  url.searchParams.set('id', videoIds.join(','))
  url.searchParams.set('fields', 'items(id,statistics(viewCount,likeCount,commentCount))')
  url.searchParams.set('key', apiKey)
  return url.toString()
}

export function buildChannelStatisticsUrl(channelId: string, apiKey: string): string {
  const url = new URL(`${YOUTUBE_DATA_API_BASE_URL}/channels`)
  url.searchParams.set('part', 'statistics')
  url.searchParams.set('id', channelId)
  url.searchParams.set('fields', 'items(id,statistics(subscriberCount,hiddenSubscriberCount,viewCount,videoCount))')
  url.searchParams.set('key', apiKey)
  return url.toString()
}

export function parseVideosStatisticsResponse(payload: unknown): Map<string, ParsedVideoStatistics> {
  const result = new Map<string, ParsedVideoStatistics>()
  if (!payload || typeof payload !== 'object') return result
  const items = (payload as { items?: unknown }).items
  if (!Array.isArray(items)) return result

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as { id?: unknown; statistics?: unknown }
    const videoId = typeof item.id === 'string' ? item.id.trim() : ''
    if (!isValidYouTubeVideoId(videoId)) continue

    const stats = item.statistics && typeof item.statistics === 'object'
      ? (item.statistics as Record<string, unknown>)
      : {}

    result.set(videoId, {
      videoId,
      viewCount: parseYouTubeCount(stats.viewCount),
      likeCount: parseYouTubeCount(stats.likeCount),
      commentCount: parseYouTubeCount(stats.commentCount),
    })
  }
  return result
}

export function parseChannelStatisticsResponse(
  payload: unknown,
  expectedChannelId: string,
): ParsedChannelStatistics | null {
  if (!payload || typeof payload !== 'object') return null
  const items = (payload as { items?: unknown }).items
  if (!Array.isArray(items) || items.length === 0) return null

  const matched = items.find(
    (entry): entry is { id?: unknown; statistics?: unknown } =>
      Boolean(entry && typeof entry === 'object' && (entry as { id?: unknown }).id === expectedChannelId),
  ) || (items[0] && typeof items[0] === 'object' ? (items[0] as { id?: unknown; statistics?: unknown }) : null)

  if (!matched || typeof matched.id !== 'string' || !isValidYouTubeChannelId(matched.id)) {
    return null
  }
  if (matched.id !== expectedChannelId) {
    return null
  }

  const stats = matched.statistics && typeof matched.statistics === 'object'
    ? (matched.statistics as Record<string, unknown>)
    : null
  if (!stats) return null

  const hiddenSubscriberCount = stats.hiddenSubscriberCount === true
  const subscriberCount = hiddenSubscriberCount ? null : parseYouTubeCount(stats.subscriberCount)

  return {
    channelId: matched.id,
    subscriberCount,
    hiddenSubscriberCount,
    viewCount: parseYouTubeCount(stats.viewCount),
    videoCount: parseYouTubeCount(stats.videoCount),
  }
}

class YouTubeApiRequestError extends Error {
  readonly kind: 'quota_exceeded' | 'invalid_api_key' | 'rate_limited' | 'transient' | 'malformed' | 'failed'
  readonly statusCode: number

  constructor(
    kind: 'quota_exceeded' | 'invalid_api_key' | 'rate_limited' | 'transient' | 'malformed' | 'failed',
    statusCode: number,
    message: string,
  ) {
    super(message)
    this.name = 'YouTubeApiRequestError'
    this.kind = kind
    this.statusCode = statusCode
  }
}

function classifyYouTubeErrorPayload(status: number, body: unknown): YouTubeApiRequestError {
  const errObj = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined
  const reasons: string[] = []
  let rawMessage = ''

  if (errObj && typeof errObj === 'object') {
    const e = errObj as { message?: unknown; errors?: unknown }
    if (typeof e.message === 'string') rawMessage = e.message
    if (Array.isArray(e.errors)) {
      for (const sub of e.errors) {
        if (sub && typeof sub === 'object' && typeof (sub as { reason?: unknown }).reason === 'string') {
          reasons.push((sub as { reason: string }).reason)
        }
      }
    }
  }

  const lowerReasons = reasons.map((r) => r.toLowerCase())
  const lowerMsg = rawMessage.toLowerCase()

  if (
    lowerReasons.some((r) => r.includes('quotaexceeded') || r.includes('dailylimitexceeded'))
    || lowerMsg.includes('quota')
  ) {
    return new YouTubeApiRequestError('quota_exceeded', status, 'YouTube API-kvoten är förbrukad.')
  }

  if (
    status === 401
    || lowerReasons.some((r) => r.includes('keyinvalid') || r.includes('accessnotconfigured') || r.includes('forbidden'))
    || lowerMsg.includes('api key not valid')
    || lowerMsg.includes('api key expired')
    || (status === 400 && lowerMsg.includes('api key'))
    || (status === 403 && !lowerReasons.some((r) => r.includes('ratelimit')))
  ) {
    return new YouTubeApiRequestError('invalid_api_key', status, 'YouTube API-nyckeln är ogiltig eller saknar behörighet.')
  }

  if (status === 429 || lowerReasons.some((r) => r.includes('ratelimit'))) {
    return new YouTubeApiRequestError('rate_limited', status, 'Tillfällig hastighetsbegränsning mot YouTube API.')
  }

  if (status >= 500) {
    return new YouTubeApiRequestError('transient', status, `Tillfälligt serverfel från YouTube API (HTTP ${status}).`)
  }

  return new YouTubeApiRequestError('failed', status, `YouTube API svarade med HTTP ${status}.`)
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchYouTubeJsonWithRetries(
  url: string,
  apiKey: string,
  fetchImpl: YouTubeFetchLike,
  options: { timeoutMs?: number; maxRetries?: number; retryDelayMs?: number } = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? YOUTUBE_API_TIMEOUT_MS
  const maxRetries = options.maxRetries ?? YOUTUBE_API_MAX_RETRIES
  const retryDelayMs = options.retryDelayMs ?? 400

  let lastError: YouTubeApiRequestError | null = null

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
        },
      })

      let parsedBody: unknown = null
      try {
        parsedBody = await response.json()
      } catch {
        if (response.ok) {
          throw new YouTubeApiRequestError('malformed', response.status, 'Ogiltigt JSON-svar från YouTube API.')
        }
      }

      if (!response.ok) {
        const classified = classifyYouTubeErrorPayload(response.status, parsedBody)
        if (classified.kind === 'transient' || classified.kind === 'rate_limited') {
          lastError = classified
          if (attempt < maxRetries) {
            await sleep(retryDelayMs * (attempt + 1))
            continue
          }
        }
        throw classified
      }

      if (!parsedBody || typeof parsedBody !== 'object') {
        throw new YouTubeApiRequestError('malformed', response.status, 'Oväntat svarsformat från YouTube API.')
      }

      return parsedBody
    } catch (err: unknown) {
      if (err instanceof YouTubeApiRequestError) {
        if ((err.kind === 'transient' || err.kind === 'rate_limited') && attempt < maxRetries) {
          lastError = err
          await sleep(retryDelayMs * (attempt + 1))
          continue
        }
        throw err
      }

      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'))
      lastError = new YouTubeApiRequestError(
        'transient',
        isAbort ? 408 : 503,
        isAbort
          ? 'Tidsgränsen överskreds vid anrop till YouTube API.'
          : `Nätverksfel vid anrop till YouTube API: ${sanitizeYouTubeError(err, apiKey)}`,
      )
      if (attempt < maxRetries) {
        await sleep(retryDelayMs * (attempt + 1))
        continue
      }
      throw lastError
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError ?? new YouTubeApiRequestError('failed', 500, 'Kunde inte hämta data från YouTube API.')
}

function createE2EMockFetch(mode: string): YouTubeFetchLike {
  return async (urlString: string): Promise<YouTubeFetchResponse> => {
    const parsed = new URL(urlString)

    if (mode === 'quota_exceeded') {
      return {
        ok: false,
        status: 403,
        json: async () => ({
          error: {
            code: 403,
            message: 'The request cannot be completed because you have exceeded your quota.',
            errors: [{ reason: 'quotaExceeded' }],
          },
        }),
      }
    }

    if (mode === 'invalid_key') {
      return {
        ok: false,
        status: 400,
        json: async () => ({
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key.',
            errors: [{ reason: 'keyInvalid' }],
          },
        }),
      }
    }

    if (mode === 'error') {
      return {
        ok: false,
        status: 503,
        json: async () => ({
          error: { code: 503, message: 'Service temporarily unavailable' },
        }),
      }
    }

    if (parsed.pathname.endsWith('/channels')) {
      const channelId = parsed.searchParams.get('id') || 'UCFbpKRd0ggDlw4RPIXwIauQ'
      const hidden = mode === 'hidden_subscribers'
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            {
              id: channelId,
              statistics: {
                viewCount: '48250',
                ...(hidden ? { hiddenSubscriberCount: true } : { subscriberCount: '640', hiddenSubscriberCount: false }),
                videoCount: '18',
              },
            },
          ],
        }),
      }
    }

    if (parsed.pathname.endsWith('/videos')) {
      const ids = (parsed.searchParams.get('id') || '').split(',').filter(Boolean)
      const items = ids
        .filter((id, idx) => !(mode === 'partial_failure' && idx === ids.length - 1))
        .map((id, idx) => {
          const base = 1000 + idx * 1450
          return {
            id,
            statistics: {
              viewCount: String(base),
              likeCount: String(45 + idx * 19),
              commentCount: String(3 + idx * 2),
            },
          }
        })
      return {
        ok: true,
        status: 200,
        json: async () => ({ items }),
      }
    }

    return { ok: false, status: 404, json: async () => ({ error: { message: 'Not found' } }) }
  }
}

async function upsertSetting(dbInstance: typeof defaultDb, key: string, value: string, nowDate: Date): Promise<void> {
  await dbInstance
    .insert(siteSettings)
    .values({
      key,
      value,
      createdAt: nowDate,
      updatedAt: nowDate,
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: {
        value,
        updatedAt: nowDate,
      },
    })
}

async function readSettingsMap(dbInstance: typeof defaultDb): Promise<Record<string, string>> {
  const rows = await dbInstance.select().from(siteSettings)
  const map: Record<string, string> = {}
  for (const row of rows) {
    map[row.key] = row.value
  }
  return map
}

function parseJsonSafe<T>(raw: string | undefined): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export async function getCachedYouTubeChannelStatistics(
  dbInstance: typeof defaultDb = defaultDb,
  nowMs: number = Date.now(),
): Promise<YouTubeChannelStatistics | null> {
  const map = await readSettingsMap(dbInstance)
  const parsed = parseJsonSafe<YouTubeChannelStatistics>(map[SETTINGS_KEY_CHANNEL_STATS])
  if (!parsed || !isYouTubeStatsFresh(parsed.syncedAt, nowMs)) {
    return null
  }
  return {
    channelId: parsed.channelId,
    subscriberCount: parsed.hiddenSubscriberCount ? null : parseYouTubeCount(parsed.subscriberCount),
    hiddenSubscriberCount: Boolean(parsed.hiddenSubscriberCount),
    viewCount: parseYouTubeCount(parsed.viewCount),
    videoCount: parseYouTubeCount(parsed.videoCount),
    syncedAt: parsed.syncedAt,
  }
}

export async function getYouTubeStatsSyncStatus(
  dbInstance: typeof defaultDb = defaultDb,
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): Promise<{
  hasApiKey: boolean
  syncInProgress: boolean
  cooldownUntil: number | null
  cooldownRemainingMs: number
  lastSync: YouTubeStatsSyncSummary | null
}> {
  const map = await readSettingsMap(dbInstance)
  const mockMode = env.E2E_MOCK_YOUTUBE_API
  const hasApiKey = mockMode === 'missing_key'
    ? false
    : Boolean((env.YOUTUBE_API_KEY && env.YOUTUBE_API_KEY.trim().length > 0) || mockMode)

  const lock = parseJsonSafe<{ expiresAt?: number }>(map[SETTINGS_KEY_SYNC_LOCK])
  const syncInProgress = Boolean(
    inProcessLocks.get(dbInstance) || (lock && typeof lock.expiresAt === 'number' && lock.expiresAt > nowMs),
  )

  const cooldownUntilRaw = map[SETTINGS_KEY_MANUAL_COOLDOWN]
  const cooldownUntil = cooldownUntilRaw && /^\d+$/.test(cooldownUntilRaw) ? Number(cooldownUntilRaw) : null
  const cooldownRemainingMs = cooldownUntil && cooldownUntil > nowMs ? cooldownUntil - nowMs : 0

  const lastSync = parseJsonSafe<YouTubeStatsSyncSummary>(map[SETTINGS_KEY_SYNC_STATUS])

  return {
    hasApiKey,
    syncInProgress,
    cooldownUntil: cooldownRemainingMs > 0 ? cooldownUntil : null,
    cooldownRemainingMs,
    lastSync,
  }
}

async function clearExpiredCachedStats(dbInstance: typeof defaultDb, nowMs: number): Promise<void> {
  const cutoffDate = new Date(nowMs - YOUTUBE_STATS_RETENTION_MS)
  await dbInstance
    .update(videos)
    .set({
      youtubeViewCount: null,
      youtubeLikeCount: null,
      youtubeCommentCount: null,
      youtubeStatsSyncedAt: null,
    })
    .where(lte(videos.youtubeStatsSyncedAt, cutoffDate))

  const map = await readSettingsMap(dbInstance)
  const cachedChannel = parseJsonSafe<YouTubeChannelStatistics>(map[SETTINGS_KEY_CHANNEL_STATS])
  if (cachedChannel && !isYouTubeStatsFresh(cachedChannel.syncedAt, nowMs)) {
    await dbInstance.delete(siteSettings).where(eq(siteSettings.key, SETTINGS_KEY_CHANNEL_STATS))
  }
}

/**
 * Synchronizes video and channel statistics from YouTube Data API v3.
 * - Uses batched videos.list (max 50 IDs/call) and channels.list (1 call).
 * - Never modifies editorial fields on videos.
 * - Enforces 30-day cache retention policy and stale-write protection.
 * - Protects against overlapping runs and excessive manual refresh usage.
 */
export async function syncYouTubeStatistics(
  options: SyncYouTubeStatisticsOptions = {},
): Promise<YouTubeStatsSyncSummary> {
  const dbInstance = options.db ?? defaultDb
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => Date.now())
  const trigger = options.trigger ?? 'cron'
  const cooldownMs = options.cooldownMs ?? YOUTUBE_STATS_MANUAL_COOLDOWN_MS
  const nowMs = clock()
  const nowDate = new Date(nowMs)

  const settingsMap = await readSettingsMap(dbInstance)
  const previousStatus = parseJsonSafe<YouTubeStatsSyncSummary>(settingsMap[SETTINGS_KEY_SYNC_STATUS])
  const previousSucceededAt = previousStatus?.lastSucceededAt ?? null

  // 1. Check API key availability (or E2E mock mode)
  const mockMode = env.E2E_MOCK_YOUTUBE_API
  const rawApiKey = mockMode === 'missing_key'
    ? ''
    : (env.YOUTUBE_API_KEY?.trim() || (mockMode ? 'mock-youtube-api-key' : ''))

  if (!rawApiKey) {
    await clearExpiredCachedStats(dbInstance, nowMs)
    const summary: YouTubeStatsSyncSummary = {
      status: 'missing_api_key',
      trigger,
      lastAttemptedAt: nowMs,
      lastSucceededAt: previousSucceededAt,
      updatedCount: 0,
      unavailableCount: 0,
      failedCount: 0,
      totalEligible: 0,
      batchCount: 0,
      channelUpdated: false,
      messageSv: 'YouTube API-nyckel (YOUTUBE_API_KEY) är inte konfigurerad. Statistiksynkronisering hoppades över.',
      errorCode: 'MISSING_API_KEY',
    }
    await upsertSetting(dbInstance, SETTINGS_KEY_SYNC_STATUS, JSON.stringify(summary), nowDate)
    return summary
  }

  // 2. Manual refresh cooldown check (cron bypasses manual cooldown)
  if (trigger === 'manual' && !options.bypassCooldown) {
    const cooldownRaw = settingsMap[SETTINGS_KEY_MANUAL_COOLDOWN]
    const cooldownUntil = cooldownRaw && /^\d+$/.test(cooldownRaw) ? Number(cooldownRaw) : 0
    if (cooldownUntil > nowMs) {
      const retryAfterMs = cooldownUntil - nowMs
      return {
        status: 'cooldown',
        trigger,
        lastAttemptedAt: nowMs,
        lastSucceededAt: previousSucceededAt,
        updatedCount: 0,
        unavailableCount: 0,
        failedCount: 0,
        totalEligible: 0,
        batchCount: 0,
        channelUpdated: false,
        messageSv: `Vänta ${Math.ceil(retryAfterMs / 1000)} sekunder innan nästa manuella uppdatering för att skydda API-kvoten.`,
        errorCode: 'COOLDOWN_ACTIVE',
        retryAfterMs,
      }
    }
  }

  // 3. Concurrency lock (in-process + distributed DB lock)
  const existingLock = parseJsonSafe<{ expiresAt?: number; runId?: string }>(settingsMap[SETTINGS_KEY_SYNC_LOCK])
  if (inProcessLocks.get(dbInstance) || (existingLock && typeof existingLock.expiresAt === 'number' && existingLock.expiresAt > nowMs)) {
    return {
      status: 'in_progress',
      trigger,
      lastAttemptedAt: nowMs,
      lastSucceededAt: previousSucceededAt,
      updatedCount: 0,
      unavailableCount: 0,
      failedCount: 0,
      totalEligible: 0,
      batchCount: 0,
      channelUpdated: false,
      messageSv: 'En uppdatering av YouTube-statistik pågår redan. Försök igen om en liten stund.',
      errorCode: 'SYNC_IN_PROGRESS',
    }
  }

  const runId = randomUUID()
  inProcessLocks.set(dbInstance, true)
  await upsertSetting(
    dbInstance,
    SETTINGS_KEY_SYNC_LOCK,
    JSON.stringify({ runId, lockedAt: nowMs, expiresAt: nowMs + YOUTUBE_STATS_LOCK_TTL_MS }),
    nowDate,
  )

  const effectiveFetch: YouTubeFetchLike = options.fetchImpl
    ?? (mockMode
      ? createE2EMockFetch(mockMode)
      : (url, init) => fetch(url, init))

  try {
    // Enforce 30-day retention policy up-front before syncing
    await clearExpiredCachedStats(dbInstance, nowMs)

    // 4. Fetch all registered videos (including older videos outside XML feed and manually added ones)
    const allVideos = await dbInstance
      .select({
        id: videos.id,
        youtubeId: videos.youtubeId,
        youtubeStatsSyncedAt: videos.youtubeStatsSyncedAt,
      })
      .from(videos)

    const videosByYoutubeId = new Map<string, Array<{ id: string; youtubeId: string; youtubeStatsSyncedAt: Date | null }>>()
    const eligibleIds: string[] = []
    for (const row of allVideos) {
      const ytId = row.youtubeId.trim()
      if (!isValidYouTubeVideoId(ytId)) continue
      eligibleIds.push(ytId)
      const list = videosByYoutubeId.get(ytId) ?? []
      list.push(row)
      videosByYoutubeId.set(ytId, list)
    }

    const batches = chunkYouTubeIds(eligibleIds, YOUTUBE_VIDEOS_BATCH_LIMIT)
    const totalEligible = videosByYoutubeId.size

    let updatedCount = 0
    let unavailableCount = 0
    let failedCount = 0
    let fatalErrorKind: 'quota_exceeded' | 'invalid_api_key' | null = null
    let lastErrorMessage: string | null = null

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      const batch = batches[bIdx]!
      if (fatalErrorKind) {
        failedCount += batch.length
        continue
      }

      try {
        const url = buildVideosStatisticsUrl(batch, rawApiKey)
        const payload = await fetchYouTubeJsonWithRetries(url, rawApiKey, effectiveFetch, {
          retryDelayMs: options.retryDelayMs,
        })
        const parsedMap = parseVideosStatisticsResponse(payload)
        const fetchedAt = new Date(clock())

        for (const ytId of batch) {
          const stats = parsedMap.get(ytId)
          if (stats) {
            // Stale-write protection: only update rows whose youtubeStatsSyncedAt is NULL or <= fetchedAt
            const updatedRows = await dbInstance
              .update(videos)
              .set({
                youtubeViewCount: stats.viewCount,
                youtubeLikeCount: stats.likeCount,
                youtubeCommentCount: stats.commentCount,
                youtubeStatsSyncedAt: fetchedAt,
              })
              .where(
                and(
                  eq(videos.youtubeId, ytId),
                  or(isNull(videos.youtubeStatsSyncedAt), lte(videos.youtubeStatsSyncedAt, fetchedAt)),
                ),
              )
              .returning({ id: videos.id })

            if (updatedRows.length > 0) {
              updatedCount += updatedRows.length
            }
          } else {
            // Video confirmed missing from a successful batch (private, deleted, or unavailable)
            unavailableCount += 1
            await dbInstance
              .update(videos)
              .set({
                youtubeViewCount: null,
                youtubeLikeCount: null,
                youtubeCommentCount: null,
                youtubeStatsSyncedAt: null,
              })
              .where(
                and(
                  eq(videos.youtubeId, ytId),
                  or(isNull(videos.youtubeStatsSyncedAt), lte(videos.youtubeStatsSyncedAt, fetchedAt)),
                ),
              )
          }
        }
      } catch (err: unknown) {
        failedCount += batch.length
        if (err instanceof YouTubeApiRequestError) {
          lastErrorMessage = err.message
          if (err.kind === 'quota_exceeded' || err.kind === 'invalid_api_key') {
            fatalErrorKind = err.kind
          }
        } else {
          lastErrorMessage = sanitizeYouTubeError(err, rawApiKey)
        }
      }
    }

    // 5. Fetch channel statistics (1 quota unit) unless fatal key/quota error already occurred
    let channelUpdated = false
    let channelFailed = false
    let channelId = settingsMap.youtube_channel_id_resolved?.trim() || ''
    const rawChannelSetting = settingsMap.youtube_channel_id?.trim() || '@det7egunget'

    if (!isValidYouTubeChannelId(channelId)) {
      if (isValidYouTubeChannelId(rawChannelSetting)) {
        channelId = rawChannelSetting
      } else if (rawChannelSetting.replace(/^@/, '').toLowerCase() === 'det7egunget') {
        channelId = 'UCFbpKRd0ggDlw4RPIXwIauQ'
      } else if (!mockMode && !options.fetchImpl) {
        try {
          const resolved = await resolveChannelId(rawChannelSetting)
          if (isValidYouTubeChannelId(resolved)) channelId = resolved
        } catch {
          // Non-fatal: skip channel stats if handle cannot be resolved
        }
      }
    }

    if (isValidYouTubeChannelId(channelId) && !fatalErrorKind) {
      try {
        const channelUrl = buildChannelStatisticsUrl(channelId, rawApiKey)
        const channelPayload = await fetchYouTubeJsonWithRetries(channelUrl, rawApiKey, effectiveFetch, {
          retryDelayMs: options.retryDelayMs,
        })
        const parsedChannel = parseChannelStatisticsResponse(channelPayload, channelId)
        if (parsedChannel) {
          const fetchedAtMs = clock()
          const existingChannel = parseJsonSafe<YouTubeChannelStatistics>(settingsMap[SETTINGS_KEY_CHANNEL_STATS])
          if (!existingChannel || existingChannel.syncedAt <= fetchedAtMs) {
            const record: YouTubeChannelStatistics = {
              ...parsedChannel,
              syncedAt: fetchedAtMs,
            }
            await upsertSetting(dbInstance, SETTINGS_KEY_CHANNEL_STATS, JSON.stringify(record), new Date(fetchedAtMs))
            channelUpdated = true
          }
        } else {
          channelFailed = true
        }
      } catch (err: unknown) {
        channelFailed = true
        if (err instanceof YouTubeApiRequestError) {
          lastErrorMessage = err.message
          if (err.kind === 'quota_exceeded' || err.kind === 'invalid_api_key') {
            fatalErrorKind = err.kind
          }
        } else {
          lastErrorMessage = sanitizeYouTubeError(err, rawApiKey)
        }
      }
    } else if (fatalErrorKind) {
      channelFailed = true
    }

    // 6. Determine overall sync outcome
    const completedAtMs = clock()
    let status: YouTubeStatsSyncStatusCode
    let messageSv: string
    let errorCode: string | null = null

    if (fatalErrorKind === 'quota_exceeded' && updatedCount === 0 && !channelUpdated) {
      status = 'quota_exceeded'
      errorCode = 'QUOTA_EXCEEDED'
      messageSv = 'YouTube API-kvoten är förbrukad för idag. Tidigare sparad statistik behålls inom giltighetstiden.'
    } else if (fatalErrorKind === 'invalid_api_key' && updatedCount === 0 && !channelUpdated) {
      status = 'invalid_api_key'
      errorCode = 'INVALID_API_KEY'
      messageSv = 'YouTube API-nyckeln kunde inte verifieras. Kontrollera konfigurationen i driftmiljön.'
    } else if (failedCount === 0 && unavailableCount === 0 && !channelFailed) {
      status = 'updated'
      messageSv = totalEligible === 0
        ? (channelUpdated ? 'Kanalstatistik uppdaterad (inga registrerade videor ännu).' : 'Inga videor att uppdatera.')
        : `Statistik uppdaterad för ${updatedCount} ${updatedCount === 1 ? 'video' : 'videor'}${channelUpdated ? ' samt kanalen' : ''}.`
    } else if (updatedCount > 0 || channelUpdated) {
      status = 'partial'
      errorCode = fatalErrorKind ? fatalErrorKind.toUpperCase() : 'PARTIAL_FAILURE'
      const parts: string[] = []
      if (updatedCount > 0) parts.push(`${updatedCount} uppdaterade`)
      if (unavailableCount > 0) parts.push(`${unavailableCount} otillgängliga/privata`)
      if (failedCount > 0) parts.push(`${failedCount} misslyckades`)
      if (channelFailed) parts.push('kanalstatistik kunde inte hämtas')
      messageSv = `Delvis uppdaterad: ${parts.join(', ')}.`
    } else if (totalEligible > 0 && unavailableCount === totalEligible && failedCount === 0 && !channelFailed) {
      status = 'partial'
      errorCode = 'VIDEOS_UNAVAILABLE'
      messageSv = `Inga registrerade videor returnerade publik statistik (${unavailableCount} otillgängliga/privata).`
    } else {
      status = 'failed'
      errorCode = 'UPSTREAM_ERROR'
      messageSv = lastErrorMessage || 'Kunde inte hämta statistiken från YouTube just nu.'
    }

    const lastSucceededAt = (status === 'updated' || status === 'partial') ? completedAtMs : previousSucceededAt

    const summary: YouTubeStatsSyncSummary = {
      status,
      trigger,
      lastAttemptedAt: completedAtMs,
      lastSucceededAt,
      updatedCount,
      unavailableCount,
      failedCount,
      totalEligible,
      batchCount: batches.length,
      channelUpdated,
      messageSv,
      errorCode,
    }

    await upsertSetting(dbInstance, SETTINGS_KEY_SYNC_STATUS, JSON.stringify(summary), new Date(completedAtMs))
    if (trigger === 'manual') {
      await upsertSetting(
        dbInstance,
        SETTINGS_KEY_MANUAL_COOLDOWN,
        String(completedAtMs + cooldownMs),
        new Date(completedAtMs),
      )
    }

    return summary
  } finally {
    inProcessLocks.delete(dbInstance)
    try {
      const currentSettings = await readSettingsMap(dbInstance)
      const currentLock = parseJsonSafe<{ runId?: string }>(currentSettings[SETTINGS_KEY_SYNC_LOCK])
      if (currentLock?.runId === runId) {
        await dbInstance.delete(siteSettings).where(eq(siteSettings.key, SETTINGS_KEY_SYNC_LOCK))
      }
    } catch {
      // Non-fatal lock cleanup error
    }
  }
}
