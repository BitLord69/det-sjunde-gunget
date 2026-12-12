import { createHash } from 'node:crypto'
import type { Client } from '@libsql/client'
import type { H3Event } from 'h3'
import { tursoClient } from '../db/client'

export interface RateLimitOptions {
  /**
   * Scope / namespace for the limit (e.g. 'fan-upload', 'contact', 'newsletter', 'login').
   * Prevents rate limits in one feature from blocking actions in another.
   */
  scope?: string
  /**
   * Time window in milliseconds. Default: 10 minutes (600,000 ms).
   */
  windowMs?: number
  /**
   * Maximum allowed requests within the time window. Default: 5.
   */
  maxRequests?: number
  /**
   * Custom user-facing Swedish error message returned when limit is exceeded.
   */
  errorMessage?: string
  /**
   * Whether to persist counters in shared Turso/libSQL storage so limits are consistent
   * across serverless instances. Defaults to `true`. Set to `false` only for high-volume
   * lightweight local flood protection (e.g. telemetry).
   */
  distributed?: boolean
}

interface RateLimitRecord {
  count: number
  windowStart: number
  expiresAt: number
}

// Local fallback & lightweight in-memory storage
const localRateLimitMap = new Map<string, RateLimitRecord>()
let lastDbCleanupAt = 0
const DB_CLEANUP_INTERVAL_MS = 60_000

// Periodic local memory cleanup to prevent unbounded growth
setInterval(() => {
  const now = Date.now()
  for (const [key, record] of localRateLimitMap.entries()) {
    if (record.expiresAt <= now) {
      localRateLimitMap.delete(key)
    }
  }
}, 5 * 60 * 1000).unref()

export function hashRateLimitKey(scope: string, clientIp: string): string {
  const digest = createHash('sha256')
    .update(`${scope}|${clientIp}|d7g-ratelimit-v1`)
    .digest('hex')
    .slice(0, 32)
  return `${scope}:${digest}`
}

export function checkLocalRateLimit(
  storageKey: string,
  now: number,
  windowMs: number,
  maxRequests: number,
): { allowed: boolean; count: number; retryAfterMs: number } {
  const record = localRateLimitMap.get(storageKey)
  if (!record || record.expiresAt <= now) {
    localRateLimitMap.set(storageKey, {
      count: 1,
      windowStart: now,
      expiresAt: now + windowMs,
    })
    return { allowed: true, count: 1, retryAfterMs: 0 }
  }

  const nextCount = record.count + 1
  record.count = nextCount
  if (nextCount > maxRequests) {
    return {
      allowed: false,
      count: nextCount,
      retryAfterMs: Math.max(0, record.expiresAt - now),
    }
  }
  return { allowed: true, count: nextCount, retryAfterMs: 0 }
}

/**
 * Atomically increments and evaluates a distributed rate-limit counter in libSQL/Turso.
 * Exported separately so unit tests can exercise it with isolated libSQL clients.
 */
export async function checkDistributedRateLimit(
  client: Client,
  storageKey: string,
  scope: string,
  now: number,
  windowMs: number,
  maxRequests: number,
): Promise<{ allowed: boolean; count: number; retryAfterMs: number }> {
  const nextExpiresAt = now + windowMs

  // Atomic single-statement upsert: resets expired windows or increments active windows.
  const res = await client.execute({
    sql: `
      INSERT INTO rate_limit_entries (key, scope, count, window_start, expires_at)
      VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN rate_limit_entries.expires_at <= ? THEN 1 ELSE rate_limit_entries.count + 1 END,
        window_start = CASE WHEN rate_limit_entries.expires_at <= ? THEN ? ELSE rate_limit_entries.window_start END,
        expires_at = CASE WHEN rate_limit_entries.expires_at <= ? THEN ? ELSE rate_limit_entries.expires_at END
      RETURNING count, window_start, expires_at
    `,
    args: [storageKey, scope, now, nextExpiresAt, now, now, now, now, nextExpiresAt],
  })

  // Throttled cleanup of expired rows to keep table size bounded
  if (now - lastDbCleanupAt > DB_CLEANUP_INTERVAL_MS) {
    lastDbCleanupAt = now
    client
      .execute({
        sql: 'DELETE FROM rate_limit_entries WHERE expires_at <= ?',
        args: [now],
      })
      .catch(() => {
        // Non-fatal cleanup error
      })
  }

  const row = res.rows[0]
  const count = Number(row?.count ?? 1)
  const expiresAt = Number(row?.expires_at ?? nextExpiresAt)

  if (count > maxRequests) {
    return {
      allowed: false,
      count,
      retryAfterMs: Math.max(0, expiresAt - now),
    }
  }

  return { allowed: true, count, retryAfterMs: 0 }
}

/**
 * Enforces IP-based rate limiting on Nitro API endpoints.
 * Uses hashed IP keys in shared Turso/libSQL storage by default (falling back safely
 * to process-local memory if shared storage is temporarily unavailable).
 * Throws a standard 429 Too Many Requests error if the threshold is exceeded.
 */
export async function enforceRateLimit(event: H3Event, options: RateLimitOptions = {}): Promise<void> {
  const scope = options.scope || 'default'
  const windowMs = options.windowMs || 10 * 60 * 1000 // 10 minutes
  const maxRequests = options.maxRequests || 5
  const distributed = options.distributed !== false
  const clientIp = getRequestIP(event, { xForwardedFor: true }) || '127.0.0.1'

  const storageKey = hashRateLimitKey(scope, clientIp)
  const now = Date.now()

  let outcome: { allowed: boolean; count: number; retryAfterMs: number }
  if (distributed) {
    try {
      outcome = await checkDistributedRateLimit(tursoClient, storageKey, scope, now, windowMs, maxRequests)
    } catch (err) {
      // Safe fallback to local memory if DB is temporarily unavailable or pre-migration
      console.warn(`[RateLimit] Shared storage unavailable for scope "${scope}", using local fallback:`, err instanceof Error ? err.message : String(err))
      outcome = checkLocalRateLimit(storageKey, now, windowMs, maxRequests)
    }
  } else {
    outcome = checkLocalRateLimit(storageKey, now, windowMs, maxRequests)
  }

  if (!outcome.allowed) {
    const defaultMsg =
      scope === 'login'
        ? 'För många misslyckade inloggningsförsök. Vänligen vänta en stund innan du försöker igen.'
        : 'För många förfrågningar på kort tid. Vänligen vänta några minuter innan du försöker igen.'

    const retryAfterSeconds = Math.max(1, Math.ceil(outcome.retryAfterMs / 1000))
    setResponseHeader(event, 'Retry-After', retryAfterSeconds)

    throw createError({
      statusCode: 429,
      statusMessage: 'Too Many Requests',
      message: options.errorMessage || defaultMsg,
      data: {
        code: 'RATE_LIMIT_EXCEEDED',
        scope,
        retryAfterMs: outcome.retryAfterMs,
      },
    })
  }
}
