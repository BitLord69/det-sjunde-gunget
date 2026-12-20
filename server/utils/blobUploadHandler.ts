import type { IncomingMessage } from 'node:http'
import { and, eq } from 'drizzle-orm'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { mediaAssets } from '../db/schema'
import { BlobConfigError, requireProjectBlobConfig } from './blob'
import {
  ALLOWED_DIRECT_BLOB_CONTENT_TYPES,
  DirectUploadValidationError,
  validateDirectUploadPathname,
} from './directUploadPolicy'
import { sanitizeObjectKey } from './storage/types'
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
  doesObjectKeyMatchExpectedDirectPathname,
  normalizeUploadOperationId,
  parseUploadOperationNote,
  reserveOrRecoverUploadOperation,
  serializeUploadOperationNote,
} from './uploadOperations'

export const SUPPORTED_BLOB_UPLOAD_EVENT_TYPES = new Set([
  'blob.generate-client-token',
  'blob.upload-completed',
] as const)

const HEX_SIGNATURE_RE = /^[0-9a-fA-F]{16,256}$/

export class BlobUploadHandlerError extends Error {
  readonly statusCode: number
  readonly statusMessage: string
  readonly code: string

  constructor(code: string, statusCode: number, statusMessage: string, message: string) {
    super(message)
    this.name = 'BlobUploadHandlerError'
    this.code = code
    this.statusCode = statusCode
    this.statusMessage = statusMessage
  }
}

function readSingleHeaderCaseInsensitive(
  request: IncomingMessage | Request,
  headerName: string,
): { value: string; duplicate: boolean } {
  const lower = headerName.toLowerCase()
  if ('headers' in request && typeof (request.headers as Headers).get === 'function') {
    const val = ((request.headers as Headers).get(lower) || '').trim()
    return { value: val, duplicate: val.includes(',') }
  }
  const rawHeaders = (request as IncomingMessage).headers || {}
  const direct = rawHeaders[lower]
  if (Array.isArray(direct)) {
    return { value: (direct[0] || '').trim(), duplicate: direct.length > 1 }
  }
  if (typeof direct === 'string') {
    return { value: direct.trim(), duplicate: false }
  }
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return { value: (v[0] || '').trim(), duplicate: v.length > 1 }
      if (typeof v === 'string') return { value: v.trim(), duplicate: false }
    }
  }
  return { value: '', duplicate: false }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseTokenPayloadMeta(rawPayload: unknown): {
  uploadOperationId?: string
  safePathname?: string
  ownerUserId?: string | null
} {
  if (typeof rawPayload !== 'string' || !rawPayload.trim()) return {}
  try {
    const parsed = JSON.parse(rawPayload) as {
      uploadOperationId?: unknown
      safePathname?: unknown
      ownerUserId?: unknown
    }
    const uploadOperationId =
      typeof parsed?.uploadOperationId === 'string' && parsed.uploadOperationId.trim()
        ? normalizeUploadOperationId(parsed.uploadOperationId)
        : undefined
    const safePathname =
      typeof parsed?.safePathname === 'string' && parsed.safePathname.trim()
        ? sanitizeObjectKey(parsed.safePathname)
        : undefined
    const ownerUserId =
      typeof parsed?.ownerUserId === 'string' && parsed.ownerUserId.trim()
        ? parsed.ownerUserId
        : null
    return { uploadOperationId, safePathname, ownerUserId }
  } catch (err) {
    if (err instanceof DirectUploadValidationError) throw err
    return {}
  }
}

export interface ProcessVercelBlobUploadOptions {
  body: unknown
  request: IncomingMessage | Request
  requireAdminAuth: () => Promise<unknown>
  db: DrizzleExecutor
  env?: NodeJS.ProcessEnv
  clock?: ClockFn
}

/**
 * Authoritative handler for `/api/admin/blob-upload` supporting both:
 * 1. `blob.generate-client-token` — requires an authenticated CMS administrator session.
 * 2. `blob.upload-completed` — server-to-server Vercel Blob completion callback authenticated
 *    via `@vercel/blob/client`'s HMAC-SHA256 `x-vercel-signature` verification against the
 *    project-scoped Blob token (never requires administrator cookies, never trusts `body.type` alone).
 *
 * Security invariants:
 * - Uses `requireProjectBlobConfig(env)` so unrelated, malformed, or conflicting tokens fail closed.
 * - Rejects malformed bodies, unsupported event types, missing/malformed/invalid signatures,
 *   mismatched store hostnames, and disallowed pathnames/extensions.
 * - Preserves verified metadata, active relationships, and manual protection on repeated,
 *   concurrent, or delayed callbacks (idempotent zero-write updates when unchanged).
 * - Never includes token values or callback signatures in errors or diagnostics.
 */
export async function processVercelBlobUploadRequest(
  options: ProcessVercelBlobUploadOptions,
) {
  const env = options.env ?? process.env

  // 1. Validate request body envelope before touching credentials or SDK
  if (!isPlainRecord(options.body)) {
    throw new BlobUploadHandlerError(
      'INVALID_UPLOAD_REQUEST',
      400,
      'Bad Request',
      'Ogiltig förfrågan för Blob-uppladdning.',
    )
  }

  const eventType = options.body.type
  if (typeof eventType !== 'string' || !eventType.trim()) {
    throw new BlobUploadHandlerError(
      'INVALID_UPLOAD_REQUEST',
      400,
      'Bad Request',
      'Saknar händelsetyp för Blob-uppladdning.',
    )
  }

  if (eventType !== 'blob.generate-client-token' && eventType !== 'blob.upload-completed') {
    throw new BlobUploadHandlerError(
      'UNSUPPORTED_UPLOAD_EVENT',
      400,
      'Bad Request',
      'Händelsetypen för Blob-uppladdning stöds inte.',
    )
  }

  if (!isPlainRecord(options.body.payload)) {
    throw new BlobUploadHandlerError(
      'INVALID_UPLOAD_PAYLOAD',
      400,
      'Bad Request',
      'Ogiltig payload för Blob-uppladdning.',
    )
  }

  // 2. Enforce strict event-specific authentication BEFORE invoking SDK
  let adminAuthVerified = false
  let authenticatedAdminUserId: string | null = null
  if (eventType === 'blob.generate-client-token') {
    // Token issuance ALWAYS requires an authenticated CMS administrator (single verified call)
    const authResult = await options.requireAdminAuth()
    adminAuthVerified = true
    if (authResult && typeof authResult === 'object' && 'id' in authResult && typeof (authResult as { id?: unknown }).id === 'string') {
      authenticatedAdminUserId = (authResult as { id: string }).id
    }

    const pathname = options.body.payload.pathname
    if (typeof pathname !== 'string' || !pathname.trim()) {
      throw new BlobUploadHandlerError(
        'INVALID_PATHNAME',
        400,
        'Bad Request',
        'Filsökväg (pathname) krävs för direktuppladdning.',
      )
    }
  } else {
    // Completion callback MUST NOT trust `body.type` alone:
    // Require a single syntactically valid `x-vercel-signature` header before SDK HMAC verification.
    const { value: signature, duplicate: duplicateSignature } = readSingleHeaderCaseInsensitive(
      options.request,
      'x-vercel-signature',
    )
    if (!signature) {
      throw new BlobUploadHandlerError(
        'MISSING_CALLBACK_SIGNATURE',
        401,
        'Unauthorized',
        'Saknar signatur för uppladdningsbekräftelse.',
      )
    }
    if (duplicateSignature || signature.length % 2 !== 0 || !HEX_SIGNATURE_RE.test(signature)) {
      throw new BlobUploadHandlerError(
        'INVALID_CALLBACK_SIGNATURE',
        401,
        'Unauthorized',
        'Ogiltig signatur för uppladdningsbekräftelse.',
      )
    }

    const blobPayload = options.body.payload.blob
    if (!isPlainRecord(blobPayload) || typeof blobPayload.url !== 'string' || !blobPayload.url.trim()) {
      throw new BlobUploadHandlerError(
        'INVALID_CALLBACK_PAYLOAD',
        400,
        'Bad Request',
        'Ogiltig blob-information i uppladdningsbekräftelse.',
      )
    }
  }

  // 3. Resolve authoritative project-scoped Vercel Blob credentials (fail closed on missing/invalid/conflict)
  let blobConfig: ReturnType<typeof requireProjectBlobConfig>
  try {
    blobConfig = requireProjectBlobConfig(env)
  } catch (err) {
    if (err instanceof BlobConfigError) {
      throw new BlobUploadHandlerError(
        err.code,
        err.statusCode,
        err.code === 'BLOB_NOT_CONFIGURED' ? 'Blob Storage Not Configured' : 'Blob Storage Misconfigured',
        err.code === 'BLOB_NOT_CONFIGURED'
          ? 'Vercel Blob Storage är inte konfigurerat (projektets Blob-token saknas).'
          : 'Vercel Blob Storage är felkonfigurerat (ogiltig eller motstridig konfiguration).',
      )
    }
    throw err
  }

  // 4. Delegate to installed @vercel/blob/client SDK for token generation & HMAC-SHA256 verification
  let callbackAuthenticated = false
  try {
    const jsonResponse = await handleUpload({
      body: options.body as unknown as HandleUploadBody,
      request: options.request,
      token: blobConfig.token,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        // Defense-in-depth invariant: token issuance MUST have passed admin auth above
        // without issuing a redundant second database session lookup.
        if (!adminAuthVerified) {
          throw new BlobUploadHandlerError(
            'ADMIN_AUTH_REQUIRED',
            401,
            'Unauthorized',
            'Obehörig – vänligen logga in som administratör.',
          )
        }

        const validated = validateDirectUploadPathname(pathname)
        const { uploadOperationId } = parseTokenPayloadMeta(clientPayload)
        if (uploadOperationId) {
          const reserved = await reserveOrRecoverUploadOperation(
            options.db,
            {
              uploadOperationId,
              storageProvider: 'vercel-blob',
              storeNamespace: blobConfig.storeNamespace,
              binding: {
                ownerUserId: authenticatedAdminUserId,
                uploadContext: 'admin-direct',
                expectedPathname: validated.safePathname,
                outcomeState: 'pending',
              },
              env,
            },
            options.clock,
          )
          if (reserved.status === 'in_progress') {
            throw new BlobUploadHandlerError(
              'UPLOAD_OPERATION_IN_PROGRESS',
              409,
              'Conflict',
              'En uppladdning pågår redan. Vänta på bekräftelsen och försök sedan igen.',
            )
          }
          if (reserved.status === 'already_completed') {
            throw new BlobUploadHandlerError(
              'UPLOAD_OPERATION_ALREADY_COMPLETED',
              409,
              'Conflict',
              'Uppladdnings-ID:t har redan slutförts och kan inte användas för en ny direktuppladdning.',
            )
          }
        }
        const configuredCallbackBase = env.VERCEL_BLOB_CALLBACK_URL?.trim().replace(/\/+$/, '')
        const callbackUrl = configuredCallbackBase
          ? (configuredCallbackBase.endsWith('/api/admin/blob-upload')
              ? configuredCallbackBase
              : `${configuredCallbackBase}/api/admin/blob-upload`)
          : undefined

        return {
          maximumSizeInBytes: 50 * 1024 * 1024, // 50 MB
          allowedContentTypes: [...ALLOWED_DIRECT_BLOB_CONTENT_TYPES],
          addRandomSuffix: true,
          ...(callbackUrl ? { callbackUrl } : {}),
          tokenPayload: JSON.stringify({
            safePathname: validated.safePathname,
            isImage: validated.isImage,
            uploadOperationId: uploadOperationId || null,
            ownerUserId: authenticatedAdminUserId,
          }),
        }
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        // Reached ONLY after @vercel/blob/client cryptographically verifies x-vercel-signature (HMAC-SHA256)
        callbackAuthenticated = true
        if (!blob?.url || typeof blob.url !== 'string') {
          throw new BlobUploadHandlerError(
            'INVALID_CALLBACK_PAYLOAD',
            400,
            'Bad Request',
            'Saknar blob-URL i uppladdningsbekräftelse.',
          )
        }

        // Validate provider and store namespace match the active project-scoped Blob store
        let parsedUrl: URL
        try {
          parsedUrl = new URL(blob.url)
        } catch {
          throw new BlobUploadHandlerError(
            'INVALID_CALLBACK_PAYLOAD',
            400,
            'Bad Request',
            'Ogiltig blob-URL i uppladdningsbekräftelse.',
          )
        }
        if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname.toLowerCase() !== blobConfig.storeNamespace) {
          throw new BlobUploadHandlerError(
            'CALLBACK_STORE_MISMATCH',
            400,
            'Bad Request',
            'Uppladdningsbekräftelsen tillhör inte projektets konfigurerade Blob-store.',
          )
        }

        const resolved = resolveMediaIdentity(blob.url, env)
        if (
          !resolved
          || resolved.storageProvider !== 'vercel-blob'
          || resolved.storeNamespace !== blobConfig.storeNamespace
        ) {
          throw new BlobUploadHandlerError(
            'CALLBACK_STORE_MISMATCH',
            400,
            'Bad Request',
            'Uppladdningsbekräftelsen tillhör inte projektets konfigurerade Blob-store.',
          )
        }

        // Enforce pathname & extension policy on BOTH the resolved URL objectKey and reported pathname
        const validatedKey = validateDirectUploadPathname(resolved.objectKey)
        if (typeof blob.pathname === 'string' && blob.pathname.trim()) {
          const sanitizedReported = sanitizeObjectKey(blob.pathname)
          if (sanitizedReported !== validatedKey.safePathname) {
            throw new BlobUploadHandlerError(
              'CALLBACK_PATHNAME_MISMATCH',
              400,
              'Bad Request',
              'Uppladdningsbekräftelsens sökväg matchar inte objektets URL.',
            )
          }
        }

        const tokenMeta = parseTokenPayloadMeta(tokenPayload)
        if (
          tokenMeta.safePathname
          && !doesObjectKeyMatchExpectedDirectPathname(validatedKey.safePathname, tokenMeta.safePathname)
        ) {
          throw new BlobUploadHandlerError(
            'CALLBACK_PATHNAME_MISMATCH',
            400,
            'Bad Request',
            'Uppladdningsbekräftelsens sökväg matchar inte det reserverade filnamnet.',
          )
        }

        // Non-destructive, idempotent registry synchronization (preserves verified metadata,
        // active references, and manual protection on repeated/concurrent/delayed callbacks).
        if (!(await isMediaRegistryAvailable(options.db, env))) return

        const uploadOperationId = tokenMeta.uploadOperationId
        let nextAdminNote: string | undefined
        if (uploadOperationId) {
          const opRows = await options.db
            .select()
            .from(mediaAssets)
            .where(eq(mediaAssets.uploadOperationId, uploadOperationId))
            .limit(1)
          const opRow = opRows[0]
          if (opRow) {
            const existingBinding = parseUploadOperationNote(opRow.adminNote)
            if (existingBinding?.uploadContext && existingBinding.uploadContext !== 'admin-direct') {
              throw new MediaUploadOperationConflictError(
                `Upload operation "${uploadOperationId}" is bound to context "${existingBinding.uploadContext}", not "admin-direct".`,
              )
            }
            if (
              existingBinding?.ownerUserId
              && tokenMeta.ownerUserId
              && existingBinding.ownerUserId !== tokenMeta.ownerUserId
            ) {
              throw new MediaUploadOperationConflictError(
                `Upload operation "${uploadOperationId}" belongs to a different authenticated user.`,
              )
            }
            if (
              existingBinding?.expectedPathname
              && !doesObjectKeyMatchExpectedDirectPathname(validatedKey.safePathname, existingBinding.expectedPathname)
            ) {
              throw new MediaUploadOperationConflictError(
                `Upload callback object "${validatedKey.safePathname}" does not match reserved pathname "${existingBinding.expectedPathname}".`,
              )
            }
            if (
              opRow.storeNamespace
              && opRow.storeNamespace.toLowerCase() !== blobConfig.storeNamespace.toLowerCase()
            ) {
              throw new MediaUploadOperationConflictError(
                `Upload callback store "${blobConfig.storeNamespace}" does not match reserved store "${opRow.storeNamespace}".`,
              )
            }
            if (
              !opRow.objectKey.startsWith(PENDING_UPLOAD_KEY_PREFIX)
              && sanitizeObjectKey(opRow.objectKey) !== validatedKey.safePathname
            ) {
              throw new MediaUploadOperationConflictError(
                `Upload operation "${uploadOperationId}" is already bound to "${opRow.objectKey}".`,
              )
            }
            if (
              existingBinding?.callbackConfirmedUrl
              && existingBinding.callbackConfirmedUrl !== blob.url
            ) {
              throw new MediaUploadOperationConflictError(
                `Upload operation "${uploadOperationId}" is already callback-confirmed for a different URL.`,
              )
            }
            if (existingBinding) {
              const confirmedAt = (options.clock ?? (() => new Date()))().toISOString()
              nextAdminNote = serializeUploadOperationNote(
                {
                  ...existingBinding,
                  callbackConfirmedUrl: blob.url,
                  callbackConfirmedAt: existingBinding.callbackConfirmedAt || confirmedAt,
                  attemptToken: null,
                  leaseExpiresAt: null,
                },
                opRow.adminNote,
              )
            }
          }

          const targetRows = await options.db
            .select({ uploadOperationId: mediaAssets.uploadOperationId })
            .from(mediaAssets)
            .where(
              and(
                eq(mediaAssets.storageProvider, 'vercel-blob'),
                eq(mediaAssets.storeNamespace, blobConfig.storeNamespace),
                eq(mediaAssets.objectKey, validatedKey.safePathname),
              ),
            )
            .limit(1)
          if (targetRows[0]?.uploadOperationId && targetRows[0].uploadOperationId !== uploadOperationId) {
            throw new MediaUploadOperationConflictError(
              `Object "${validatedKey.safePathname}" is already bound to a different upload operation.`,
            )
          }
        }

        await registerMediaAsset(
          options.db,
          {
            url: blob.url,
            storageProvider: 'vercel-blob',
            storeNamespace: blobConfig.storeNamespace,
            objectKey: resolved.objectKey,
            contentType: blob.contentType || 'application/octet-stream',
            verificationStatus: 'UNVERIFIED',
            lifecycleStatus: 'UPLOADED_UNVERIFIED',
            uploadOperationId,
            adminNote: nextAdminNote,
            env,
          },
          options.clock,
        )
      },
    })

    return jsonResponse
  } catch (error: unknown) {
    if (error instanceof BlobUploadHandlerError) {
      throw error
    }
    if (error instanceof DirectUploadValidationError) {
      throw error
    }
    if (error instanceof BlobConfigError) {
      throw new BlobUploadHandlerError(
        error.code,
        error.statusCode,
        error.code === 'BLOB_NOT_CONFIGURED' ? 'Blob Storage Not Configured' : 'Blob Storage Misconfigured',
        error.code === 'BLOB_NOT_CONFIGURED'
          ? 'Vercel Blob Storage är inte konfigurerat (projektets Blob-token saknas).'
          : 'Vercel Blob Storage är felkonfigurerat (ogiltig eller motstridig konfiguration).',
      )
    }
    if (error instanceof MediaUploadOperationConflictError) {
      throw new BlobUploadHandlerError(
        error.code,
        409,
        'Conflict',
        'Uppladdnings-ID:t används redan för en annan fil eller användare.',
      )
    }
    if (error instanceof MediaRegistryConfigError || error instanceof MediaRegistryStateError) {
      throw new BlobUploadHandlerError(
        error.code,
        500,
        'Media Registry Configuration Error',
        'Medieregistret är inte korrekt konfigurerat för att ta emot uppladdningsbekräftelsen.',
      )
    }
    // Preserve HTTP auth errors thrown by requireAdminAuth (e.g., 401/403 from h3 createError)
    const errObj = error as { statusCode?: number; statusMessage?: string; message?: string; name?: string }
    if (errObj && (errObj.statusCode === 401 || errObj.statusCode === 403)) {
      throw error
    }

    const msg = typeof errObj?.message === 'string' ? errObj.message : ''

    // Signature/authentication classification ONLY applies before `onUploadCompleted` runs.
    // Unrelated RangeErrors or persistence failures inside `onUploadCompleted` MUST NEVER become 401.
    if (eventType === 'blob.upload-completed' && !callbackAuthenticated) {
      if (/Missing callback signature/i.test(msg)) {
        throw new BlobUploadHandlerError(
          'MISSING_CALLBACK_SIGNATURE',
          401,
          'Unauthorized',
          'Saknar signatur för uppladdningsbekräftelse.',
        )
      }
      if (
        /Invalid callback signature/i.test(msg)
        || (error instanceof RangeError && /same byte length|timingSafeEqual/i.test(msg))
      ) {
        throw new BlobUploadHandlerError(
          'INVALID_CALLBACK_SIGNATURE',
          401,
          'Unauthorized',
          'Ogiltig signatur för uppladdningsbekräftelse.',
        )
      }
    }

    if (/Invalid event type/i.test(msg)) {
      throw new BlobUploadHandlerError(
        'UNSUPPORTED_UPLOAD_EVENT',
        400,
        'Bad Request',
        'Händelsetypen för Blob-uppladdning stöds inte.',
      )
    }

    // Authenticated completion callback operational/persistence failure -> retryable 503
    if (eventType === 'blob.upload-completed' && callbackAuthenticated) {
      throw new BlobUploadHandlerError(
        'CALLBACK_PERSISTENCE_ERROR',
        503,
        'Service Unavailable',
        'Kunde inte spara uppladdningsbekräftelsen just nu. Försök igen.',
      )
    }

    // Unexpected operational error (never misclassify as 400 Bad Request)
    const explicitStatus = errObj?.statusCode
    if (explicitStatus && explicitStatus >= 400 && explicitStatus < 600) {
      throw new BlobUploadHandlerError(
        'BLOB_UPLOAD_ERROR',
        explicitStatus,
        explicitStatus >= 500 ? 'Internal Server Error' : 'Upload Error',
        'Kunde inte hantera Vercel Blob-uppladdning.',
      )
    }

    throw new BlobUploadHandlerError(
      'BLOB_UPLOAD_ERROR',
      500,
      'Internal Server Error',
      'Ett oväntat serverfel uppstod vid hantering av Vercel Blob-uppladdning.',
    )
  }
}
