import { randomUUID } from 'node:crypto'
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm'
import { db as defaultDb } from '../db/client'
import { siteSettings, videos } from '../db/schema'
import type { DrizzleExecutor } from './media/registry'
import {
  SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR,
  SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED,
  getConfiguredYouTubeChannelIdFromSettings,
  isValidYouTubeChannelId,
  normalizeYouTubeChannelSetting,
} from './youtubeChannelConfig'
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
  | 'disabled_cleanup'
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
  clearedVideoCount?: number
  clearedChannelStats?: boolean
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
  signal?: AbortSignal
  fetchImpl?: YouTubeFetchLike
  resolveChannelIdImpl?: (input: string) => Promise<string>
  onBeforePersist?: (stage: 'missing_api_key' | 'videos' | 'channel_resolve' | 'channel' | 'status') => Promise<void> | void
  trigger?: 'cron' | 'manual'
  retryDelayMs?: number
  cooldownMs?: number
  lockTtlMs?: number
  bypassCooldown?: boolean
  /** When true, runs ownership-protected 30-day retention cleanup ONLY without making any YouTube API calls. */
  retentionCleanupOnly?: boolean
}

export interface DetailedVideosStatisticsParseResult {
  statsById: Map<string, ParsedVideoStatistics>
  invalidVideoIds: Set<string>
  unexpectedVideoIds: Set<string>
  unidentifiedInvalidItemCount: number
  invalidItemCount: number
}

const inProcessLocks = new WeakMap<object, string>()

export function isValidYouTubeVideoId(id: string | null | undefined): boolean {
  if (!id || typeof id !== 'string') return false
  return /^[a-zA-Z0-9_-]{11}$/.test(id.trim())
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseOptionalStrictYouTubeCount(
  stats: Record<string, unknown>,
  field: string,
): { valid: boolean; value: number | null } {
  if (!(field in stats) || stats[field] === undefined) {
    return { valid: true, value: null }
  }
  const parsed = parseYouTubeCount(stats[field])
  if (parsed === null) {
    return { valid: false, value: null }
  }
  return { valid: true, value: parsed }
}

export function parseVideosStatisticsResponseDetailed(
  payload: unknown,
  expectedVideoIds?: ReadonlySet<string>,
): DetailedVideosStatisticsParseResult {
  if (!isPlainObject(payload)) {
    throw new YouTubeApiRequestError('malformed', 200, 'Oväntat svarsformat från YouTube API.')
  }
  if ('error' in payload && payload.error !== undefined) {
    throw new YouTubeApiRequestError('malformed', 200, 'Oväntat felobjekt i svar från YouTube API.')
  }
  if ('kind' in payload && payload.kind !== undefined && payload.kind !== 'youtube#videoListResponse') {
    throw new YouTubeApiRequestError('malformed', 200, 'Oväntad svarstyp från YouTube API.')
  }
  if (!('items' in payload) || !Array.isArray(payload.items)) {
    throw new YouTubeApiRequestError('malformed', 200, 'YouTube API-svaret saknar en giltig items-lista.')
  }

  const statsById = new Map<string, ParsedVideoStatistics>()
  const invalidVideoIds = new Set<string>()
  const unexpectedVideoIds = new Set<string>()
  let unidentifiedInvalidItemCount = 0
  let invalidItemCount = 0

  for (const rawItem of payload.items) {
    if (!isPlainObject(rawItem)) {
      unidentifiedInvalidItemCount += 1
      invalidItemCount += 1
      continue
    }

    const videoId = typeof rawItem.id === 'string' ? rawItem.id.trim() : ''
    if (!isValidYouTubeVideoId(videoId)) {
      unidentifiedInvalidItemCount += 1
      invalidItemCount += 1
      continue
    }

    if (expectedVideoIds && !expectedVideoIds.has(videoId)) {
      unexpectedVideoIds.add(videoId)
      invalidItemCount += 1
      continue
    }

    if ('kind' in rawItem && rawItem.kind !== undefined && rawItem.kind !== 'youtube#video') {
      invalidVideoIds.add(videoId)
      statsById.delete(videoId)
      invalidItemCount += 1
      continue
    }

    if (!isPlainObject(rawItem.statistics)) {
      invalidVideoIds.add(videoId)
      statsById.delete(videoId)
      invalidItemCount += 1
      continue
    }

    const stats = rawItem.statistics
    const views = parseOptionalStrictYouTubeCount(stats, 'viewCount')
    const likes = parseOptionalStrictYouTubeCount(stats, 'likeCount')
    const comments = parseOptionalStrictYouTubeCount(stats, 'commentCount')

    if (!views.valid || !likes.valid || !comments.valid) {
      invalidVideoIds.add(videoId)
      statsById.delete(videoId)
      invalidItemCount += 1
      continue
    }

    // Semantic validation: an empty statistics object or unrecognized fields only
    // carries zero recognized YouTube metrics and must not overwrite cached counts.
    if (views.value === null && likes.value === null && comments.value === null) {
      invalidVideoIds.add(videoId)
      statsById.delete(videoId)
      invalidItemCount += 1
      continue
    }

    if (!invalidVideoIds.has(videoId)) {
      statsById.set(videoId, {
        videoId,
        viewCount: views.value,
        likeCount: likes.value,
        commentCount: comments.value,
      })
    }
  }

  return {
    statsById,
    invalidVideoIds,
    unexpectedVideoIds,
    unidentifiedInvalidItemCount,
    invalidItemCount,
  }
}

export function parseVideosStatisticsResponse(
  payload: unknown,
  expectedVideoIds?: ReadonlySet<string>,
): Map<string, ParsedVideoStatistics> {
  return parseVideosStatisticsResponseDetailed(payload, expectedVideoIds).statsById
}

export function parseChannelStatisticsResponse(
  payload: unknown,
  expectedChannelId: string,
): ParsedChannelStatistics | null {
  if (!isPlainObject(payload)) return null
  if ('error' in payload && payload.error !== undefined) return null
  if ('kind' in payload && payload.kind !== undefined && payload.kind !== 'youtube#channelListResponse') {
    return null
  }
  if (!('items' in payload) || !Array.isArray(payload.items) || payload.items.length === 0) {
    return null
  }

  const matched = payload.items.find(
    (entry): entry is Record<string, unknown> =>
      isPlainObject(entry) && typeof entry.id === 'string' && entry.id.trim() === expectedChannelId,
  )

  if (!matched) return null
  if ('kind' in matched && matched.kind !== undefined && matched.kind !== 'youtube#channel') {
    return null
  }

  const matchedId = typeof matched.id === 'string' ? matched.id.trim() : ''
  if (!isValidYouTubeChannelId(matchedId) || matchedId !== expectedChannelId) {
    return null
  }

  if (!isPlainObject(matched.statistics)) return null
  const stats = matched.statistics

  if ('hiddenSubscriberCount' in stats && stats.hiddenSubscriberCount !== undefined && typeof stats.hiddenSubscriberCount !== 'boolean') {
    return null
  }
  const hiddenSubscriberCount = stats.hiddenSubscriberCount === true

  const views = parseOptionalStrictYouTubeCount(stats, 'viewCount')
  const videosCount = parseOptionalStrictYouTubeCount(stats, 'videoCount')
  const subscribers = hiddenSubscriberCount
    ? { valid: true, value: null }
    : parseOptionalStrictYouTubeCount(stats, 'subscriberCount')

  if (!views.valid || !videosCount.valid || !subscribers.valid) {
    return null
  }

  // Semantic validation: reject empty or unrecognized-fields-only channel statistics
  if (views.value === null && videosCount.value === null && subscribers.value === null) {
    return null
  }

  return {
    channelId: matchedId,
    subscriberCount: subscribers.value,
    hiddenSubscriberCount,
    viewCount: views.value,
    videoCount: videosCount.value,
  }
}

export class YouTubeApiRequestError extends Error {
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
  options: { timeoutMs?: number; maxRetries?: number; retryDelayMs?: number; signal?: AbortSignal } = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? YOUTUBE_API_TIMEOUT_MS
  const maxRetries = options.maxRetries ?? YOUTUBE_API_MAX_RETRIES
  const retryDelayMs = options.retryDelayMs ?? 400

  let lastError: YouTubeApiRequestError | null = null

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw Object.assign(new Error('YouTube API-anropet avbröts efter tidsgränsen.'), { name: 'AbortError' })
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onExternalAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onExternalAbort, { once: true })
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

      if (options.signal?.aborted) {
        throw Object.assign(new Error('YouTube API-anropet avbröts efter tidsgränsen.'), { name: 'AbortError' })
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
      options.signal?.removeEventListener('abort', onExternalAbort)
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

async function upsertSetting(executor: DrizzleExecutor, key: string, value: string, nowDate: Date): Promise<void> {
  await executor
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

async function readSettingsMap(executor: DrizzleExecutor): Promise<Record<string, string>> {
  const rows = await executor.select().from(siteSettings)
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
  const configuredChannelId = getConfiguredYouTubeChannelIdFromSettings(map)
  if (!configuredChannelId || parsed.channelId !== configuredChannelId) {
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

async function clearExpiredCachedStats(
  executor: DrizzleExecutor,
  nowMs: number,
): Promise<{ clearedVideoCount: number; clearedChannelStats: boolean }> {
  const cutoffDate = new Date(nowMs - YOUTUBE_STATS_RETENTION_MS)
  const clearedVideos = await executor
    .update(videos)
    .set({
      youtubeViewCount: null,
      youtubeLikeCount: null,
      youtubeCommentCount: null,
      youtubeStatsSyncedAt: null,
    })
    .where(lte(videos.youtubeStatsSyncedAt, cutoffDate))
    .returning({ id: videos.id })

  const map = await readSettingsMap(executor)
  const cachedChannel = parseJsonSafe<YouTubeChannelStatistics>(map[SETTINGS_KEY_CHANNEL_STATS])
  let clearedChannelStats = false
  if (cachedChannel && !isYouTubeStatsFresh(cachedChannel.syncedAt, nowMs)) {
    await executor.delete(siteSettings).where(eq(siteSettings.key, SETTINGS_KEY_CHANNEL_STATS))
    clearedChannelStats = true
  }

  return {
    clearedVideoCount: clearedVideos.length,
    clearedChannelStats,
  }
}

async function acquireDistributedSyncLock(
  dbInstance: typeof defaultDb,
  runId: string,
  trigger: 'cron' | 'manual',
  nowMs: number,
  lockTtlMs: number,
): Promise<boolean> {
  const expiresAt = nowMs + lockTtlMs
  const lockValue = JSON.stringify({ runId, trigger, lockedAt: nowMs, expiresAt })
  const nowDate = new Date(nowMs)

  const rows = await dbInstance
    .insert(siteSettings)
    .values({
      key: SETTINGS_KEY_SYNC_LOCK,
      value: lockValue,
      createdAt: nowDate,
      updatedAt: nowDate,
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: {
        value: lockValue,
        updatedAt: nowDate,
      },
      setWhere: or(
        sql`json_valid(${siteSettings.value}) = 0`,
        sql`json_extract(${siteSettings.value}, '$.expiresAt') IS NULL`,
        sql`CAST(json_extract(${siteSettings.value}, '$.expiresAt') AS INTEGER) <= ${nowMs}`,
      ),
    })
    .returning({ value: siteSettings.value })

  return rows.length === 1 && rows[0]?.value === lockValue
}

async function renewDistributedSyncLock(
  executor: DrizzleExecutor,
  runId: string,
  trigger: 'cron' | 'manual',
  lockedAt: number,
  nowMs: number,
  lockTtlMs: number,
): Promise<boolean> {
  const nextValue = JSON.stringify({
    runId,
    trigger,
    lockedAt,
    expiresAt: nowMs + lockTtlMs,
  })
  const rows = await executor
    .update(siteSettings)
    .set({
      value: nextValue,
      updatedAt: new Date(nowMs),
    })
    .where(
      and(
        eq(siteSettings.key, SETTINGS_KEY_SYNC_LOCK),
        sql`json_valid(${siteSettings.value}) = 1`,
        sql`json_extract(${siteSettings.value}, '$.runId') = ${runId}`,
        sql`CAST(json_extract(${siteSettings.value}, '$.expiresAt') AS INTEGER) > ${nowMs}`,
      ),
    )
    .returning({ value: siteSettings.value })

  return rows.length === 1
}

async function releaseDistributedSyncLock(
  dbInstance: typeof defaultDb,
  runId: string,
): Promise<void> {
  await dbInstance
    .delete(siteSettings)
    .where(
      and(
        eq(siteSettings.key, SETTINGS_KEY_SYNC_LOCK),
        sql`json_valid(${siteSettings.value}) = 1`,
        sql`json_extract(${siteSettings.value}, '$.runId') = ${runId}`,
      ),
    )
}

/**
 * Synchronizes video and channel statistics from YouTube Data API v3.
 * - Uses batched videos.list (max 50 IDs/call) and channels.list (1 call).
 * - Never modifies editorial fields on videos.
 * - Enforces 30-day cache retention policy, envelope/item validation, and stale-write protection.
 * - Uses atomic distributed locking with ownership tokens, lease renewal, and safe cleanup.
 */
export async function syncYouTubeStatistics(
  options: SyncYouTubeStatisticsOptions = {},
): Promise<YouTubeStatsSyncSummary> {
  const dbInstance = options.db ?? defaultDb
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => Date.now())
  const trigger = options.trigger ?? 'cron'
  const cooldownMs = options.cooldownMs ?? YOUTUBE_STATS_MANUAL_COOLDOWN_MS
  const lockTtlMs = Math.max(1000, options.lockTtlMs ?? YOUTUBE_STATS_LOCK_TTL_MS)
  const nowMs = clock()

  const settingsMap = await readSettingsMap(dbInstance)
  const previousStatus = parseJsonSafe<YouTubeStatsSyncSummary>(settingsMap[SETTINGS_KEY_SYNC_STATUS])
  const previousSucceededAt = previousStatus?.lastSucceededAt ?? null

  // 1. Check API key availability (or E2E mock mode) — DB mutations deferred until lock ownership is verified
  const mockMode = env.E2E_MOCK_YOUTUBE_API
  const rawApiKey = mockMode === 'missing_key'
    ? ''
    : (env.YOUTUBE_API_KEY?.trim() || (mockMode ? 'mock-youtube-api-key' : ''))

  // 2. Manual refresh cooldown check (cron and missing-key checks bypass manual cooldown)
  if (rawApiKey && trigger === 'manual' && !options.bypassCooldown) {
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

  // 3. Concurrency lock (in-process guard + atomic distributed DB lock)
  if (inProcessLocks.has(dbInstance)) {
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
  let distributedLockAcquired = false
  inProcessLocks.set(dbInstance, runId)

  const effectiveFetch: YouTubeFetchLike = options.fetchImpl
    ?? (mockMode
      ? createE2EMockFetch(mockMode)
      : (url, init) => fetch(url, init))

  try {
    distributedLockAcquired = await acquireDistributedSyncLock(dbInstance, runId, trigger, nowMs, lockTtlMs)
    if (!distributedLockAcquired) {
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

    // Re-read settings after lock acquisition so cooldown & status reflect latest committed state
    const freshSettingsMap = await readSettingsMap(dbInstance)
    const freshPreviousStatus = parseJsonSafe<YouTubeStatsSyncSummary>(freshSettingsMap[SETTINGS_KEY_SYNC_STATUS])
    const effectivePreviousSucceededAt = freshPreviousStatus?.lastSucceededAt ?? previousSucceededAt

    let ownershipLost = false

    const ensureStillOwnsLock = async (): Promise<boolean> => {
      const stillOwned = await renewDistributedSyncLock(dbInstance, runId, trigger, nowMs, clock(), lockTtlMs)
      if (!stillOwned) {
        ownershipLost = true
      }
      return stillOwned
    }

    const runOwnedTransaction = async <T>(
      work: (tx: DrizzleExecutor, txNowMs: number) => Promise<T>,
    ): Promise<{ ok: true; value: T } | { ok: false }> => {
      return await dbInstance.transaction(async (tx) => {
        const txNowMs = clock()
        const stillOwned = await renewDistributedSyncLock(tx, runId, trigger, nowMs, txNowMs, lockTtlMs)
        if (!stillOwned) {
          ownershipLost = true
          return { ok: false as const }
        }
        const value = await work(tx, txNowMs)
        return { ok: true as const, value }
      })
    }

    // 3a. Retention-only cleanup when automatic collection is disabled (H5):
    // Enforces 30-day YouTube API terms retention under full distributed-lock ownership
    // fencing without making any upstream YouTube API requests or touching cooldown.
    if (options.retentionCleanupOnly) {
      if (options.onBeforePersist) {
        await options.onBeforePersist('missing_api_key')
      }
      const cleanupRes = await runOwnedTransaction(async (tx, txNowMs) => {
        const purged = await clearExpiredCachedStats(tx, txNowMs)
        const latestBeforeStatus = await readSettingsMap(tx)
        const latestSummary = parseJsonSafe<YouTubeStatsSyncSummary>(latestBeforeStatus[SETTINGS_KEY_SYNC_STATUS])
        const summary: YouTubeStatsSyncSummary = {
          status: 'disabled_cleanup',
          trigger,
          lastAttemptedAt: txNowMs,
          lastSucceededAt: latestSummary?.lastSucceededAt ?? effectivePreviousSucceededAt,
          updatedCount: 0,
          unavailableCount: 0,
          failedCount: 0,
          totalEligible: 0,
          batchCount: 0,
          channelUpdated: false,
          clearedVideoCount: purged.clearedVideoCount,
          clearedChannelStats: purged.clearedChannelStats,
          messageSv:
            purged.clearedVideoCount > 0 || purged.clearedChannelStats
              ? `Automatisk YouTube-statistik är avstängd — 30-dagarsrensning tog bort utgången cache (${purged.clearedVideoCount} videor${purged.clearedChannelStats ? ' samt kanalstatistik' : ''}) utan API-anrop.`
              : 'Automatisk YouTube-statistik är avstängd — 30-dagarsrensning kontrollerad utan API-anrop (ingen utgången data).',
          errorCode: 'AUTO_DISABLED_RETENTION_CLEANED',
        }
        return summary
      })
      if (!cleanupRes.ok) {
        return {
          status: 'failed',
          trigger,
          lastAttemptedAt: clock(),
          lastSucceededAt: effectivePreviousSucceededAt,
          updatedCount: 0,
          unavailableCount: 0,
          failedCount: 0,
          totalEligible: 0,
          batchCount: 0,
          channelUpdated: false,
          messageSv: '30-dagarsrensningen avbröts eftersom låset övertogs av en nyare körning.',
          errorCode: 'LOCK_LOST',
        }
      }
      return cleanupRes.value
    }

    // 3b. Missing API key: perform retention cleanup and status persistence atomically under lock ownership
    if (!rawApiKey) {
      if (options.onBeforePersist) {
        await options.onBeforePersist('missing_api_key')
      }
      const missingKeyRes = await runOwnedTransaction(async (tx, txNowMs) => {
        await clearExpiredCachedStats(tx, txNowMs)
        const latestBeforeStatus = await readSettingsMap(tx)
        const latestSummary = parseJsonSafe<YouTubeStatsSyncSummary>(latestBeforeStatus[SETTINGS_KEY_SYNC_STATUS])
        const summary: YouTubeStatsSyncSummary = {
          status: 'missing_api_key',
          trigger,
          lastAttemptedAt: txNowMs,
          lastSucceededAt: latestSummary?.lastSucceededAt ?? effectivePreviousSucceededAt,
          updatedCount: 0,
          unavailableCount: 0,
          failedCount: 0,
          totalEligible: 0,
          batchCount: 0,
          channelUpdated: false,
          messageSv: 'YouTube API-nyckel (YOUTUBE_API_KEY) är inte konfigurerad. Statistiksynkronisering hoppades över.',
          errorCode: 'MISSING_API_KEY',
        }
        if (!latestSummary || latestSummary.lastAttemptedAt <= txNowMs) {
          await upsertSetting(tx, SETTINGS_KEY_SYNC_STATUS, JSON.stringify(summary), new Date(txNowMs))
        }
        return summary
      })
      if (!missingKeyRes.ok) {
        return {
          status: 'failed',
          trigger,
          lastAttemptedAt: clock(),
          lastSucceededAt: effectivePreviousSucceededAt,
          updatedCount: 0,
          unavailableCount: 0,
          failedCount: 0,
          totalEligible: 0,
          batchCount: 0,
          channelUpdated: false,
          messageSv: 'Synkroniseringen avbröts eftersom låset övertogs av en nyare körning.',
          errorCode: 'LOCK_LOST',
        }
      }
      return missingKeyRes.value
    }

    if (trigger === 'manual' && !options.bypassCooldown) {
      const freshCooldownRaw = freshSettingsMap[SETTINGS_KEY_MANUAL_COOLDOWN]
      const freshCooldownUntil = freshCooldownRaw && /^\d+$/.test(freshCooldownRaw) ? Number(freshCooldownRaw) : 0
      const checkNowMs = clock()
      if (freshCooldownUntil > checkNowMs) {
        const retryAfterMs = freshCooldownUntil - checkNowMs
        return {
          status: 'cooldown',
          trigger,
          lastAttemptedAt: checkNowMs,
          lastSucceededAt: effectivePreviousSucceededAt,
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

    // Enforce 30-day retention policy up-front inside an ownership-verified transaction
    const retentionRes = await runOwnedTransaction(async (tx, txNowMs) => {
      await clearExpiredCachedStats(tx, txNowMs)
    })
    if (!retentionRes.ok) {
      const completedAtMs = clock()
      return {
        status: 'failed',
        trigger,
        lastAttemptedAt: completedAtMs,
        lastSucceededAt: effectivePreviousSucceededAt,
        updatedCount: 0,
        unavailableCount: 0,
        failedCount: 0,
        totalEligible: 0,
        batchCount: 0,
        channelUpdated: false,
        messageSv: 'Synkroniseringen avbröts eftersom låset övertogs av en nyare körning.',
        errorCode: 'LOCK_LOST',
      }
    }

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

      if (bIdx > 0 && !(await ensureStillOwnsLock())) {
        break
      }

      try {
        const url = buildVideosStatisticsUrl(batch, rawApiKey)
        const payload = await fetchYouTubeJsonWithRetries(url, rawApiKey, effectiveFetch, {
          retryDelayMs: options.retryDelayMs,
          signal: options.signal,
        })
        const expectedBatchIds = new Set(batch)
        const detailed = parseVideosStatisticsResponseDetailed(payload, expectedBatchIds)

        // Preliminary ownership check (final atomic ownership check runs inside the write transaction below)
        if (!(await ensureStillOwnsLock())) {
          break
        }
        if (options.onBeforePersist) {
          await options.onBeforePersist('videos')
        }

        const hasAmbiguousItems = detailed.unidentifiedInvalidItemCount > 0 || detailed.unexpectedVideoIds.size > 0
        if (detailed.invalidItemCount > 0 && !lastErrorMessage) {
          lastErrorMessage = detailed.unexpectedVideoIds.size > 0
            ? 'YouTube API-svaret innehöll oväntade video-ID:n; befintlig statistik för saknade videor bevarades.'
            : 'Delar av svaret från YouTube API hade ett ogiltigt format; befintlig statistik bevarades.'
        }

        const batchWriteRes = await runOwnedTransaction(async (tx, txNowMs) => {
          const fetchedAt = new Date(txNowMs)
          let batchUpdated = 0
          let batchUnavailable = 0
          let batchFailed = 0

          for (const ytId of batch) {
            if (detailed.invalidVideoIds.has(ytId)) {
              batchFailed += 1
              continue
            }

            const stats = detailed.statsById.get(ytId)
            if (stats) {
              // Stale-write protection: only update rows whose youtubeStatsSyncedAt is NULL or <= fetchedAt
              const updatedRows = await tx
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
                batchUpdated += updatedRows.length
              }
            } else if (hasAmbiguousItems) {
              // Unidentified corrupt or unexpected video IDs in payload: cannot safely assume absent videos are deleted/private
              batchFailed += 1
            } else {
              // Video confirmed missing from a valid, well-formed batch response (private, deleted, or unavailable)
              batchUnavailable += 1
              await tx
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

          return { batchUpdated, batchUnavailable, batchFailed }
        })

        if (!batchWriteRes.ok) {
          break
        }

        updatedCount += batchWriteRes.value.batchUpdated
        unavailableCount += batchWriteRes.value.batchUnavailable
        failedCount += batchWriteRes.value.batchFailed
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

    // 5. Fetch channel statistics (1 quota unit) unless fatal key/quota error or lock loss occurred
    let channelUpdated = false
    let channelFailed = false

    if (!ownershipLost && !fatalErrorKind) {
      const rawChannelSetting = normalizeYouTubeChannelSetting(freshSettingsMap.youtube_channel_id)
      let channelId = getConfiguredYouTubeChannelIdFromSettings(freshSettingsMap) || ''

      if (!isValidYouTubeChannelId(channelId)) {
        const resolver = options.resolveChannelIdImpl ?? (!mockMode && !options.fetchImpl ? resolveChannelId : null)
        if (resolver) {
          try {
            const resolved = await resolver(rawChannelSetting)
            if (isValidYouTubeChannelId(resolved)) {
              channelId = resolved
              if (options.onBeforePersist) {
                await options.onBeforePersist('channel_resolve')
              }
              await runOwnedTransaction(async (tx, txNowMs) => {
                const latestSettings = await readSettingsMap(tx)
                const currentRawSetting = normalizeYouTubeChannelSetting(latestSettings.youtube_channel_id)
                if (currentRawSetting !== rawChannelSetting) {
                  // Admin changed configured channel while resolving — skip stale resolution cache write
                  channelId = ''
                  return
                }
                const resolveDate = new Date(txNowMs)
                await upsertSetting(tx, SETTINGS_KEY_YOUTUBE_CHANNEL_RESOLVED, channelId, resolveDate)
                await upsertSetting(tx, SETTINGS_KEY_YOUTUBE_CHANNEL_LAST_RESOLVED_FOR, rawChannelSetting, resolveDate)
              })
            } else {
              channelFailed = true
              lastErrorMessage = lastErrorMessage || `Kunde inte lösa YouTube-kanal-ID för "${rawChannelSetting}".`
            }
          } catch {
            channelFailed = true
            lastErrorMessage = lastErrorMessage || `Kunde inte lösa YouTube-kanal-ID för "${rawChannelSetting}".`
          }
        } else {
          channelFailed = true
          lastErrorMessage = lastErrorMessage || `YouTube-kanal-ID saknas för "${rawChannelSetting}".`
        }
      }

      // Never retain cached channel stats belonging to a different previously configured channel
      const existingCachedChannel = parseJsonSafe<YouTubeChannelStatistics>(freshSettingsMap[SETTINGS_KEY_CHANNEL_STATS])
      if (!ownershipLost && existingCachedChannel && (!isValidYouTubeChannelId(channelId) || existingCachedChannel.channelId !== channelId)) {
        await runOwnedTransaction(async (tx) => {
          const latestSettings = await readSettingsMap(tx)
          const latestCached = parseJsonSafe<YouTubeChannelStatistics>(latestSettings[SETTINGS_KEY_CHANNEL_STATS])
          const latestConfiguredId = getConfiguredYouTubeChannelIdFromSettings(latestSettings)
          if (latestCached && (!latestConfiguredId || latestCached.channelId !== latestConfiguredId)) {
            await tx.delete(siteSettings).where(eq(siteSettings.key, SETTINGS_KEY_CHANNEL_STATS))
          }
        })
      }

      if (!ownershipLost && isValidYouTubeChannelId(channelId)) {
        try {
          const channelUrl = buildChannelStatisticsUrl(channelId, rawApiKey)
          const channelPayload = await fetchYouTubeJsonWithRetries(channelUrl, rawApiKey, effectiveFetch, {
            retryDelayMs: options.retryDelayMs,
            signal: options.signal,
          })
          const parsedChannel = parseChannelStatisticsResponse(channelPayload, channelId)
          if (parsedChannel) {
            if (options.onBeforePersist) {
              await options.onBeforePersist('channel')
            }
            const channelWriteRes = await runOwnedTransaction(async (tx, txNowMs) => {
              const latestSettings = await readSettingsMap(tx)
              const latestConfiguredId = getConfiguredYouTubeChannelIdFromSettings(latestSettings)
              if (latestConfiguredId !== channelId) {
                return false
              }
              const existingChannel = parseJsonSafe<YouTubeChannelStatistics>(latestSettings[SETTINGS_KEY_CHANNEL_STATS])
              if (!existingChannel || existingChannel.channelId !== channelId || existingChannel.syncedAt <= txNowMs) {
                const record: YouTubeChannelStatistics = {
                  ...parsedChannel,
                  syncedAt: txNowMs,
                }
                await upsertSetting(tx, SETTINGS_KEY_CHANNEL_STATS, JSON.stringify(record), new Date(txNowMs))
                return true
              }
              return false
            })
            if (channelWriteRes.ok && channelWriteRes.value) {
              channelUpdated = true
            }
          } else {
            channelFailed = true
            lastErrorMessage = lastErrorMessage || 'Ogiltigt kanalstatistiksvar från YouTube API.'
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
      }
    } else if (fatalErrorKind) {
      channelFailed = true
    }

    const buildOwnershipLostSummary = (): YouTubeStatsSyncSummary => {
      const lostAtMs = clock()
      return {
        status: 'failed',
        trigger,
        lastAttemptedAt: lostAtMs,
        lastSucceededAt: effectivePreviousSucceededAt,
        updatedCount,
        unavailableCount,
        failedCount: Math.max(failedCount, totalEligible - updatedCount - unavailableCount),
        totalEligible,
        batchCount: batches.length,
        channelUpdated,
        messageSv: 'Synkroniseringen avbröts eftersom låset övertogs av en nyare körning.',
        errorCode: 'LOCK_LOST',
      }
    }

    if (ownershipLost) {
      return buildOwnershipLostSummary()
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

    const lastSucceededAt = (status === 'updated' || status === 'partial') ? completedAtMs : effectivePreviousSucceededAt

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

    if (options.onBeforePersist) {
      await options.onBeforePersist('status')
    }

    const statusWriteRes = await runOwnedTransaction(async (tx, txNowMs) => {
      const latestBeforeStatus = await readSettingsMap(tx)
      const latestSummary = parseJsonSafe<YouTubeStatsSyncSummary>(latestBeforeStatus[SETTINGS_KEY_SYNC_STATUS])
      if (!latestSummary || latestSummary.lastAttemptedAt <= completedAtMs) {
        await upsertSetting(tx, SETTINGS_KEY_SYNC_STATUS, JSON.stringify(summary), new Date(txNowMs))
      }
      if (trigger === 'manual') {
        await upsertSetting(
          tx,
          SETTINGS_KEY_MANUAL_COOLDOWN,
          String(completedAtMs + cooldownMs),
          new Date(txNowMs),
        )
      }
    })

    if (!statusWriteRes.ok) {
      return buildOwnershipLostSummary()
    }

    return summary
  } finally {
    if (inProcessLocks.get(dbInstance) === runId) {
      inProcessLocks.delete(dbInstance)
    }
    if (distributedLockAcquired) {
      try {
        await releaseDistributedSyncLock(dbInstance, runId)
      } catch {
        // Non-fatal lock cleanup error; lock will expire safely via TTL
      }
    }
  }
}
