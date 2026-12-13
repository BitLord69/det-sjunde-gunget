import type { Page } from '@playwright/test'

// Tiny valid 1x1 transparent PNG (68 bytes) used to stub production Vercel Blob images
// during isolated local E2E runs so ZERO bytes are ever downloaded from production Blob storage.
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|avif)(\?.*)?$/i

export interface ProductionBlobGuard {
  interceptedImageUrls: string[]
  unexpectedAudioOrOtherUrls: string[]
}

/**
 * Installs a deterministic network boundary preventing ANY automated test from
 * transmitting live requests to production Vercel Blob storage (*.blob.vercel-storage.com).
 *
 * - Legacy DB image references to Vercel Blob are stubbed locally with a 1x1 PNG so
 *   layout/accessibility/responsive tests run cleanly with 0 production egress.
 * - Unexpected production audio/other requests are aborted and recorded as a violation
 *   (audio tests that intentionally exercise playback mount local MP3 fixtures first).
 */
export function installProductionBlobGuard(page: Page): ProductionBlobGuard {
  const guard: ProductionBlobGuard = {
    interceptedImageUrls: [],
    unexpectedAudioOrOtherUrls: [],
  }

  // Register route safely with .catch() so closing a page mid-registration never causes an unhandled rejection.
  // Playwright applies routes in LIFO order; callers that mount audio fixtures after attachErrorWatchers
  // take precedence for audio URLs while all Vercel Blob images remain stubbed locally.
  void page
    .route(/^https:\/\/[^/]+\.blob\.vercel-storage\.com\/.*/i, async (route) => {
      const url = route.request().url()
      if (IMAGE_EXT_RE.test(url)) {
        guard.interceptedImageUrls.push(url)
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          headers: { 'Cache-Control': 'public, max-age=3600' },
          body: TINY_PNG_BUFFER,
        })
        return
      }

      // Unexpected non-image production Blob request (e.g. accidental audio preload or document fetch)
      guard.unexpectedAudioOrOtherUrls.push(url)
      await route.abort('blockedbyclient')
    })
    .catch(() => {
      // Page may already be closing; ignore teardown IPC race
    })

  return guard
}

export async function installProductionBlobGuardAsync(page: Page): Promise<ProductionBlobGuard> {
  const guard: ProductionBlobGuard = {
    interceptedImageUrls: [],
    unexpectedAudioOrOtherUrls: [],
  }

  await page.route(/^https:\/\/[^/]+\.blob\.vercel-storage\.com\/.*/i, async (route) => {
    const url = route.request().url()
    if (IMAGE_EXT_RE.test(url)) {
      guard.interceptedImageUrls.push(url)
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'Cache-Control': 'public, max-age=3600' },
        body: TINY_PNG_BUFFER,
      })
      return
    }

    guard.unexpectedAudioOrOtherUrls.push(url)
    await route.abort('blockedbyclient')
  })

  return guard
}
