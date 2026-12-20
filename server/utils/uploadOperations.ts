import crypto from 'node:crypto'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { mediaAssets } from '../db/schema'
import { BlobConfigError } from './blob'
import { DirectUploadValidationError } from './directUploadPolicy'
import { ImageIntegrityError, inspectImageBuffer } from './imageIntegrity'
import { computeNextUpdatedAt } from './optimisticConcurrency'
import {
  isMediaRegistryAvailable,
  MediaUploadOperationConflictError,
  PENDING_UPLOAD_KEY_PREFIX,
  registerMediaAsset,
  type ClockFn,
  type DrizzleExecutor,
  type MediaVerificationStatus,
} from './media/registry'
import {
  computeSha256Hex,
  sanitizeObjectKey,
  type MediaStorageProvider,
  type StorageObjectHead,
} from './storage/types'

export const UPLOAD_OP_META_MARKER = '[UPLOAD_OP_META]'
export const DEFAULT_UPLOAD_LEASE_MS = 30_000
const VALID_UPLOAD_OP_ID_RE = /^[a-zA-Z0-9._:-]{6,120}$/
const DIRECT_RANDOM_SUFFIX_RE = /^[A-Za-z0-9_-]{3,64}$/

export type UploadOutcomeClassification = 'definite_failure' | 'uncertain_completion'

export interface UploadOperationBinding {
  ownerUserId: string | null
  uploadContext: string
  expectedPathname?: string | null
  expectedContentType?: string | null
  expectedSizeBytes?: number | null
  expectedSha256?: string | null
  plannedObjectKey?: string | null
  outcomeState?: 'pending' | 'uncertain' | 'definite_failure' | 'completed'
  lastErrorCode?: string | null
  /** Multi-instance DB-backed lease ownership token for in-flight server uploads (F32B-05) */
  attemptToken?: string | null
  /** Epoch milliseconds when the active attempt lease expires and another worker may take over */
  leaseExpiresAt?: number | null
  /** Authenticated Vercel Blob callback-confirmed URL (F32B1-05) */
  callbackConfirmedUrl?: string | null
  /** ISO timestamp when authenticated callback confirmed object creation (F32B1-05) */
  callbackConfirmedAt?: string | null
}

export function normalizeUploadOperationId(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (!VALID_UPLOAD_OP_ID_RE.test(trimmed)) {
    throw new DirectUploadValidationError(
      'Ogiltigt uppladdnings-ID (uploadOperationId).',
      400,
      'INVALID_UPLOAD_OPERATION_ID',
    )
  }
  return trimmed
}

export function generateStableUploadOperationId(prefix = 'up'): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'up'
  return `${safePrefix}-${crypto.randomUUID()}`
}

/**
 * Derives a deterministic storage object key for a server-side upload operation so
 * retries after lost responses or post-upload DB failures can inspect `headObject`
 * before issuing another storage write.
 */
export function deriveDeterministicObjectKey(
  prefix: string,
  uploadOperationId: string,
  extension: string,
): string {
  const cleanPrefix = sanitizeObjectKey(prefix)
  const cleanExt = (extension || '').toLowerCase().replace(/[^a-z0-9.]/g, '')
  const digest = crypto.createHash('sha256').update(uploadOperationId).digest('hex').slice(0, 20)
  return cleanPrefix ? `${cleanPrefix}/op-${digest}${cleanExt}` : `op-${digest}${cleanExt}`
}

/**
 * Derives a deterministic `fan_submissions.id` primary key for a Fan Central upload operation
 * so concurrent retries cannot insert duplicate `fan_submissions` rows even across multiple
 * server instances or when the media registry is disabled (F32B-05, zero schema migration).
 */
export function deriveDeterministicFanSubmissionId(uploadOperationId: string): string {
  const digest = crypto.createHash('sha256').update(`fan-sub:${uploadOperationId}`).digest('hex').slice(0, 16)
  return `fan-op-${digest}`
}

/**
 * Derives a deterministic `gallery_items.id` primary key for a batch/admin gallery
 * submission tied to an `uploadOperationId` so retries after lost HTTP responses
 * converge on exactly one gallery entry without duplicates (F32B1-03, zero schema migration).
 */
export function deriveDeterministicGalleryItemId(uploadOperationId: string): string {
  const digest = crypto.createHash('sha256').update(`gallery-item:${uploadOperationId}`).digest('hex').slice(0, 16)
  return `gal-op-${digest}`
}

/**
 * Validates that an actual direct-uploaded object key matches the reserved `expectedPathname`,
 * strictly accounting for Vercel Blob's `addRandomSuffix: true` format (`dir/stem-<suffix>.ext`)
 * while rejecting unrelated objects, directory changes, extension changes, and cross-operation
 * substitutions (F32B-06).
 */
export function doesObjectKeyMatchExpectedDirectPathname(
  actualObjectKey: string,
  expectedPathname: string,
): boolean {
  const actual = sanitizeObjectKey(actualObjectKey)
  const expected = sanitizeObjectKey(expectedPathname)
  if (!actual || !expected) return false
  if (actual === expected) return true

  const expectedDir = path.posix.dirname(expected)
  const actualDir = path.posix.dirname(actual)
  if (expectedDir !== actualDir) return false

  const expectedExt = path.posix.extname(expected)
  const actualExt = path.posix.extname(actual)
  if (!expectedExt || expectedExt.toLowerCase() !== actualExt.toLowerCase()) return false

  const expectedStem = path.posix.basename(expected, expectedExt)
  const actualStem = path.posix.basename(actual, actualExt)
  if (!expectedStem || !actualStem.startsWith(`${expectedStem}-`)) return false

  const suffix = actualStem.slice(expectedStem.length + 1)
  return DIRECT_RANDOM_SUFFIX_RE.test(suffix)
}

/**
 * Serializes non-secret upload operation binding metadata into `media_assets.admin_note`
 * while preserving any existing human-authored administrator note.
 */
export function serializeUploadOperationNote(
  binding: UploadOperationBinding,
  existingAdminNote?: string | null,
): string {
  const humanPart = extractHumanAdminNote(existingAdminNote)
  const payload = JSON.stringify({
    ownerUserId: binding.ownerUserId ?? null,
    uploadContext: binding.uploadContext,
    expectedPathname: binding.expectedPathname ?? null,
    expectedContentType: binding.expectedContentType ?? null,
    expectedSizeBytes: binding.expectedSizeBytes ?? null,
    expectedSha256: binding.expectedSha256 ?? null,
    plannedObjectKey: binding.plannedObjectKey ?? null,
    outcomeState: binding.outcomeState ?? 'pending',
    lastErrorCode: binding.lastErrorCode ?? null,
    attemptToken: binding.attemptToken ?? null,
    leaseExpiresAt: typeof binding.leaseExpiresAt === 'number' ? binding.leaseExpiresAt : null,
    callbackConfirmedUrl: binding.callbackConfirmedUrl ?? null,
    callbackConfirmedAt: binding.callbackConfirmedAt ?? null,
  })
  return humanPart ? `${humanPart}\n${UPLOAD_OP_META_MARKER}${payload}` : `${UPLOAD_OP_META_MARKER}${payload}`
}

export function extractHumanAdminNote(adminNote?: string | null): string {
  if (!adminNote) return ''
  const idx = adminNote.indexOf(UPLOAD_OP_META_MARKER)
  if (idx === -1) return adminNote.trim()
  return adminNote.slice(0, idx).trim()
}

export function parseUploadOperationNote(adminNote?: string | null): UploadOperationBinding | null {
  if (!adminNote) return null
  const idx = adminNote.indexOf(UPLOAD_OP_META_MARKER)
  if (idx === -1) return null
  const rawJson = adminNote.slice(idx + UPLOAD_OP_META_MARKER.length).trim()
  if (!rawJson) return null
  try {
    const parsed = JSON.parse(rawJson) as Partial<UploadOperationBinding>
    if (!parsed || typeof parsed !== 'object' || typeof parsed.uploadContext !== 'string') {
      return null
    }
    return {
      ownerUserId: typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId : null,
      uploadContext: parsed.uploadContext,
      expectedPathname: typeof parsed.expectedPathname === 'string' ? parsed.expectedPathname : null,
      expectedContentType: typeof parsed.expectedContentType === 'string' ? parsed.expectedContentType : null,
      expectedSizeBytes: typeof parsed.expectedSizeBytes === 'number' ? parsed.expectedSizeBytes : null,
      expectedSha256: typeof parsed.expectedSha256 === 'string' ? parsed.expectedSha256 : null,
      plannedObjectKey: typeof parsed.plannedObjectKey === 'string' ? parsed.plannedObjectKey : null,
      outcomeState: parsed.outcomeState,
      lastErrorCode: typeof parsed.lastErrorCode === 'string' ? parsed.lastErrorCode : null,
      attemptToken: typeof parsed.attemptToken === 'string' ? parsed.attemptToken : null,
      leaseExpiresAt: typeof parsed.leaseExpiresAt === 'number' ? parsed.leaseExpiresAt : null,
      callbackConfirmedUrl: typeof parsed.callbackConfirmedUrl === 'string' ? parsed.callbackConfirmedUrl : null,
      callbackConfirmedAt: typeof parsed.callbackConfirmedAt === 'string' ? parsed.callbackConfirmedAt : null,
    }
  } catch {
    return null
  }
}

/**
 * Validates that a retry or continuation matches the authenticated user, upload context,
 * and content expectations bound to the original upload operation.
 */
export function assertUploadOperationBindingCompatible(
  existingBinding: UploadOperationBinding | null,
  incoming: {
    ownerUserId?: string | null
    uploadContext?: string
    expectedPathname?: string | null
    expectedSha256?: string | null
    expectedSizeBytes?: number | null
  },
  uploadOperationId: string,
): void {
  if (!existingBinding) return
  if (
    existingBinding.ownerUserId
    && incoming.ownerUserId !== undefined
    && existingBinding.ownerUserId !== incoming.ownerUserId
  ) {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" belongs to a different authenticated user.`,
    )
  }
  if (
    existingBinding.uploadContext
    && incoming.uploadContext
    && existingBinding.uploadContext !== incoming.uploadContext
  ) {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" is bound to context "${existingBinding.uploadContext}", not "${incoming.uploadContext}".`,
    )
  }
  if (
    existingBinding.uploadContext === 'admin-direct'
    && existingBinding.expectedPathname
    && incoming.expectedPathname
    && sanitizeObjectKey(existingBinding.expectedPathname) !== sanitizeObjectKey(incoming.expectedPathname)
  ) {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" is bound to pathname "${existingBinding.expectedPathname}", not "${incoming.expectedPathname}".`,
    )
  }
  if (
    existingBinding.expectedSha256
    && incoming.expectedSha256
    && existingBinding.expectedSha256 !== incoming.expectedSha256
  ) {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" is bound to different binary content (SHA-256 mismatch).`,
    )
  }
  if (
    typeof existingBinding.expectedSizeBytes === 'number'
    && typeof incoming.expectedSizeBytes === 'number'
    && existingBinding.expectedSizeBytes !== incoming.expectedSizeBytes
  ) {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" is bound to a different file size.`,
    )
  }
}

/**
 * Classifies an upload failure into definite failure (storage definitely rejected or never called)
 * versus uncertain completion (network/timeout/5xx where storage may have persisted the object).
 */
export function classifyStorageFailure(error: unknown): UploadOutcomeClassification {
  if (
    error instanceof BlobConfigError
    || error instanceof DirectUploadValidationError
    || error instanceof ImageIntegrityError
    || error instanceof MediaUploadOperationConflictError
  ) {
    return 'definite_failure'
  }
  const errObj = error as { statusCode?: number; status?: number; code?: string }
  const status = errObj?.statusCode ?? errObj?.status
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return 'definite_failure'
  }
  return 'uncertain_completion'
}

/**
 * Distinguishes definite pre-write failures (where remote storage was never reached or
 * definitively rejected the request before persisting bytes) from ambiguous/uncertain
 * post-write outcomes (timeouts, socket resets, 502/503/504, unknown provider errors)
 * where the remote object may still be writing or may have already been persisted (F32B1-06).
 *
 * Only definite pre-write failures may release an active PENDING_UPLOAD lease immediately;
 * uncertain outcomes keep the lease intact to prevent unsafe concurrent duplicate writes
 * while still allowing instant recovery via `headObject` if the object appears.
 */
export function isDefinitePreWriteStorageFailure(error: unknown): boolean {
  if (classifyStorageFailure(error) === 'definite_failure') {
    return true
  }
  let cursor: unknown = error
  const seen = new Set<unknown>()
  while (cursor && typeof cursor === 'object' && !seen.has(cursor)) {
    seen.add(cursor)
    const obj = cursor as { code?: unknown; message?: unknown; cause?: unknown }
    const code = typeof obj.code === 'string' ? obj.code.toUpperCase() : ''
    const msg = typeof obj.message === 'string' ? obj.message : ''
    if (
      code === 'ECONNREFUSED'
      || code === 'ENOTFOUND'
      || code === 'EAI_AGAIN'
      || code === 'ERR_INVALID_URL'
      || /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b/i.test(msg)
    ) {
      return true
    }
    cursor = obj.cause
  }
  return false
}

export interface ReserveUploadOperationInput {
  uploadOperationId: string
  storageProvider: string
  storeNamespace: string
  binding: UploadOperationBinding
  /** Optional provider to check `headObject` on retries before issuing another storage write */
  provider?: MediaStorageProvider
  /** Optional lease duration in ms for in-flight server uploads (default 30_000 ms) */
  leaseMs?: number
  env?: NodeJS.ProcessEnv
}

export type ReserveUploadOperationResult =
  | { status: 'registry_unavailable' }
  | {
      status: 'already_completed'
      asset: typeof mediaAssets.$inferSelect
    }
  | {
      status: 'recovered_from_storage'
      asset: typeof mediaAssets.$inferSelect | null
      head: StorageObjectHead
    }
  | {
      status: 'in_progress'
      asset: typeof mediaAssets.$inferSelect
      leaseExpiresAt: number
    }
  | {
      status: 'reserved_pending'
      asset: typeof mediaAssets.$inferSelect
      plannedObjectKey: string | null
      attemptToken: string
      leaseExpiresAt: number
    }

function isUniqueConstraintErr(err: unknown): boolean {
  let current: unknown = err
  const seen = new Set<unknown>()
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    const obj = current as { code?: unknown; message?: unknown; cause?: unknown }
    const code = typeof obj.code === 'string' ? obj.code : ''
    const msg = typeof obj.message === 'string' ? obj.message : ''
    if (
      code === 'SQLITE_CONSTRAINT_UNIQUE'
      || code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
      || /UNIQUE constraint failed/i.test(msg)
    ) {
      return true
    }
    current = obj.cause
  }
  return false
}

export interface RecoveredObjectVerificationInput {
  head: StorageObjectHead
  binding?: UploadOperationBinding | null
  isImage: boolean
  /** Optional fetcher to independently read stored object bytes when provider head lacks SHA-256 or binary image check is required */
  fetchBuffer?: (url: string) => Promise<{ buffer: Buffer; contentType?: string }>
  /**
   * Optional already-inspected incoming payload facts (only used when provider `head.sha256`
   * independently matches `incomingPayloadInspected.sha256` — NEVER substituted when `head.sha256` is absent).
   */
  incomingPayloadInspected?: {
    sha256: string
    width: number | null
    height: number | null
    contentType: string
    extension: string
  }
}

export interface RecoveredObjectVerificationResult {
  outcome: 'verified' | 'unverified' | 'mismatch' | 'inspection_unavailable'
  verificationStatus: 'VERIFIED' | 'UNVERIFIED' | 'MISMATCH'
  lifecycleStatus: 'PENDING_ATTACHMENT' | 'UPLOADED_UNVERIFIED' | 'REQUIRES_REVIEW'
  /** Independently established stored-object SHA-256 (from provider headObject or fetched stored bytes ONLY; NEVER from retry payload) */
  storedSha256: string | null
  evidenceSource: 'provider_head_sha256' | 'fetched_binary_inspection' | 'provider_head_metadata' | 'none'
  width: number | null
  height: number | null
  contentType: string
  mismatchReasons: string[]
  retryable: boolean
  reason?: string
}

/**
 * Authoritative recovery integrity verifier (F32B-04):
 * - Strictly separates expected metadata (binding/retry payload), locally computed checksums,
 *   and independently established stored-object evidence (`head.sha256` or fetched stored bytes).
 * - NEVER substitutes an incoming retry payload's checksum for an unavailable stored-object checksum.
 * - Inspects recovered image bytes whenever independent provider SHA-256 confirmation is absent.
 * - Preserves `UNVERIFIED` (`UPLOADED_UNVERIFIED`) or `MISMATCH` (`REQUIRES_REVIEW`) when required
 *   evidence is unavailable or contradictory.
 * - Preserves provider-head verification for larger non-image uploads (audio/video/PDF) without
 *   unnecessary full-file downloads, while keeping `storedSha256: null` if the provider omits it.
 */
export async function verifyRecoveredStorageObject(
  input: RecoveredObjectVerificationInput,
): Promise<RecoveredObjectVerificationResult> {
  const { head, binding, isImage } = input
  const mismatchReasons: string[] = []

  // 1. Validate provider head metadata against expected binding
  if (binding) {
    const headCheck = validateRecoveredHeadAgainstBinding(head, binding)
    mismatchReasons.push(...headCheck.reasons)
  }
  if (head.sizeBytes <= 0) {
    mismatchReasons.push('provider reported empty object (0 bytes)')
  }

  const providerHeadSha256 = head.sha256 ? head.sha256.trim().toLowerCase() : null
  const expectedSha256 = binding?.expectedSha256 ? binding.expectedSha256.trim().toLowerCase() : null

  // 2. Non-image uploads: verify via provider headObject metadata without downloading up to 50 MB
  if (!isImage) {
    if (mismatchReasons.length > 0) {
      return {
        outcome: 'mismatch',
        verificationStatus: 'MISMATCH',
        lifecycleStatus: 'REQUIRES_REVIEW',
        storedSha256: providerHeadSha256,
        evidenceSource: providerHeadSha256 ? 'provider_head_sha256' : 'provider_head_metadata',
        width: null,
        height: null,
        contentType: head.contentType || 'application/octet-stream',
        mismatchReasons,
        retryable: false,
        reason: mismatchReasons.join('; '),
      }
    }

    if (head.sizeBytes > 0 && head.contentType) {
      return {
        outcome: 'verified',
        verificationStatus: 'VERIFIED',
        lifecycleStatus: 'PENDING_ATTACHMENT',
        storedSha256: providerHeadSha256, // Explicitly null when provider omits SHA-256 (never substituted!)
        evidenceSource: providerHeadSha256 ? 'provider_head_sha256' : 'provider_head_metadata',
        width: null,
        height: null,
        contentType: head.contentType,
        mismatchReasons: [],
        retryable: false,
      }
    }

    return {
      outcome: 'unverified',
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'UPLOADED_UNVERIFIED',
      storedSha256: providerHeadSha256,
      evidenceSource: 'none',
      width: null,
      height: null,
      contentType: head.contentType || 'application/octet-stream',
      mismatchReasons: [],
      retryable: false,
      reason: 'Insufficient provider head metadata to independently verify recovered non-image object.',
    }
  }

  // 3. Image uploads:
  // If provider headObject independently returned a cryptographic SHA-256 AND it matches an
  // already-Sharp-inspected incoming payload, byte-for-byte identity is independently proven.
  if (
    providerHeadSha256
    && input.incomingPayloadInspected
    && providerHeadSha256 === input.incomingPayloadInspected.sha256.toLowerCase()
  ) {
    if (mismatchReasons.length > 0) {
      return {
        outcome: 'mismatch',
        verificationStatus: 'MISMATCH',
        lifecycleStatus: 'REQUIRES_REVIEW',
        storedSha256: providerHeadSha256,
        evidenceSource: 'provider_head_sha256',
        width: input.incomingPayloadInspected.width,
        height: input.incomingPayloadInspected.height,
        contentType: input.incomingPayloadInspected.contentType,
        mismatchReasons,
        retryable: false,
        reason: mismatchReasons.join('; '),
      }
    }
    return {
      outcome: 'verified',
      verificationStatus: 'VERIFIED',
      lifecycleStatus: 'PENDING_ATTACHMENT',
      storedSha256: providerHeadSha256,
      evidenceSource: 'provider_head_sha256',
      width: input.incomingPayloadInspected.width,
      height: input.incomingPayloadInspected.height,
      contentType: input.incomingPayloadInspected.contentType,
      mismatchReasons: [],
      retryable: false,
    }
  }

  // If head metadata already contradicts expectations, fail closed as MISMATCH immediately
  if (mismatchReasons.length > 0) {
    return {
      outcome: 'mismatch',
      verificationStatus: 'MISMATCH',
      lifecycleStatus: 'REQUIRES_REVIEW',
      storedSha256: providerHeadSha256,
      evidenceSource: providerHeadSha256 ? 'provider_head_sha256' : 'provider_head_metadata',
      width: null,
      height: null,
      contentType: head.contentType || 'application/octet-stream',
      mismatchReasons,
      retryable: false,
      reason: mismatchReasons.join('; '),
    }
  }

  // Otherwise, we MUST independently fetch & inspect the stored image bytes
  if (!input.fetchBuffer) {
    return {
      outcome: 'unverified',
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'UPLOADED_UNVERIFIED',
      storedSha256: providerHeadSha256,
      evidenceSource: 'none',
      width: null,
      height: null,
      contentType: head.contentType || 'application/octet-stream',
      mismatchReasons: [],
      retryable: false,
      reason: 'Stored image bytes could not be independently inspected (provider omitted SHA-256 and no byte fetcher is available).',
    }
  }

  let fetchedBuffer: Buffer
  try {
    const fetched = await input.fetchBuffer(head.publicUrl)
    fetchedBuffer = fetched.buffer
  } catch (fetchErr: unknown) {
    return {
      outcome: 'inspection_unavailable',
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'UPLOADED_UNVERIFIED',
      storedSha256: providerHeadSha256,
      evidenceSource: 'none',
      width: null,
      height: null,
      contentType: head.contentType || 'application/octet-stream',
      mismatchReasons: [],
      retryable: true,
      reason: `Transient failure inspecting stored image bytes: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`,
    }
  }

  const fetchedSha256 = computeSha256Hex(fetchedBuffer).toLowerCase()
  if (providerHeadSha256 && providerHeadSha256 !== fetchedSha256) {
    mismatchReasons.push('SHA-256 mismatch between provider headObject and fetched stored bytes')
  }
  if (expectedSha256 && expectedSha256 !== fetchedSha256) {
    mismatchReasons.push('SHA-256 mismatch between stored object bytes and expected upload payload')
  }
  if (typeof binding?.expectedSizeBytes === 'number' && fetchedBuffer.byteLength !== binding.expectedSizeBytes) {
    mismatchReasons.push(`stored byte length (${fetchedBuffer.byteLength}) contradicts expected size (${binding.expectedSizeBytes})`)
  }
  if (head.sizeBytes !== fetchedBuffer.byteLength) {
    mismatchReasons.push(`stored byte length (${fetchedBuffer.byteLength}) contradicts provider head size (${head.sizeBytes})`)
  }

  const ext = path.extname(head.objectKey).toLowerCase()
  let inspectedWidth: number | null = null
  let inspectedHeight: number | null = null
  let inspectedContentType = head.contentType || 'application/octet-stream'

  try {
    const inspected = await inspectImageBuffer(fetchedBuffer)
    inspectedWidth = inspected.width
    inspectedHeight = inspected.height
    inspectedContentType = inspected.contentType
    const normExt = ext === '.jpeg' ? '.jpg' : ext
    if (normExt && inspected.extension !== normExt) {
      mismatchReasons.push(`extension mismatch (key "${ext}", binary "${inspected.extension}")`)
    }
    if (
      binding?.expectedContentType
      && binding.expectedContentType !== 'application/octet-stream'
      && binding.expectedContentType.toLowerCase().split(';')[0]?.trim() !== inspected.contentType
    ) {
      mismatchReasons.push(`expected MIME "${binding.expectedContentType}" contradicts stored binary "${inspected.contentType}"`)
    }
  } catch {
    mismatchReasons.push('stored image binary failed magic-byte/Sharp integrity check')
  }

  if (mismatchReasons.length > 0) {
    return {
      outcome: 'mismatch',
      verificationStatus: 'MISMATCH',
      lifecycleStatus: 'REQUIRES_REVIEW',
      storedSha256: fetchedSha256,
      evidenceSource: 'fetched_binary_inspection',
      width: inspectedWidth,
      height: inspectedHeight,
      contentType: inspectedContentType,
      mismatchReasons,
      retryable: false,
      reason: mismatchReasons.join('; '),
    }
  }

  return {
    outcome: 'verified',
    verificationStatus: 'VERIFIED',
    lifecycleStatus: 'PENDING_ATTACHMENT',
    storedSha256: fetchedSha256,
    evidenceSource: 'fetched_binary_inspection',
    width: inspectedWidth,
    height: inspectedHeight,
    contentType: inspectedContentType,
    mismatchReasons: [],
    retryable: false,
  }
}

function validateRecoveredHeadAgainstBinding(
  head: StorageObjectHead,
  binding: UploadOperationBinding,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (typeof binding.expectedSizeBytes === 'number' && head.sizeBytes !== binding.expectedSizeBytes) {
    reasons.push(`size mismatch (expected ${binding.expectedSizeBytes}, got ${head.sizeBytes})`)
  }
  if (binding.expectedSha256 && head.sha256 && head.sha256 !== binding.expectedSha256) {
    reasons.push('SHA-256 mismatch between stored object and retry payload')
  }
  if (
    binding.expectedContentType
    && head.contentType
    && head.contentType !== 'application/octet-stream'
    && head.contentType.toLowerCase().split(';')[0]?.trim() !== binding.expectedContentType.toLowerCase().split(';')[0]?.trim()
  ) {
    reasons.push(`contentType mismatch (expected ${binding.expectedContentType}, got ${head.contentType})`)
  }
  return { ok: reasons.length === 0, reasons }
}

/**
 * Reserves a `PENDING_UPLOAD` operation row in `media_assets` or recovers an existing
 * completed/in-flight operation for the same `uploadOperationId`.
 *
 * - Enforces user/context/content binding compatibility (throws 409 on unsafe reuse).
 * - Checks existing operation and `provider.headObject()` before permitting another storage write.
 * - Gracefully returns `{ status: 'registry_unavailable' }` when registry is disabled/unmigrated,
 *   while still checking `provider.headObject(plannedObjectKey)` if provided!
 */
export async function reserveOrRecoverUploadOperation(
  db: DrizzleExecutor,
  input: ReserveUploadOperationInput,
  clock: ClockFn = () => new Date(),
): Promise<ReserveUploadOperationResult> {
  const env = input.env ?? process.env
  const registryAvailable = await isMediaRegistryAvailable(db, env)

  if (!registryAvailable) {
    // Even when the registry is disabled or unmigrated, check deterministic headObject if available
    if (input.binding.plannedObjectKey && input.provider?.headObject) {
      try {
        const existingHead = await input.provider.headObject(input.binding.plannedObjectKey)
        if (existingHead) {
          const check = validateRecoveredHeadAgainstBinding(existingHead, input.binding)
          if (!check.ok) {
            throw new DirectUploadValidationError(
              `Lagringsobjektet för uppladdningen matchar inte förväntat innehåll (${check.reasons.join('; ')}).`,
              422,
              'UPLOAD_INTEGRITY_MISMATCH',
            )
          }
          return { status: 'recovered_from_storage', asset: null, head: existingHead }
        }
      } catch (err) {
        if (err instanceof DirectUploadValidationError) throw err
        // Non-fatal head probe error when registry is unavailable
      }
    }
    return { status: 'registry_unavailable' }
  }

  const now = clock()
  const leaseMs = input.leaseMs ?? DEFAULT_UPLOAD_LEASE_MS
  const myAttemptToken = `att-${nanoid(12)}`
  const myLeaseExpiresAt = now.getTime() + leaseMs

  const findByOp = async () => {
    const rows = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.uploadOperationId, input.uploadOperationId))
      .limit(1)
    return rows[0] ?? null
  }

  let existing = await findByOp()

  if (!existing) {
    const placeholderKey = `${PENDING_UPLOAD_KEY_PREFIX}${input.uploadOperationId}/${sanitizeObjectKey(input.binding.expectedPathname || 'upload')}`
    const id = `med-${nanoid(10)}`
    try {
      await db.insert(mediaAssets).values({
        id,
        storageProvider: input.storageProvider,
        storeNamespace: input.storeNamespace,
        objectKey: placeholderKey,
        canonicalUrl: `pending-op://${input.uploadOperationId}`,
        classification: 'MANAGED_STORAGE',
        originalFilename: input.binding.expectedPathname ?? null,
        contentType: input.binding.expectedContentType || 'application/octet-stream',
        sizeBytes: input.binding.expectedSizeBytes ?? null,
        // Never persist expected client checksum as verified stored-object sha256 on a PENDING_UPLOAD placeholder (F32B-04)
        sha256: null,
        lifecycleStatus: 'PENDING_UPLOAD',
        verificationStatus: 'UNVERIFIED',
        isProtected: false,
        uploadOperationId: input.uploadOperationId,
        adminNote: serializeUploadOperationNote({
          ...input.binding,
          outcomeState: 'pending',
          attemptToken: myAttemptToken,
          leaseExpiresAt: myLeaseExpiresAt,
        }),
        createdAt: now,
        updatedAt: now,
      })

      const inserted = await findByOp()
      if (inserted) {
        // Also check deterministic headObject in case storage succeeded earlier before DB was reachable
        if (input.binding.plannedObjectKey && input.provider?.headObject) {
          const existingHead = await input.provider.headObject(input.binding.plannedObjectKey)
          if (existingHead) {
            return { status: 'recovered_from_storage', asset: inserted, head: existingHead }
          }
        }
        return {
          status: 'reserved_pending',
          asset: inserted,
          plannedObjectKey: input.binding.plannedObjectKey ?? null,
          attemptToken: myAttemptToken,
          leaseExpiresAt: myLeaseExpiresAt,
        }
      }
    } catch (err) {
      if (!isUniqueConstraintErr(err)) throw err
      existing = await findByOp()
      if (!existing) throw err
    }
  }

  if (!existing) {
    throw new Error(`Failed to reserve or load upload operation "${input.uploadOperationId}".`)
  }

  // Existing operation found -> verify binding compatibility
  const existingBinding = parseUploadOperationNote(existing.adminNote)
  assertUploadOperationBindingCompatible(existingBinding, input.binding, input.uploadOperationId)

  const isFinalized =
    existing.lifecycleStatus !== 'PENDING_UPLOAD'
    && !existing.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)

  if (isFinalized) {
    return { status: 'already_completed', asset: existing }
  }

  // Existing PENDING_UPLOAD row -> check provider headObject before allowing another storage write
  const keyToProbe = existingBinding?.plannedObjectKey || input.binding.plannedObjectKey
  if (keyToProbe && input.provider?.headObject) {
    const head = await input.provider.headObject(keyToProbe)
    if (head) {
      return { status: 'recovered_from_storage', asset: existing, head }
    }
  }

  // Multi-instance DB-backed CAS lease enforcement (F32B-05):
  // If another server request holds an active unexpired lease on this PENDING_UPLOAD,
  // return `in_progress` instead of allowing a second concurrent `provider.upload()`.
  const existingLeaseExpiresAt = existingBinding?.leaseExpiresAt ?? null
  const hasActiveLease = Boolean(
    existingBinding?.attemptToken
    && typeof existingLeaseExpiresAt === 'number'
    && existingLeaseExpiresAt > now.getTime(),
  )

  if (hasActiveLease) {
    return {
      status: 'in_progress',
      asset: existing,
      leaseExpiresAt: existingLeaseExpiresAt!,
    }
  }

  // Lease expired or reusable (e.g. interrupted previous worker) -> atomic CAS lease takeover
  const nextUpdatedAt = computeNextUpdatedAt(existing.updatedAt, now.getTime())
  const nextNote = serializeUploadOperationNote(
    {
      ...(existingBinding ?? input.binding),
      outcomeState: 'pending',
      attemptToken: myAttemptToken,
      leaseExpiresAt: myLeaseExpiresAt,
    },
    existing.adminNote,
  )

  const takeoverRows = await db
    .update(mediaAssets)
    .set({
      adminNote: nextNote,
      updatedAt: nextUpdatedAt,
    })
    .where(
      and(
        eq(mediaAssets.id, existing.id),
        eq(mediaAssets.updatedAt, existing.updatedAt),
        eq(mediaAssets.lifecycleStatus, 'PENDING_UPLOAD'),
      ),
    )
    .returning({ id: mediaAssets.id })

  if (takeoverRows.length === 0) {
    // Lost CAS race: another concurrent worker either took over the lease or finalized the row
    const latest = await findByOp()
    if (
      latest
      && latest.lifecycleStatus !== 'PENDING_UPLOAD'
      && !latest.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)
    ) {
      return { status: 'already_completed', asset: latest }
    }
    const latestBinding = parseUploadOperationNote(latest?.adminNote)
    return {
      status: 'in_progress',
      asset: latest ?? existing,
      leaseExpiresAt: latestBinding?.leaseExpiresAt ?? myLeaseExpiresAt,
    }
  }

  const owned = (await findByOp()) ?? existing
  return {
    status: 'reserved_pending',
    asset: owned,
    plannedObjectKey: keyToProbe ?? null,
    attemptToken: myAttemptToken,
    leaseExpiresAt: myLeaseExpiresAt,
  }
}

/**
 * Releases an active `PENDING_UPLOAD` lease owned by `attemptToken` via atomic CAS
 * after a failed pre-write storage attempt or transient inspection error so an immediate
 * user retry with the same `uploadOperationId` is not blocked until lease expiry (DEFECT-2).
 */
export async function releaseUploadOperationLease(
  db: DrizzleExecutor,
  uploadOperationId: string,
  attemptToken?: string | null,
  clock: ClockFn = () => new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    if (!(await isMediaRegistryAvailable(db, env))) return
    const rows = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.uploadOperationId, uploadOperationId))
      .limit(1)
    const row = rows[0]
    if (!row || row.lifecycleStatus !== 'PENDING_UPLOAD') return
    const binding = parseUploadOperationNote(row.adminNote)
    if (!binding) return
    if (attemptToken && binding.attemptToken && binding.attemptToken !== attemptToken) {
      return
    }
    const nextNote = serializeUploadOperationNote(
      { ...binding, attemptToken: null, leaseExpiresAt: null },
      row.adminNote,
    )
    await db
      .update(mediaAssets)
      .set({
        adminNote: nextNote,
        updatedAt: computeNextUpdatedAt(row.updatedAt, clock().getTime()),
      })
      .where(
        and(
          eq(mediaAssets.id, row.id),
          eq(mediaAssets.updatedAt, row.updatedAt),
          eq(mediaAssets.lifecycleStatus, 'PENDING_UPLOAD'),
        ),
      )
  } catch {
    // Best-effort lease release; never mask the original upload error
  }
}

/**
 * Marks an active `PENDING_UPLOAD` row as `outcomeState: 'uncertain'` WITHOUT releasing
 * its active lease, so concurrent retries cannot start a duplicate write while a slow or
 * ambiguous remote write may still be completing (F32B1-06).
 */
export async function markUploadOperationUncertain(
  db: DrizzleExecutor,
  uploadOperationId: string,
  attemptToken: string | null | undefined,
  lastErrorCode: string,
  clock: ClockFn = () => new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    if (!(await isMediaRegistryAvailable(db, env))) return
    const rows = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.uploadOperationId, uploadOperationId))
      .limit(1)
    const row = rows[0]
    if (!row || row.lifecycleStatus !== 'PENDING_UPLOAD') return
    const binding = parseUploadOperationNote(row.adminNote)
    if (!binding) return
    if (attemptToken && binding.attemptToken && binding.attemptToken !== attemptToken) {
      return
    }
    const nextNote = serializeUploadOperationNote(
      { ...binding, outcomeState: 'uncertain', lastErrorCode },
      row.adminNote,
    )
    await db
      .update(mediaAssets)
      .set({
        adminNote: nextNote,
        updatedAt: computeNextUpdatedAt(row.updatedAt, clock().getTime()),
      })
      .where(
        and(
          eq(mediaAssets.id, row.id),
          eq(mediaAssets.updatedAt, row.updatedAt),
          eq(mediaAssets.lifecycleStatus, 'PENDING_UPLOAD'),
        ),
      )
  } catch {
    // Best-effort annotation; never mask the original upload error
  }
}

export type LeaseOwnershipCheckResult =
  | { status: 'owned' }
  | { status: 'registry_unavailable' }
  | { status: 'already_completed'; asset: typeof mediaAssets.$inferSelect }
  | { status: 'lost'; reason: 'expired' | 'taken_over' | 'missing'; leaseExpiresAt?: number | null }

/**
 * Verifies that a worker still holds its `PENDING_UPLOAD` CAS lease (`attemptToken` matches
 * and `leaseExpiresAt > now`) before issuing a storage write or finalizing metadata (F32B1-06).
 * Prevents a stalled worker whose 30-second lease expired from issuing a duplicate write or
 * overwriting a newer worker's state.
 */
export async function verifyUploadOperationLeaseOwnership(
  db: DrizzleExecutor,
  uploadOperationId: string,
  attemptToken: string,
  clock: ClockFn = () => new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<LeaseOwnershipCheckResult> {
  if (!(await isMediaRegistryAvailable(db, env))) {
    return { status: 'registry_unavailable' }
  }
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.uploadOperationId, uploadOperationId))
    .limit(1)
  const row = rows[0]
  if (!row) {
    return { status: 'lost', reason: 'missing' }
  }
  if (row.lifecycleStatus !== 'PENDING_UPLOAD' && !row.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)) {
    return { status: 'already_completed', asset: row }
  }
  const binding = parseUploadOperationNote(row.adminNote)
  if (!binding || binding.attemptToken !== attemptToken) {
    return { status: 'lost', reason: 'taken_over', leaseExpiresAt: binding?.leaseExpiresAt ?? null }
  }
  const nowMs = clock().getTime()
  if (typeof binding.leaseExpiresAt === 'number' && binding.leaseExpiresAt <= nowMs) {
    return { status: 'lost', reason: 'expired', leaseExpiresAt: binding.leaseExpiresAt }
  }
  return { status: 'owned' }
}

export interface RecoverPendingUploadResult {
  uploadOperationId: string
  status: 'recovered_verified' | 'recovered_unverified' | 'mismatch' | 'missing_in_storage' | 'already_finalized' | 'not_found' | 'uncertain'
  assetId?: string
  url?: string
  verificationStatus?: MediaVerificationStatus
  lifecycleStatus?: string
  reason?: string
}

/**
 * Safely recovers an interrupted `PENDING_UPLOAD` operation without ever deleting storage objects:
 * - Checks `provider.headObject` (for deterministic planned keys) or `provider.listObjects` (for
 *   prefix-based direct uploads) to determine whether the object actually landed in storage.
 * - Promotes found objects via `registerMediaAsset` with accurate verification status.
 * - Marks confirmed-absent objects as `MISSING` / `REQUIRES_REVIEW` (never auto-deletes).
 * - Leaves uncertain/unavailable provider checks intact in `PENDING_UPLOAD`.
 */
export async function recoverPendingUploadOperation(
  db: DrizzleExecutor,
  uploadOperationId: string,
  options: {
    provider: MediaStorageProvider
    fetchBuffer?: (url: string) => Promise<{ buffer: Buffer; contentType?: string }>
    env?: NodeJS.ProcessEnv
    clock?: ClockFn
  },
): Promise<RecoverPendingUploadResult> {
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => new Date())
  const opId = normalizeUploadOperationId(uploadOperationId)
  if (!opId) {
    return { uploadOperationId, status: 'not_found', reason: 'Empty uploadOperationId' }
  }

  if (!(await isMediaRegistryAvailable(db, env))) {
    return { uploadOperationId: opId, status: 'uncertain', reason: 'Media registry is unavailable' }
  }

  const rows = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.uploadOperationId, opId))
    .limit(1)

  const row = rows[0]
  if (!row) {
    return { uploadOperationId: opId, status: 'not_found' }
  }

  if (row.lifecycleStatus !== 'PENDING_UPLOAD' && !row.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)) {
    return {
      uploadOperationId: opId,
      status: 'already_finalized',
      assetId: row.id,
      url: row.canonicalUrl,
      verificationStatus: row.verificationStatus as MediaVerificationStatus,
      lifecycleStatus: row.lifecycleStatus,
    }
  }

  const binding = parseUploadOperationNote(row.adminNote)
  const keyToCheck = binding?.plannedObjectKey || (!row.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX) ? row.objectKey : null)

  // Interrupted direct upload without a deterministic key cannot be confirmed absent safely
  if (!keyToCheck) {
    return {
      uploadOperationId: opId,
      status: 'uncertain',
      assetId: row.id,
      reason: 'No deterministic storage key recorded for interrupted direct upload; preserving PENDING_UPLOAD state.',
    }
  }

  let foundHead: StorageObjectHead | null
  try {
    if (options.provider.headObject) {
      foundHead = await options.provider.headObject(keyToCheck)
    } else {
      return {
        uploadOperationId: opId,
        status: 'uncertain',
        assetId: row.id,
        reason: 'Storage provider does not support headObject; preserving PENDING_UPLOAD state.',
      }
    }
  } catch {
    return {
      uploadOperationId: opId,
      status: 'uncertain',
      assetId: row.id,
      reason: 'Storage provider headObject check failed; preserving PENDING_UPLOAD state for later retry.',
    }
  }

  if (!foundHead) {
    // Object confirmed absent at deterministic key -> mark MISSING / REQUIRES_REVIEW via atomic CAS
    // so a concurrent completion between SELECT and UPDATE can never be overwritten.
    const now = clock()
    const nextNote = binding
      ? serializeUploadOperationNote({ ...binding, outcomeState: 'definite_failure', lastErrorCode: 'OBJECT_MISSING_ON_RECOVERY' }, row.adminNote)
      : row.adminNote
    const updatedRows = await db
      .update(mediaAssets)
      .set({
        verificationStatus: 'MISSING',
        lifecycleStatus: 'REQUIRES_REVIEW',
        adminNote: nextNote,
        updatedAt: computeNextUpdatedAt(row.updatedAt, now.getTime()),
      })
      .where(
        and(
          eq(mediaAssets.id, row.id),
          eq(mediaAssets.updatedAt, row.updatedAt),
          eq(mediaAssets.lifecycleStatus, 'PENDING_UPLOAD'),
        ),
      )
      .returning({ id: mediaAssets.id })

    if (updatedRows.length === 0) {
      // Another concurrent writer completed or modified the row first
      const [latest] = await db
        .select()
        .from(mediaAssets)
        .where(eq(mediaAssets.id, row.id))
        .limit(1)
      return {
        uploadOperationId: opId,
        status: 'already_finalized',
        assetId: latest?.id ?? row.id,
        url: latest?.canonicalUrl,
        verificationStatus: latest?.verificationStatus as MediaVerificationStatus | undefined,
        lifecycleStatus: latest?.lifecycleStatus,
      }
    }

    return {
      uploadOperationId: opId,
      status: 'missing_in_storage',
      assetId: row.id,
      verificationStatus: 'MISSING',
      lifecycleStatus: 'REQUIRES_REVIEW',
      reason: `No object found in storage at "${keyToCheck}"`,
    }
  }

  const ext = path.extname(foundHead.objectKey).toLowerCase()
  const isImage =
    ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'].includes(ext)
    || (foundHead.contentType || '').toLowerCase().startsWith('image/')

  const verification = await verifyRecoveredStorageObject({
    head: foundHead,
    binding,
    isImage,
    fetchBuffer: options.fetchBuffer,
  })

  const canonicalProvider = options.provider.getInventoryScope?.(env)?.storageProvider || row.storageProvider

  if (verification.outcome === 'mismatch') {
    await registerMediaAsset(
      db,
      {
        url: foundHead.publicUrl,
        storageProvider: canonicalProvider,
        storeNamespace: foundHead.storeNamespace ?? row.storeNamespace,
        objectKey: foundHead.objectKey,
        contentType: verification.contentType,
        sizeBytes: foundHead.sizeBytes,
        sha256: verification.storedSha256,
        width: verification.width,
        height: verification.height,
        verificationStatus: 'MISMATCH',
        lifecycleStatus: 'REQUIRES_REVIEW',
        uploadOperationId: opId,
        adminNote: binding
          ? serializeUploadOperationNote({ ...binding, outcomeState: 'completed', lastErrorCode: 'UPLOAD_INTEGRITY_MISMATCH', attemptToken: null, leaseExpiresAt: null }, row.adminNote)
          : row.adminNote,
        env,
      },
      clock,
    )
    return {
      uploadOperationId: opId,
      status: 'mismatch',
      assetId: row.id,
      url: foundHead.publicUrl,
      verificationStatus: 'MISMATCH',
      lifecycleStatus: 'REQUIRES_REVIEW',
      reason: verification.reason,
    }
  }

  // F32B1-02: On transient inspection failure (`inspection_unavailable`), NEVER promote
  // PENDING_UPLOAD to UPLOADED_UNVERIFIED — keep PENDING_UPLOAD intact (releasing any
  // held lease) so a subsequent recovery or upload retry can re-inspect and complete cleanly.
  if (verification.outcome === 'inspection_unavailable') {
    await releaseUploadOperationLease(db, opId, undefined, clock, env)
    return {
      uploadOperationId: opId,
      status: 'uncertain',
      assetId: row.id,
      url: foundHead.publicUrl,
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'PENDING_UPLOAD',
      reason: verification.reason,
    }
  }

  // On missing evidence (`unverified`), NEVER promote to VERIFIED and NEVER
  // substitute expected/client SHA-256 for stored-object evidence (F32B-04).
  const isVerified = verification.outcome === 'verified'
  await registerMediaAsset(
    db,
    {
      url: foundHead.publicUrl,
      storageProvider: canonicalProvider,
      storeNamespace: foundHead.storeNamespace ?? row.storeNamespace,
      objectKey: foundHead.objectKey,
      contentType: verification.contentType,
      sizeBytes: foundHead.sizeBytes,
      sha256: verification.storedSha256,
      width: verification.width,
      height: verification.height,
      verificationStatus: verification.verificationStatus,
      lifecycleStatus: verification.lifecycleStatus,
      uploadOperationId: opId,
      adminNote: binding
        ? serializeUploadOperationNote(
            {
              ...binding,
              outcomeState: isVerified ? 'completed' : 'uncertain',
              lastErrorCode: isVerified ? null : 'UPLOAD_UNVERIFIED',
              attemptToken: null,
              leaseExpiresAt: null,
            },
            row.adminNote,
          )
        : row.adminNote,
      env,
    },
    clock,
  )

  return {
    uploadOperationId: opId,
    status: isVerified ? 'recovered_verified' : 'recovered_unverified',
    assetId: row.id,
    url: foundHead.publicUrl,
    verificationStatus: verification.verificationStatus,
    lifecycleStatus: verification.lifecycleStatus,
    ...(verification.reason ? { reason: verification.reason } : {}),
  }
}
