/**
 * Sanitizes operational text (summaries, error messages, delivery reasons, logs) before
 * persisting or returning in HTTP responses. Redacts API keys, OAuth/access tokens,
 * Bearer/Basic headers, Discord webhook tokens, and explicit secret values.
 */
export function sanitizeJobErrorMessage(
  raw: unknown,
  secrets: Array<string | undefined | null> = [],
): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? 'Okänt fel')

  for (const secret of secrets) {
    if (secret && secret.trim().length > 0) {
      msg = msg.split(secret.trim()).join('[REDACTED]')
    }
  }

  msg = msg
    .replace(/((?:[?&]|\b)(?:key|api_key|access_token|token|secret)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/("(?:access_token|token|secret|api_key|password|authorization)"\s*:\s*")[^"]+(")/gi, '$1[REDACTED]$2')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
    .replace(/(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+/gi, 'https://discord.com/api/webhooks/[REDACTED]')

  return msg.slice(0, 400)
}

/**
 * Sanitizes string values inside structured job counters before persistence or response return.
 */
export function sanitizeJobCounters(
  counters: Record<string, number | string | boolean | null> | null | undefined,
  secrets: Array<string | undefined | null> = [],
): Record<string, number | string | boolean | null> | null {
  if (!counters) return null
  const out: Record<string, number | string | boolean | null> = {}
  for (const [k, v] of Object.entries(counters)) {
    out[k] = typeof v === 'string' ? sanitizeJobErrorMessage(v, secrets) : v
  }
  return out
}

/**
 * Pure cron bearer authorization check (framework-agnostic for unit testing).
 * Fails closed whenever `CRON_SECRET` is missing or blank in EVERY environment (M4).
 */
export function isCronRequestAuthorized(
  authHeader: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const cronSecret = env.CRON_SECRET?.trim()
  if (!cronSecret) return false
  return authHeader === `Bearer ${cronSecret}`
}

/**
 * Verifies Vercel Cron bearer authentication BEFORE any database access.
 * Always sets strict no-store Cache-Control headers and fails closed without CRON_SECRET.
 */
export function assertCronAuthorized(
  event: Parameters<typeof getHeader>[0],
  env: NodeJS.ProcessEnv = process.env,
): void {
  setHeader(event, 'Cache-Control', 'no-store, no-cache, must-revalidate')

  const authHeader = getHeader(event, 'authorization')
  if (!isCronRequestAuthorized(authHeader, env)) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Unauthorized',
      message: 'Unauthorized cron trigger',
    })
  }
}
