/**
 * Client-side SHA-256 helper and upload-cancellation signal for duplicate upload detection.
 */

export class UploadCancelledError extends Error {
  readonly isCancelled = true
  constructor(message = 'Uppladdningen avbröts.') {
    super(message)
    this.name = 'UploadCancelledError'
  }
}

export function isUploadCancelledError(err: unknown): err is UploadCancelledError {
  return err instanceof UploadCancelledError
    || Boolean(err && typeof err === 'object' && (err as { isCancelled?: boolean }).isCancelled === true)
}

export function isCheckableImageBlob(file: Blob & { name?: string }): boolean {
  const mime = (file.type || '').toLowerCase().split(';')[0]?.trim() || ''
  if (/^image\/(jpeg|jpg|png|webp|gif|avif)$/.test(mime)) return true
  const name = typeof file.name === 'string' ? file.name : ''
  return /\.(jpe?g|png|webp|gif|avif)$/i.test(name)
}

/**
 * Computes lowercase hex SHA-256 for a File/Blob in the browser using Web Crypto.
 * Returns null if Web Crypto is unavailable (e.g. non-secure context) so uploads are never blocked.
 */
export async function computeBlobSha256Hex(blob: Blob): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
    return null
  }
  if (!blob || blob.size <= 0) return null
  try {
    const buffer = await blob.arrayBuffer()
    const digest = await crypto.subtle.digest('SHA-256', buffer)
    const bytes = new Uint8Array(digest)
    let hex = ''
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i]!.toString(16).padStart(2, '0')
    }
    return hex.length === 64 ? hex : null
  } catch {
    return null
  }
}
