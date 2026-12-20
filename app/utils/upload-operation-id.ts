/**
 * Client-side stable upload operation identity manager (F32B-02).
 *
 * Keeps operation IDs strictly in memory (never writes filenames, emails, or tokens to
 * localStorage/sessionStorage), scopes them by context + optional user + file fingerprint,
 * preserves them across uncertain/retryable failures (network loss, 502/503/504, timeouts),
 * and clears/rotates them on success, cancellation, explicit reset, definite non-retryable
 * rejection, or TTL expiry.
 */

export const DEFAULT_UPLOAD_OPERATION_TTL_MS = 15 * 60 * 1000 // 15 minutes

export interface FileLikeFingerprint {
  name?: string
  size: number
  lastModified?: number
  type?: string
}

export interface UploadOperationScopeInput {
  contextKey: string
  file: FileLikeFingerprint
  /** Optional non-sensitive scope discriminator (e.g. admin user ID or hashed/normalized context) */
  userScope?: string | null
}

export type ClientUploadPhase =
  | 'storage_not_attempted'
  | 'storage_uncertain'
  | 'stored_awaiting_verification'
  | 'verified_awaiting_attachment'

export interface StoredDirectBlobEvidence {
  url: string
  pathname: string
  contentType?: string
  sizeBytes?: number
}

interface TrackedOperationEntry {
  operationId: string
  fingerprint: string
  phase: ClientUploadPhase
  storedBlob?: StoredDirectBlobEvidence | null
  verifiedUrl?: string | null
  createdAt: number
  lastUsedAt: number
}

export function generateClientUploadOperationId(prefix = 'up'): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'up'
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${safePrefix}-${crypto.randomUUID()}`
  }
  return `${safePrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function buildUploadFileFingerprint(input: UploadOperationScopeInput): string {
  const name = input.file.name || 'unnamed'
  const size = Number.isFinite(input.file.size) ? input.file.size : 0
  const lastModified = Number.isFinite(input.file.lastModified) ? input.file.lastModified : 0
  const type = (input.file.type || '').toLowerCase()
  const user = (input.userScope || '').trim()
  return `${input.contextKey}|${user}|${name}|${size}|${lastModified}|${type}`
}

/**
 * Classifies whether a client-side upload error represents an uncertain/retryable failure
 * where the same `uploadOperationId` MUST be preserved on user retry (e.g., lost response,
 * network error, 502/503/504, 408, 429, or server `retryable: true`), versus a definite
 * failure (400/401/403/409-non-retryable/413/415/422) where a fresh identity should be used.
 */
export function isRetryableUploadFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return true
  const e = err as {
    status?: number
    statusCode?: number
    response?: { status?: number }
    data?: {
      retryable?: boolean
      outcome?: string
      code?: string
      data?: { retryable?: boolean; outcome?: string; code?: string }
    }
    message?: string
  }

  const nestedData = e.data?.data ?? e.data
  if (nestedData?.retryable === true) return true
  if (nestedData?.outcome === 'uncertain_completion') return true
  if (nestedData?.retryable === false && nestedData?.outcome === 'definite_failure') return false

  const status = e.statusCode ?? e.status ?? e.response?.status
  if (typeof status === 'number') {
    if (status === 408 || status === 429 || status === 502 || status === 503 || status === 504) {
      return true
    }
    if (status >= 400 && status < 500) {
      return false
    }
    // 500 or 501 without explicit uncertain_completion: treat 501 as non-retryable, 500 as uncertain
    return status !== 501
  }

  // No HTTP status (e.g. TypeError: Failed to fetch, lost response, network abort, SDK generic error)
  return true
}

export class UploadOperationTracker {
  private readonly entries = new Map<string, TrackedOperationEntry>()
  /** Tracks explicit operation IDs that were definitely rejected or bound to a different fingerprint (F32B1-04) */
  private readonly explicitIdBindings = new Map<string, { fingerprint: string; invalidated: boolean; lastUsedAt: number }>()
  private readonly prefix: string
  private readonly ttlMs: number
  private readonly nowFn: () => number

  constructor(options: { prefix?: string; ttlMs?: number; now?: () => number } = {}) {
    this.prefix = options.prefix || 'up'
    this.ttlMs = options.ttlMs ?? DEFAULT_UPLOAD_OPERATION_TTL_MS
    this.nowFn = options.now ?? (() => Date.now())
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.lastUsedAt > this.ttlMs) {
        this.entries.delete(key)
      }
    }
    for (const [opId, meta] of this.explicitIdBindings.entries()) {
      if (now - meta.lastUsedAt > this.ttlMs) {
        if (meta.invalidated) this.explicitIdBindings.delete(opId)
        else this.explicitIdBindings.set(opId, { ...meta, invalidated: true, lastUsedAt: now })
      }
    }
  }

  /**
   * Returns the existing unexpired operation ID for this exact (context, user, file) if one
   * is pending retry, or generates and stores a fresh one.
   */
  getOrCreate(input: UploadOperationScopeInput): string {
    return this.resolveOperation(input).operationId
  }

  /**
   * Unified operation resolver for BOTH tracker-managed and explicit `uploadOperationId`
   * callers (F32B1-01 & F32B1-04).
   *
   * - Preserves active unexpired operation ID + phase + storedBlob for identical `(context, user, file)`.
   * - If an explicit `preferredOperationId` was previously invalidated by a definite failure,
   *   expired, or used for a different file fingerprint, rotates to a fresh ID so stale/conflicting
   *   identities are never replayed.
   */
  resolveOperation(
    input: UploadOperationScopeInput,
    preferredOperationId?: string | null,
  ): {
    operationId: string
    phase: ClientUploadPhase
    storedBlob: StoredDirectBlobEvidence | null
    verifiedUrl: string | null
    rotated: boolean
  } {
    const now = this.nowFn()
    this.pruneExpired(now)
    const key = buildUploadFileFingerprint(input)
    const existing = this.entries.get(key)

    if (existing && now - existing.lastUsedAt <= this.ttlMs) {
      existing.lastUsedAt = now
      const binding = this.explicitIdBindings.get(existing.operationId)
      if (binding) binding.lastUsedAt = now
      const rotated = Boolean(preferredOperationId && preferredOperationId !== existing.operationId)
      return {
        operationId: existing.operationId,
        phase: existing.phase,
        storedBlob: existing.storedBlob ?? null,
        verifiedUrl: existing.verifiedUrl ?? null,
        rotated,
      }
    }

    let operationId: string
    let rotated = false
    const trimmedPreferred = preferredOperationId?.trim() || ''

    if (trimmedPreferred) {
      const explicitMeta = this.explicitIdBindings.get(trimmedPreferred)
      const isReusable = !explicitMeta || (!explicitMeta.invalidated && explicitMeta.fingerprint === key)
      if (isReusable) {
        operationId = trimmedPreferred
        this.explicitIdBindings.set(trimmedPreferred, {
          fingerprint: key,
          invalidated: false,
          lastUsedAt: now,
        })
      } else {
        operationId = generateClientUploadOperationId(this.prefix)
        rotated = true
      }
    } else {
      operationId = generateClientUploadOperationId(this.prefix)
    }

    this.explicitIdBindings.set(operationId, { fingerprint: key, invalidated: false, lastUsedAt: now })
    const entry: TrackedOperationEntry = {
      operationId,
      fingerprint: key,
      phase: 'storage_not_attempted',
      storedBlob: null,
      verifiedUrl: null,
      createdAt: now,
      lastUsedAt: now,
    }
    this.entries.set(key, entry)
    return {
      operationId,
      phase: entry.phase,
      storedBlob: null,
      verifiedUrl: null,
      rotated,
    }
  }

  /**
   * Records that direct storage upload succeeded and is awaiting server verification (F32B1-01).
   * Subsequent retries skip re-uploading to storage and resume directly at verification.
   */
  recordStoredAwaitingVerification(
    input: UploadOperationScopeInput,
    storedBlob: StoredDirectBlobEvidence,
  ): void {
    const now = this.nowFn()
    const key = buildUploadFileFingerprint(input)
    const existing = this.entries.get(key)
    if (existing) {
      existing.phase = 'stored_awaiting_verification'
      existing.storedBlob = { ...storedBlob }
      existing.lastUsedAt = now
    }
  }

  /**
   * Records that storage + verification succeeded and the permanent URL is ready for attachment.
   */
  recordVerifiedAwaitingAttachment(input: UploadOperationScopeInput, url: string): void {
    const now = this.nowFn()
    const key = buildUploadFileFingerprint(input)
    const existing = this.entries.get(key)
    if (existing) {
      existing.phase = 'verified_awaiting_attachment'
      existing.verifiedUrl = url
      existing.lastUsedAt = now
    }
  }

  /**
   * Returns current tracked phase/evidence for a scope (useful for tests and recovery).
   */
  inspect(input: UploadOperationScopeInput): {
    operationId: string
    phase: ClientUploadPhase
    storedBlob: StoredDirectBlobEvidence | null
    verifiedUrl: string | null
  } | null {
    const now = this.nowFn()
    this.pruneExpired(now)
    const key = buildUploadFileFingerprint(input)
    const entry = this.entries.get(key)
    if (!entry) return null
    return {
      operationId: entry.operationId,
      phase: entry.phase,
      storedBlob: entry.storedBlob ?? null,
      verifiedUrl: entry.verifiedUrl ?? null,
    }
  }

  /**
   * Marks the upload operation as completed and removes it so any subsequent upload
   * (even of the same file) receives a fresh operation ID.
   */
  markCompleted(input: UploadOperationScopeInput): void {
    const key = buildUploadFileFingerprint(input)
    const existing = this.entries.get(key)
    if (existing) {
      this.explicitIdBindings.set(existing.operationId, {
        fingerprint: key,
        invalidated: true,
        lastUsedAt: this.nowFn(),
      })
    }
    this.entries.delete(key)
  }

  /**
   * Handles a failed upload attempt: preserves the operation ID (and any retained
   * `stored_awaiting_verification` blob evidence) for uncertain/retryable failures,
   * and clears/invalidates it for definite non-retryable rejections.
   */
  handleFailure(
    input: UploadOperationScopeInput,
    error: unknown,
    options?: { stage?: 'capabilities' | 'storage' | 'verification' },
  ): { preserved: boolean } {
    const key = buildUploadFileFingerprint(input)
    const existing = this.entries.get(key)
    if (isRetryableUploadFailure(error)) {
      if (existing) {
        if (options?.stage === 'storage' && existing.phase === 'storage_not_attempted') {
          existing.phase = 'storage_uncertain'
        }
        existing.lastUsedAt = this.nowFn()
      }
      return { preserved: true }
    }
    if (existing) {
      this.explicitIdBindings.set(existing.operationId, {
        fingerprint: key,
        invalidated: true,
        lastUsedAt: this.nowFn(),
      })
    }
    this.entries.delete(key)
    return { preserved: false }
  }

  /**
   * Explicitly invalidates a specific operation ID (e.g., when server status reports
   * terminal `failed` / `MISMATCH`).
   */
  invalidateOperationId(operationId: string): void {
    const now = this.nowFn()
    for (const [key, entry] of this.entries.entries()) {
      if (entry.operationId === operationId) {
        this.entries.delete(key)
      }
    }
    const prev = this.explicitIdBindings.get(operationId)
    this.explicitIdBindings.set(operationId, {
      fingerprint: prev?.fingerprint || '',
      invalidated: true,
      lastUsedAt: now,
    })
  }

  /**
   * Explicitly cancels/clears tracked operations for a context (or all operations if omitted).
   */
  reset(contextKey?: string): void {
    const now = this.nowFn()
    if (!contextKey) {
      for (const [key, entry] of this.entries.entries()) {
        this.explicitIdBindings.set(entry.operationId, {
          fingerprint: key,
          invalidated: true,
          lastUsedAt: now,
        })
      }
      this.entries.clear()
      return
    }
    const prefix = `${contextKey}|`
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(prefix)) {
        this.explicitIdBindings.set(entry.operationId, {
          fingerprint: key,
          invalidated: true,
          lastUsedAt: now,
        })
        this.entries.delete(key)
      }
    }
  }

  /** Inspect currently tracked count (useful for tests/diagnostics) */
  get size(): number {
    this.pruneExpired(this.nowFn())
    return this.entries.size
  }
}
