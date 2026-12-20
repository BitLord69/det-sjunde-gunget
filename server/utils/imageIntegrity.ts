import sharp, { type Metadata, type OutputInfo, type Sharp } from 'sharp'
import { isSafeAssetOrHttpUrl } from './url-validation'

export type DetectedImageFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif'

export interface ImageFormatMetadata {
  format: DetectedImageFormat
  contentType: string
  extension: string
}

export const IMAGE_FORMAT_META: Record<DetectedImageFormat, ImageFormatMetadata> = {
  jpeg: { format: 'jpeg', contentType: 'image/jpeg', extension: '.jpg' },
  png: { format: 'png', contentType: 'image/png', extension: '.png' },
  webp: { format: 'webp', contentType: 'image/webp', extension: '.webp' },
  gif: { format: 'gif', contentType: 'image/gif', extension: '.gif' },
  avif: { format: 'avif', contentType: 'image/avif', extension: '.avif' },
}

export const MAX_PROCESSING_IMAGE_BYTES = 20 * 1024 * 1024 // 20 MB
export const MAX_PROCESSING_INPUT_PIXELS = 64_000_000 // 8000 x 8000 px
export const MAX_PROCESSING_DIMENSION = 12_000
export const MAX_PREVIEW_DATA_URL_BYTES = 3 * 1024 * 1024 // 3 MB bounded preview

export class ImageIntegrityError extends Error {
  statusCode: number
  code: string

  constructor(message: string, statusCode = 422, code = 'IMAGE_INTEGRITY_ERROR') {
    super(message)
    this.name = 'ImageIntegrityError'
    this.statusCode = statusCode
    this.code = code
  }
}

/**
 * Inspects actual binary magic bytes to determine the true image format.
 * Never trusts client-provided filenames or MIME headers.
 */
export function detectImageFormatFromBytes(buffer: Buffer | Uint8Array): DetectedImageFormat | null {
  if (!buffer || buffer.byteLength < 12) return null

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg'
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
  ) {
    return 'png'
  }

  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52
    && buffer[1] === 0x49
    && buffer[2] === 0x46
    && buffer[3] === 0x46
    && buffer[8] === 0x57
    && buffer[9] === 0x45
    && buffer[10] === 0x42
    && buffer[11] === 0x50
  ) {
    return 'webp'
  }

  // GIF: GIF87a or GIF89a
  if (
    buffer[0] === 0x47
    && buffer[1] === 0x49
    && buffer[2] === 0x46
    && buffer[3] === 0x38
    && (buffer[4] === 0x37 || buffer[4] === 0x39)
    && buffer[5] === 0x61
  ) {
    return 'gif'
  }

  // AVIF: ISO Base Media File Format with ftyp box and avif/avis/mif1 brand
  if (
    buffer[4] === 0x66
    && buffer[5] === 0x74
    && buffer[6] === 0x79
    && buffer[7] === 0x70
  ) {
    const brandWindow = Buffer.from(buffer.subarray(8, Math.min(buffer.byteLength, 32))).toString('ascii')
    if (brandWindow.includes('avif') || brandWindow.includes('avis')) {
      return 'avif'
    }
  }

  return null
}

export interface InspectedImage {
  format: DetectedImageFormat
  contentType: string
  extension: string
  width: number
  height: number
  sizeBytes: number
  orientation?: number
  hasAlpha: boolean
}

/**
 * Validates that a buffer is a genuine, decodable, bounded image using magic bytes and Sharp metadata.
 */
export async function inspectImageBuffer(
  buffer: Buffer,
  options: { maxBytes?: number; maxDimension?: number } = {},
): Promise<InspectedImage> {
  const maxBytes = options.maxBytes ?? MAX_PROCESSING_IMAGE_BYTES
  const maxDimension = options.maxDimension ?? MAX_PROCESSING_DIMENSION

  if (!buffer || buffer.byteLength === 0) {
    throw new ImageIntegrityError('Bildfilen är tom.', 400, 'EMPTY_IMAGE')
  }
  if (buffer.byteLength > maxBytes) {
    throw new ImageIntegrityError('Bildfilen är för stor för att bearbetas.', 413, 'IMAGE_TOO_LARGE')
  }

  const detected = detectImageFormatFromBytes(buffer)
  if (!detected) {
    throw new ImageIntegrityError(
      'Bildformatet stöds inte eller filen är skadad. Använd JPEG, PNG, WebP, GIF eller AVIF.',
      415,
      'UNSUPPORTED_IMAGE_FORMAT',
    )
  }

  let metadata: Metadata
  try {
    metadata = await sharp(buffer, { limitInputPixels: MAX_PROCESSING_INPUT_PIXELS }).metadata()
  } catch {
    throw new ImageIntegrityError(
      'Bildfilen kunde inte avkodas eller är för stor. Prova en annan bild.',
      422,
      'IMAGE_DECODE_FAILED',
    )
  }

  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  if (width <= 0 || height <= 0) {
    throw new ImageIntegrityError('Bilden saknar giltiga dimensioner.', 422, 'INVALID_IMAGE_DIMENSIONS')
  }
  if (width > maxDimension || height > maxDimension || width * height > MAX_PROCESSING_INPUT_PIXELS) {
    throw new ImageIntegrityError(
      'Bildens upplösning överskrider tillåten gräns. Minska bildstorleken och försök igen.',
      422,
      'IMAGE_DIMENSIONS_EXCEEDED',
    )
  }

  const meta = IMAGE_FORMAT_META[detected]
  return {
    format: detected,
    contentType: meta.contentType,
    extension: meta.extension,
    width,
    height,
    sizeBytes: buffer.byteLength,
    orientation: metadata.orientation,
    hasAlpha: Boolean(metadata.hasAlpha),
  }
}

export interface EncodeImageOptions {
  targetFormat: 'jpeg' | 'png' | 'webp'
  width?: number
  height?: number
  fit?: 'cover' | 'inside' | 'contain'
  quality?: number
  background?: { r: number; g: number; b: number }
  transform?: (pipeline: Sharp) => Sharp
}

export interface EncodedVerifiedImage {
  buffer: Buffer
  format: 'jpeg' | 'png' | 'webp'
  contentType: string
  extension: string
  width: number
  height: number
  sizeBytes: number
}

/**
 * Decodes, auto-orients (EXIF), optionally transforms, encodes to the target format,
 * and verifies that the resulting binary header strictly matches the declared format.
 * Never swallows processing errors or falls back to an unprocessed input buffer.
 */
export async function encodeVerifiedImageBuffer(
  inputBuffer: Buffer,
  options: EncodeImageOptions,
): Promise<EncodedVerifiedImage> {
  await inspectImageBuffer(inputBuffer)

  let pipeline = sharp(inputBuffer, { limitInputPixels: MAX_PROCESSING_INPUT_PIXELS }).rotate()

  if (options.width || options.height) {
    pipeline = pipeline.resize(options.width, options.height, {
      fit: options.fit ?? 'cover',
      position: 'center',
      withoutEnlargement: options.fit === 'inside',
    })
  }

  if (options.transform) {
    pipeline = options.transform(pipeline)
  }

  if (options.targetFormat === 'jpeg') {
    pipeline = pipeline
      .flatten({ background: options.background ?? { r: 16, g: 12, b: 10 } })
      .jpeg({ quality: options.quality ?? 92 })
  } else if (options.targetFormat === 'png') {
    pipeline = pipeline.png({ compressionLevel: 8 })
  } else {
    pipeline = pipeline.webp({ quality: options.quality ?? 90 })
  }

  let outputData: Buffer
  let outputInfo: OutputInfo
  try {
    const result = await pipeline.toBuffer({ resolveWithObject: true })
    outputData = result.data
    outputInfo = result.info
  } catch {
    throw new ImageIntegrityError(
      'Bildbearbetningen misslyckades. Försök igen.',
      500,
      'IMAGE_PROCESSING_FAILED',
    )
  }

  const verifiedFormat = detectImageFormatFromBytes(outputData)
  if (!outputData || outputData.byteLength === 0 || verifiedFormat !== options.targetFormat) {
    throw new ImageIntegrityError(
      'Den bearbetade bilden uppfyllde inte formatkontrollen. Försök igen.',
      500,
      'IMAGE_FORMAT_VERIFICATION_FAILED',
    )
  }

  const meta = IMAGE_FORMAT_META[options.targetFormat]
  return {
    buffer: outputData,
    format: options.targetFormat,
    contentType: meta.contentType,
    extension: meta.extension,
    width: outputInfo.width,
    height: outputInfo.height,
    sizeBytes: outputData.byteLength,
  }
}

/**
 * Encodes a verified image buffer as a bounded temporary data URL for preview-only responses.
 */
export function buildTemporaryPreviewDataUrl(encoded: { buffer: Buffer; contentType: string }): string {
  if (encoded.buffer.byteLength > MAX_PREVIEW_DATA_URL_BYTES) {
    throw new ImageIntegrityError(
      'Förhandsvisningen blev för stor för att returneras. Försök igen med en mindre bild.',
      413,
      'PREVIEW_TOO_LARGE',
    )
  }
  return `data:${encoded.contentType};base64,${encoded.buffer.toString('base64')}`
}

/**
 * Validates that a media URL intended for permanent database persistence is NOT a temporary
 * browser object URL (`blob:`), inline data URL (`data:`), or unsafe scheme.
 * Preserves full compatibility with existing relative `/...` and historical HTTPS URLs.
 */
export function isPermanentMediaReference(rawUrl: string | null | undefined): boolean {
  if (rawUrl === null || rawUrl === undefined) return true
  const trimmed = rawUrl.trim()
  if (!trimmed) return true
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('blob:') || lower.startsWith('data:') || lower.startsWith('javascript:') || lower.startsWith('file:')) {
    return false
  }
  return isSafeAssetOrHttpUrl(trimmed, true)
}

/**
 * Escapes user-provided text safely for XML/SVG text nodes.
 */
export function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
