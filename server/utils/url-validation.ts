import fs from 'node:fs'
import path from 'node:path'

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])

/**
 * Resolves a relative asset path strictly inside `<cwd>/public` and verifies it is an allowed image file.
 */
export function resolveSafePublicImage(rawPath: string): string | null {
  if (!rawPath || rawPath.startsWith('http://') || rawPath.startsWith('https://')) {
    return null
  }
  const cleanPath = rawPath.replace(/^\/+/, '')
  if (!cleanPath) return null

  const publicRoot = path.resolve(process.cwd(), 'public')
  const candidate = path.resolve(publicRoot, cleanPath)
  if (!candidate.startsWith(publicRoot + path.sep)) {
    return null
  }

  const ext = path.extname(candidate).toLowerCase()
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return null
  }

  try {
    if (!fs.existsSync(candidate)) return null
    const stat = fs.statSync(candidate)
    return stat.isFile() ? candidate : null
  } catch {
    return null
  }
}

/**
 * Validates that a URL is either a safe relative `/...` path or an `http(s)://` URL (blocking `javascript:`, `data:`, etc.).
 */
export function isSafeAssetOrHttpUrl(rawUrl: string, allowRelative = true): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  if (allowRelative && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return !/[\r\n]/.test(trimmed)
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}
