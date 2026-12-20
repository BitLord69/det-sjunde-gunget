import { createHash } from 'node:crypto'
import path from 'node:path'

export type StorageProviderId = 'local' | 'vercel-blob' | 'memory' | (string & {})

export interface StorageUploadInput {
  /** Logical key/path within the storage namespace (e.g. "media/179...-abc.jpg") */
  objectKey: string
  /** Binary payload to persist */
  data: Buffer
  /** Validated MIME type */
  contentType: string
  /** Original client filename (metadata only; never trusted as a raw filesystem path) */
  originalFilename?: string
  /** Optional cache-control header hint for remote object stores / CDNs */
  cacheControl?: string
  /** Optional idempotent upload operation identifier */
  uploadOperationId?: string
  /** Optional conditional-write guard (create-only when provider supports conditional writes) */
  ifNoneMatch?: boolean
}

export class StorageConditionalWriteConflictError extends Error {
  readonly statusCode = 412
  readonly code = 'STORAGE_OBJECT_ALREADY_EXISTS'

  constructor(objectKey: string) {
    super(`Storage object "${objectKey}" already exists (conditional write precondition failed).`)
    this.name = 'StorageConditionalWriteConflictError'
  }
}

export interface StorageObjectMetadata {
  objectKey: string
  publicUrl: string
  provider: StorageProviderId
  storeNamespace?: string
  contentType: string
  sizeBytes: number
  sha256: string
  uploadedAt: string
  originalFilename?: string
  uploadOperationId?: string
}

export interface StorageObjectHead {
  objectKey: string
  publicUrl: string
  provider: StorageProviderId
  storeNamespace?: string
  contentType: string
  sizeBytes: number
  uploadedAt?: string
  etag?: string
  sha256?: string
}

export interface StorageListOptions {
  prefix?: string
  cursor?: string
  limit?: number
}

export interface StorageListPage {
  objects: StorageObjectHead[]
  nextCursor: string | null
  hasMore: boolean
  complete: boolean
}

export interface StorageProviderCapabilities {
  supportsDirectClientUpload: boolean
  supportsHeadObject: boolean
  supportsListObjects: boolean
  supportsConditionalWrite: boolean
  supportsSha256OnHead: boolean
  isLocalOnly: boolean
}

export interface StorageHealthStatus {
  ok: boolean
  provider: StorageProviderId
  reason?: string
}

export interface StorageInventoryScope {
  storageProvider: StorageProviderId
  storeNamespace: string | null
}

/**
 * Provider-independent media storage contract.
 * Keeps application routes decoupled from any specific cloud storage vendor
 * while preserving full compatibility with existing Vercel Blob references
 * and local filesystem development/testing.
 */
export interface MediaStorageProvider {
  readonly providerId: StorageProviderId
  isAvailable(): boolean
  upload(input: StorageUploadInput): Promise<StorageObjectMetadata>
  delete(objectKeyOrUrl: string): Promise<void>
  getPublicUrl(objectKey: string): string
  headObject?(objectKeyOrUrl: string): Promise<StorageObjectHead | null>
  listObjects?(options?: StorageListOptions): Promise<StorageListPage>
  getCapabilities?(): StorageProviderCapabilities
  getInventoryScope?(env?: NodeJS.ProcessEnv): StorageInventoryScope
  healthCheck?(): Promise<StorageHealthStatus>
}

export interface StorageFileValidationPolicy {
  maxSizeBytes: number
  allowedExtensions: ReadonlySet<string>
  allowedMimePrefixes?: readonly string[]
  allowedExactMimes?: ReadonlySet<string>
  blockedMimes?: ReadonlySet<string>
}

export interface StorageFileValidationResult {
  valid: boolean
  cleanExtension: string
  normalizedMime: string
  reason?: 'empty' | 'too_large' | 'invalid_type'
}

export const ADMIN_UPLOAD_POLICY: StorageFileValidationPolicy = {
  maxSizeBytes: 50 * 1024 * 1024, // 50 MB
  allowedExtensions: new Set([
    '.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif',
    '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.webm', '.opus',
    '.mp4', '.mov',
    '.pdf',
  ]),
  allowedMimePrefixes: ['image/', 'audio/', 'video/'],
  allowedExactMimes: new Set(['application/pdf', 'application/octet-stream']),
  blockedMimes: new Set(['image/svg+xml', 'text/html', 'application/javascript', 'text/javascript']),
}

export const FAN_UPLOAD_POLICY: StorageFileValidationPolicy = {
  maxSizeBytes: 10 * 1024 * 1024, // 10 MB
  allowedExtensions: new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif']),
  allowedExactMimes: new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  blockedMimes: new Set(['image/svg+xml', 'text/html', 'application/javascript', 'text/javascript']),
}

export function computeSha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function validateStorageFile(
  filename: string,
  mimeType: string | undefined,
  sizeBytes: number,
  policy: StorageFileValidationPolicy,
): StorageFileValidationResult {
  const rawExt = path.extname(filename || '').toLowerCase()
  const cleanExtension = rawExt.replace(/[^a-z0-9.]/g, '')
  const normalizedMime = (mimeType || '').toLowerCase().split(';')[0]?.trim() || ''

  if (sizeBytes <= 0) {
    return { valid: false, cleanExtension, normalizedMime, reason: 'empty' }
  }
  if (sizeBytes > policy.maxSizeBytes) {
    return { valid: false, cleanExtension, normalizedMime, reason: 'too_large' }
  }

  const extAllowed = policy.allowedExtensions.has(cleanExtension)
  const isBlocked = Boolean(normalizedMime && policy.blockedMimes?.has(normalizedMime))
  const mimeAllowed =
    !normalizedMime ||
    (!isBlocked &&
      ((policy.allowedMimePrefixes?.some((prefix) => normalizedMime.startsWith(prefix)) ?? false) ||
        (policy.allowedExactMimes?.has(normalizedMime) ?? false)))

  if (!extAllowed || !mimeAllowed) {
    return { valid: false, cleanExtension, normalizedMime, reason: 'invalid_type' }
  }

  return { valid: true, cleanExtension, normalizedMime }
}

export function sanitizeObjectKey(rawKey: string): string {
  const normalized = rawKey.replace(/\\/g, '/').replace(/^\/+/, '')
  const segments = normalized
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
  return segments.join('/')
}
