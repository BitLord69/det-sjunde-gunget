import path from 'node:path'
import {
  BlobConfigError,
  parseOwnedBlobHostsConfig,
  parseStrictBlobStoreHostname,
  resolveProjectBlobConfig,
} from '../blob'
import { LocalMediaStorageProvider } from './localProvider'
import { VercelBlobStorageProvider } from './vercelBlobProvider'
import type { MediaStorageProvider } from './types'

export * from './types'

const SITE_OWNED_HOSTS = new Set([
  'sjundegunget.se',
  'www.sjundegunget.se',
  'detsjundegunget.se',
  'www.detsjundegunget.se',
])

/**
 * Parses optional comma-separated trusted media hostnames from environment configuration
 * (e.g. TRUSTED_MEDIA_HOSTS or hostname derived from MEDIA_PUBLIC_BASE_URL) so future
 * storage/CDN migrations do not require hardcoding vendor domains across API routes.
 */
export function getConfiguredTrustedMediaHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const hosts = new Set<string>()
  const rawList = env.TRUSTED_MEDIA_HOSTS || ''
  for (const entry of rawList.split(',')) {
    const cleaned = entry.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0] || ''
    if (cleaned) {
      hosts.add(cleaned)
    }
  }

  const baseUrl = env.MEDIA_PUBLIC_BASE_URL?.trim()
  if (baseUrl) {
    try {
      const parsed = new URL(baseUrl)
      if (parsed.protocol === 'https:' && parsed.hostname) {
        hosts.add(parsed.hostname.toLowerCase())
      }
    } catch {
      // Ignore malformed env value
    }
  }

  return hosts
}

const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

function parseStrictHostname(raw?: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('*') || /\s/.test(trimmed)) return null

  let candidate = trimmed
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.port) return null
      if (parsed.pathname && parsed.pathname !== '/') return null
      candidate = parsed.hostname
    } catch {
      return null
    }
  } else if (candidate.includes('/') || candidate.includes(':') || candidate.includes('?') || candidate.includes('#')) {
    return null
  }

  const lower = candidate.toLowerCase()
  return VALID_HOSTNAME_RE.test(lower) ? lower : null
}

/**
 * Parses explicitly owned custom storage hostnames (non-Vercel-Blob) declared via
 * `MEDIA_OWNED_STORAGE_HOSTS`. Strictly separate from `TRUSTED_MEDIA_HOSTS` and
 * `MEDIA_PUBLIC_BASE_URL` (which authorize display/processing, NOT ownership).
 */
export function getConfiguredOwnedStorageHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const hosts = new Set<string>()
  for (const entry of (env.MEDIA_OWNED_STORAGE_HOSTS || '').split(',')) {
    const host = parseStrictHostname(entry)
    if (host && !host.endsWith('.blob.vercel-storage.com')) {
      hosts.add(host)
    }
  }
  return hosts
}

/**
 * Returns explicitly owned Vercel Blob store hostnames established by affirmative
 * project-specific configuration ONLY:
 * - `MEDIA_OWNED_BLOB_HOSTS` (comma-separated valid `.blob.vercel-storage.com` hostnames)
 * - `VERCEL_BLOB_STORE_HOST` (single valid `.blob.vercel-storage.com` hostname)
 * - Project-scoped Vercel Blob token variables (`BLOB_READ_WRITE_TOKEN`,
 *   `DETSJUNDEGUNGET_READ_WRITE_TOKEN`, `DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN`,
 *   `DETSJUNDEGUNGET_PUBLIC_READ_WRITE_TOKEN`)
 *   matching the strict `vercel_blob_rw_<storeId>_<secret>` format.
 *
 * Security & correctness invariants (R31-01 / R31-02):
 * - NEVER promotes `TRUSTED_MEDIA_HOSTS` or `MEDIA_PUBLIC_BASE_URL` to owned storage.
 * - NEVER scans arbitrary `*READ_WRITE_TOKEN` environment variables belonging to other projects.
 * - Returns an empty Set when no affirmative ownership configuration exists (callers MUST fail closed).
 */
export function getConfiguredOwnedBlobHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const blobConfig = resolveProjectBlobConfig(env)
  // Fail closed completely when project Blob store configuration is malformed, invalid, or conflicting
  if (blobConfig.status === 'conflict' || blobConfig.status === 'invalid') {
    return new Set<string>()
  }

  // Also fail closed on explicitly malformed ownership env vars even when E2E_LOCAL_STORAGE=1 is set
  const ownedHostsConfig = parseOwnedBlobHostsConfig(env)
  if (ownedHostsConfig.configured && !ownedHostsConfig.valid) {
    return new Set<string>()
  }
  const rawStoreHost = env.VERCEL_BLOB_STORE_HOST?.trim() || ''
  const parsedStoreHost = rawStoreHost ? parseStrictBlobStoreHostname(rawStoreHost) : null
  if (rawStoreHost && !parsedStoreHost) {
    return new Set<string>()
  }
  if (parsedStoreHost && ownedHostsConfig.configured && !ownedHostsConfig.hosts.has(parsedStoreHost)) {
    return new Set<string>()
  }

  const hosts = new Set<string>(ownedHostsConfig.hosts)
  if (parsedStoreHost) {
    hosts.add(parsedStoreHost)
  }

  if (blobConfig.status === 'configured' && blobConfig.storeNamespace) {
    hosts.add(blobConfig.storeNamespace)
  }

  return hosts
}

/**
 * Validates whether an HTTPS URL points to a TRUSTED host (permitted for display or
 * supported server-side image processing). Trust does NOT imply storage ownership.
 */
export function isTrustedMediaUrl(rawUrl: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()

    if (
      SITE_OWNED_HOSTS.has(host) ||
      host.endsWith('.sjundegunget.se') ||
      host.endsWith('.detsjundegunget.se')
    ) {
      return true
    }

    if (host.endsWith('.public.blob.vercel-storage.com')) {
      const blobConfig = resolveProjectBlobConfig(env)
      const ownedHostsRaw = parseOwnedBlobHostsConfig(env)
      const trustedHosts = getConfiguredTrustedMediaHosts(env)
      // Fail closed on conflicting/invalid Blob configuration (including malformed MEDIA_OWNED_BLOB_HOSTS even in E2E mode)
      if (
        blobConfig.status === 'conflict'
        || blobConfig.status === 'invalid'
        || (ownedHostsRaw.configured && !ownedHostsRaw.valid)
      ) {
        return trustedHosts.has(host)
      }
      const ownedBlobHosts = getConfiguredOwnedBlobHosts(env)
      return ownedBlobHosts.size === 0 || ownedBlobHosts.has(host) || trustedHosts.has(host)
    }

    const trustedHosts = getConfiguredTrustedMediaHosts(env)
    if (trustedHosts.has(host)) return true

    const ownedStorageHosts = getConfiguredOwnedStorageHosts(env)
    return ownedStorageHosts.has(host)
  } catch {
    return false
  }
}

export type StorageReferenceKind = 'local' | 'vercel-blob' | 'configured-media' | 'external' | 'none'

export function classifyStorageReference(
  rawUrl?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): StorageReferenceKind {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return 'none'
  if (trimmed.startsWith('/')) return 'local'
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (host.endsWith('.blob.vercel-storage.com')) {
      return 'vercel-blob'
    }
    if (getConfiguredTrustedMediaHosts(env).has(host)) {
      return 'configured-media'
    }
    return 'external'
  } catch {
    return 'none'
  }
}

/**
 * Strictly resolves the active server-side media storage provider for write/upload operations:
 * - In production or Vercel runtimes: NEVER allows local filesystem fallback; throws `BlobConfigError`
 *   if project-scoped Vercel Blob credentials are missing, malformed, or conflicting.
 * - In non-production local/E2E runtimes:
 *   - Uses isolated `LocalMediaStorageProvider` when `E2E_LOCAL_STORAGE=1`.
 *   - Fails closed with `BlobConfigError` if remote Blob configuration is explicitly malformed or conflicting.
 *   - Uses `VercelBlobStorageProvider` when validly configured.
 *   - Uses `LocalMediaStorageProvider` ONLY when Blob storage is legitimately unconfigured.
 */
export function resolveStrictMediaStorageProvider(env: NodeJS.ProcessEnv = process.env): MediaStorageProvider {
  const isVercel = Boolean(env.VERCEL || env.VERCEL_ENV)
  const isProduction = isVercel || env.NODE_ENV === 'production'

  if (!isProduction && env.E2E_LOCAL_STORAGE === '1') {
    const isolatedRoot = env.E2E_MEDIA_ROOT?.trim()
    if (isolatedRoot) {
      return new LocalMediaStorageProvider({
        publicRootDir: path.resolve(isolatedRoot),
        defaultPrefix: 'e2e-uploads',
        publicUrlPrefix: '/api/e2e-media/',
        storeNamespace: 'e2e-isolated',
      })
    }
    return new LocalMediaStorageProvider()
  }

  const blobConfig = resolveProjectBlobConfig(env)
  if (blobConfig.status === 'invalid' || blobConfig.status === 'conflict') {
    throw new BlobConfigError(
      blobConfig.errorCode ?? 'BLOB_CONFIG_CONFLICT',
      blobConfig.reason || 'Vercel Blob Storage är felkonfigurerat (ogiltig eller motstridig konfiguration).',
      500,
    )
  }

  if (blobConfig.status === 'configured') {
    return new VercelBlobStorageProvider(env === process.env ? undefined : env)
  }

  if (isProduction) {
    throw new BlobConfigError(
      'BLOB_NOT_CONFIGURED',
      'Vercel Blob Storage är inte konfigurerat (projektets Blob-token saknas i produktionsmiljön).',
      500,
    )
  }

  return new LocalMediaStorageProvider()
}

export interface AdminUploadCapabilities {
  mode: 'direct_blob' | 'server_local'
  directUploadEnabled: boolean
  localFallbackAllowed: boolean
  reason: 'vercel_blob_configured' | 'e2e_local_storage' | 'local_dev_unconfigured'
}

/**
 * Authoritative capability decision for admin uploads (F32B-01).
 * Mirrors `resolveStrictMediaStorageProvider()` so the frontend decides BEFORE invoking
 * `@vercel/blob/client` (which discards HTTP status/body on token retrieval errors):
 * - Production/Vercel with missing, invalid, or conflicting Blob config -> throws `BlobConfigError` (never local fallback).
 * - Non-production with invalid or conflicting Blob config -> throws `BlobConfigError` (never local fallback).
 * - Validly configured Blob -> `{ mode: 'direct_blob', directUploadEnabled: true, localFallbackAllowed: false }`.
 * - Non-production `E2E_LOCAL_STORAGE=1` or legitimately unconfigured local dev -> `{ mode: 'server_local', directUploadEnabled: false, localFallbackAllowed: true }`.
 */
export function resolveAdminUploadCapabilities(
  env: NodeJS.ProcessEnv = process.env,
): AdminUploadCapabilities {
  const isVercel = Boolean(env.VERCEL || env.VERCEL_ENV)
  const isProduction = isVercel || env.NODE_ENV === 'production'

  if (!isProduction && env.E2E_LOCAL_STORAGE === '1') {
    return {
      mode: 'server_local',
      directUploadEnabled: false,
      localFallbackAllowed: true,
      reason: 'e2e_local_storage',
    }
  }

  const blobConfig = resolveProjectBlobConfig(env)
  if (blobConfig.status === 'invalid' || blobConfig.status === 'conflict') {
    throw new BlobConfigError(
      blobConfig.errorCode ?? 'BLOB_CONFIG_CONFLICT',
      blobConfig.reason || 'Vercel Blob Storage är felkonfigurerat (ogiltig eller motstridig konfiguration).',
      500,
    )
  }

  if (blobConfig.status === 'configured') {
    return {
      mode: 'direct_blob',
      directUploadEnabled: true,
      localFallbackAllowed: false,
      reason: 'vercel_blob_configured',
    }
  }

  if (isProduction) {
    throw new BlobConfigError(
      'BLOB_NOT_CONFIGURED',
      'Vercel Blob Storage är inte konfigurerat (projektets Blob-token saknas i produktionsmiljön).',
      500,
    )
  }

  return {
    mode: 'server_local',
    directUploadEnabled: false,
    localFallbackAllowed: true,
    reason: 'local_dev_unconfigured',
  }
}

/**
 * Resolves the active server-side media storage provider without introducing speculative
 * external vendors. Uses Vercel Blob when configured and not overridden by E2E_LOCAL_STORAGE,
 * falling back to local filesystem in non-Vercel development environments.
 */
export function resolveMediaStorageProvider(env: NodeJS.ProcessEnv = process.env): MediaStorageProvider {
  const isVercel = Boolean(env.VERCEL || env.VERCEL_ENV)
  const isolatedRoot = !isVercel ? env.E2E_MEDIA_ROOT?.trim() : ''

  if (isolatedRoot && env.E2E_LOCAL_STORAGE === '1') {
    return new LocalMediaStorageProvider({
      publicRootDir: path.resolve(isolatedRoot),
      defaultPrefix: 'e2e-uploads',
      publicUrlPrefix: '/api/e2e-media/',
      storeNamespace: 'e2e-isolated',
    })
  }

  const vercelProvider = new VercelBlobStorageProvider(env === process.env ? undefined : env)
  if (vercelProvider.isAvailable()) {
    return vercelProvider
  }
  return new LocalMediaStorageProvider()
}
