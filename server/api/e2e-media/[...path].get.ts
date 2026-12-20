import fs from 'node:fs/promises'
import path from 'node:path'
import { sanitizeObjectKey } from '../../utils/storage/types'

const CONTENT_TYPES: Record<string, string> = {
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
  '.pdf': 'application/pdf',
}

/**
 * Isolated test-only media reader.
 * Strictly disabled in production (Vercel) and whenever E2E_LOCAL_STORAGE + E2E_MEDIA_ROOT
 * are not explicitly configured. Prevents automated tests from writing synthetic files
 * into public/media/uploads/.
 */
export default defineEventHandler(async (event) => {
  if (process.env.VERCEL || process.env.VERCEL_ENV || process.env.E2E_LOCAL_STORAGE !== '1') {
    throw createError({ statusCode: 404, message: 'Not Found' })
  }

  const rootEnv = process.env.E2E_MEDIA_ROOT?.trim()
  if (!rootEnv) {
    throw createError({ statusCode: 404, message: 'Not Found' })
  }

  const rawParam = getRouterParam(event, 'path') || ''
  const safeKey = sanitizeObjectKey(rawParam)
  if (!safeKey) {
    throw createError({ statusCode: 400, message: 'Invalid path' })
  }

  const rootDir = path.resolve(rootEnv)
  const absPath = path.resolve(rootDir, safeKey)
  if (!absPath.startsWith(rootDir + path.sep)) {
    throw createError({ statusCode: 403, message: 'Forbidden' })
  }

  try {
    const data = await fs.readFile(absPath)
    const ext = path.extname(absPath).toLowerCase()
    setHeader(event, 'Content-Type', CONTENT_TYPES[ext] || 'application/octet-stream')
    setHeader(event, 'Cache-Control', 'no-store')
    return data
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw createError({ statusCode: 404, message: 'Not Found' })
    }
    throw err
  }
})
