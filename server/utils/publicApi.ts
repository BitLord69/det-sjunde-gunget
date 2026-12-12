import type { H3Event } from 'h3'

function isHttpError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'statusCode' in err &&
    typeof (err as { statusCode?: unknown }).statusCode === 'number'
  )
}

export const DEFAULT_PUBLIC_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
export const ADMIN_NO_CACHE_CONTROL = 'no-store, no-cache, must-revalidate'

export function isAdminOrNoCacheRequest(event: H3Event): boolean {
  return Boolean(
    getCookie(event, 'gunget_session') ||
    getHeader(event, 'cache-control')?.toLowerCase().includes('no-cache'),
  )
}

export function applyPublicCacheHeader(
  event: H3Event,
  publicCacheControl: string = DEFAULT_PUBLIC_CACHE_CONTROL,
): void {
  if (isAdminOrNoCacheRequest(event)) {
    setResponseHeader(event, 'Cache-Control', ADMIN_NO_CACHE_CONTROL)
  } else {
    setResponseHeader(event, 'Cache-Control', publicCacheControl)
  }
}

/**
 * Executes a public read endpoint safely:
 * - Sets public Cache-Control ONLY after the database/read handler succeeds.
 * - On failure, forces `Cache-Control: no-store`, logs the error internally,
 *   and throws a sanitized 503 Service Unavailable error so technical failures
 *   never masquerade as cacheable empty catalogs.
 */
export async function handlePublicRead<T>(
  event: H3Event,
  label: string,
  handler: () => Promise<T>,
  options: {
    cacheControl?: string
    errorMessage?: string
  } = {},
): Promise<T> {
  try {
    const result = await handler()
    applyPublicCacheHeader(event, options.cacheControl ?? DEFAULT_PUBLIC_CACHE_CONTROL)
    return result
  } catch (err: unknown) {
    setResponseHeader(event, 'Cache-Control', 'no-store')
    if (isHttpError(err)) {
      throw err
    }
    console.error(`[${label}] Error handling public read:`, err)
    throw createError({
      statusCode: 503,
      statusMessage: 'Service Unavailable',
      message: options.errorMessage || 'Tjänsten är tillfälligt otillgänglig. Försök igen om en stund.',
    })
  }
}
