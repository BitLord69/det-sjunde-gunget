import path from 'node:path'
import {
  ADMIN_UPLOAD_POLICY,
  computeSha256Hex,
  isTrustedMediaUrl,
  sanitizeObjectKey,
  validateStorageFile,
  type MediaStorageProvider,
  type StorageObjectHead,
} from './storage/index'
import { ImageIntegrityError, inspectImageBuffer } from './imageIntegrity'
import { resolveMediaIdentity } from './media/resolver'

export const ALLOWED_DIRECT_BLOB_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/flac',
  'audio/webm',
  'audio/opus',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'application/pdf',
] as const

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'])
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.webm', '.opus'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm'])
const PDF_EXTENSIONS = new Set(['.pdf'])

export class DirectUploadValidationError extends Error {
  statusCode: number
  code: string

  constructor(message: string, statusCode = 400, code = 'DIRECT_UPLOAD_VALIDATION_ERROR') {
    super(message)
    this.name = 'DirectUploadValidationError'
    this.statusCode = statusCode
    this.code = code
  }
}

/**
 * Validates the target pathname requested during direct browser-to-Blob token generation.
 * Enforces identical extension & path-containment rules as the server-side fallback route
 * so direct uploads cannot bypass ADMIN_UPLOAD_POLICY.
 */
export function validateDirectUploadPathname(pathname: string): {
  safePathname: string
  extension: string
  isImage: boolean
} {
  const trimmed = (pathname || '').trim()
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) {
    throw new DirectUploadValidationError('Ogiltig filsökväg för direktuppladdning.', 400, 'INVALID_PATHNAME')
  }

  const safePathname = sanitizeObjectKey(trimmed)
  if (!safePathname || !safePathname.startsWith('media/')) {
    throw new DirectUploadValidationError('Direktuppladdningar måste sparas under media/.', 400, 'INVALID_NAMESPACE')
  }

  const filename = path.basename(safePathname)
  const validation = validateStorageFile(filename, undefined, 1, ADMIN_UPLOAD_POLICY)
  if (!validation.valid) {
    throw new DirectUploadValidationError(
      `Filtypen "${validation.cleanExtension || 'okänd'}" är inte tillåten för direktuppladdning.`,
      415,
      'UNSUPPORTED_MEDIA_TYPE',
    )
  }

  return {
    safePathname,
    extension: validation.cleanExtension,
    isImage: IMAGE_EXTENSIONS.has(validation.cleanExtension),
  }
}

export interface DirectUploadVerificationInput {
  url: string
  /** Client-reported MIME type (treated as an expectation ONLY, never independently verified) */
  contentType?: string
  /** Client-reported byte size (treated as an expectation ONLY, never independently verified) */
  sizeBytes?: number
  /** Client-reported pathname (treated as an expectation ONLY, cross-checked against URL & provider head) */
  pathname?: string
  /** Optional expected SHA-256 hex digest */
  expectedSha256?: string
  /** Optional expected storage provider ID or store namespace */
  expectedProvider?: string
  expectedStoreNamespace?: string
  uploadOperationId?: string
}

export type DirectUploadVerificationOutcome = 'VERIFIED' | 'UNVERIFIED' | 'MISMATCH'

export interface DirectUploadVerificationResult {
  verified: boolean
  verificationStatus: DirectUploadVerificationOutcome
  recommendedLifecycleStatus: 'PENDING_ATTACHMENT' | 'UPLOADED_UNVERIFIED' | 'REQUIRES_REVIEW'
  verificationMethod: 'binary_and_provider_head' | 'binary_inspection' | 'provider_head_metadata' | 'none'
  url: string
  storageProvider?: string
  storeNamespace?: string
  objectKey?: string
  contentType: string
  detectedFormat?: string
  width?: number
  height?: number
  sizeBytes?: number
  sha256?: string
  mismatchDetected: boolean
  mismatchReasons: string[]
  reason?: string
}

function normalizeMime(raw?: string | null): string {
  return (raw || '').toLowerCase().split(';')[0]?.trim() || ''
}

function extensionsEquivalent(a: string, b: string): boolean {
  const normA = a === '.jpeg' ? '.jpg' : a
  const normB = b === '.jpeg' ? '.jpg' : b
  return normA === normB
}

function isMimeCompatibleWithExtension(mime: string, ext: string): boolean {
  if (!mime || mime === 'application/octet-stream') return false
  if (IMAGE_EXTENSIONS.has(ext)) {
    if (ext === '.jpg' || ext === '.jpeg') return mime === 'image/jpeg'
    if (ext === '.png') return mime === 'image/png'
    if (ext === '.webp') return mime === 'image/webp'
    if (ext === '.gif') return mime === 'image/gif'
    if (ext === '.avif') return mime === 'image/avif'
    return false
  }
  if (AUDIO_EXTENSIONS.has(ext)) {
    return mime.startsWith('audio/') || (ext === '.webm' && mime === 'video/webm')
  }
  if (VIDEO_EXTENSIONS.has(ext)) {
    return mime.startsWith('video/')
  }
  if (PDF_EXTENSIONS.has(ext)) {
    return mime === 'application/pdf'
  }
  return false
}

/**
 * Verifies a completed direct-uploaded object with strict integrity guarantees:
 * - Rejects untrusted URLs (SSRF protection).
 * - Queries actual provider object metadata (`provider.headObject`) wherever supported.
 * - Never treats client-supplied metadata (`input.contentType`, `input.sizeBytes`, `input.pathname`)
 *   as independently verified.
 * - Compares expected vs actual size, MIME type, pathname/objectKey, provider/store identity, and SHA-256.
 * - Produces explicit `VERIFIED`, `UNVERIFIED`, or `MISMATCH` outcomes:
 *   - `VERIFIED`: independently confirmed via binary inspection (images) and/or provider `headObject` (non-images).
 *   - `UNVERIFIED`: independent verification evidence unavailable (never marked `verified: true` or active).
 *   - `MISMATCH`: independently inspected metadata or bytes contradict expectations/policy (`verified: false`, `REQUIRES_REVIEW`).
 * - Never calls storage `delete()`.
 */
export async function verifyDirectUploadedObject(
  input: DirectUploadVerificationInput,
  options: {
    provider?: MediaStorageProvider
    fetchBuffer?: (url: string) => Promise<{ buffer: Buffer; contentType?: string }>
    env?: NodeJS.ProcessEnv
  } = {},
): Promise<DirectUploadVerificationResult> {
  const rawUrl = (input.url || '').trim()
  const isIsolatedE2eUrl = rawUrl.startsWith('/api/e2e-media/') || rawUrl.startsWith('/media/uploads/')
  if (!isIsolatedE2eUrl && !isTrustedMediaUrl(rawUrl, options.env)) {
    throw new DirectUploadValidationError(
      'Uppladdnings-URL:en tillhör inte en betrodd lagringsdomän.',
      400,
      'UNTRUSTED_MEDIA_URL',
    )
  }

  const resolved = resolveMediaIdentity(rawUrl, options.env)
  const urlObjectKey = resolved?.objectKey ? sanitizeObjectKey(resolved.objectKey) : sanitizeObjectKey(rawUrl.split('?')[0] || '')
  const claimedPathname = input.pathname ? sanitizeObjectKey(input.pathname) : ''
  const claimedExt = path.extname(urlObjectKey || claimedPathname).toLowerCase()
  const claimedMime = normalizeMime(input.contentType)
  const isImage = IMAGE_EXTENSIONS.has(claimedExt) || claimedMime.startsWith('image/')

  const mismatchReasons: string[] = []

  // Cross-check client-reported pathname against actual URL objectKey
  if (claimedPathname && urlObjectKey && claimedPathname !== urlObjectKey) {
    mismatchReasons.push(`pathname mismatch (expected "${claimedPathname}", URL key "${urlObjectKey}")`)
  }

  // Cross-check expected provider/storeNamespace against resolved URL identity
  if (input.expectedStoreNamespace && resolved?.storeNamespace && resolved.storeNamespace !== input.expectedStoreNamespace) {
    mismatchReasons.push(`store namespace mismatch (expected "${input.expectedStoreNamespace}", got "${resolved.storeNamespace}")`)
  }
  if (
    input.expectedProvider
    && resolved?.storageProvider
    && input.expectedProvider !== 'memory'
    && resolved.storageProvider !== input.expectedProvider
  ) {
    mismatchReasons.push(`storage provider mismatch (expected "${input.expectedProvider}", got "${resolved.storageProvider}")`)
  }

  // 1. Validate actual provider object metadata wherever supported via headObject()
  let head: StorageObjectHead | null = null
  const providerSupportsHead = Boolean(options.provider?.headObject && (options.provider.getCapabilities?.().supportsHeadObject ?? true))
  if (providerSupportsHead && options.provider?.headObject) {
    head = await options.provider.headObject(rawUrl)
    if (!head) {
      throw new DirectUploadValidationError(
        'Det uppladdade objektet hittades inte i lagringstjänsten.',
        404,
        'UPLOAD_OBJECT_NOT_FOUND',
      )
    }

    const headKey = sanitizeObjectKey(head.objectKey)
    if (urlObjectKey && headKey && headKey !== urlObjectKey) {
      mismatchReasons.push(`provider objectKey mismatch (URL "${urlObjectKey}", provider "${headKey}")`)
    }
    if (claimedPathname && headKey && headKey !== claimedPathname) {
      mismatchReasons.push(`provider pathname mismatch (expected "${claimedPathname}", provider "${headKey}")`)
    }
    if (
      resolved?.storeNamespace
      && head.storeNamespace
      && head.storeNamespace.toLowerCase() !== resolved.storeNamespace.toLowerCase()
    ) {
      mismatchReasons.push(`provider storeNamespace mismatch (URL "${resolved.storeNamespace}", provider "${head.storeNamespace}")`)
    }
    if (head.sizeBytes <= 0) {
      mismatchReasons.push('provider reported empty object (0 bytes)')
    } else if (head.sizeBytes > ADMIN_UPLOAD_POLICY.maxSizeBytes) {
      throw new DirectUploadValidationError('Filen överskrider tillåten storlek.', 413, 'IMAGE_TOO_LARGE')
    }
    if (typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && head.sizeBytes !== input.sizeBytes) {
      mismatchReasons.push(`size mismatch (expected ${input.sizeBytes} bytes, provider reported ${head.sizeBytes} bytes)`)
    }

    const headMime = normalizeMime(head.contentType)
    const headValidation = validateStorageFile(path.basename(headKey || urlObjectKey), headMime || undefined, Math.max(1, head.sizeBytes), ADMIN_UPLOAD_POLICY)
    if (!headValidation.valid) {
      mismatchReasons.push(`provider metadata violates upload policy (mime="${headMime || 'unknown'}", ext="${headValidation.cleanExtension || 'none'}")`)
    } else if (headMime && headMime !== 'application/octet-stream' && claimedExt && !isMimeCompatibleWithExtension(headMime, claimedExt)) {
      mismatchReasons.push(`provider MIME "${headMime}" does not match extension "${claimedExt}"`)
    }
    if (
      claimedMime
      && claimedMime !== 'application/octet-stream'
      && headMime
      && headMime !== 'application/octet-stream'
      && headMime !== claimedMime
    ) {
      mismatchReasons.push(`MIME mismatch (claimed "${claimedMime}", provider reported "${headMime}")`)
    }
    if (input.expectedSha256 && head.sha256 && head.sha256.toLowerCase() !== input.expectedSha256.toLowerCase()) {
      mismatchReasons.push('SHA-256 mismatch against provider headObject checksum')
    }
  }

  // 2. Non-image media (audio/video/PDF): verify using provider headObject metadata (never trust client metadata alone)
  if (!isImage) {
    if (!head) {
      if (mismatchReasons.length > 0) {
        return {
          verified: false,
          verificationStatus: 'MISMATCH',
          recommendedLifecycleStatus: 'REQUIRES_REVIEW',
          verificationMethod: 'none',
          url: rawUrl,
          storageProvider: resolved?.storageProvider,
          storeNamespace: resolved?.storeNamespace,
          objectKey: urlObjectKey || undefined,
          contentType: claimedMime || 'application/octet-stream',
          sizeBytes: undefined,
          mismatchDetected: true,
          mismatchReasons,
          reason: `Metadata mismatch detected: ${mismatchReasons.join('; ')}`,
        }
      }
      return {
        verified: false,
        verificationStatus: 'UNVERIFIED',
        recommendedLifecycleStatus: 'UPLOADED_UNVERIFIED',
        verificationMethod: 'none',
        url: rawUrl,
        storageProvider: resolved?.storageProvider,
        storeNamespace: resolved?.storeNamespace,
        objectKey: urlObjectKey || undefined,
        contentType: claimedMime || 'application/octet-stream',
        sizeBytes: undefined, // Never report unverified client size as verified
        mismatchDetected: false,
        mismatchReasons: [],
        reason: 'Provider metadata verification unavailable (headObject not supported or not provided); client-supplied metadata is not independently verified.',
      }
    }

    const actualContentType = normalizeMime(head.contentType) || 'application/octet-stream'
    if (mismatchReasons.length > 0) {
      return {
        verified: false,
        verificationStatus: 'MISMATCH',
        recommendedLifecycleStatus: 'REQUIRES_REVIEW',
        verificationMethod: 'provider_head_metadata',
        url: rawUrl,
        storageProvider: head.provider || resolved?.storageProvider,
        storeNamespace: head.storeNamespace || resolved?.storeNamespace,
        objectKey: sanitizeObjectKey(head.objectKey) || urlObjectKey || undefined,
        contentType: actualContentType,
        sizeBytes: head.sizeBytes,
        sha256: head.sha256,
        mismatchDetected: true,
        mismatchReasons,
        reason: `Metadata mismatch detected: ${mismatchReasons.join('; ')}`,
      }
    }

    return {
      verified: true,
      verificationStatus: 'VERIFIED',
      recommendedLifecycleStatus: 'PENDING_ATTACHMENT',
      verificationMethod: 'provider_head_metadata',
      url: rawUrl,
      storageProvider: resolved?.storageProvider || head.provider,
      storeNamespace: resolved?.storeNamespace || head.storeNamespace,
      objectKey: sanitizeObjectKey(head.objectKey) || urlObjectKey || undefined,
      contentType: actualContentType,
      sizeBytes: head.sizeBytes,
      sha256: head.sha256,
      mismatchDetected: false,
      mismatchReasons: [],
    }
  }

  // 3. Image media: requires actual binary magic-byte + Sharp decode inspection
  if (!options.fetchBuffer) {
    if (mismatchReasons.length > 0) {
      return {
        verified: false,
        verificationStatus: 'MISMATCH',
        recommendedLifecycleStatus: 'REQUIRES_REVIEW',
        verificationMethod: head ? 'provider_head_metadata' : 'none',
        url: rawUrl,
        storageProvider: head?.provider || resolved?.storageProvider,
        storeNamespace: head?.storeNamespace || resolved?.storeNamespace,
        objectKey: head ? sanitizeObjectKey(head.objectKey) : (urlObjectKey || undefined),
        contentType: normalizeMime(head?.contentType) || claimedMime || 'application/octet-stream',
        sizeBytes: head?.sizeBytes,
        sha256: head?.sha256,
        mismatchDetected: true,
        mismatchReasons,
        reason: `Metadata mismatch detected before binary fetch: ${mismatchReasons.join('; ')}`,
      }
    }
    return {
      verified: false,
      verificationStatus: 'UNVERIFIED',
      recommendedLifecycleStatus: 'UPLOADED_UNVERIFIED',
      verificationMethod: head ? 'provider_head_metadata' : 'none',
      url: rawUrl,
      storageProvider: head?.provider || resolved?.storageProvider,
      storeNamespace: head?.storeNamespace || resolved?.storeNamespace,
      objectKey: head ? sanitizeObjectKey(head.objectKey) : (urlObjectKey || undefined),
      contentType: normalizeMime(head?.contentType) || claimedMime || 'image/jpeg',
      sizeBytes: head?.sizeBytes,
      sha256: head?.sha256,
      mismatchDetected: false,
      mismatchReasons: [],
      reason: 'Binary image verification deferred (no remote fetcher provided).',
    }
  }

  const fetched = await options.fetchBuffer(rawUrl)
  const actualSha256 = computeSha256Hex(fetched.buffer)
  let inspected
  try {
    inspected = await inspectImageBuffer(fetched.buffer, {
      maxBytes: ADMIN_UPLOAD_POLICY.maxSizeBytes,
    })
  } catch (err) {
    if (err instanceof ImageIntegrityError) {
      throw new DirectUploadValidationError(err.message, err.statusCode, err.code)
    }
    throw new DirectUploadValidationError(
      'Den uppladdade bilden klarade inte integritetskontrollen.',
      422,
      'IMAGE_INTEGRITY_FAILED',
    )
  }

  // Compare binary-inspected facts against pathname, HTTP headers, provider headObject, and expectations
  if (claimedExt && !extensionsEquivalent(inspected.extension, claimedExt)) {
    mismatchReasons.push(`extension mismatch (pathname "${claimedExt}", actual binary "${inspected.extension}")`)
  }
  if (claimedMime && claimedMime !== 'application/octet-stream' && claimedMime !== inspected.contentType) {
    mismatchReasons.push(`claimed MIME "${claimedMime}" contradicts actual binary "${inspected.contentType}"`)
  }
  const fetchedMime = normalizeMime(fetched.contentType)
  if (fetchedMime && fetchedMime !== 'application/octet-stream' && fetchedMime !== inspected.contentType) {
    mismatchReasons.push(`response Content-Type "${fetchedMime}" contradicts actual binary "${inspected.contentType}"`)
  }
  if (head) {
    if (head.sizeBytes !== inspected.sizeBytes) {
      mismatchReasons.push(`provider head size (${head.sizeBytes}) contradicts fetched bytes (${inspected.sizeBytes})`)
    }
    const headMime = normalizeMime(head.contentType)
    if (headMime && headMime !== 'application/octet-stream' && headMime !== inspected.contentType) {
      mismatchReasons.push(`provider head MIME "${headMime}" contradicts actual binary "${inspected.contentType}"`)
    }
    if (head.sha256 && head.sha256.toLowerCase() !== actualSha256.toLowerCase()) {
      mismatchReasons.push('provider head SHA-256 contradicts fetched bytes SHA-256')
    }
  }
  if (typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) && inspected.sizeBytes !== input.sizeBytes) {
    mismatchReasons.push(`expected size (${input.sizeBytes}) contradicts actual bytes (${inspected.sizeBytes})`)
  }
  if (input.expectedSha256 && input.expectedSha256.toLowerCase() !== actualSha256.toLowerCase()) {
    mismatchReasons.push('expected SHA-256 contradicts actual bytes SHA-256')
  }

  const mismatchDetected = mismatchReasons.length > 0
  return {
    verified: !mismatchDetected,
    verificationStatus: mismatchDetected ? 'MISMATCH' : 'VERIFIED',
    recommendedLifecycleStatus: mismatchDetected ? 'REQUIRES_REVIEW' : 'PENDING_ATTACHMENT',
    verificationMethod: head ? 'binary_and_provider_head' : 'binary_inspection',
    url: rawUrl,
    storageProvider: resolved?.storageProvider || head?.provider,
    storeNamespace: resolved?.storeNamespace || head?.storeNamespace,
    objectKey: head ? sanitizeObjectKey(head.objectKey) : (urlObjectKey || undefined),
    contentType: inspected.contentType,
    detectedFormat: inspected.format,
    width: inspected.width,
    height: inspected.height,
    sizeBytes: inspected.sizeBytes,
    sha256: actualSha256,
    mismatchDetected,
    mismatchReasons,
    ...(mismatchDetected ? { reason: `Image integrity mismatch: ${mismatchReasons.join('; ')}` } : {}),
  }
}
