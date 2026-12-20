import { eq } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { db as defaultDb } from '../db/client'
import { bannedEmails, fanSubmissions } from '../db/schema'
import { BlobConfigError } from './blob'
import { DirectUploadValidationError } from './directUploadPolicy'
import { ImageIntegrityError, inspectImageBuffer } from './imageIntegrity'
import { createFanSubmissionWithMedia } from './media/contentTransactions'
import {
  isMediaRegistryAvailable,
  MediaRegistryConfigError,
  MediaRegistryStateError,
  MediaUploadOperationConflictError,
  registerMediaAsset,
  type ClockFn,
} from './media/registry'
import {
  computeSha256Hex,
  FAN_UPLOAD_POLICY,
  isTrustedMediaUrl,
  resolveStrictMediaStorageProvider,
  StorageConditionalWriteConflictError,
  validateStorageFile,
  type MediaStorageProvider,
} from './storage/index'
import {
  classifyStorageFailure,
  deriveDeterministicFanSubmissionId,
  deriveDeterministicObjectKey,
  isDefinitePreWriteStorageFailure,
  markUploadOperationUncertain,
  normalizeUploadOperationId,
  releaseUploadOperationLease,
  reserveOrRecoverUploadOperation,
  serializeUploadOperationNote,
  verifyRecoveredStorageObject,
  verifyUploadOperationLeaseOwnership,
  type UploadOutcomeClassification,
} from './uploadOperations'

const FAN_ALLOWED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'avif'])

export class FanUploadError extends Error {
  readonly statusCode: number
  readonly statusMessage: string
  readonly code: string
  readonly retryable: boolean
  readonly outcome?: UploadOutcomeClassification

  constructor(
    code: string,
    statusCode: number,
    statusMessage: string,
    message: string,
    options: { retryable?: boolean; outcome?: UploadOutcomeClassification } = {},
  ) {
    super(message)
    this.name = 'FanUploadError'
    this.code = code
    this.statusCode = statusCode
    this.statusMessage = statusMessage
    this.retryable = Boolean(options.retryable)
    this.outcome = options.outcome
  }
}

export interface FanCentralUploadInput {
  fileData: Buffer
  filename?: string
  contentType?: string
  email: string
  caption?: string
  location?: string
  takenWhen?: string
  uploaderName?: string
  rulesAccepted: boolean
  uploadOperationId?: string
}

export interface FanCentralUploadOptions {
  db: typeof defaultDb
  provider?: MediaStorageProvider
  env?: NodeJS.ProcessEnv
  clock?: ClockFn
  /** Optional lease duration in ms for in-flight server upload ownership (default 30_000 ms) */
  leaseMs?: number
  /** Optional fetcher to independently inspect recovered stored image bytes when provider omits SHA-256 */
  fetchBuffer?: (url: string) => Promise<{ buffer: Buffer; contentType?: string }>
  /** Optional test-only hook invoked after reservation/lease acquisition and before storage upload */
  beforeStorageUpload?: () => Promise<void>
  /** Optional test-only hook invoked after storage upload succeeds and before DB persistence */
  afterStorageUpload?: () => Promise<void>
  /** Optional test-only hook invoked right before fan_submissions insert (after lookup) */
  beforeSubmissionInsert?: () => Promise<void>
}

function isPrimaryKeyOrUniqueErr(err: unknown): boolean {
  let current: unknown = err
  const seen = new Set<unknown>()
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    const obj = current as { code?: unknown; message?: unknown; cause?: unknown }
    const code = typeof obj.code === 'string' ? obj.code : ''
    const msg = typeof obj.message === 'string' ? obj.message : ''
    if (
      code.startsWith('SQLITE_CONSTRAINT')
      || /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(msg)
    ) {
      return true
    }
    current = obj.cause
  }
  return false
}

function createTrustedFanBufferFetcher(env: NodeJS.ProcessEnv) {
  return async (url: string): Promise<{ buffer: Buffer; contentType?: string }> => {
    if (!isTrustedMediaUrl(url, env)) {
      throw new Error('Untrusted URL for fan recovery inspection')
    }
    const response = await fetch(url, { method: 'GET', redirect: 'error' })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching stored fan image for recovery inspection`)
    }
    const contentLen = Number(response.headers.get('content-length') || 0)
    if (contentLen > FAN_UPLOAD_POLICY.maxSizeBytes) {
      throw new Error('Stored fan image exceeds maximum allowed size')
    }
    const arr = await response.arrayBuffer()
    return {
      buffer: Buffer.from(arr),
      contentType: response.headers.get('content-type') || undefined,
    }
  }
}

export interface FanCentralUploadResult {
  success: true
  submissionId: string
  mediaUrl: string
  provider: string
  reusedExisting: boolean
  message: string
}

/**
 * Authoritative Fan Central upload handler using the shared MediaStorageProvider abstraction:
 * - Preserves existing validation, privacy, banned-email checks, moderation (`status: 'pending'`),
 *   and Swedish user-facing messages.
 * - Inspects actual image magic bytes & Sharp metadata before writing to storage.
 * - Uses strict project-scoped storage provider resolution (`resolveStrictMediaStorageProvider`):
 *   - NEVER falls back to local filesystem in production/Vercel, on invalid/conflicting Blob config,
 *     or following ambiguous remote storage failures.
 *   - Preserves explicitly supported local dev (unconfigured Blob) and isolated E2E (`E2E_LOCAL_STORAGE=1`).
 * - Supports optional idempotent `uploadOperationId` to prevent duplicate objects on retries.
 */
export async function handleFanCentralUpload(
  input: FanCentralUploadInput,
  options: FanCentralUploadOptions,
): Promise<FanCentralUploadResult> {
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => new Date())
  const email = (input.email || '').trim().toLowerCase()

  // 1. Input & policy validation (strictly before any storage write)
  if (!email || !email.includes('@') || !email.includes('.')) {
    throw new FanUploadError(
      'INVALID_EMAIL',
      400,
      'Bad Request',
      'Vänligen ange en giltig e-postadress.',
      { outcome: 'definite_failure' },
    )
  }

  if (!input.rulesAccepted) {
    throw new FanUploadError(
      'RULES_REQUIRED',
      400,
      'Bad Request',
      'Du måste intyga och acceptera villkoren för bildinnehåll.',
      { outcome: 'definite_failure' },
    )
  }

  if (!input.fileData || input.fileData.byteLength === 0) {
    throw new FanUploadError(
      'NO_FILE',
      400,
      'Bad Request',
      'Vänligen välj en bildfil att ladda upp.',
      { outcome: 'definite_failure' },
    )
  }

  let uploadOperationId: string | undefined
  try {
    uploadOperationId = normalizeUploadOperationId(input.uploadOperationId)
  } catch (err) {
    if (err instanceof DirectUploadValidationError) {
      throw new FanUploadError(err.code, 400, 'Bad Request', err.message, { outcome: 'definite_failure' })
    }
    throw err
  }

  const originalName = input.filename || 'fanphoto.jpg'
  const validation = validateStorageFile(originalName, input.contentType, input.fileData.byteLength, FAN_UPLOAD_POLICY)
  if (!validation.valid) {
    if (validation.reason === 'too_large') {
      throw new FanUploadError(
        'FILE_TOO_LARGE',
        413,
        'Payload Too Large',
        'Bildfilen är för stor. Maximal tillåten storlek är 10 MB.',
        { outcome: 'definite_failure' },
      )
    }
    throw new FanUploadError(
      'INVALID_FILE_TYPE',
      400,
      'Bad Request',
      'Otillåtet filformat. Endast bildfiler (.jpg, .jpeg, .png, .webp, .avif) är tillåtna.',
      { outcome: 'definite_failure' },
    )
  }

  // 2. Binary image integrity check (never trust extension/MIME headers alone)
  let inspected
  try {
    inspected = await inspectImageBuffer(input.fileData, {
      maxBytes: FAN_UPLOAD_POLICY.maxSizeBytes,
    })
  } catch (imgErr: unknown) {
    if (imgErr instanceof ImageIntegrityError) {
      throw new FanUploadError(
        imgErr.code === 'IMAGE_TOO_LARGE' ? 'FILE_TOO_LARGE' : 'INVALID_FILE_TYPE',
        imgErr.statusCode === 413 ? 413 : 400,
        imgErr.statusCode === 413 ? 'Payload Too Large' : 'Bad Request',
        imgErr.message,
        { outcome: 'definite_failure' },
      )
    }
    throw new FanUploadError(
      'INVALID_FILE_TYPE',
      400,
      'Bad Request',
      'Bildfilen är ogiltig eller skadad och kunde inte laddas upp.',
      { outcome: 'definite_failure' },
    )
  }

  if (!FAN_ALLOWED_IMAGE_FORMATS.has(inspected.format)) {
    throw new FanUploadError(
      'INVALID_FILE_TYPE',
      400,
      'Bad Request',
      'Otillåtet filformat. Endast bildfiler (.jpg, .jpeg, .png, .webp, .avif) är tillåtna.',
      { outcome: 'definite_failure' },
    )
  }

  // 3. Check if email is banned (strictly before any storage write)
  const banned = await options.db
    .select()
    .from(bannedEmails)
    .where(eq(bannedEmails.email, email))
    .limit(1)

  if (banned.length > 0) {
    throw new FanUploadError(
      'BANNED_EMAIL',
      403,
      'Forbidden',
      'Denna e-postadress har spärrats från att ladda upp bilder eller skriva kommentarer.',
      { outcome: 'definite_failure' },
    )
  }

  // 4. Resolve strict storage provider (NEVER falls back to local disk in production or on invalid/conflicting config)
  let provider: MediaStorageProvider
  try {
    provider = options.provider ?? resolveStrictMediaStorageProvider(env)
  } catch (err: unknown) {
    if (err instanceof BlobConfigError) {
      throw new FanUploadError(
        err.code,
        err.statusCode,
        err.code === 'BLOB_NOT_CONFIGURED' ? 'Storage Not Configured' : 'Storage Misconfigured',
        err.code === 'BLOB_NOT_CONFIGURED'
          ? 'Lagringstjänsten är inte konfigurerad. Kontakta administratör.'
          : 'Vercel Blob Storage är felkonfigurerat. Kontakta administratör.',
        { outcome: 'definite_failure' },
      )
    }
    throw err
  }

  const isVercel = Boolean(env.VERCEL || env.VERCEL_ENV)
  const isIsolatedE2eStorage = !isVercel && env.E2E_LOCAL_STORAGE === '1' && Boolean(env.E2E_MEDIA_ROOT?.trim())
  const keyPrefix = provider.providerId === 'local'
    ? (isIsolatedE2eStorage ? 'e2e-uploads' : 'media/uploads')
    : 'fan-central'

  const computedSha256 = computeSha256Hex(input.fileData)
  const safeFilename = `fan-${Date.now()}-${nanoid(6)}${inspected.extension}`
  const objectKey = uploadOperationId
    ? deriveDeterministicObjectKey(keyPrefix, uploadOperationId, inspected.extension)
    : `${keyPrefix}/${safeFilename}`

  const providerScope = provider.getInventoryScope?.(env)
  const resolvedProviderId = providerScope?.storageProvider || provider.providerId
  const resolvedNamespace = providerScope?.storeNamespace || (provider.providerId === 'local' ? (isIsolatedE2eStorage ? 'e2e-isolated' : 'local-public') : '')

  const binding = {
    ownerUserId: null, // Public fan upload (rate-limited, email-checked, moderated)
    uploadContext: 'fan-central',
    expectedPathname: originalName,
    expectedContentType: inspected.contentType,
    expectedSizeBytes: input.fileData.byteLength,
    expectedSha256: computedSha256,
    plannedObjectKey: objectKey,
    outcomeState: 'pending' as const,
  }

  let mediaUrl = ''
  let uploadedProvider: string = resolvedProviderId
  let uploadedNamespace: string | undefined = resolvedNamespace || undefined
  let uploadedKey = objectKey
  let verifiedStoredSha256: string | null = null
  let verifiedWidth: number | null = inspected.width
  let verifiedHeight: number | null = inspected.height
  let verifiedContentType: string = inspected.contentType
  let verifiedSizeBytes: number = inspected.sizeBytes
  let reusedExisting = false

  const recoveryFetcher = options.fetchBuffer ?? createTrustedFanBufferFetcher(env)

  const verifyRecoveredFanHead = async (
    head: NonNullable<Awaited<ReturnType<NonNullable<MediaStorageProvider['headObject']>>>>,
    existingAdminNote?: string | null,
  ) => {
    const verification = await verifyRecoveredStorageObject({
      head,
      binding,
      isImage: true,
      fetchBuffer: recoveryFetcher,
      incomingPayloadInspected: {
        sha256: computedSha256,
        width: inspected.width,
        height: inspected.height,
        contentType: inspected.contentType,
        extension: inspected.extension,
      },
    })

    if (verification.outcome === 'inspection_unavailable') {
      // Preserve PENDING_UPLOAD intact (release lease) so retry can re-inspect and succeed (DEFECT-1)
      if (uploadOperationId) {
        await releaseUploadOperationLease(options.db, uploadOperationId, undefined, clock, env)
      }
      throw new FanUploadError(
        'UPLOAD_VERIFICATION_UNAVAILABLE',
        503,
        'Service Unavailable',
        'Kunde inte inspektera den lagrade bilden just nu. Försök igen.',
        { retryable: true, outcome: 'uncertain_completion' },
      )
    }

    if (verification.outcome !== 'verified') {
      if (await isMediaRegistryAvailable(options.db, env)) {
        await registerMediaAsset(
          options.db,
          {
            url: head.publicUrl,
            storageProvider: resolvedProviderId,
            storeNamespace: head.storeNamespace ?? resolvedNamespace,
            objectKey: head.objectKey,
            originalFilename: originalName,
            contentType: verification.contentType,
            detectedMediaType: verification.contentType,
            sizeBytes: head.sizeBytes,
            sha256: verification.storedSha256,
            width: verification.width,
            height: verification.height,
            verificationStatus: verification.verificationStatus,
            lifecycleStatus: verification.lifecycleStatus,
            uploadOperationId,
            adminNote: uploadOperationId
              ? serializeUploadOperationNote(
                  {
                    ...binding,
                    outcomeState: verification.outcome === 'mismatch' ? 'completed' : 'uncertain',
                    lastErrorCode:
                      verification.outcome === 'mismatch'
                        ? 'UPLOAD_INTEGRITY_MISMATCH'
                        : 'UPLOAD_UNVERIFIED',
                    attemptToken: null,
                    leaseExpiresAt: null,
                  },
                  existingAdminNote,
                )
              : undefined,
            env,
          },
          clock,
        )
      }

      if (verification.outcome === 'mismatch') {
        throw new FanUploadError(
          'UPLOAD_INTEGRITY_MISMATCH',
          422,
          'Upload Integrity Mismatch',
          'Den lagrade bilden klarade inte integritetskontrollen.',
          { retryable: false, outcome: 'definite_failure' },
        )
      }
      throw new FanUploadError(
        'UPLOAD_UNVERIFIED',
        422,
        'Upload Unverified',
        'Den lagrade bilden kunde inte verifieras oberoende.',
        { retryable: false, outcome: 'definite_failure' },
      )
    }

    mediaUrl = head.publicUrl
    uploadedProvider = resolvedProviderId
    uploadedNamespace = head.storeNamespace ?? uploadedNamespace
    uploadedKey = head.objectKey
    verifiedStoredSha256 = verification.storedSha256
    verifiedWidth = verification.width
    verifiedHeight = verification.height
    verifiedContentType = verification.contentType
    verifiedSizeBytes = head.sizeBytes
    reusedExisting = true
  }

  // Deterministic primary key for fan_submissions when uploadOperationId is supplied (F32B-05)
  const submissionId = uploadOperationId
    ? deriveDeterministicFanSubmissionId(uploadOperationId)
    : `fan-${nanoid(8)}`

  let acquiredAttemptToken: string | null = null

  // 5. Optional idempotent operation reservation / recovery before issuing storage write
  if (uploadOperationId) {
    try {
      const reserved = await reserveOrRecoverUploadOperation(
        options.db,
        {
          uploadOperationId,
          storageProvider: resolvedProviderId,
          storeNamespace: resolvedNamespace,
          binding,
          provider,
          leaseMs: options.leaseMs,
          env,
        },
        clock,
      )
      if (reserved.status === 'reserved_pending') {
        acquiredAttemptToken = reserved.attemptToken
      }
      if (reserved.status === 'in_progress') {
        throw new FanUploadError(
          'UPLOAD_OPERATION_IN_PROGRESS',
          409,
          'Conflict',
          'Uppladdningen pågår redan. Vänta ett ögonblick och försök igen.',
          { retryable: true, outcome: 'uncertain_completion' },
        )
      }
      if (reserved.status === 'already_completed') {
        if (reserved.asset.verificationStatus === 'MISMATCH') {
          throw new FanUploadError(
            'UPLOAD_INTEGRITY_MISMATCH',
            422,
            'Upload Integrity Mismatch',
            'Den tidigare uppladdade bilden klarade inte integritetskontrollen.',
            { retryable: false, outcome: 'definite_failure' },
          )
        }
        if (reserved.asset.verificationStatus !== 'VERIFIED') {
          throw new FanUploadError(
            'UPLOAD_UNVERIFIED',
            422,
            'Upload Unverified',
            'Den tidigare uppladdade bilden är inte verifierad ännu.',
            { retryable: false, outcome: 'definite_failure' },
          )
        }
        // Prevent duplicate fan_submissions rows on retry after a lost HTTP response
        const existingSub = await options.db
          .select({ id: fanSubmissions.id, mediaUrl: fanSubmissions.mediaUrl })
          .from(fanSubmissions)
          .where(eq(fanSubmissions.id, submissionId))
          .limit(1)
        if (existingSub[0]) {
          return {
            success: true,
            submissionId: existingSub[0].id,
            mediaUrl: existingSub[0].mediaUrl,
            provider: reserved.asset.storageProvider,
            reusedExisting: true,
            message: 'Tack! Din bild har skickats in och granskas av bandet innan den nålas upp på tavlan.',
          }
        }
        const existingByUrl = await options.db
          .select({ id: fanSubmissions.id })
          .from(fanSubmissions)
          .where(eq(fanSubmissions.mediaUrl, reserved.asset.canonicalUrl))
          .limit(1)
        if (existingByUrl[0]) {
          return {
            success: true,
            submissionId: existingByUrl[0].id,
            mediaUrl: reserved.asset.canonicalUrl,
            provider: reserved.asset.storageProvider,
            reusedExisting: true,
            message: 'Tack! Din bild har skickats in och granskas av bandet innan den nålas upp på tavlan.',
          }
        }
        mediaUrl = reserved.asset.canonicalUrl
        uploadedProvider = reserved.asset.storageProvider
        uploadedNamespace = reserved.asset.storeNamespace || undefined
        uploadedKey = reserved.asset.objectKey
        verifiedStoredSha256 = reserved.asset.sha256 ?? null
        reusedExisting = true
      } else if (reserved.status === 'recovered_from_storage') {
        await verifyRecoveredFanHead(reserved.head, reserved.asset?.adminNote)
      }
    } catch (err: unknown) {
      // Preserve typed FanUploadError (422 MISMATCH/UNVERIFIED, 409 IN_PROGRESS, 503 VERIFICATION_UNAVAILABLE) (F32B-03)
      if (err instanceof FanUploadError) {
        throw err
      }
      if (err instanceof MediaUploadOperationConflictError) {
        throw new FanUploadError(err.code, 409, 'Conflict', 'Uppladdnings-ID:t används redan för en annan bild.', {
          outcome: 'definite_failure',
        })
      }
      if (err instanceof DirectUploadValidationError) {
        throw new FanUploadError(err.code, err.statusCode, 'Upload Integrity Mismatch', err.message, {
          outcome: 'definite_failure',
        })
      }
      if (err instanceof MediaRegistryConfigError || err instanceof MediaRegistryStateError) {
        throw new FanUploadError(err.code, 500, 'Media Registry Error', 'Medieregistret är inte korrekt konfigurerat.', {
          outcome: 'definite_failure',
        })
      }
      throw new FanUploadError(
        'UPLOAD_SAVE_FAILED',
        503,
        'Service Unavailable',
        'Kunde inte förbereda bilduppladdningen just nu. Försök igen.',
        { retryable: true, outcome: 'definite_failure' },
      )
    }
  }

  // 6. Upload through the storage provider abstraction (NEVER fall back to local disk on remote error!)
  if (!mediaUrl) {
    if (options.beforeStorageUpload) {
      await options.beforeStorageUpload()
    }
    // F32B1-06: Verify this worker still owns its PENDING_UPLOAD lease right before writing
    if (uploadOperationId && acquiredAttemptToken) {
      const leaseCheck = await verifyUploadOperationLeaseOwnership(
        options.db,
        uploadOperationId,
        acquiredAttemptToken,
        clock,
        env,
      )
      if (leaseCheck.status === 'already_completed' && leaseCheck.asset.verificationStatus === 'VERIFIED') {
        mediaUrl = leaseCheck.asset.canonicalUrl
        uploadedProvider = leaseCheck.asset.storageProvider
        uploadedNamespace = leaseCheck.asset.storeNamespace || undefined
        uploadedKey = leaseCheck.asset.objectKey
        verifiedStoredSha256 = leaseCheck.asset.sha256 ?? null
        reusedExisting = true
      } else if (leaseCheck.status === 'lost') {
        throw new FanUploadError(
          'UPLOAD_OPERATION_IN_PROGRESS',
          409,
          'Conflict',
          'Uppladdningen pågår redan eller löpte ut. Försök igen.',
          { retryable: true, outcome: 'uncertain_completion' },
        )
      }
    }
    if (!mediaUrl) try {
      const supportsConditionalWrite = Boolean(provider.getCapabilities?.().supportsConditionalWrite)
      const uploaded = await provider.upload({
        objectKey,
        data: input.fileData,
        contentType: inspected.contentType,
        originalFilename: originalName,
        uploadOperationId,
        ifNoneMatch: Boolean(uploadOperationId && supportsConditionalWrite),
      })
      if (uploaded.sizeBytes !== input.fileData.byteLength || uploaded.sha256 !== computedSha256) {
        throw new FanUploadError(
          'UPLOAD_INTEGRITY_MISMATCH',
          502,
          'Bad Gateway',
          'Lagringstjänsten returnerade avvikande bildmetadata. Försök igen.',
          { outcome: 'uncertain_completion' },
        )
      }
      mediaUrl = uploaded.publicUrl
      uploadedProvider = resolvedProviderId
      uploadedNamespace = uploaded.storeNamespace ?? uploadedNamespace
      uploadedKey = uploaded.objectKey
      verifiedStoredSha256 = uploaded.sha256
    } catch (uploadError: unknown) {
      if (uploadError instanceof FanUploadError) throw uploadError
      if (uploadError instanceof StorageConditionalWriteConflictError && uploadOperationId && provider.headObject) {
        const concurrentHead = await provider.headObject(objectKey)
        if (concurrentHead) {
          try {
            await verifyRecoveredFanHead(concurrentHead)
          } catch (recErr: unknown) {
            if (recErr instanceof FanUploadError) throw recErr
            if (recErr instanceof MediaUploadOperationConflictError) {
              throw new FanUploadError(recErr.code, 409, 'Conflict', 'Uppladdnings-ID:t används redan för en annan bild.', {
                outcome: 'definite_failure',
              })
            }
            if (recErr instanceof MediaRegistryConfigError || recErr instanceof MediaRegistryStateError) {
              throw new FanUploadError(recErr.code, 500, 'Media Registry Error', 'Medieregistret är inte korrekt konfigurerat.', {
                outcome: 'uncertain_completion',
              })
            }
            throw new FanUploadError(
              'REGISTRY_PERSISTENCE_ERROR',
              503,
              'Service Unavailable',
              'Bilden laddades upp men kunde inte sparas i databasen just nu. Försök igen.',
              { retryable: true, outcome: 'uncertain_completion' },
            )
          }
        } else {
          throw new FanUploadError(
            'UPLOAD_OPERATION_IN_PROGRESS',
            409,
            'Conflict',
            'Uppladdningen pågår redan. Försök igen.',
            { retryable: true, outcome: 'uncertain_completion' },
          )
        }
      } else {
        const outcome = classifyStorageFailure(uploadError)
        const definitePreWrite = isDefinitePreWriteStorageFailure(uploadError)

        // F32B1-06: Release lease ONLY on definite pre-write failure; preserve lease on uncertain outcome.
        if (uploadOperationId) {
          if (definitePreWrite) {
            await releaseUploadOperationLease(options.db, uploadOperationId, acquiredAttemptToken, clock, env)
          } else {
            await markUploadOperationUncertain(options.db, uploadOperationId, acquiredAttemptToken, 'STORAGE_WRITE_UNCERTAIN', clock, env)
          }
        }
        if (uploadError instanceof BlobConfigError) {
          throw new FanUploadError(
            uploadError.code,
            uploadError.statusCode,
            'Storage Misconfigured',
            'Lagringstjänsten är felkonfigurerad. Kontakta administratör.',
            { outcome: 'definite_failure' },
          )
        }
        throw new FanUploadError(
          outcome === 'uncertain_completion' ? 'STORAGE_WRITE_UNCERTAIN' : 'UPLOAD_SAVE_FAILED',
          outcome === 'uncertain_completion' ? 503 : 502,
          outcome === 'uncertain_completion' ? 'Service Unavailable' : 'Bad Gateway',
          'Kunde inte spara bildfilen just nu. Försök igen.',
          { retryable: outcome === 'uncertain_completion', outcome },
        )
      }
    }
  }

  if (options.afterStorageUpload) {
    await options.afterStorageUpload()
  }

  // 7. Register verified image metadata & atomically create fan_submissions row.
  //    On transient DB errors after storage upload, return retryable 503 (uncertain_completion)
  //    so retrying with the same uploadOperationId reuses the object without duplicates.
  const rotations = [-4, -3, -2, -1, 1, 2, 3, 4]
  const randomRotation = rotations[Math.floor(Math.random() * rotations.length)] ?? 1
  const colors = ['red', 'gold', 'amber', 'blue', 'green']
  const randomColor = colors[Math.floor(Math.random() * colors.length)] ?? 'gold'

  try {
    if (await isMediaRegistryAvailable(options.db, env)) {
      await registerMediaAsset(
        options.db,
        {
          url: mediaUrl,
          storageProvider: uploadedProvider,
          storeNamespace: uploadedNamespace,
          objectKey: uploadedKey,
          originalFilename: originalName,
          contentType: verifiedContentType,
          detectedMediaType: verifiedContentType,
          sizeBytes: verifiedSizeBytes,
          sha256: verifiedStoredSha256,
          width: verifiedWidth,
          height: verifiedHeight,
          verificationStatus: 'VERIFIED',
          lifecycleStatus: 'PENDING_ATTACHMENT',
          uploadOperationId,
          adminNote: uploadOperationId
            ? serializeUploadOperationNote({ ...binding, outcomeState: 'completed', lastErrorCode: null, attemptToken: null, leaseExpiresAt: null })
            : undefined,
          env,
        },
        clock,
      )
    }

    if (options.beforeSubmissionInsert) {
      await options.beforeSubmissionInsert()
    }

    const insertSubmission = () =>
      createFanSubmissionWithMedia(
        options.db,
        {
          id: submissionId,
          mediaUrl,
          caption: input.caption?.trim() || null,
          location: input.location?.trim() || null,
          takenWhen: input.takenWhen?.trim() || null,
          uploaderEmail: email,
          uploaderName: input.uploaderName?.trim() || null,
          rotation: randomRotation,
          fastenerType: 'pin',
          pinColor: randomColor,
          isMachineFan: false,
        },
        { clock, env },
      )

    const isSqliteBusyErr = (err: unknown): boolean => {
      let cursor: unknown = err
      const seen = new Set<unknown>()
      while (cursor && typeof cursor === 'object' && !seen.has(cursor)) {
        seen.add(cursor)
        const o = cursor as { message?: unknown; code?: unknown; cause?: unknown }
        if (/SQLITE_BUSY|database is locked/i.test(`${String(o.code || '')} ${String(o.message || '')}`)) {
          return true
        }
        cursor = o.cause
      }
      return false
    }

    const findExistingSubmissionWinner = async () => {
      try {
        const existingWinner = await options.db
          .select({ id: fanSubmissions.id, mediaUrl: fanSubmissions.mediaUrl })
          .from(fanSubmissions)
          .where(eq(fanSubmissions.id, submissionId))
          .limit(1)
        if (existingWinner[0]) {
          return {
            success: true as const,
            submissionId: existingWinner[0].id,
            mediaUrl: existingWinner[0].mediaUrl,
            provider: uploadedProvider,
            reusedExisting: true,
            message: 'Tack! Din bild har skickats in och granskas av bandet innan den nålas upp på tavlan.',
          }
        }
      } catch {
        // Transient read contention; caller will retry if attempts remain
      }
      return null
    }

    const maxInsertAttempts = uploadOperationId ? 4 : 2
    for (let attempt = 0; attempt < maxInsertAttempts; attempt += 1) {
      try {
        await insertSubmission()
        break
      } catch (insertErr: unknown) {
        const isConstraint = Boolean(uploadOperationId && isPrimaryKeyOrUniqueErr(insertErr))
        const isBusy = isSqliteBusyErr(insertErr)

        if (isConstraint) {
          const winner = await findExistingSubmissionWinner()
          if (winner) return winner
        }

        if (isBusy && attempt + 1 < maxInsertAttempts) {
          const jitterMs = 20 + Math.floor(Math.random() * 45) + attempt * 25
          await new Promise((r) => setTimeout(r, jitterMs))
          if (uploadOperationId) {
            const winner = await findExistingSubmissionWinner()
            if (winner) return winner
          }
          continue
        }

        if (uploadOperationId) {
          const winner = await findExistingSubmissionWinner()
          if (winner) return winner
        }

        throw insertErr
      }
    }
  } catch (dbErr: unknown) {
    if (dbErr instanceof FanUploadError) throw dbErr
    if (dbErr instanceof MediaUploadOperationConflictError) {
      throw new FanUploadError(dbErr.code, 409, 'Conflict', 'Uppladdnings-ID:t används redan för en annan bild.', {
        outcome: 'definite_failure',
      })
    }
    if (dbErr instanceof MediaRegistryConfigError || dbErr instanceof MediaRegistryStateError) {
      throw new FanUploadError(dbErr.code, 500, 'Media Registry Error', 'Medieregistret är inte korrekt konfigurerat.', {
        outcome: 'uncertain_completion',
      })
    }
    throw new FanUploadError(
      'REGISTRY_PERSISTENCE_ERROR',
      503,
      'Service Unavailable',
      'Bilden laddades upp men kunde inte sparas i databasen just nu. Försök igen.',
      { retryable: true, outcome: 'uncertain_completion' },
    )
  }

  return {
    success: true,
    submissionId,
    mediaUrl,
    provider: uploadedProvider,
    reusedExisting,
    message: 'Tack! Din bild har skickats in och granskas av bandet innan den nålas upp på tavlan.',
  }
}
