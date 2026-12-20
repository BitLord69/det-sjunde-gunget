/**
 * Selects the appropriate `@nuxt/image` provider for a media URL (Phase 3.2C).
 *
 * - Static bundled site assets (e.g. `/media/brand/...`, `/media/band/...`, `/media/og/...`)
 *   return `undefined`, preserving full default IPX / Vercel image optimization (WebP + resize).
 * - Dynamic API-served media (`/api/...`, e.g. isolated `/api/e2e-media/...`), runtime local
 *   uploads (`/media/uploads/...` not present in build-time `.output/public`), in-memory browser
 *   previews (`blob:`, `data:`), and remote/CDN URLs (`https://`, `http://` such as Vercel Blob
 *   CDN assets) return `'none'` so they render directly without failing IPX filesystem 404 or
 *   unconfigured external-domain 403 errors.
 */
export function resolveNuxtImgProvider(src?: string | null): 'none' | undefined {
  if (!src) return undefined
  const trimmed = src.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('/api/')
    || lower.startsWith('/media/uploads/')
    || lower.startsWith('blob:')
    || lower.startsWith('data:')
    || lower.startsWith('https://')
    || lower.startsWith('http://')
  ) {
    return 'none'
  }
  return undefined
}
