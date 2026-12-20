import {
  getConfiguredOwnedBlobHosts,
  getConfiguredOwnedStorageHosts,
  getConfiguredTrustedMediaHosts,
} from '../storage/index'

export type MediaClassification =
  | 'MANAGED_STORAGE'
  | 'APPLICATION_STATIC'
  | 'EXTERNAL_PROVIDER'
  | 'TEMPORARY_PREVIEW'
  | 'UNVERIFIED'
  | 'UNKNOWN_REQUIRES_REVIEW'

export interface ResolvedMediaIdentity {
  rawInput: string
  classification: MediaClassification
  storageProvider: string
  storeNamespace: string
  /** Case-sensitive canonical object key within the storage namespace */
  objectKey: string
  /** Canonical normalized URL (query/fragment stripped for managed objects) */
  canonicalUrl: string
  /** Stable composite key: `${storageProvider}::${storeNamespace}::${objectKey}` */
  identityKey: string
  /** True when the asset is safe to track in managed lifecycle (never true for static/external/unknown) */
  isManagedLifecycleEligible: boolean
  /** True when ambiguous/unknown and must be protected from any future cleanup */
  requiresManualReview: boolean
  reason?: string
}

const STATIC_APP_PREFIXES = [
  '/images/',
  '/media/band/',
  '/media/brand/',
  '/media/admin-pwa/',
  '/media/og/',
  '/media/textures/',
  '/audio/',
  '/fonts/',
  '/icons/',
  '/favicon',
  '/apple-touch-icon',
]

const SITE_OWNED_HOSTS = new Set([
  'sjundegunget.se',
  'www.sjundegunget.se',
  'detsjundegunget.se',
  'www.detsjundegunget.se',
])

const KNOWN_EXTERNAL_MEDIA_HOSTS = [
  'spotify.com',
  'open.spotify.com',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'i.ytimg.com',
  'img.youtube.com',
  'bandcamp.com',
  'soundcloud.com',
  'spreadshirt.se',
  'spreadshirt.net',
  'image.spreadshirtmedia.net',
  'image.spreadshirtmedia.com',
  'pollinations.ai',
]

function decodePathPreservingCase(rawPath: string): string {
  // Decode each path segment safely while preserving exact case sensitivity
  // and preventing encoded slashes (%2F / %5C) from collapsing distinct object keys.
  return rawPath
    .split('/')
    .map((segment) => {
      if (!segment) return ''
      try {
        const decoded = decodeURIComponent(segment)
        if (decoded.includes('/') || decoded.includes('\\')) {
          return segment
        }
        return decoded
      } catch {
        return segment
      }
    })
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/')
}

function encodeObjectKeyForUrl(objectKey: string): string {
  return objectKey
    .split('/')
    .map((segment) => {
      // Preserve already-encoded slashes inside a single segment without double-encoding
      if (/%2f|%5c/i.test(segment)) {
        return segment
      }
      return encodeURIComponent(segment)
    })
    .join('/')
}

/**
 * Unwraps Nuxt IPX (`/_ipx/.../<target>`) or Vercel Image Optimization (`/_vercel/image?url=...`)
 * proxy URLs (both relative and full site-owned URLs) so the underlying managed media asset
 * is accurately identified without collapsing distinct objects.
 */
function unwrapImageProxyUrl(raw: string, depth = 0): string {
  if (depth >= 3) return raw.trim()
  let trimmed = raw.trim()

  // Also unwrap site-owned absolute URLs pointing at proxy endpoints
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const host = parsed.hostname.toLowerCase()
      if (SITE_OWNED_HOSTS.has(host) || host.endsWith('.sjundegunget.se') || host.endsWith('.detsjundegunget.se')) {
        if (
          parsed.pathname === '/_vercel/image'
          || parsed.pathname === '/_next/image'
          || parsed.pathname.startsWith('/_ipx/')
        ) {
          trimmed = `${parsed.pathname}${parsed.search}${parsed.hash}`
        }
      }
    } catch {
      return trimmed
    }
  }

  if (trimmed.startsWith('/_vercel/image?') || trimmed.startsWith('/_next/image?')) {
    try {
      const u = new URL(trimmed, 'https://www.sjundegunget.se')
      const inner = u.searchParams.get('url')
      if (inner && inner.trim() && inner.trim() !== trimmed) {
        return unwrapImageProxyUrl(inner.trim(), depth + 1)
      }
    } catch {
      return trimmed
    }
  }
  if (trimmed.startsWith('/_ipx/')) {
    const rest = trimmed.slice('/_ipx/'.length)
    const slashIdx = rest.indexOf('/')
    if (slashIdx !== -1) {
      const target = rest.slice(slashIdx + 1)
      if (target.startsWith('http://') || target.startsWith('https://')) {
        return unwrapImageProxyUrl(target, depth + 1)
      }
      const normalizedTarget = target.startsWith('/') ? target : `/${target}`
      return unwrapImageProxyUrl(normalizedTarget, depth + 1)
    }
  }
  return trimmed
}

function isKnownExternalHost(host: string): boolean {
  const lower = host.toLowerCase()
  return KNOWN_EXTERNAL_MEDIA_HOSTS.some((h) => lower === h || lower.endsWith(`.${h}`))
}

/**
 * Provider-aware media identity and reference resolver.
 *
 * Rules:
 * - Preserves case-sensitive object keys (never globally lowercases object keys).
 * - Strips query strings & fragments when forming canonical object identities.
 * - Normalizes percent-encoded path segments consistently.
 * - Distinguishes MANAGED_STORAGE, APPLICATION_STATIC, EXTERNAL_PROVIDER,
 *   TEMPORARY_PREVIEW, and UNKNOWN_REQUIRES_REVIEW.
 * - Never collapses different storage providers or different URLs based on filename/checksum.
 */
export function resolveMediaIdentity(
  rawInput: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedMediaIdentity | null {
  if (!rawInput || typeof rawInput !== 'string') return null
  const trimmed = rawInput.trim()
  if (!trimmed || trimmed === '#') return null

  const unwrapped = unwrapImageProxyUrl(trimmed)
  const lower = unwrapped.toLowerCase()

  // 1. Temporary browser previews (never persisted to registry or storage)
  if (lower.startsWith('blob:') || lower.startsWith('data:')) {
    return {
      rawInput: trimmed,
      classification: 'TEMPORARY_PREVIEW',
      storageProvider: 'browser-temporary',
      storeNamespace: 'ephemeral',
      objectKey: unwrapped.slice(0, 128),
      canonicalUrl: unwrapped,
      identityKey: `browser-temporary::ephemeral::${unwrapped.slice(0, 128)}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: false,
      reason: 'Temporary browser preview URL',
    }
  }

  // 2. Unsafe schemes -> flag as unknown requiring review (never managed)
  if (lower.startsWith('javascript:') || lower.startsWith('file:')) {
    return {
      rawInput: trimmed,
      classification: 'UNKNOWN_REQUIRES_REVIEW',
      storageProvider: 'unknown',
      storeNamespace: 'unsafe-scheme',
      objectKey: unwrapped,
      canonicalUrl: unwrapped,
      identityKey: `unknown::unsafe-scheme::${unwrapped}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: true,
      reason: 'Unsupported or unsafe URL scheme',
    }
  }

  // 3. Relative paths
  if (unwrapped.startsWith('/')) {
    const withoutQuery = unwrapped.split('?')[0]?.split('#')[0] || unwrapped
    const cleanPath = `/${decodePathPreservingCase(withoutQuery)}`

    // Isolated E2E local test uploads
    if (cleanPath.startsWith('/api/e2e-media/')) {
      const objectKey = cleanPath.slice('/api/e2e-media/'.length)
      return {
        rawInput: trimmed,
        classification: 'MANAGED_STORAGE',
        storageProvider: 'local',
        storeNamespace: 'e2e-isolated',
        objectKey,
        canonicalUrl: `/api/e2e-media/${objectKey}`,
        identityKey: `local::e2e-isolated::${objectKey}`,
        isManagedLifecycleEligible: true,
        requiresManualReview: false,
      }
    }

    // Local development uploads under /media/uploads/
    if (cleanPath.startsWith('/media/uploads/')) {
      const objectKey = cleanPath.slice(1) // "media/uploads/..."
      return {
        rawInput: trimmed,
        classification: 'MANAGED_STORAGE',
        storageProvider: 'local',
        storeNamespace: 'local-public',
        objectKey,
        canonicalUrl: `/${objectKey}`,
        identityKey: `local::local-public::${objectKey}`,
        isManagedLifecycleEligible: true,
        requiresManualReview: false,
      }
    }

    // Static application assets (never eligible for managed storage cleanup)
    if (STATIC_APP_PREFIXES.some((prefix) => cleanPath.toLowerCase().startsWith(prefix))) {
      const objectKey = cleanPath.slice(1)
      return {
        rawInput: trimmed,
        classification: 'APPLICATION_STATIC',
        storageProvider: 'app-static',
        storeNamespace: 'public',
        objectKey,
        canonicalUrl: cleanPath,
        identityKey: `app-static::public::${objectKey}`,
        isManagedLifecycleEligible: false,
        requiresManualReview: false,
        reason: 'Static bundled application asset',
      }
    }

    // Other unknown relative paths -> protect and flag for review
    return {
      rawInput: trimmed,
      classification: 'UNKNOWN_REQUIRES_REVIEW',
      storageProvider: 'unknown',
      storeNamespace: 'relative',
      objectKey: cleanPath.slice(1),
      canonicalUrl: cleanPath,
      identityKey: `unknown::relative::${cleanPath.slice(1)}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: true,
      reason: 'Unrecognized relative path',
    }
  }

  // 4. Absolute HTTP(S) URLs
  let parsed: URL
  try {
    parsed = new URL(unwrapped)
  } catch {
    return {
      rawInput: trimmed,
      classification: 'UNKNOWN_REQUIRES_REVIEW',
      storageProvider: 'unknown',
      storeNamespace: 'malformed',
      objectKey: unwrapped,
      canonicalUrl: unwrapped,
      identityKey: `unknown::malformed::${unwrapped}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: true,
      reason: 'Malformed URL',
    }
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      rawInput: trimmed,
      classification: 'UNKNOWN_REQUIRES_REVIEW',
      storageProvider: 'unknown',
      storeNamespace: parsed.protocol,
      objectKey: unwrapped,
      canonicalUrl: unwrapped,
      identityKey: `unknown::${parsed.protocol}::${unwrapped}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: true,
      reason: `Unsupported protocol ${parsed.protocol}`,
    }
  }

  const host = parsed.hostname.toLowerCase()
  const objectKey = decodePathPreservingCase(parsed.pathname)

  // 4a. Vercel Blob storage — FAIL-CLOSED ownership (R31-01 / R31-02)
  // Requires affirmative project-specific ownership evidence; empty or missing ownership config
  // NEVER auto-promotes arbitrary *.blob.vercel-storage.com hosts to MANAGED_STORAGE.
  if (host.endsWith('.blob.vercel-storage.com')) {
    const canonicalUrl = `https://${host}/${encodeObjectKeyForUrl(objectKey)}`
    const ownedBlobHosts = getConfiguredOwnedBlobHosts(env)
    const isExplicitlyOwned = ownedBlobHosts.has(host)

    if (!isExplicitlyOwned) {
      const reason = ownedBlobHosts.size === 0
        ? `No owned Vercel Blob store configured for "${host}" (fail-closed — protected for manual review)`
        : `Unconfigured Vercel Blob store host "${host}" (ambiguous ownership — protected for manual review)`
      return {
        rawInput: trimmed,
        classification: 'UNKNOWN_REQUIRES_REVIEW',
        storageProvider: 'vercel-blob',
        storeNamespace: host,
        objectKey,
        canonicalUrl,
        identityKey: `vercel-blob::${host}::${objectKey}`,
        isManagedLifecycleEligible: false,
        requiresManualReview: true,
        reason,
      }
    }

    return {
      rawInput: trimmed,
      classification: 'MANAGED_STORAGE',
      storageProvider: 'vercel-blob',
      storeNamespace: host,
      objectKey,
      canonicalUrl,
      identityKey: `vercel-blob::${host}::${objectKey}`,
      isManagedLifecycleEligible: true,
      requiresManualReview: false,
    }
  }

  // 4b. Site-owned domain referencing local uploads or static assets
  if (SITE_OWNED_HOSTS.has(host) || host.endsWith('.sjundegunget.se') || host.endsWith('.detsjundegunget.se')) {
    return resolveMediaIdentity(`/${encodeObjectKeyForUrl(objectKey)}`, env)
  }

  // 4c. Explicitly owned custom storage host (MEDIA_OWNED_STORAGE_HOSTS ONLY — never promoted from TRUSTED_MEDIA_HOSTS)
  const ownedStorageHosts = getConfiguredOwnedStorageHosts(env)
  if (ownedStorageHosts.has(host)) {
    const canonicalUrl = `${parsed.protocol}//${host}/${encodeObjectKeyForUrl(objectKey)}`
    return {
      rawInput: trimmed,
      classification: 'MANAGED_STORAGE',
      storageProvider: 'configured-media',
      storeNamespace: host,
      objectKey,
      canonicalUrl,
      identityKey: `configured-media::${host}::${objectKey}`,
      isManagedLifecycleEligible: true,
      requiresManualReview: false,
    }
  }

  // 4d. Trusted external media host (permitted for display/processing, NOT owned for managed lifecycle)
  const trustedHosts = getConfiguredTrustedMediaHosts(env)
  if (trustedHosts.has(host)) {
    const canonicalUrl = `${parsed.protocol}//${host}/${encodeObjectKeyForUrl(objectKey)}`
    return {
      rawInput: trimmed,
      classification: 'EXTERNAL_PROVIDER',
      storageProvider: 'external',
      storeNamespace: host,
      objectKey,
      canonicalUrl,
      identityKey: `external::${host}::${objectKey}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: false,
      reason: `Trusted external media host "${host}" (permitted for display/processing, not owned storage)`,
    }
  }

  // 4d. Known external provider media (Spotify, YouTube, Spreadshirt, etc.)
  if (isKnownExternalHost(host)) {
    const canonicalUrl = `${parsed.protocol}//${host}/${objectKey}`
    return {
      rawInput: trimmed,
      classification: 'EXTERNAL_PROVIDER',
      storageProvider: 'external',
      storeNamespace: host,
      objectKey,
      canonicalUrl,
      identityKey: `external::${host}::${objectKey}`,
      isManagedLifecycleEligible: false,
      requiresManualReview: false,
      reason: 'External third-party provider',
    }
  }

  // 4e. Any other external URL -> EXTERNAL_PROVIDER (never application-owned)
  return {
    rawInput: trimmed,
    classification: 'EXTERNAL_PROVIDER',
    storageProvider: 'external',
    storeNamespace: host,
    objectKey,
    canonicalUrl: `${parsed.protocol}//${host}/${objectKey}`,
    identityKey: `external::${host}::${objectKey}`,
    isManagedLifecycleEligible: false,
    requiresManualReview: false,
    reason: 'Unowned external host',
  }
}

const URL_EXTRACT_RE = /https?:\/\/[^\s"'<>)\]]+|(?:\/media\/uploads\/|\/api\/e2e-media\/|\/images\/|\/media\/band\/|\/audio\/)[^\s"'<>)\]]+/gi

/**
 * Extracts embedded media URLs from Markdown, HTML, plain text, or nested JSON strings.
 */
export function extractEmbeddedMediaUrls(rawText: string | null | undefined): string[] {
  if (!rawText || typeof rawText !== 'string') return []
  const found = new Set<string>()

  // Direct regex extraction across text, HTML attributes, Markdown links/images
  const matches = rawText.match(URL_EXTRACT_RE) || []
  for (const rawMatch of matches) {
    const cleaned = rawMatch.replace(/[.,;:!?]+$/, '')
    if (cleaned) found.add(cleaned)
  }

  // Also parse nested JSON if the value is a JSON object/array (e.g. site_settings or gig setlists)
  const trimmed = rawText.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      const walk = (val: unknown) => {
        if (typeof val === 'string') {
          const innerMatches = val.match(URL_EXTRACT_RE) || []
          for (const m of innerMatches) found.add(m.replace(/[.,;:!?]+$/, ''))
        } else if (Array.isArray(val)) {
          for (const item of val) walk(item)
        } else if (val && typeof val === 'object') {
          for (const v of Object.values(val as Record<string, unknown>)) walk(v)
        }
      }
      walk(parsed)
    } catch {
      // Not valid JSON; regex extraction already covered raw text
    }
  }

  return [...found]
}
