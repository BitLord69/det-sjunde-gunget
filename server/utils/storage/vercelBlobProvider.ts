import { del, head, list, put } from '@vercel/blob'
import { requireProjectBlobConfig, resolveProjectBlobConfig } from '../blob'
import {
  computeSha256Hex,
  sanitizeObjectKey,
  type MediaStorageProvider,
  type StorageHealthStatus,
  type StorageListOptions,
  type StorageListPage,
  type StorageObjectHead,
  type StorageObjectMetadata,
  type StorageProviderCapabilities,
  type StorageUploadInput,
} from './types'

function extractBlobStoreNamespace(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    return parsed.hostname.toLowerCase()
  } catch {
    return undefined
  }
}

/**
 * Legacy Vercel Blob adapter implementing the provider-independent MediaStorageProvider contract.
 * Preserved for full backwards compatibility until a replacement storage provider is selected.
 */
export class VercelBlobStorageProvider implements MediaStorageProvider {
  readonly providerId = 'vercel-blob' as const
  private readonly boundEnv?: NodeJS.ProcessEnv

  constructor(env?: NodeJS.ProcessEnv) {
    this.boundEnv = env
  }

  private getEnv(): NodeJS.ProcessEnv {
    return this.boundEnv ?? process.env
  }

  isAvailable(): boolean {
    return resolveProjectBlobConfig(this.getEnv()).status === 'configured'
  }

  getCapabilities(): StorageProviderCapabilities {
    return {
      supportsDirectClientUpload: true,
      supportsHeadObject: true,
      supportsListObjects: true,
      supportsConditionalWrite: false,
      supportsSha256OnHead: false,
      isLocalOnly: false,
    }
  }

  getInventoryScope(env: NodeJS.ProcessEnv = this.getEnv()) {
    const config = resolveProjectBlobConfig(env)
    if (config.status === 'configured' && config.storeNamespace) {
      return {
        storageProvider: this.providerId,
        storeNamespace: config.storeNamespace,
      }
    }
    if (config.status === 'unconfigured' && config.storeNamespace) {
      return {
        storageProvider: this.providerId,
        storeNamespace: config.storeNamespace,
      }
    }
    return {
      storageProvider: this.providerId,
      storeNamespace: null,
    }
  }

  getPublicUrl(objectKey: string): string {
    if (/^https?:\/\//i.test(objectKey)) {
      return objectKey
    }
    return `/${sanitizeObjectKey(objectKey)}`
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const { token } = requireProjectBlobConfig(this.getEnv())
    const safeKey = sanitizeObjectKey(input.objectKey)
    // Preserve deterministic object keys when uploadOperationId is supplied so retries and
    // pending-upload recovery can reliably inspect headObject(plannedObjectKey) before re-uploading.
    const blob = await put(safeKey, input.data, {
      access: 'public',
      token,
      contentType: input.contentType || 'application/octet-stream',
      addRandomSuffix: !input.uploadOperationId,
    })

    return {
      objectKey: blob.pathname || safeKey,
      publicUrl: blob.url,
      provider: this.providerId,
      storeNamespace: extractBlobStoreNamespace(blob.url),
      contentType: input.contentType || 'application/octet-stream',
      sizeBytes: input.data.byteLength,
      sha256: computeSha256Hex(input.data),
      uploadedAt: new Date().toISOString(),
      originalFilename: input.originalFilename,
      uploadOperationId: input.uploadOperationId,
    }
  }

  async headObject(objectKeyOrUrl: string): Promise<StorageObjectHead | null> {
    const { token } = requireProjectBlobConfig(this.getEnv())
    try {
      const info = await head(objectKeyOrUrl, { token })
      return {
        objectKey: info.pathname,
        publicUrl: info.url,
        provider: this.providerId,
        storeNamespace: extractBlobStoreNamespace(info.url),
        contentType: info.contentType || 'application/octet-stream',
        sizeBytes: info.size,
        uploadedAt: info.uploadedAt ? new Date(info.uploadedAt).toISOString() : undefined,
        etag: info.etag,
      }
    } catch (err: unknown) {
      // Return null ONLY for confirmed object-not-found (404 / BlobNotFoundError).
      // Propagate transient network/5xx/timeout/auth errors so callers treat them as uncertain, never MISSING.
      const errObj = err as { name?: string; status?: number; statusCode?: number; message?: string }
      const name = typeof errObj?.name === 'string' ? errObj.name : ''
      const msg = typeof errObj?.message === 'string' ? errObj.message : ''
      const status = errObj?.statusCode ?? errObj?.status
      if (
        name === 'BlobNotFoundError'
        || status === 404
        || /blob does not exist|not found|404/i.test(msg)
      ) {
        return null
      }
      throw err
    }
  }

  async listObjects(options: StorageListOptions = {}): Promise<StorageListPage> {
    const { token } = requireProjectBlobConfig(this.getEnv())
    const result = await list({
      token,
      prefix: options.prefix,
      cursor: options.cursor,
      limit: options.limit ?? 1000,
    })

    const objects: StorageObjectHead[] = result.blobs.map((b) => ({
      objectKey: b.pathname,
      publicUrl: b.url,
      provider: this.providerId,
      storeNamespace: extractBlobStoreNamespace(b.url),
      contentType: 'application/octet-stream',
      sizeBytes: b.size,
      uploadedAt: b.uploadedAt ? new Date(b.uploadedAt).toISOString() : undefined,
    }))

    return {
      objects,
      nextCursor: result.hasMore ? (result.cursor ?? null) : null,
      hasMore: Boolean(result.hasMore),
      complete: !result.hasMore,
    }
  }

  async delete(objectKeyOrUrl: string): Promise<void> {
    const { token } = requireProjectBlobConfig(this.getEnv())
    await del(objectKeyOrUrl, { token })
  }

  async healthCheck(): Promise<StorageHealthStatus> {
    const config = resolveProjectBlobConfig(this.getEnv())
    return config.status === 'configured'
      ? { ok: true, provider: this.providerId }
      : { ok: false, provider: this.providerId, reason: config.reason || 'Vercel Blob storage is not configured' }
  }
}
