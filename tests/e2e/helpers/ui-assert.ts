import { expect, type Page } from '@playwright/test'
import { installProductionBlobGuard, type ProductionBlobGuard } from './resource-guard'

export interface PageErrorTracker {
  pageErrors: string[]
  consoleErrors: string[]
  serverErrors: string[]
  blobGuard: ProductionBlobGuard
  assertClean: () => void
  reset: () => void
}

const IGNORED_CONSOLE_PATTERNS = [
  /Download the Vue Devtools/i,
  /favicon\.ico/i,
  // External third-party embeds or optional preview failures shouldn't fail unrelated checks
  /youtube\.com|open\.spotify\.com|bandcamp\.com/i,
  // Missing local sample images in dev DB (e.g. old local.db test entries)
  /IPX_FILE_NOT_FOUND/i,
]

export function attachErrorWatchers(page: Page): PageErrorTracker {
  const blobGuard = installProductionBlobGuard(page)
  const tracker: PageErrorTracker = {
    pageErrors: [],
    consoleErrors: [],
    serverErrors: [],
    blobGuard,
    reset() {
      tracker.pageErrors = []
      tracker.consoleErrors = []
      tracker.serverErrors = []
      blobGuard.unexpectedAudioOrOtherUrls.length = 0
    },
    assertClean() {
      expect(tracker.pageErrors, `Oväntade JS-fel på sidan:\n${tracker.pageErrors.join('\n')}`).toEqual([])
      expect(tracker.serverErrors, `HTTP 5xx-svar från servern:\n${tracker.serverErrors.join('\n')}`).toEqual([])
      expect(tracker.consoleErrors, `Console errors:\n${tracker.consoleErrors.join('\n')}`).toEqual([])
      expect(
        blobGuard.unexpectedAudioOrOtherUrls,
        `Oväntade anrop till produktionens Vercel Blob-lagring under lokala tester:\n${blobGuard.unexpectedAudioOrOtherUrls.join('\n')}`,
      ).toEqual([])
    },
  }

  page.on('pageerror', (err) => {
    tracker.pageErrors.push(err.message)
  })

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (IGNORED_CONSOLE_PATTERNS.some((re) => re.test(text))) return
    // Ignore standard 401/403 console logs when deliberately testing unauthenticated redirects
    if (/Failed to load resource: the server responded with a status of (401|403)/.test(text)) return
    tracker.consoleErrors.push(text)
  })

  page.on('response', (res) => {
    if (res.status() >= 500 && res.url().startsWith('http://127.0.0.1') || (res.status() >= 500 && res.url().includes('sjundegunget.se'))) {
      tracker.serverErrors.push(`${res.status()} ${res.url()}`)
    }
  })

  return tracker
}

export async function expectNoHorizontalOverflow(page: Page, contextLabel: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(
    scrollWidth,
    `Horisontell overflow upptäckt (${contextLabel}): scrollWidth=${scrollWidth}px > innerWidth=${innerWidth}px`,
  ).toBeLessThanOrEqual(innerWidth + 2)
}

export async function acceptCookieConsentIfVisible(page: Page) {
  const acceptBtn = page.locator('button:has-text("Acceptera alla"), button:has-text("Accept all")').first()
  if (await acceptBtn.isVisible().catch(() => false)) {
    await acceptBtn.click()
    await page.waitForTimeout(200)
  }
}
