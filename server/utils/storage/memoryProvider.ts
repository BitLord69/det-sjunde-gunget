import {
  computeSha256Hex,
  sanitizeObjectKey,
  StorageConditionalWriteConflictError,
  type MediaStorageProvider,
  type StorageHealthStatus,
  type StorageListOptions,
  type StorageListPage,
  type StorageObjectHead,
  type StorageObjectMetadata,
  type StorageProviderCapabilities,
  type StorageUploadInput,
} from './types'

export interface InMemoryStoredObject {
  objectKey: string
  publicUrl: string
  contentType: string
  data: Buffer
  sha256: string
  uploadedAt: string
  originalFilename?: string
  uploadOperationId?: string
}

export interface InMemoryProviderOptions {
  baseUrl?: string
  storeNamespace?: string
  /** Optional hook to simulate interrupted pagination after N pages */
  failListAfterPages?: number
  /** Optional flag to simulate missing credentials */
  missingCredentials?: boolean
}

/**
 * Isolated in-memory media storage provider with deterministic operation counters.
 * Designed for unit, integration, and reconciliation testing with zero filesystem
 * or network side effects.
 */
export class InMemoryMediaStorageProvider implements MediaStorageProvider {
  readonly providerId = 'memory' as const
  private readonly store = new Map<string, InMemoryStoredObject>()
  private readonly baseUrl: string
  private readonly storeNamespace: string
  private readonly failListAfterPages?: number
  private readonly missingCredentials: boolean

  public counters = {
    uploads: 0,
    heads: 0,
    lists: 0,
    deletes: 0,
  }

  constructor(options: InMemoryProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://synthetic-store.public.blob.vercel-storage.com').replace(/\/+$/, '')
    this.storeNamespace = options.storeNamespace ?? 'synthetic-store.public.blob.vercel-storage.com'
    this.failListAfterPages = options.failListAfterPages
    this.missingCredentials = Boolean(options.missingCredentials)
  }

  isAvailable(): boolean {
    return !this.missingCredentials
  }

  getCapabilities(): StorageProviderCapabilities {
    return {
      supportsDirectClientUpload: true,
      supportsHeadObject: true,
      supportsListObjects: true,
      supportsConditionalWrite: true,
      supportsSha256OnHead: true,
      isLocalOnly: true,
    }
  }

  getInventoryScope() {
    let resolvedProvider: string = this.providerId
    try {
      const parsed = new URL(this.baseUrl)
      const host = parsed.hostname.toLowerCase()
      if (host.endsWith('.blob.vercel-storage.com')) {
        resolvedProvider = 'vercel-blob'
      } else {
        resolvedProvider = 'configured-media'
      }
    } catch {
      if (this.baseUrl.startsWith('/')) {
        resolvedProvider = 'local'
      }
    }
    return {
      storageProvider: resolvedProvider,
      storeNamespace: this.storeNamespace || null,
    }
  }

  getPublicUrl(objectKey: string): string {
    const clean = sanitizeObjectKey(objectKey)
    return `${this.baseUrl}/${clean}`
  }

  seedObject(entry: {
    objectKey: string
    data?: Buffer
    sizeBytes?: number
    contentType?: string
    sha256?: string
    uploadedAt?: string
    publicUrl?: string
  }): InMemoryStoredObject {
    const clean = sanitizeObjectKey(entry.objectKey)
    const buf = entry.data ?? Buffer.alloc(entry.sizeBytes ?? 128, 0x42)
    const record: InMemoryStoredObject = {
      objectKey: clean,
      publicUrl: entry.publicUrl ?? `${this.baseUrl}/${clean}`,
      contentType: entry.contentType ?? 'application/octet-stream',
      data: buf,
      sha256: entry.sha256 ?? computeSha256Hex(buf),
      uploadedAt: entry.uploadedAt ?? new Date().toISOString(),
    }
    this.store.set(clean, record)
    return record
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    if (this.missingCredentials) {
      throw new Error('Synthetic storage credentials are not configured.')
    }
    const clean = sanitizeObjectKey(input.objectKey)
    if (input.ifNoneMatch && this.store.has(clean)) {
      throw new StorageConditionalWriteConflictError(clean)
    }
    this.counters.uploads += 1
    const sha256 = computeSha256Hex(input.data)
    const uploadedAt = new Date().toISOString()
    const publicUrl = `${this.baseUrl}/${clean}`

    this.store.set(clean, {
      objectKey: clean,
      publicUrl,
      contentType: input.contentType || 'application/octet-stream',
      data: Buffer.from(input.data),
      sha256,
      uploadedAt,
      originalFilename: input.originalFilename,
      uploadOperationId: input.uploadOperationId,
    })

    return {
      objectKey: clean,
      publicUrl,
      provider: this.providerId,
      storeNamespace: this.storeNamespace,
      contentType: input.contentType || 'application/octet-stream',
      sizeBytes: input.data.byteLength,
      sha256,
      uploadedAt,
      originalFilename: input.originalFilename,
      uploadOperationId: input.uploadOperationId,
    }
  }

  async headObject(objectKeyOrUrl: string): Promise<StorageObjectHead | null> {
    if (this.missingCredentials) {
      throw new Error('Synthetic storage credentials are not configured.')
    }
    this.counters.heads += 1
    const found = this.findByKeyOrUrl(objectKeyOrUrl)
    if (!found) return null
    return {
      objectKey: found.objectKey,
      publicUrl: found.publicUrl,
      provider: this.providerId,
      storeNamespace: this.storeNamespace,
      contentType: found.contentType,
      sizeBytes: found.data.byteLength,
      uploadedAt: found.uploadedAt,
      sha256: found.sha256,
    }
  }

  async listObjects(options: StorageListOptions = {}): Promise<StorageListPage> {
    if (this.missingCredentials) {
      throw new Error('Synthetic storage credentials are not configured.')
    }
    this.counters.lists += 1
    if (this.failListAfterPages !== undefined && this.counters.lists > this.failListAfterPages) {
      throw new Error('Simulated interrupted provider listing')
    }

    const prefix = options.prefix ? sanitizeObjectKey(options.prefix) : ''
    const limit = Math.max(1, options.limit ?? 100)
    const offset = options.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0

    const matching = [...this.store.values()]
      .filter((item) => !prefix || item.objectKey.startsWith(prefix))
      .sort((a, b) => a.objectKey.localeCompare(b.objectKey))

    const slice = matching.slice(offset, offset + limit)
    const nextOffset = offset + slice.length
    const hasMore = nextOffset < matching.length

    return {
      objects: slice.map((item) => ({
        objectKey: item.objectKey,
        publicUrl: item.publicUrl,
        provider: this.providerId,
        storeNamespace: this.storeNamespace,
        contentType: item.contentType,
        sizeBytes: item.data.byteLength,
        uploadedAt: item.uploadedAt,
        sha256: item.sha256,
      })),
      nextCursor: hasMore ? String(nextOffset) : null,
      hasMore,
      complete: !hasMore,
    }
  }

  async delete(objectKeyOrUrl: string): Promise<void> {
    this.counters.deletes += 1
    const found = this.findByKeyOrUrl(objectKeyOrUrl)
    if (found) {
      this.store.delete(found.objectKey)
    }
  }

  async healthCheck(): Promise<StorageHealthStatus> {
    return this.missingCredentials
      ? { ok: false, provider: this.providerId, reason: 'Synthetic credentials missing' }
      : { ok: true, provider: this.providerId }
  }

  private findByKeyOrUrl(keyOrUrl: string): InMemoryStoredObject | undefined {
    const direct = this.store.get(sanitizeObjectKey(keyOrUrl))
    if (direct) return direct
    for (const item of this.store.values()) {
      if (item.publicUrl === keyOrUrl) return item
    }
    return undefined
  }
}
