import fs from 'node:fs/promises'
import path from 'node:path'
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

export interface LocalStorageProviderOptions {
  /** Base directory on local disk (defaults to <cwd>/public) */
  publicRootDir?: string
  /** Subdirectory under publicRootDir when key has no leading folder (defaults to "media/uploads") */
  defaultPrefix?: string
  /** Public URL prefix prepended to object keys (defaults to "/") */
  publicUrlPrefix?: string
  /** Logical store/namespace label (defaults to "local-public" or "e2e-isolated") */
  storeNamespace?: string
}

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
}

function guessContentTypeFromKey(key: string): string {
  const ext = path.extname(key).toLowerCase()
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

/**
 * Local filesystem storage provider for development and isolated automated testing.
 * Enforces strict path containment under publicRootDir to prevent path traversal.
 */
export class LocalMediaStorageProvider implements MediaStorageProvider {
  readonly providerId = 'local' as const
  private readonly publicRootDir: string
  private readonly defaultPrefix: string
  private readonly publicUrlPrefix: string
  private readonly storeNamespace: string

  constructor(options: LocalStorageProviderOptions = {}) {
    this.publicRootDir = path.resolve(options.publicRootDir ?? path.join(process.cwd(), 'public'))
    this.defaultPrefix = sanitizeObjectKey(options.defaultPrefix ?? 'media/uploads')
    const rawPrefix = options.publicUrlPrefix ?? '/'
    this.publicUrlPrefix = rawPrefix.endsWith('/') ? rawPrefix : `${rawPrefix}/`
    this.storeNamespace = options.storeNamespace ?? 'local-public'
  }

  isAvailable(): boolean {
    return !process.env.VERCEL && !process.env.VERCEL_ENV
  }

  getCapabilities(): StorageProviderCapabilities {
    return {
      supportsDirectClientUpload: false,
      supportsHeadObject: true,
      supportsListObjects: true,
      supportsConditionalWrite: false,
      supportsSha256OnHead: true,
      isLocalOnly: true,
    }
  }

  getInventoryScope() {
    return {
      storageProvider: this.providerId,
      storeNamespace: this.storeNamespace,
    }
  }

  private resolveSafePath(objectKey: string): { safeKey: string; absPath: string } {
    let normalizedInput = objectKey
    if (this.publicUrlPrefix !== '/' && normalizedInput.startsWith(this.publicUrlPrefix)) {
      normalizedInput = normalizedInput.slice(this.publicUrlPrefix.length)
    }
    const cleanKey = sanitizeObjectKey(normalizedInput)
    if (!cleanKey) {
      throw new Error(`Invalid empty storage object key: ${objectKey}`)
    }
    const safeKey = cleanKey.includes('/') ? cleanKey : `${this.defaultPrefix}/${cleanKey}`
    const absPath = path.resolve(this.publicRootDir, safeKey)
    if (!absPath.startsWith(this.publicRootDir + path.sep) && absPath !== this.publicRootDir) {
      throw new Error(`Unsafe storage object key outside root directory: ${objectKey}`)
    }
    return { safeKey, absPath }
  }

  getPublicUrl(objectKey: string): string {
    const { safeKey } = this.resolveSafePath(objectKey)
    return `${this.publicUrlPrefix}${safeKey}`
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const { safeKey, absPath } = this.resolveSafePath(input.objectKey)
    await fs.mkdir(path.dirname(absPath), { recursive: true })
    await fs.writeFile(absPath, input.data)

    return {
      objectKey: safeKey,
      publicUrl: `${this.publicUrlPrefix}${safeKey}`,
      provider: this.providerId,
      storeNamespace: this.storeNamespace,
      contentType: input.contentType || 'application/octet-stream',
      sizeBytes: input.data.byteLength,
      sha256: computeSha256Hex(input.data),
      uploadedAt: new Date().toISOString(),
      originalFilename: input.originalFilename,
      uploadOperationId: input.uploadOperationId,
    }
  }

  async headObject(objectKeyOrUrl: string): Promise<StorageObjectHead | null> {
    const { safeKey, absPath } = this.resolveSafePath(objectKeyOrUrl)
    try {
      const stat = await fs.stat(absPath)
      if (!stat.isFile()) return null
      const buf = await fs.readFile(absPath)
      return {
        objectKey: safeKey,
        publicUrl: `${this.publicUrlPrefix}${safeKey}`,
        provider: this.providerId,
        storeNamespace: this.storeNamespace,
        contentType: guessContentTypeFromKey(safeKey),
        sizeBytes: stat.size,
        uploadedAt: stat.mtime.toISOString(),
        sha256: computeSha256Hex(buf),
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') return null
      throw err
    }
  }

  async listObjects(options: StorageListOptions = {}): Promise<StorageListPage> {
    const prefix = options.prefix ? sanitizeObjectKey(options.prefix) : this.defaultPrefix
    const limit = Math.max(1, Math.min(options.limit ?? 500, 1000))
    const startOffset = options.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0
    const startDir = path.resolve(this.publicRootDir, prefix)
    if (!startDir.startsWith(this.publicRootDir)) {
      throw new Error(`Unsafe list prefix: ${prefix}`)
    }

    const collected: StorageObjectHead[] = []
    async function walk(dir: string, rootDir: string, urlPrefix: string, ns: string) {
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return
        throw err
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full, rootDir, urlPrefix, ns)
        } else if (entry.isFile()) {
          const stat = await fs.stat(full)
          const relKey = path.relative(rootDir, full).replace(/\\/g, '/')
          collected.push({
            objectKey: relKey,
            publicUrl: `${urlPrefix}${relKey}`,
            provider: 'local',
            storeNamespace: ns,
            contentType: guessContentTypeFromKey(relKey),
            sizeBytes: stat.size,
            uploadedAt: stat.mtime.toISOString(),
          })
        }
      }
    }

    await walk(startDir, this.publicRootDir, this.publicUrlPrefix, this.storeNamespace)
    collected.sort((a, b) => a.objectKey.localeCompare(b.objectKey))

    const pageItems = collected.slice(startOffset, startOffset + limit)
    const nextOffset = startOffset + pageItems.length
    const hasMore = nextOffset < collected.length

    return {
      objects: pageItems,
      nextCursor: hasMore ? String(nextOffset) : null,
      hasMore,
      complete: !hasMore,
    }
  }

  async delete(objectKeyOrUrl: string): Promise<void> {
    const { absPath } = this.resolveSafePath(objectKeyOrUrl)
    try {
      await fs.unlink(absPath)
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        throw err
      }
    }
  }

  async healthCheck(): Promise<StorageHealthStatus> {
    if (!this.isAvailable()) {
      return { ok: false, provider: this.providerId, reason: 'Read-only serverless runtime' }
    }
    return { ok: true, provider: this.providerId }
  }
}
