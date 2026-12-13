import { del, put } from '@vercel/blob'
import { getBlobToken } from '../blob'
import {
  computeSha256Hex,
  sanitizeObjectKey,
  type MediaStorageProvider,
  type StorageHealthStatus,
  type StorageObjectMetadata,
  type StorageUploadInput,
} from './types'

/**
 * Legacy Vercel Blob adapter implementing the provider-independent MediaStorageProvider contract.
 * Preserved for full backwards compatibility until a replacement storage provider is selected.
 */
export class VercelBlobStorageProvider implements MediaStorageProvider {
  readonly providerId = 'vercel-blob' as const

  isAvailable(): boolean {
    return Boolean(getBlobToken())
  }

  getPublicUrl(objectKey: string): string {
    if (/^https?:\/\//i.test(objectKey)) {
      return objectKey
    }
    return `/${sanitizeObjectKey(objectKey)}`
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const token = getBlobToken()
    if (!token) {
      throw new Error('Vercel Blob storage token is not configured.')
    }
    const safeKey = sanitizeObjectKey(input.objectKey)
    const blob = await put(safeKey, input.data, {
      access: 'public',
      token,
      contentType: input.contentType || 'application/octet-stream',
    })

    return {
      objectKey: blob.pathname || safeKey,
      publicUrl: blob.url,
      provider: this.providerId,
      contentType: input.contentType || 'application/octet-stream',
      sizeBytes: input.data.byteLength,
      sha256: computeSha256Hex(input.data),
      uploadedAt: new Date().toISOString(),
      originalFilename: input.originalFilename,
    }
  }

  async delete(objectKeyOrUrl: string): Promise<void> {
    const token = getBlobToken()
    if (!token) {
      throw new Error('Vercel Blob storage token is not configured.')
    }
    await del(objectKeyOrUrl, { token })
  }

  async healthCheck(): Promise<StorageHealthStatus> {
    const configured = this.isAvailable()
    return configured
      ? { ok: true, provider: this.providerId }
      : { ok: false, provider: this.providerId, reason: 'BLOB_READ_WRITE_TOKEN not configured' }
  }
}
