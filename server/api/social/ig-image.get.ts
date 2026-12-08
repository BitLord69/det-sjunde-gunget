import fs from 'node:fs'
import sharp from 'sharp'
import { resolveSafePublicImage } from '../../utils/url-validation'

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'sjundegunget.se',
  'www.sjundegunget.se',
  'detsjundegunget.se',
  'www.detsjundegunget.se',
])

function isAllowedRemoteImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return ALLOWED_EXTERNAL_HOSTS.has(host) || host.endsWith('.public.blob.vercel-storage.com')
  } catch {
    return false
  }
}

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const src = typeof query.src === 'string' ? query.src.trim() : ''

  if (!src) {
    throw createError({ statusCode: 400, message: 'Missing src parameter' })
  }

  let inputBuffer: Buffer

  if (src.startsWith('/')) {
    const safePath = resolveSafePublicImage(src)
    if (!safePath) {
      throw createError({ statusCode: 400, message: 'Invalid local image path' })
    }
    inputBuffer = fs.readFileSync(safePath)
  } else if (isAllowedRemoteImageUrl(src)) {
    const res = await fetch(src, { signal: AbortSignal.timeout(10000) })
    if (!res.ok) {
      throw createError({ statusCode: 502, message: 'Could not fetch remote image' })
    }
    const contentLength = Number(res.headers.get('content-length') || '0')
    if (contentLength > 15 * 1024 * 1024) {
      throw createError({ statusCode: 413, message: 'Image too large' })
    }
    const arrBuf = await res.arrayBuffer()
    if (arrBuf.byteLength > 15 * 1024 * 1024) {
      throw createError({ statusCode: 413, message: 'Image too large' })
    }
    inputBuffer = Buffer.from(arrBuf)
  } else {
    throw createError({ statusCode: 400, message: 'Image source host is not allowed' })
  }

  const jpegBuffer = await sharp(inputBuffer)
    .rotate()
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer()

  setResponseHeader(event, 'Content-Type', 'image/jpeg')
  setResponseHeader(event, 'Cache-Control', 'public, max-age=86400, s-maxage=86400')
  return jpegBuffer
})
