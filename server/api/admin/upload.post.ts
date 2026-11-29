import fs from 'node:fs/promises'
import path from 'node:path'
import { put } from '@vercel/blob'
import { nanoid } from 'nanoid'
import { requireAdminAuth } from '../../utils/auth'

const ALLOWED_ADMIN_EXTENSIONS = new Set([
  // Bilder (ej .svg pga XSS-risk i publik blob)
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif',
  // Ljud (låtar & röstmemon)
  '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.webm', '.opus',
  // Video
  '.mp4', '.mov',
  // EPK-dokument
  '.pdf',
])

const ALLOWED_ADMIN_MIME_PREFIXES = ['image/', 'audio/', 'video/']
const ALLOWED_ADMIN_EXACT_MIMES = new Set(['application/pdf', 'application/octet-stream'])
const BLOCKED_ADMIN_MIMES = new Set(['image/svg+xml', 'text/html', 'application/javascript', 'text/javascript'])

export default defineEventHandler(async (event) => {
  await requireAdminAuth(event)

  let multipartData
  try {
    multipartData = await readMultipartFormData(event)
  } catch (parseError: unknown) {
    console.error('[Upload] Multipart parse error:', parseError)
    const errMsg = parseError instanceof Error ? parseError.message : 'Ogiltigt format'
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: `Kunde inte läsa uppladdad fil: ${errMsg}`,
    })
  }

  if (!multipartData || multipartData.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Ingen fil skickades med.',
    })
  }

  const fileItem = multipartData.find((item) => item.name === 'file' || item.filename)
  if (!fileItem || !fileItem.data || fileItem.data.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Ingen giltig fil skickades med.',
    })
  }

  // Admin file size limit: 50 MB (allows full lossless or uncompressed audio files)
  const MAX_ADMIN_FILE_SIZE = 50 * 1024 * 1024
  if (fileItem.data.length > MAX_ADMIN_FILE_SIZE) {
    const sizeMb = (fileItem.data.length / (1024 * 1024)).toFixed(1)
    throw createError({
      statusCode: 413,
      statusMessage: 'Payload Too Large',
      message: `Filen är för stor (${sizeMb} MB). Maximal tillåten storlek är 50 MB.`,
    })
  }

  const originalName = fileItem.filename || 'upload.bin'
  const rawExt = path.extname(originalName).toLowerCase()
  const cleanExt = rawExt.replace(/[^a-z0-9.]/g, '')
  const mimeType = (fileItem.type || '').toLowerCase().split(';')[0]?.trim() || ''

  const isExtensionAllowed = ALLOWED_ADMIN_EXTENSIONS.has(cleanExt)
  const isMimeAllowed = !mimeType || (
    !BLOCKED_ADMIN_MIMES.has(mimeType) && (
      ALLOWED_ADMIN_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix)) ||
      ALLOWED_ADMIN_EXACT_MIMES.has(mimeType)
    )
  )

  if (!isExtensionAllowed || !isMimeAllowed) {
    throw createError({
      statusCode: 415,
      statusMessage: 'Unsupported Media Type',
      message: `Filtypen "${cleanExt || mimeType || 'okänd'}" är inte tillåten. Tillåtna format: bilder (JPG, PNG, WebP, GIF, AVIF), ljud (MP3, WAV, M4A, OGG, FLAC, WebM), video (MP4, MOV) och PDF.`,
    })
  }

  const safeFilename = `${Date.now()}-${nanoid(6)}${cleanExt}`

  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV)
  const blobToken = getBlobToken()
  const hasBlobToken = Boolean(blobToken)

  // 1. Production / Vercel Blob storage
  if (hasBlobToken && blobToken) {
    try {
      const blob = await put(`media/${safeFilename}`, fileItem.data, {
        access: 'public',
        token: blobToken,
        contentType: fileItem.type || 'application/octet-stream',
      })
      return {
        success: true,
        url: blob.url,
        provider: 'vercel-blob',
      }
    } catch (blobError: unknown) {
      console.error('[Upload] Vercel Blob error:', blobError)
      const errMsg = blobError instanceof Error ? blobError.message : String(blobError)
      // When deployed to Vercel, the filesystem is read-only so we cannot fall back to local disk
      if (isVercel) {
        throw createError({
          statusCode: 502,
          statusMessage: 'Blob Storage Error',
          message: `Uppladdning till Vercel Blob misslyckades: ${errMsg}`,
        })
      }
      console.warn('[Upload] Vercel Blob misslyckades i utvecklingsmiljö, faller tillbaka till lokal disk...')
    }
  } else if (isVercel) {
    // We are running on Vercel without a Blob token configured
    console.error('[Upload] Vercel runtime detected but BLOB_READ_WRITE_TOKEN is missing.')
    throw createError({
      statusCode: 500,
      statusMessage: 'Storage Not Configured',
      message: 'Vercel Blob Storage är inte konfigurerat (BLOB_READ_WRITE_TOKEN saknas i Vercels miljövariabler).',
    })
  }

  // 2. Local File System Fallback (for local development)
  try {
    const uploadDir = path.resolve(process.cwd(), 'public/media/uploads')
    await fs.mkdir(uploadDir, { recursive: true })

    const filePath = path.join(uploadDir, safeFilename)
    await fs.writeFile(filePath, fileItem.data)

    return {
      success: true,
      url: `/media/uploads/${safeFilename}`,
      provider: 'local',
    }
  } catch (fsError: unknown) {
    console.error('[Upload] Local save error:', fsError)
    const errMsg = fsError instanceof Error ? fsError.message : String(fsError)
    throw createError({
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      message: `Kunde inte spara filen på servern: ${errMsg}`,
    })
  }
})
