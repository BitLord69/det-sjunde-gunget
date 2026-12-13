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

/**
 * Validates whether an HTTPS URL points to a trusted site-owned or configured media host.
 * Preserves full compatibility with existing Vercel Blob URLs while allowing future
 * provider-independent media hosts via environment configuration.
 */
export function isTrustedMediaUrl(rawUrl: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()

    if (
      SITE_OWNED_HOSTS.has(host) ||
      host.endsWith('.sjundegunget.se') ||
      host.endsWith('.detsjundegunget.se') ||
      host.endsWith('.public.blob.vercel-storage.com')
    ) {
      return true
    }

    const configuredHosts = getConfiguredTrustedMediaHosts(env)
    return configuredHosts.has(host)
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
 * Resolves the active server-side media storage provider without introducing speculative
 * external vendors. Uses Vercel Blob when configured and not overridden by E2E_LOCAL_STORAGE,
 * falling back to local filesystem in non-Vercel development environments.
 */
export function resolveMediaStorageProvider(): MediaStorageProvider {
  const vercelProvider = new VercelBlobStorageProvider()
  if (vercelProvider.isAvailable()) {
    return vercelProvider
  }
  return new LocalMediaStorageProvider()
}
