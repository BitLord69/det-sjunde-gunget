import fs from 'node:fs/promises'
import path from 'node:path'
import {
  computeSha256Hex,
  sanitizeObjectKey,
  type MediaStorageProvider,
  type StorageHealthStatus,
  type StorageObjectMetadata,
  type StorageUploadInput,
} from './types'

export interface LocalStorageProviderOptions {
  /** Base directory on local disk (defaults to <cwd>/public) */
  publicRootDir?: string
  /** Subdirectory under publicRootDir when key has no leading folder (defaults to "media/uploads") */
  defaultPrefix?: string
}

/**
 * Local filesystem storage provider for development and isolated automated testing.
 * Enforces strict path containment under publicRootDir to prevent path traversal.
 */
export class LocalMediaStorageProvider implements MediaStorageProvider {
  readonly providerId = 'local' as const
  private readonly publicRootDir: string
  private readonly defaultPrefix: string

  constructor(options: LocalStorageProviderOptions = {}) {
    this.publicRootDir = path.resolve(options.publicRootDir ?? path.join(process.cwd(), 'public'))
    this.defaultPrefix = sanitizeObjectKey(options.defaultPrefix ?? 'media/uploads')
  }

  isAvailable(): boolean {
    return !process.env.VERCEL && !process.env.VERCEL_ENV
  }

  private resolveSafePath(objectKey: string): { safeKey: string; absPath: string } {
    const cleanKey = sanitizeObjectKey(objectKey)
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
    return `/${safeKey}`
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const { safeKey, absPath } = this.resolveSafePath(input.objectKey)
    await fs.mkdir(path.dirname(absPath), { recursive: true })
    await fs.writeFile(absPath, input.data)

    return {
      objectKey: safeKey,
      publicUrl: `/${safeKey}`,
      provider: this.providerId,
      contentType: input.contentType || 'application/octet-stream',
      sizeBytes: input.data.byteLength,
      sha256: computeSha256Hex(input.data),
      uploadedAt: new Date().toISOString(),
      originalFilename: input.originalFilename,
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
