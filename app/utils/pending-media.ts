/**
 * Client-side temporary media lifecycle utilities for Det 7:e Gunget Admin.
 *
 * Enforces strict separation between:
 * - Local source photographs (never uploaded during selection/preview)
 * - Temporary generated previews (in-memory Blob + revocable blob: URL)
 * - Applied-but-unsaved artwork (owned by the parent form until explicit Save)
 * - Permanent saved media (uploaded once at Save time, cached on DB-failure retry)
 */

export type PendingMediaSourceKind = 'canvas' | 'server-preview' | 'local-file'

export interface PendingMediaDraft {
  draftId: string
  objectUrl: string
  blob: Blob
  filename: string
  contentType: string
  sourceKind: PendingMediaSourceKind
  /** Stable upload operation identity preserved across retries for this draft (F32B-02) */
  uploadOperationId?: string
  /** Cached permanent URL if storage upload succeeded but DB save failed, preventing duplicate uploads on retry */
  uploadedPermanentUrl?: string | null
  /** Set when the admin already chose "Ladda upp ändå" during duplicate check on selection */
  skipDuplicateCheck?: boolean
}

const ALLOWED_LOCAL_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
])

const ALLOWED_LOCAL_IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif)$/i
export const MAX_LOCAL_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024 // 20 MB
export const MAX_STUDIO_SOURCE_EDGE_PX = 2000
export const MAX_DECODED_IMAGE_DIMENSION = 12_000

let draftCounter = 0

export function isTemporaryPreviewUrl(url: string | null | undefined): boolean {
  if (!url) return false
  const lower = url.trim().toLowerCase()
  return lower.startsWith('blob:') || lower.startsWith('data:')
}

export function createPendingMediaDraft(
  blob: Blob,
  filename: string,
  sourceKind: PendingMediaSourceKind,
): PendingMediaDraft {
  draftCounter += 1
  const contentType = blob.type || 'image/jpeg'
  const objectUrl = URL.createObjectURL(blob)
  const uploadOperationId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `draft-up-${crypto.randomUUID()}`
      : `draft-up-${Date.now()}-${draftCounter}`
  return {
    draftId: `draft-${Date.now()}-${draftCounter}`,
    objectUrl,
    blob,
    filename,
    contentType,
    sourceKind,
    uploadOperationId,
    uploadedPermanentUrl: null,
  }
}

export function revokePendingMediaDraft(draft: PendingMediaDraft | null | undefined): void {
  if (!draft?.objectUrl) return
  if (draft.objectUrl.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(draft.objectUrl)
    } catch {
      // Ignore already-revoked object URLs
    }
  }
}

export function revokeObjectUrlSafe(url: string | null | undefined): void {
  if (!url || !url.startsWith('blob:')) return
  try {
    URL.revokeObjectURL(url)
  } catch {
    // Ignore
  }
}

/**
 * Converts a validated `data:image/...;base64,...` preview string into a Blob
 * so reactive UI state does not retain large base64 strings.
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx === -1) {
    throw new Error('Ogiltig förhandsvisningsdata från servern.')
  }
  const header = dataUrl.slice(0, commaIdx)
  const base64 = dataUrl.slice(commaIdx + 1)
  const mimeMatch = header.match(/^data:([^;]+);base64$/i)
  const mimeType = mimeMatch?.[1] || 'image/jpeg'

  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType })
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Kunde inte läsa lokal bilddata.'))
      }
    }
    reader.onerror = () => reject(new Error('Kunde inte läsa lokal bildfil.'))
    reader.readAsDataURL(blob)
  })
}

export interface PreparedLocalSourcePhoto {
  objectUrl: string
  blob: Blob
  filename: string
  contentType: string
  width: number
  height: number
}

/**
 * Validates and prepares a locally selected photograph for Cover Studio without
 * performing any network or storage upload.
 *
 * - Enforces file size and decoded dimension limits
 * - Respects EXIF orientation via `createImageBitmap(..., { imageOrientation: 'from-image' })`
 * - Downsamples large camera photos (> 2000px) once to keep mobile memory low
 * - Preserves PNG transparency when downsampling PNG/WebP sources
 */
export async function prepareLocalSourcePhotoForStudio(file: File): Promise<PreparedLocalSourcePhoto> {
  if (!file || file.size <= 0) {
    throw new Error('Bildfilen är tom.')
  }
  if (file.size > MAX_LOCAL_SOURCE_IMAGE_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
    throw new Error(`Bilden är för stor (${sizeMb} MB). Maximal storlek är 20 MB.`)
  }

  const normalizedMime = (file.type || '').toLowerCase().split(';')[0]?.trim() || ''
  const hasAllowedMime = normalizedMime ? ALLOWED_LOCAL_IMAGE_MIMES.has(normalizedMime) : false
  const hasAllowedExt = ALLOWED_LOCAL_IMAGE_EXT_RE.test(file.name || '')
  if (!hasAllowedMime && !hasAllowedExt) {
    throw new Error('Filformatet stöds inte. Välj en bild i formatet JPEG, PNG, WebP, GIF eller AVIF.')
  }

  let bitmap: ImageBitmap | null = null
  let fallbackImg: HTMLImageElement | null = null
  let tempUrl: string | null = null
  let width: number
  let height: number

  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      width = bitmap.width
      height = bitmap.height
    } else {
      tempUrl = URL.createObjectURL(file)
      fallbackImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('Bildfilen kunde inte läsas eller är skadad.'))
        img.src = tempUrl!
      })
      width = fallbackImg.naturalWidth || fallbackImg.width
      height = fallbackImg.naturalHeight || fallbackImg.height
    }

    if (width <= 0 || height <= 0) {
      throw new Error('Bilden saknar giltiga dimensioner.')
    }
    if (width > MAX_DECODED_IMAGE_DIMENSION || height > MAX_DECODED_IMAGE_DIMENSION) {
      throw new Error('Bildens upplösning är för hög. Välj en bild under 12 000 × 12 000 pixlar.')
    }

    const needsDownsample = width > MAX_STUDIO_SOURCE_EDGE_PX || height > MAX_STUDIO_SOURCE_EDGE_PX
    let finalBlob: Blob = file
    let finalW = width
    let finalH = height

    if (needsDownsample) {
      const scale = MAX_STUDIO_SOURCE_EDGE_PX / Math.max(width, height)
      finalW = Math.max(1, Math.round(width * scale))
      finalH = Math.max(1, Math.round(height * scale))

      const canvas = document.createElement('canvas')
      canvas.width = finalW
      canvas.height = finalH
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        throw new Error('Kunde inte förbereda bildyta i webbläsaren.')
      }
      if (bitmap) {
        ctx.drawImage(bitmap, 0, 0, finalW, finalH)
      } else if (fallbackImg) {
        ctx.drawImage(fallbackImg, 0, 0, finalW, finalH)
      }

      const preserveAlpha = normalizedMime === 'image/png' || normalizedMime === 'image/webp'
      const outMime = preserveAlpha ? 'image/png' : 'image/jpeg'
      finalBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => {
            if (b) resolve(b)
            else reject(new Error('Kunde inte skala ner bilden.'))
          },
          outMime,
          preserveAlpha ? undefined : 0.92,
        )
      })
      canvas.width = 0
      canvas.height = 0
    }

    const objectUrl = URL.createObjectURL(finalBlob)
    return {
      objectUrl,
      blob: finalBlob,
      filename: file.name || 'photo.jpg',
      contentType: finalBlob.type || normalizedMime || 'image/jpeg',
      width: finalW,
      height: finalH,
    }
  } catch (err) {
    if (err instanceof Error && err.message) {
      throw err
    }
    throw new Error('Bildfilen kunde inte avkodas. Kontrollera att filen inte är skadad.', { cause: err })
  } finally {
    if (bitmap) {
      bitmap.close()
    }
    if (tempUrl) {
      URL.revokeObjectURL(tempUrl)
    }
  }
}
