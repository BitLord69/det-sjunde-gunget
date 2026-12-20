import { nanoid } from 'nanoid'
import { and, eq } from 'drizzle-orm'
import { mediaAssets } from '../db/schema'
import { BlobConfigError } from './blob'
import {
  DirectUploadValidationError,
  verifyDirectUploadedObject,
  type DirectUploadVerificationResult,
} from './directUploadPolicy'
import { ImageIntegrityError, inspectImageBuffer } from './imageIntegrity'
import {
  isMediaRegistryAvailable,
  MediaRegistryConfigError,
  MediaRegistryStateError,
  MediaUploadOperationConflictError,
  PENDING_UPLOAD_KEY_PREFIX,
  registerMediaAsset,
  type ClockFn,
  type DrizzleExecutor,
} from './media/registry'
import { resolveMediaIdentity } from './media/resolver'
import {
  ADMIN_UPLOAD_POLICY,
  computeSha256Hex,
  isTrustedMediaUrl,
  resolveStrictMediaStorageProvider,
  sanitizeObjectKey,
  StorageConditionalWriteConflictError,
  validateStorageFile,
  type MediaStorageProvider,
} from './storage/index'
import {
  assertUploadOperationBindingCompatible,
  classifyStorageFailure,
  deriveDeterministicObjectKey,
  doesObjectKeyMatchExpectedDirectPathname,
  isDefinitePreWriteStorageFailure,
  markUploadOperationUncertain,
  normalizeUploadOperationId,
  parseUploadOperationNote,
  releaseUploadOperationLease,
  reserveOrRecoverUploadOperation,
  serializeUploadOperationNote,
  verifyRecoveredStorageObject,
  verifyUploadOperationLeaseOwnership,
  type UploadOutcomeClassification,
} from './uploadOperations'

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'])

export class AdminUploadError extends Error {
  readonly statusCode: number
  readonly statusMessage: string
  readonly code: string
  readonly retryable: boolean
  readonly outcome?: UploadOutcomeClassification
  readonly uploadOperationId?: string

  constructor(
    code: string,
    statusCode: number,
    statusMessage: string,
    message: string,
    options: { retryable?: boolean; outcome?: UploadOutcomeClassification; uploadOperationId?: string } = {},
  ) {
    super(message)
    this.name = 'AdminUploadError'
    this.code = code
    this.statusCode = statusCode
    this.statusMessage = statusMessage
    this.retryable = Boolean(options.retryable)
    this.outcome = options.outcome
    this.uploadOperationId = options.uploadOperationId
  }
}

export interface AdminServerUploadInput {
  data: Buffer
  filename?: string
  contentType?: string
  uploadOperationId?: string
  ownerUserId?: string | null
  uploadContext?: string
}

export interface AdminServerUploadOptions {
  db: DrizzleExecutor
  provider?: MediaStorageProvider
  env?: NodeJS.ProcessEnv
  clock?: ClockFn
  /** Optional lease duration in ms for in-flight server upload ownership (default 30_000 ms) */
  leaseMs?: number
  /** Optional fetcher to independently inspect recovered stored image bytes when provider omits SHA-256 */
  fetchBuffer?: (url: string) => Promise<{ buffer: Buffer; contentType?: string }>
  /** Optional test-only hook invoked after reservation/lease acquisition and before storage write */
  beforeStorageUpload?: () => Promise<void>
  /** Optional test-only hook invoked after storage upload succeeds and before registry persistence */
  afterStorageUpload?: () => Promise<void>
}

export interface AdminServerUploadResult {
  success: true
  url: string
  provider: string
  storeNamespace?: string
  objectKey: string
  contentType: string
  extension: string
  sizeBytes: number
  /** Independently verified stored-object SHA-256, or null if provider does not supply SHA-256 on non-image recovery */
  sha256: string | null
  verificationStatus: 'VERIFIED'
  uploadOperationId?: string
  reusedExisting: boolean
}

function createTrustedBufferFetcher(env: NodeJS.ProcessEnv) {
  return async (url: string): Promise<{ buffer: Buffer; contentType?: string }> => {
    if (!isTrustedMediaUrl(url, env)) {
      throw new Error('Untrusted URL for recovery inspection')
    }
    const response = await fetch(url, { method: 'GET', redirect: 'error' })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching stored object for recovery inspection`)
    }
    const contentLen = Number(response.headers.get('content-length') || 0)
    if (contentLen > ADMIN_UPLOAD_POLICY.maxSizeBytes) {
      throw new Error('Stored object exceeds maximum allowed inspection size')
    }
    const arr = await response.arrayBuffer()
    return {
      buffer: Buffer.from(arr),
      contentType: response.headers.get('content-type') || undefined,
    }
  }
}

/**
 * Authoritative server-side admin upload handler:
 * - Validates file policy & actual image binary headers/Sharp metadata before any storage write.
 * - Uses strict storage provider resolution (NEVER falls back to local filesystem in production
 *   or after ambiguous remote storage failures).
 * - Supports idempotent `uploadOperationId` bound to authenticated user, context, and SHA-256:
 *   checks existing registry state and `provider.headObject` BEFORE issuing another storage write.
 * - Distinguishes definite failures (4xx/config) from uncertain completion (502/503 retryable).
 * - Never auto-deletes storage objects on DB failure.
 */
export async function handleAdminServerUpload(
  input: AdminServerUploadInput,
  options: AdminServerUploadOptions,
): Promise<AdminServerUploadResult> {
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => new Date())
  const uploadContext = input.uploadContext || 'admin-upload'

  if (!input.data || input.data.byteLength === 0) {
    throw new AdminUploadError('EMPTY_FILE', 400, 'Bad Request', 'Ingen giltig fil skickades med.', {
      outcome: 'definite_failure',
    })
  }

  let uploadOperationId: string | undefined
  try {
    uploadOperationId = normalizeUploadOperationId(input.uploadOperationId)
  } catch (err) {
    if (err instanceof DirectUploadValidationError) {
      throw new AdminUploadError(err.code, err.statusCode, 'Bad Request', err.message, {
        outcome: 'definite_failure',
      })
    }
    throw err
  }

  const originalName = input.filename || 'upload.bin'
  const validation = validateStorageFile(originalName, input.contentType, input.data.byteLength, ADMIN_UPLOAD_POLICY)

  if (!validation.valid) {
    if (validation.reason === 'too_large') {
      const sizeMb = (input.data.byteLength / (1024 * 1024)).toFixed(1)
      throw new AdminUploadError(
        'PAYLOAD_TOO_LARGE',
        413,
        'Payload Too Large',
        `Filen är för stor (${sizeMb} MB). Maximal tillåten storlek är 50 MB.`,
        { outcome: 'definite_failure' },
      )
    }
    throw new AdminUploadError(
      'UNSUPPORTED_MEDIA_TYPE',
      415,
      'Unsupported Media Type',
      `Filtypen "${validation.cleanExtension || validation.normalizedMime || 'okänd'}" är inte tillåten. Tillåtna format: bilder (JPG, PNG, WebP, GIF, AVIF), ljud (MP3, WAV, M4A, OGG, FLAC, WebM), video (MP4, MOV) och PDF.`,
      { outcome: 'definite_failure' },
    )
  }

  let finalExtension = validation.cleanExtension
  let finalContentType = validation.normalizedMime || 'application/octet-stream'
  let inspectedWidth: number | null = null
  let inspectedHeight: number | null = null

  const isClaimedImage = IMAGE_EXTENSIONS.has(validation.cleanExtension) || validation.normalizedMime.startsWith('image/')
  if (isClaimedImage) {
    try {
      const inspected = await inspectImageBuffer(input.data, {
        maxBytes: ADMIN_UPLOAD_POLICY.maxSizeBytes,
      })
      finalExtension = inspected.extension
      finalContentType = inspected.contentType
      inspectedWidth = inspected.width
      inspectedHeight = inspected.height
    } catch (imgErr) {
      if (imgErr instanceof ImageIntegrityError) {
        throw new AdminUploadError(imgErr.code, imgErr.statusCode, 'Invalid Image', imgErr.message, {
          outcome: 'definite_failure',
        })
      }
      throw new AdminUploadError(
        'IMAGE_INTEGRITY_FAILED',
        422,
        'Invalid Image',
        'Bildfilen är ogiltig eller skadad och kunde inte sparas.',
        { outcome: 'definite_failure' },
      )
    }
  }

  const computedSha256 = computeSha256Hex(input.data)

  let provider: MediaStorageProvider
  try {
    provider = options.provider ?? resolveStrictMediaStorageProvider(env)
  } catch (err) {
    if (err instanceof BlobConfigError) {
      throw new AdminUploadError(
        err.code,
        err.statusCode,
        err.code === 'BLOB_NOT_CONFIGURED' ? 'Storage Not Configured' : 'Storage Misconfigured',
        err.code === 'BLOB_NOT_CONFIGURED'
          ? 'Vercel Blob Storage är inte konfigurerat (projektets Blob-token saknas).'
          : 'Vercel Blob Storage är felkonfigurerat (ogiltig eller motstridig konfiguration).',
        { outcome: 'definite_failure' },
      )
    }
    throw err
  }

  const isVercel = Boolean(env.VERCEL || env.VERCEL_ENV)
  const isIsolatedE2eStorage = !isVercel && env.E2E_LOCAL_STORAGE === '1' && Boolean(env.E2E_MEDIA_ROOT?.trim())
  const keyPrefix = provider.providerId === 'local'
    ? (isIsolatedE2eStorage ? 'e2e-uploads' : 'media/uploads')
    : 'media'

  const safeFilename = `${Date.now()}-${nanoid(6)}${finalExtension}`
  const objectKey = uploadOperationId
    ? deriveDeterministicObjectKey(keyPrefix, uploadOperationId, finalExtension)
    : `${keyPrefix}/${safeFilename}`

  const providerScope = provider.getInventoryScope?.(env)
  const resolvedProviderId = providerScope?.storageProvider || provider.providerId
  const resolvedNamespace = providerScope?.storeNamespace || (provider.providerId === 'local' ? (isIsolatedE2eStorage ? 'e2e-isolated' : 'local-public') : '')

  const binding = {
    ownerUserId: input.ownerUserId ?? null,
    uploadContext,
    expectedPathname: originalName,
    expectedContentType: finalContentType,
    expectedSizeBytes: input.data.byteLength,
    expectedSha256: computedSha256,
    plannedObjectKey: objectKey,
    outcomeState: 'pending' as const,
  }

  const recoveryFetcher = options.fetchBuffer ?? createTrustedBufferFetcher(env)

  const handleRecoveredHead = async (
    head: NonNullable<Awaited<ReturnType<NonNullable<MediaStorageProvider['headObject']>>>>,
    existingAdminNote?: string | null,
  ): Promise<AdminServerUploadResult> => {
    const verification = await verifyRecoveredStorageObject({
      head,
      binding,
      isImage: isClaimedImage,
      fetchBuffer: isClaimedImage ? recoveryFetcher : undefined,
      incomingPayloadInspected: isClaimedImage
        ? {
            sha256: computedSha256,
            width: inspectedWidth,
            height: inspectedHeight,
            contentType: finalContentType,
            extension: finalExtension,
          }
        : undefined,
    })

    // On transient inspection failure, keep PENDING_UPLOAD intact (release lease) and throw
    // retryable 503 so a subsequent retry can re-inspect and complete cleanly (DEFECT-1).
    if (verification.outcome === 'inspection_unavailable') {
      if (uploadOperationId) {
        await releaseUploadOperationLease(options.db, uploadOperationId, undefined, clock, env)
      }
      throw new AdminUploadError(
        'UPLOAD_VERIFICATION_UNAVAILABLE',
        503,
        'Service Unavailable',
        'Kunde inte inspektera den lagrade filen just nu. Försök igen.',
        { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
      )
    }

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
                  outcomeState: verification.outcome === 'verified' ? 'completed' : verification.outcome === 'mismatch' ? 'completed' : 'uncertain',
                  lastErrorCode:
                    verification.outcome === 'mismatch'
                      ? 'UPLOAD_INTEGRITY_MISMATCH'
                      : verification.outcome === 'unverified'
                        ? 'UPLOAD_UNVERIFIED'
                        : null,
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
      throw new AdminUploadError(
        'UPLOAD_INTEGRITY_MISMATCH',
        422,
        'Upload Integrity Mismatch',
        'Det lagrade objektet för uppladdningen klarade inte integritetskontrollen och kan inte aktiveras.',
        { retryable: false, outcome: 'definite_failure', uploadOperationId },
      )
    }

    if (verification.outcome !== 'verified') {
      throw new AdminUploadError(
        'UPLOAD_UNVERIFIED',
        422,
        'Upload Unverified',
        'Den lagrade filen kunde inte verifieras oberoende och kan inte aktiveras.',
        { retryable: false, outcome: 'definite_failure', uploadOperationId },
      )
    }

    return {
      success: true,
      url: head.publicUrl,
      provider: head.provider,
      storeNamespace: head.storeNamespace ?? (resolvedNamespace || undefined),
      objectKey: head.objectKey,
      contentType: verification.contentType,
      extension: finalExtension,
      sizeBytes: head.sizeBytes,
      sha256: verification.storedSha256,
      verificationStatus: 'VERIFIED',
      uploadOperationId,
      reusedExisting: true,
    }
  }

  let acquiredAttemptToken: string | null = null

  // 1. If uploadOperationId is supplied, check existing operation, lease ownership & storage headObject BEFORE writing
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
        throw new AdminUploadError(
          'UPLOAD_OPERATION_IN_PROGRESS',
          409,
          'Conflict',
          'Uppladdningen pågår redan. Vänta ett ögonblick och försök igen.',
          { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
        )
      }

      if (reserved.status === 'already_completed') {
        if (reserved.asset.verificationStatus === 'MISMATCH') {
          throw new AdminUploadError(
            'UPLOAD_INTEGRITY_MISMATCH',
            422,
            'Upload Integrity Mismatch',
            'Den tidigare uppladdade filen klarade inte integritetskontrollen och kan inte aktiveras.',
            { retryable: false, outcome: 'definite_failure', uploadOperationId },
          )
        }
        if (reserved.asset.verificationStatus !== 'VERIFIED') {
          throw new AdminUploadError(
            'UPLOAD_UNVERIFIED',
            422,
            'Upload Unverified',
            'Den tidigare uppladdade filen är inte verifierad ännu och kan inte aktiveras.',
            { retryable: false, outcome: 'definite_failure', uploadOperationId },
          )
        }
        return {
          success: true,
          url: reserved.asset.canonicalUrl,
          provider: reserved.asset.storageProvider,
          storeNamespace: reserved.asset.storeNamespace || undefined,
          objectKey: reserved.asset.objectKey,
          contentType: reserved.asset.contentType,
          extension: finalExtension,
          sizeBytes: reserved.asset.sizeBytes ?? input.data.byteLength,
          sha256: reserved.asset.sha256 ?? null,
          verificationStatus: 'VERIFIED',
          uploadOperationId,
          reusedExisting: true,
        }
      }

      if (reserved.status === 'recovered_from_storage') {
        return await handleRecoveredHead(reserved.head, reserved.asset?.adminNote)
      }
    } catch (err) {
      // Preserve typed AdminUploadError (e.g. 422 MISMATCH/UNVERIFIED, 409 IN_PROGRESS, 503 VERIFICATION_UNAVAILABLE) (F32B-03)
      if (err instanceof AdminUploadError) {
        throw err
      }
      if (err instanceof MediaUploadOperationConflictError) {
        throw new AdminUploadError(err.code, 409, 'Conflict', 'Uppladdnings-ID:t används redan för en annan fil eller användare.', {
          outcome: 'definite_failure',
          uploadOperationId,
        })
      }
      if (err instanceof DirectUploadValidationError) {
        throw new AdminUploadError(err.code, err.statusCode, 'Upload Integrity Mismatch', err.message, {
          outcome: 'definite_failure',
          uploadOperationId,
        })
      }
      if (err instanceof MediaRegistryConfigError || err instanceof MediaRegistryStateError) {
        throw new AdminUploadError(err.code, 500, 'Media Registry Error', 'Medieregistret är inte korrekt konfigurerat.', {
          outcome: 'definite_failure',
          uploadOperationId,
        })
      }
      throw new AdminUploadError(
        'REGISTRY_RESERVATION_ERROR',
        503,
        'Service Unavailable',
        'Kunde inte reservera uppladdningen i databasen just nu. Försök igen.',
        { retryable: true, outcome: 'definite_failure', uploadOperationId },
      )
    }
  }

  if (options.beforeStorageUpload) {
    await options.beforeStorageUpload()
  }

  // F32B1-06: Verify this worker still owns its PENDING_UPLOAD lease right before writing
  // so a stalled worker whose 30-second lease expired cannot issue a duplicate write.
  if (uploadOperationId && acquiredAttemptToken) {
    const leaseCheck = await verifyUploadOperationLeaseOwnership(
      options.db,
      uploadOperationId,
      acquiredAttemptToken,
      clock,
      env,
    )
    if (leaseCheck.status === 'already_completed') {
      if (leaseCheck.asset.verificationStatus === 'VERIFIED') {
        return {
          success: true,
          url: leaseCheck.asset.canonicalUrl,
          provider: leaseCheck.asset.storageProvider,
          storeNamespace: leaseCheck.asset.storeNamespace || undefined,
          objectKey: leaseCheck.asset.objectKey,
          contentType: leaseCheck.asset.contentType,
          extension: finalExtension,
          sizeBytes: leaseCheck.asset.sizeBytes ?? input.data.byteLength,
          sha256: leaseCheck.asset.sha256 ?? null,
          verificationStatus: 'VERIFIED',
          uploadOperationId,
          reusedExisting: true,
        }
      }
      throw new AdminUploadError(
        leaseCheck.asset.verificationStatus === 'MISMATCH' ? 'UPLOAD_INTEGRITY_MISMATCH' : 'UPLOAD_UNVERIFIED',
        422,
        'Upload Verification Failed',
        'Den tidigare uppladdade filen klarade inte verifieringen.',
        { retryable: false, outcome: 'definite_failure', uploadOperationId },
      )
    }
    if (leaseCheck.status === 'lost') {
      throw new AdminUploadError(
        'UPLOAD_OPERATION_IN_PROGRESS',
        409,
        'Conflict',
        'Uppladdningen togs över eller löpte ut under väntan. Försök igen.',
        { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
      )
    }
  }

  // 2. Write to the selected storage provider (NEVER silently fall back to local disk on remote error)
  let uploaded
  try {
    const supportsConditionalWrite = Boolean(provider.getCapabilities?.().supportsConditionalWrite)
    uploaded = await provider.upload({
      objectKey,
      data: input.data,
      contentType: finalContentType,
      originalFilename: originalName,
      uploadOperationId,
      ifNoneMatch: Boolean(uploadOperationId && supportsConditionalWrite),
    })
  } catch (uploadError: unknown) {
    if (uploadError instanceof AdminUploadError) {
      throw uploadError
    }
    if (uploadError instanceof StorageConditionalWriteConflictError && uploadOperationId && provider.headObject) {
      const concurrentHead = await provider.headObject(objectKey)
      if (concurrentHead) {
        try {
          return await handleRecoveredHead(concurrentHead)
        } catch (recErr: unknown) {
          if (recErr instanceof AdminUploadError) throw recErr
          if (recErr instanceof MediaUploadOperationConflictError) {
            throw new AdminUploadError(recErr.code, 409, 'Conflict', 'Uppladdnings-ID:t används redan för en annan fil eller användare.', {
              outcome: 'definite_failure',
              uploadOperationId,
            })
          }
          if (recErr instanceof MediaRegistryConfigError || recErr instanceof MediaRegistryStateError) {
            throw new AdminUploadError(recErr.code, 500, 'Media Registry Error', 'Medieregistret är inte korrekt konfigurerat.', {
              outcome: 'uncertain_completion',
              uploadOperationId,
            })
          }
          throw new AdminUploadError(
            'REGISTRY_PERSISTENCE_ERROR',
            503,
            'Service Unavailable',
            'Filen laddades upp men kunde inte registreras i databasen just nu. Försök igen.',
            { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
          )
        }
      }
      throw new AdminUploadError(
        'UPLOAD_OPERATION_IN_PROGRESS',
        409,
        'Conflict',
        'Uppladdningen pågår redan. Försök igen.',
        { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
      )
    }
    const outcome = classifyStorageFailure(uploadError)
    const definitePreWrite = isDefinitePreWriteStorageFailure(uploadError)

    // F32B1-06: Only release the PENDING_UPLOAD lease on definite pre-write failures.
    // On uncertain post-write outcomes (timeouts, resets, 502/503/504, ambiguous provider errors),
    // keep the lease intact until expiry so concurrent retries cannot start a duplicate write
    // while the remote operation may still be completing (recovery via headObject still works immediately).
    if (uploadOperationId) {
      if (definitePreWrite) {
        await releaseUploadOperationLease(options.db, uploadOperationId, acquiredAttemptToken, clock, env)
      } else {
        await markUploadOperationUncertain(options.db, uploadOperationId, acquiredAttemptToken, 'STORAGE_WRITE_UNCERTAIN', clock, env)
      }
    }
    if (uploadError instanceof BlobConfigError) {
      throw new AdminUploadError(
        uploadError.code,
        uploadError.statusCode,
        'Storage Misconfigured',
        'Vercel Blob Storage är felkonfigurerat.',
        { outcome: 'definite_failure', uploadOperationId },
      )
    }
    throw new AdminUploadError(
      outcome === 'uncertain_completion' ? 'STORAGE_WRITE_UNCERTAIN' : 'STORAGE_WRITE_FAILED',
      outcome === 'uncertain_completion' ? 503 : 502,
      outcome === 'uncertain_completion' ? 'Service Unavailable' : 'Bad Gateway',
      outcome === 'uncertain_completion'
        ? 'Uppladdningen avbröts med osäkert resultat. Försök igen med samma uppladdning.'
        : 'Filen kunde inte sparas i lagringstjänsten. Försök igen.',
      { retryable: outcome === 'uncertain_completion', outcome, uploadOperationId },
    )
  }

  // 3. Validate provider returned metadata agrees with uploaded payload
  if (uploaded.sizeBytes !== input.data.byteLength || uploaded.sha256 !== computedSha256) {
    throw new AdminUploadError(
      'UPLOAD_INTEGRITY_MISMATCH',
      502,
      'Upload Integrity Mismatch',
      'Lagringstjänsten returnerade avvikande filmetadata efter uppladdningen.',
      { outcome: 'uncertain_completion', uploadOperationId },
    )
  }

  if (options.afterStorageUpload) {
    await options.afterStorageUpload()
  }

  // F32B1-06: Before finalizing registry metadata, check whether a newer worker already
  // finalized the operation after our lease expired so we converge cleanly without clobbering.
  if (uploadOperationId && acquiredAttemptToken) {
    const postLeaseCheck = await verifyUploadOperationLeaseOwnership(
      options.db,
      uploadOperationId,
      acquiredAttemptToken,
      clock,
      env,
    )
    if (postLeaseCheck.status === 'already_completed' && postLeaseCheck.asset.verificationStatus === 'VERIFIED') {
      return {
        success: true,
        url: postLeaseCheck.asset.canonicalUrl,
        provider: postLeaseCheck.asset.storageProvider,
        storeNamespace: postLeaseCheck.asset.storeNamespace || undefined,
        objectKey: postLeaseCheck.asset.objectKey,
        contentType: postLeaseCheck.asset.contentType,
        extension: finalExtension,
        sizeBytes: postLeaseCheck.asset.sizeBytes ?? uploaded.sizeBytes,
        sha256: postLeaseCheck.asset.sha256 ?? uploaded.sha256,
        verificationStatus: 'VERIFIED',
        uploadOperationId,
        reusedExisting: true,
      }
    }
    if (postLeaseCheck.status === 'lost' && postLeaseCheck.reason === 'taken_over') {
      throw new AdminUploadError(
        'UPLOAD_OPERATION_IN_PROGRESS',
        409,
        'Conflict',
        'En annan uppladdningsprocess tog över uppladdningen efter tidsgränsen. Försök igen.',
        { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
      )
    }
  }

  // 4. Register verified asset in media registry (if available); on DB failure return retryable 503
  //    so a retry with the same uploadOperationId recovers via headObject without duplicating the object!
  try {
    if (await isMediaRegistryAvailable(options.db, env)) {
      await registerMediaAsset(
        options.db,
        {
          url: uploaded.publicUrl,
          storageProvider: resolvedProviderId,
          storeNamespace: uploaded.storeNamespace ?? resolvedNamespace,
          objectKey: uploaded.objectKey,
          originalFilename: originalName,
          contentType: uploaded.contentType,
          detectedMediaType: finalContentType,
          sizeBytes: uploaded.sizeBytes,
          sha256: uploaded.sha256,
          width: inspectedWidth,
          height: inspectedHeight,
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
  } catch (regErr: unknown) {
    if (regErr instanceof AdminUploadError) {
      throw regErr
    }
    if (regErr instanceof MediaRegistryConfigError || regErr instanceof MediaRegistryStateError) {
      throw new AdminUploadError(regErr.code, 500, 'Media Registry Error', 'Medieregistret är inte korrekt konfigurerat.', {
        outcome: 'uncertain_completion',
        uploadOperationId,
      })
    }
    if (regErr instanceof MediaUploadOperationConflictError) {
      throw new AdminUploadError(regErr.code, 409, 'Conflict', 'Uppladdnings-ID:t krockar med ett befintligt objekt.', {
        outcome: 'definite_failure',
        uploadOperationId,
      })
    }
    throw new AdminUploadError(
      'REGISTRY_PERSISTENCE_ERROR',
      503,
      'Service Unavailable',
      'Filen laddades upp men kunde inte registreras i databasen just nu. Försök igen.',
      { retryable: true, outcome: 'uncertain_completion', uploadOperationId },
    )
  }

  return {
    success: true,
    url: uploaded.publicUrl,
    provider: uploaded.provider,
    storeNamespace: uploaded.storeNamespace,
    objectKey: uploaded.objectKey,
    contentType: uploaded.contentType,
    extension: finalExtension,
    sizeBytes: uploaded.sizeBytes,
    sha256: uploaded.sha256,
    verificationStatus: 'VERIFIED',
    uploadOperationId,
    reusedExisting: false,
  }
}

export interface VerifyDirectUploadRequestInput {
  url: string
  contentType?: string
  sizeBytes?: number
  pathname?: string
  expectedSha256?: string
  uploadOperationId?: string
  ownerUserId?: string | null
}

export interface VerifyDirectUploadRequestOptions {
  db: DrizzleExecutor
  provider?: MediaStorageProvider
  fetchBuffer?: (url: string) => Promise<{ buffer: Buffer; contentType?: string }>
  env?: NodeJS.ProcessEnv
  clock?: ClockFn
}

/**
 * Authoritative handler for `/api/admin/media/verify-upload`:
 * - Verifies actual provider object metadata (`headObject`) and image binary bytes.
 * - Enforces upload-operation user/context binding when `uploadOperationId` is present.
 * - Persists `VERIFIED`, `UNVERIFIED`, or `MISMATCH` in `media_assets` (never deleting objects).
 * - Rejects `MISMATCH` and `UNVERIFIED` with HTTP 422 so unverified/mismatched assets cannot
 *   become active references.
 */
export async function handleVerifyDirectUpload(
  input: VerifyDirectUploadRequestInput,
  options: VerifyDirectUploadRequestOptions,
): Promise<{ success: true } & DirectUploadVerificationResult> {
  const env = options.env ?? process.env
  const clock = options.clock ?? (() => new Date())
  const uploadOperationId = normalizeUploadOperationId(input.uploadOperationId)

  // Check existing upload operation binding before mutating if uploadOperationId is provided (F32B-06)
  const resolvedInput = resolveMediaIdentity(input.url, env)
  const resolvedObjectKey = resolvedInput?.objectKey ? sanitizeObjectKey(resolvedInput.objectKey) : ''
  let existingOpAdminNote: string | null = null
  let expectedProviderFromOp: string | undefined
  let expectedStoreNamespaceFromOp: string | undefined

  if (uploadOperationId && (await isMediaRegistryAvailable(options.db, env))) {
    const opRows = await options.db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.uploadOperationId, uploadOperationId))
      .limit(1)
    if (opRows[0]) {
      const opRow = opRows[0]
      const existingBinding = parseUploadOperationNote(opRow.adminNote)
      assertUploadOperationBindingCompatible(
        existingBinding,
        {
          ownerUserId: input.ownerUserId,
          uploadContext: 'admin-direct',
        },
        uploadOperationId,
      )

      // Validate provider & store namespace match the reserved operation
      if (opRow.storageProvider && opRow.storageProvider !== 'memory') {
        expectedProviderFromOp = opRow.storageProvider
        if (resolvedInput?.storageProvider && resolvedInput.storageProvider !== opRow.storageProvider) {
          throw new MediaUploadOperationConflictError(
            `Upload operation "${uploadOperationId}" is bound to provider "${opRow.storageProvider}", not "${resolvedInput.storageProvider}".`,
          )
        }
      }
      if (opRow.storeNamespace) {
        expectedStoreNamespaceFromOp = opRow.storeNamespace
        if (
          resolvedInput?.storeNamespace
          && resolvedInput.storeNamespace.toLowerCase() !== opRow.storeNamespace.toLowerCase()
        ) {
          throw new MediaUploadOperationConflictError(
            `Upload operation "${uploadOperationId}" is bound to store "${opRow.storeNamespace}", not "${resolvedInput.storeNamespace}".`,
          )
        }
      }

      // Validate resulting objectKey matches reserved expectedPathname (accounting for random suffixes)
      if (existingBinding?.expectedPathname) {
        if (!resolvedObjectKey || !doesObjectKeyMatchExpectedDirectPathname(resolvedObjectKey, existingBinding.expectedPathname)) {
          throw new MediaUploadOperationConflictError(
            `Upload operation "${uploadOperationId}" is bound to pathname "${existingBinding.expectedPathname}", not "${resolvedObjectKey || input.url}".`,
          )
        }
      }

      // F32B1-05: If an authenticated Vercel Blob callback already confirmed a specific URL,
      // reject any verification attempt pointing at a different URL.
      if (existingBinding?.callbackConfirmedUrl && existingBinding.callbackConfirmedUrl !== input.url) {
        throw new MediaUploadOperationConflictError(
          `Upload operation "${uploadOperationId}" is already callback-confirmed to "${existingBinding.callbackConfirmedUrl}", not "${input.url}".`,
        )
      }

      // F32B1-05: When input.pathname is provided, it must match the resolved URL objectKey
      if (input.pathname && resolvedObjectKey && sanitizeObjectKey(input.pathname) !== resolvedObjectKey) {
        throw new MediaUploadOperationConflictError(
          `Reported pathname "${input.pathname}" does not match object URL key "${resolvedObjectKey}".`,
        )
      }

      // Reject conflicting replay if reservation is already bound to a different finalized object
      const isAlreadyBoundToFinalObject = !opRow.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)
      if (isAlreadyBoundToFinalObject) {
        const boundKey = sanitizeObjectKey(opRow.objectKey)
        if (
          (resolvedObjectKey && boundKey !== resolvedObjectKey)
          || opRow.canonicalUrl !== input.url
        ) {
          throw new MediaUploadOperationConflictError(
            `Upload operation "${uploadOperationId}" is already finalized to "${opRow.objectKey}" and cannot be rebound to "${resolvedObjectKey || input.url}".`,
          )
        }
      }

      existingOpAdminNote = opRow.adminNote
    }

    // Reject cross-operation substitution where target object already belongs to a DIFFERENT uploadOperationId
    if (resolvedInput && resolvedObjectKey) {
      const targetRows = await options.db
        .select({
          id: mediaAssets.id,
          uploadOperationId: mediaAssets.uploadOperationId,
        })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.storageProvider, resolvedInput.storageProvider),
            eq(mediaAssets.storeNamespace, resolvedInput.storeNamespace),
            eq(mediaAssets.objectKey, resolvedObjectKey),
          ),
        )
        .limit(1)
      if (
        targetRows[0]?.uploadOperationId
        && targetRows[0].uploadOperationId !== uploadOperationId
      ) {
        throw new MediaUploadOperationConflictError(
          `Object "${resolvedObjectKey}" is already bound to a different upload operation "${targetRows[0].uploadOperationId}".`,
        )
      }
    }
  }

  let provider = options.provider
  if (!provider) {
    try {
      provider = resolveStrictMediaStorageProvider(env)
    } catch (err: unknown) {
      if (err instanceof BlobConfigError && err.code === 'BLOB_NOT_CONFIGURED') {
        provider = undefined
      } else {
        throw err
      }
    }
  }

  const IMAGE_CORRUPT_CODES = new Set([
    'EMPTY_IMAGE',
    'UNSUPPORTED_IMAGE_FORMAT',
    'IMAGE_DECODE_FAILED',
    'INVALID_IMAGE_DIMENSIONS',
    'IMAGE_DIMENSIONS_EXCEEDED',
    'IMAGE_INTEGRITY_FAILED',
  ])

  let result: DirectUploadVerificationResult
  try {
    result = await verifyDirectUploadedObject(
      {
        url: input.url,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        pathname: input.pathname,
        expectedSha256: input.expectedSha256,
        expectedProvider: expectedProviderFromOp,
        expectedStoreNamespace: expectedStoreNamespaceFromOp,
        uploadOperationId,
      },
      {
        provider,
        fetchBuffer: options.fetchBuffer,
        env,
      },
    )
  } catch (err: unknown) {
    // Persist MISMATCH / REQUIRES_REVIEW when a direct-uploaded image fails binary integrity checks
    // so the corrupt object can never be silently activated later (and never auto-deleted).
    if (
      err instanceof DirectUploadValidationError
      && IMAGE_CORRUPT_CODES.has(err.code)
      && (await isMediaRegistryAvailable(options.db, env))
    ) {
      const existingBinding = parseUploadOperationNote(existingOpAdminNote)
      await registerMediaAsset(
        options.db,
        {
          url: input.url,
          contentType: input.contentType || 'application/octet-stream',
          sizeBytes: typeof input.sizeBytes === 'number' ? input.sizeBytes : null,
          verificationStatus: 'MISMATCH',
          lifecycleStatus: 'REQUIRES_REVIEW',
          uploadOperationId,
          adminNote: existingBinding
            ? serializeUploadOperationNote({ ...existingBinding, outcomeState: 'completed', lastErrorCode: err.code }, existingOpAdminNote)
            : undefined,
          env,
        },
        clock,
      )
    }
    throw err
  }

  if (await isMediaRegistryAvailable(options.db, env)) {
    const existingBinding = parseUploadOperationNote(existingOpAdminNote)
    const nextAdminNote = existingBinding
      ? serializeUploadOperationNote(
          {
            ...existingBinding,
            outcomeState: 'completed',
            lastErrorCode: result.mismatchDetected ? 'UPLOAD_INTEGRITY_MISMATCH' : null,
          },
          existingOpAdminNote,
        )
      : undefined

    await registerMediaAsset(
      options.db,
      {
        url: result.url,
        storageProvider: result.storageProvider,
        storeNamespace: result.storeNamespace,
        objectKey: result.objectKey,
        contentType: result.contentType,
        detectedMediaType: result.detectedFormat ? `image/${result.detectedFormat}` : result.contentType,
        sizeBytes: result.sizeBytes ?? null,
        sha256: result.sha256 ?? null,
        width: result.width ?? null,
        height: result.height ?? null,
        verificationStatus: result.verificationStatus,
        lifecycleStatus: result.recommendedLifecycleStatus,
        uploadOperationId,
        adminNote: nextAdminNote,
        env,
      },
      clock,
    )
  }

  // Prevent mismatched or insufficiently verified assets from becoming active references
  if (result.verificationStatus === 'MISMATCH') {
    throw new DirectUploadValidationError(
      'Den uppladdade filens metadata eller innehåll stämmer inte överens och kan inte aktiveras.',
      422,
      'UPLOAD_INTEGRITY_MISMATCH',
    )
  }
  if (result.verificationStatus === 'UNVERIFIED' || !result.verified) {
    throw new DirectUploadValidationError(
      'Den uppladdade filen kunde inte verifieras oberoende och kan inte aktiveras.',
      422,
      'UPLOAD_UNVERIFIED',
    )
  }

  return {
    success: true,
    ...result,
  }
}

export type AdminUploadOperationPhase =
  | 'storage_not_attempted'
  | 'storage_uncertain'
  | 'stored_awaiting_verification'
  | 'verified_awaiting_attachment'
  | 'failed'

export interface AdminUploadOperationStatusResponse {
  found: boolean
  uploadOperationId: string
  phase: AdminUploadOperationPhase
  url?: string
  pathname?: string
  contentType?: string
  sizeBytes?: number | null
  verificationStatus?: string
  lifecycleStatus?: string
  callbackConfirmed?: boolean
  retryable: boolean
}

/**
 * Authenticated read-only lookup for an admin upload operation's server-side state (F32B1-01).
 * Allows the client to recover a stored-but-unverified direct upload (e.g., when a signed
 * `blob.upload-completed` callback arrived before verification or after a lost client response)
 * or an already-verified upload without issuing a duplicate Blob upload.
 */
export async function getAdminUploadOperationStatus(
  input: {
    uploadOperationId: string
    ownerUserId?: string | null
  },
  options: {
    db: DrizzleExecutor
    env?: NodeJS.ProcessEnv
  },
): Promise<AdminUploadOperationStatusResponse> {
  const env = options.env ?? process.env
  const uploadOperationId = normalizeUploadOperationId(input.uploadOperationId)
  if (!uploadOperationId) {
    throw new DirectUploadValidationError(
      'uploadOperationId krävs.',
      400,
      'INVALID_UPLOAD_OPERATION_ID',
    )
  }

  if (!(await isMediaRegistryAvailable(options.db, env))) {
    return {
      found: false,
      uploadOperationId,
      phase: 'storage_uncertain',
      retryable: true,
    }
  }

  const rows = await options.db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.uploadOperationId, uploadOperationId))
    .limit(1)

  const row = rows[0]
  if (!row) {
    return {
      found: false,
      uploadOperationId,
      phase: 'storage_not_attempted',
      retryable: true,
    }
  }

  const binding = parseUploadOperationNote(row.adminNote)
  if (binding?.ownerUserId && binding.ownerUserId !== (input.ownerUserId ?? null)) {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" belongs to a different authenticated user.`,
    )
  }
  if (binding?.uploadContext && binding.uploadContext !== 'admin-direct' && binding.uploadContext !== 'admin-upload') {
    throw new MediaUploadOperationConflictError(
      `Upload operation "${uploadOperationId}" is bound to context "${binding.uploadContext}".`,
    )
  }

  const isPlaceholder = row.lifecycleStatus === 'PENDING_UPLOAD' || row.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)
  if (isPlaceholder) {
    return {
      found: true,
      uploadOperationId,
      phase: 'storage_uncertain',
      verificationStatus: row.verificationStatus,
      lifecycleStatus: row.lifecycleStatus,
      callbackConfirmed: false,
      retryable: true,
    }
  }

  if (row.verificationStatus === 'MISMATCH' || row.verificationStatus === 'MISSING') {
    return {
      found: true,
      uploadOperationId,
      phase: 'failed',
      url: row.canonicalUrl,
      pathname: row.objectKey,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      verificationStatus: row.verificationStatus,
      lifecycleStatus: row.lifecycleStatus,
      callbackConfirmed: Boolean(binding?.callbackConfirmedUrl),
      retryable: false,
    }
  }

  if (row.verificationStatus === 'VERIFIED') {
    return {
      found: true,
      uploadOperationId,
      phase: 'verified_awaiting_attachment',
      url: row.canonicalUrl,
      pathname: row.objectKey,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      verificationStatus: row.verificationStatus,
      lifecycleStatus: row.lifecycleStatus,
      callbackConfirmed: Boolean(binding?.callbackConfirmedUrl),
      retryable: false,
    }
  }

  // UPLOADED_UNVERIFIED (e.g. signed callback arrived before verify-upload completed)
  return {
    found: true,
    uploadOperationId,
    phase: 'stored_awaiting_verification',
    url: row.canonicalUrl,
    pathname: row.objectKey,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    verificationStatus: row.verificationStatus,
    lifecycleStatus: row.lifecycleStatus,
    callbackConfirmed: Boolean(binding?.callbackConfirmedUrl),
    retryable: true,
  }
}
