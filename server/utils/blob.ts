const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

/**
 * Strict Vercel Blob read/write token format: `vercel_blob_rw_<storeId>_<secret>`.
 * Store ID must be 4–64 alphanumeric characters; secret must be at least 8 valid characters.
 */
export const VERCEL_BLOB_RW_TOKEN_RE = /^vercel_blob_rw_([a-zA-Z0-9]{4,64})_[a-zA-Z0-9_-]{8,}$/

/**
 * Authoritative allowlist of project-scoped Vercel Blob token variable names for Det 7:e Gunget.
 * Ordered by precedence when multiple variables carry the exact same validated token.
 * Matched case-insensitively to preserve Vercel's mixed-case store prefix convention
 * (e.g. `DetSjundeGunget_READ_WRITE_TOKEN` / `DetSjundeGunget_BLOB_READ_WRITE_TOKEN`).
 *
 * SECURITY INVARIANT (F311-01):
 * Unrelated `*READ_WRITE_TOKEN` variables belonging to other projects are NEVER scanned or selected.
 */
export const PROJECT_SCOPED_BLOB_TOKEN_PRIORITY = [
  'BLOB_READ_WRITE_TOKEN',
  'DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN',
  'DETSJUNDEGUNGET_READ_WRITE_TOKEN',
  'DETSJUNDEGUNGET_PUBLIC_READ_WRITE_TOKEN',
] as const

const PROJECT_SCOPED_BLOB_TOKEN_PRIORITY_INDEX = new Map<string, number>(
  PROJECT_SCOPED_BLOB_TOKEN_PRIORITY.map((key, idx) => [key, idx]),
)

export type BlobConfigErrorCode =
  | 'BLOB_NOT_CONFIGURED'
  | 'BLOB_TOKEN_MALFORMED'
  | 'BLOB_STORE_HOST_MALFORMED'
  | 'BLOB_OWNED_HOSTS_MALFORMED'
  | 'BLOB_CONFIG_CONFLICT'

export type BlobConfigStatus =
  | 'configured'
  | 'unconfigured'
  | 'disabled_e2e'
  | 'invalid'
  | 'conflict'

export interface ResolvedProjectBlobConfig {
  status: BlobConfigStatus
  token?: string
  storeId: string | null
  storeNamespace: string | null
  sourceVar: string | null
  errorCode?: BlobConfigErrorCode
  reason?: string
}

export interface ConfiguredProjectBlobConfig {
  status: 'configured'
  token: string
  storeId: string
  storeNamespace: string
  sourceVar: string
}

export class BlobConfigError extends Error {
  readonly code: BlobConfigErrorCode
  readonly statusCode: number

  constructor(code: BlobConfigErrorCode, message: string, statusCode?: number) {
    super(message)
    this.name = 'BlobConfigError'
    this.code = code
    this.statusCode = statusCode ?? (code === 'BLOB_NOT_CONFIGURED' ? 501 : 500)
  }
}

/**
 * Strictly parses a Vercel Blob store hostname (`.blob.vercel-storage.com`).
 * Rejects wildcards, paths, ports, non-HTTPS schemes, whitespace, and non-Blob domains.
 */
export function parseStrictBlobStoreHostname(raw?: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('*') || /\s/.test(trimmed)) return null

  let candidate = trimmed
  if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.port || parsed.username || parsed.password) return null
      if (parsed.pathname && parsed.pathname !== '/') return null
      candidate = parsed.hostname
    } catch {
      return null
    }
  } else if (
    candidate.includes('/')
    || candidate.includes(':')
    || candidate.includes('?')
    || candidate.includes('#')
  ) {
    return null
  }

  const lower = candidate.toLowerCase()
  if (!VALID_HOSTNAME_RE.test(lower) || !lower.endsWith('.blob.vercel-storage.com')) {
    return null
  }
  return lower
}

export interface OwnedBlobHostsConfig {
  configured: boolean
  valid: boolean
  hosts: Set<string>
  invalidEntries: string[]
}

/**
 * Strictly parses `MEDIA_OWNED_BLOB_HOSTS` (comma-separated `.blob.vercel-storage.com` hostnames).
 *
 * Fail-closed invariants:
 * - Unset or whitespace-only -> `{ configured: false, valid: true, hosts: empty }` (preserves legitimate unconfigured mode).
 * - Any empty segment (e.g. `","` or trailing comma) or malformed hostname (including mixed valid/invalid lists)
 *   -> `{ configured: true, valid: false, hosts: empty, invalidEntries }` so callers fail closed.
 */
export function parseOwnedBlobHostsConfig(
  env: NodeJS.ProcessEnv = process.env,
): OwnedBlobHostsConfig {
  const raw = env.MEDIA_OWNED_BLOB_HOSTS
  if (raw === undefined || raw.trim() === '') {
    return {
      configured: false,
      valid: true,
      hosts: new Set<string>(),
      invalidEntries: [],
    }
  }

  const hosts = new Set<string>()
  const invalidEntries: string[] = []
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) {
      invalidEntries.push('(empty)')
      continue
    }
    const host = parseStrictBlobStoreHostname(trimmed)
    if (!host) {
      invalidEntries.push(trimmed.slice(0, 120))
      continue
    }
    hosts.add(host)
  }

  if (invalidEntries.length > 0 || hosts.size === 0) {
    return {
      configured: true,
      valid: false,
      hosts: new Set<string>(),
      invalidEntries: invalidEntries.length > 0 ? invalidEntries : ['(empty)'],
    }
  }

  return {
    configured: true,
    valid: true,
    hosts,
    invalidEntries: [],
  }
}

/**
 * Extracts the store ID prefix from a `.blob.vercel-storage.com` hostname.
 * Supports `<storeId>.public.blob.vercel-storage.com`, `<storeId>.private.blob.vercel-storage.com`,
 * and `<storeId>.blob.vercel-storage.com`.
 */
export function extractStoreIdFromBlobHost(host: string): string | null {
  const lower = host.trim().toLowerCase()
  const match = lower.match(/^([a-z0-9-]{4,64})\.(?:(?:public|private)\.)?blob\.vercel-storage\.com$/)
  return match?.[1] ?? null
}

/**
 * Authoritative project-scoped Vercel Blob credential and store-identity selector (F311-01).
 *
 * Guarantees:
 * - Only inspects Det 7:e Gunget project-scoped token variables (`BLOB_READ_WRITE_TOKEN`,
 *   `DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN`, `DETSJUNDEGUNGET_READ_WRITE_TOKEN`,
 *   `DETSJUNDEGUNGET_PUBLIC_READ_WRITE_TOKEN`, case-insensitive).
 * - Never scans arbitrary `*READ_WRITE_TOKEN` environment variables from other projects.
 * - Rejects malformed project-scoped tokens and malformed `VERCEL_BLOB_STORE_HOST`.
 * - Rejects conflicting multi-token configurations (different store IDs or distinct token secrets).
 * - Rejects conflicts between the active token's store ID and `VERCEL_BLOB_STORE_HOST`
 *   or an explicit non-empty `MEDIA_OWNED_BLOB_HOSTS` allowlist.
 * - Never includes raw token secrets in returned reasons or errors.
 */
export function resolveProjectBlobConfig(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedProjectBlobConfig {
  if (env.E2E_LOCAL_STORAGE === '1' && env.NODE_ENV !== 'production') {
    return {
      status: 'disabled_e2e',
      storeId: null,
      storeNamespace: null,
      sourceVar: null,
      reason: 'Vercel Blob storage is disabled by E2E_LOCAL_STORAGE=1 in non-production mode.',
    }
  }

  // 1a. Validate explicit VERCEL_BLOB_STORE_HOST if provided
  const rawStoreHost = env.VERCEL_BLOB_STORE_HOST?.trim() || ''
  let explicitStoreHost: string | null = null
  if (rawStoreHost) {
    explicitStoreHost = parseStrictBlobStoreHostname(rawStoreHost)
    if (!explicitStoreHost) {
      return {
        status: 'invalid',
        storeId: null,
        storeNamespace: null,
        sourceVar: null,
        errorCode: 'BLOB_STORE_HOST_MALFORMED',
        reason: 'VERCEL_BLOB_STORE_HOST is not a valid .blob.vercel-storage.com hostname.',
      }
    }
  }

  // 1b. Validate explicit MEDIA_OWNED_BLOB_HOSTS if provided (fail closed on all-invalid or mixed lists)
  const ownedHostsConfig = parseOwnedBlobHostsConfig(env)
  if (ownedHostsConfig.configured && !ownedHostsConfig.valid) {
    return {
      status: 'invalid',
      storeId: null,
      storeNamespace: null,
      sourceVar: null,
      errorCode: 'BLOB_OWNED_HOSTS_MALFORMED',
      reason: 'MEDIA_OWNED_BLOB_HOSTS contains one or more malformed or empty .blob.vercel-storage.com entries.',
    }
  }

  // 1c. Cross-check VERCEL_BLOB_STORE_HOST against explicit MEDIA_OWNED_BLOB_HOSTS when both are configured
  if (explicitStoreHost && ownedHostsConfig.configured && !ownedHostsConfig.hosts.has(explicitStoreHost)) {
    return {
      status: 'conflict',
      storeId: null,
      storeNamespace: null,
      sourceVar: null,
      errorCode: 'BLOB_CONFIG_CONFLICT',
      reason: `Configured VERCEL_BLOB_STORE_HOST ("${explicitStoreHost}") is not listed in MEDIA_OWNED_BLOB_HOSTS.`,
    }
  }

  // 2. Collect ONLY explicitly project-scoped token variables (case-insensitive key match)
  const matchedEntries: Array<{
    key: string
    canonicalKey: string
    priority: number
    value: string
  }> = []

  for (const [key, rawVal] of Object.entries(env)) {
    const canonicalKey = key.toUpperCase()
    const priority = PROJECT_SCOPED_BLOB_TOKEN_PRIORITY_INDEX.get(canonicalKey)
    if (priority === undefined) continue
    const trimmed = typeof rawVal === 'string' ? rawVal.trim() : ''
    if (!trimmed) continue
    matchedEntries.push({ key, canonicalKey, priority, value: trimmed })
  }

  // Sort deterministically by canonical priority, then exact key name
  matchedEntries.sort((a, b) => a.priority - b.priority || a.key.localeCompare(b.key))

  if (matchedEntries.length === 0) {
    const inferredStoreId = explicitStoreHost ? extractStoreIdFromBlobHost(explicitStoreHost) : null
    return {
      status: 'unconfigured',
      storeId: inferredStoreId,
      storeNamespace: explicitStoreHost,
      sourceVar: null,
      errorCode: 'BLOB_NOT_CONFIGURED',
      reason: 'No project-scoped Vercel Blob token is configured.',
    }
  }

  // 3. Validate format of EVERY configured project-scoped token (fail closed on malformed)
  const parsedTokens: Array<{
    key: string
    value: string
    storeId: string
    derivedNamespace: string
  }> = []

  for (const entry of matchedEntries) {
    const match = entry.value.match(VERCEL_BLOB_RW_TOKEN_RE)
    if (!match?.[1]) {
      return {
        status: 'invalid',
        storeId: null,
        storeNamespace: null,
        sourceVar: entry.key,
        errorCode: 'BLOB_TOKEN_MALFORMED',
        reason: `Project-scoped Vercel Blob token in ${entry.key} does not match the required vercel_blob_rw_<storeId>_<secret> format.`,
      }
    }
    const storeId = match[1].toLowerCase()
    parsedTokens.push({
      key: entry.key,
      value: entry.value,
      storeId,
      derivedNamespace: `${storeId}.public.blob.vercel-storage.com`,
    })
  }

  // 4. Reject conflicting project-scoped token variables (different store IDs or distinct token values)
  const uniqueStoreIds = new Set(parsedTokens.map((t) => t.storeId))
  if (uniqueStoreIds.size > 1) {
    const vars = parsedTokens.map((t) => t.key).join(', ')
    return {
      status: 'conflict',
      storeId: null,
      storeNamespace: null,
      sourceVar: null,
      errorCode: 'BLOB_CONFIG_CONFLICT',
      reason: `Conflicting project-scoped Vercel Blob store IDs configured across ${vars}.`,
    }
  }

  const uniqueValues = new Set(parsedTokens.map((t) => t.value))
  if (uniqueValues.size > 1) {
    const vars = parsedTokens.map((t) => t.key).join(', ')
    return {
      status: 'conflict',
      storeId: null,
      storeNamespace: null,
      sourceVar: null,
      errorCode: 'BLOB_CONFIG_CONFLICT',
      reason: `Ambiguous Vercel Blob credentials: distinct token values configured across ${vars}.`,
    }
  }

  const selected = parsedTokens[0]!
  let storeNamespace = selected.derivedNamespace

  // 5. Cross-check token storeId against explicit VERCEL_BLOB_STORE_HOST
  if (explicitStoreHost) {
    const explicitStoreId = extractStoreIdFromBlobHost(explicitStoreHost)
    if (!explicitStoreId || explicitStoreId !== selected.storeId) {
      return {
        status: 'conflict',
        storeId: null,
        storeNamespace: null,
        sourceVar: selected.key,
        errorCode: 'BLOB_CONFIG_CONFLICT',
        reason: `Configured VERCEL_BLOB_STORE_HOST ("${explicitStoreHost}") conflicts with active token store ID ("${selected.storeId}") from ${selected.key}.`,
      }
    }
    storeNamespace = explicitStoreHost
  }

  // 6. Cross-check against explicit MEDIA_OWNED_BLOB_HOSTS (already strictly validated above)
  if (ownedHostsConfig.configured && !ownedHostsConfig.hosts.has(storeNamespace)) {
    return {
      status: 'conflict',
      storeId: null,
      storeNamespace: null,
      sourceVar: selected.key,
      errorCode: 'BLOB_CONFIG_CONFLICT',
      reason: `Active Blob token store "${storeNamespace}" (from ${selected.key}) is not listed in MEDIA_OWNED_BLOB_HOSTS.`,
    }
  }

  return {
    status: 'configured',
    token: selected.value,
    storeId: selected.storeId,
    storeNamespace,
    sourceVar: selected.key,
  }
}

/**
 * Returns the validated project-scoped Blob configuration or throws `BlobConfigError`
 * with a safe diagnostic message (never containing token secrets).
 */
export function requireProjectBlobConfig(
  env: NodeJS.ProcessEnv = process.env,
): ConfiguredProjectBlobConfig {
  const config = resolveProjectBlobConfig(env)
  if (config.status === 'configured' && config.token && config.storeId && config.storeNamespace && config.sourceVar) {
    return {
      status: 'configured',
      token: config.token,
      storeId: config.storeId,
      storeNamespace: config.storeNamespace,
      sourceVar: config.sourceVar,
    }
  }

  const code: BlobConfigErrorCode = config.errorCode ?? 'BLOB_NOT_CONFIGURED'
  throw new BlobConfigError(
    code,
    config.reason || 'Vercel Blob storage is not configured.',
    code === 'BLOB_NOT_CONFIGURED' ? 501 : 500,
  )
}

/**
 * Retrieves the active, validated, project-scoped Vercel Blob Read/Write token.
 * Returns `undefined` when unconfigured, disabled by E2E local storage, malformed, or conflicting.
 * Unrelated `*READ_WRITE_TOKEN` environment variables are NEVER selected.
 */
export const getBlobToken = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const config = resolveProjectBlobConfig(env)
  return config.status === 'configured' ? config.token : undefined
}
