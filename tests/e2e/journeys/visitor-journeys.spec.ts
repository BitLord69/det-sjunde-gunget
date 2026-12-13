import { test, expect } from '@playwright/test'
import { attachErrorWatchers } from '../helpers/ui-assert'
import {
  assertNoDocumentOverflow,
  dismissCookieBannerNecessaryOnly,
} from '../helpers/layout-assertions'

const VARIANTS = [
  { name: 'Desktop', viewport: { width: 1366, height: 768 } },
  { name: 'Mobil', viewport: { width: 390, height: 844 } },
] as const

for (const variant of VARIANTS) {
  test.describe(`Besökarresor (${variant.name})`, () => {
    test.use({ viewport: variant.viewport })

    test(`1. Förstagångsbesökare (${variant.name})`, async ({ page }) => {
      const tracker = attachErrorWatchers(page)

      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await expect(page.locator('h1').first()).toBeVisible()
      await assertNoDocumentOverflow(page, `${variant.name} /`)

      // Cookie banner visible on fresh context and necessary-only choice works
      const necessaryBtn = page
        .locator('button:has-text("Endast nödvändiga"), button:has-text("Necessary only")')
        .first()
      await expect(necessaryBtn).toBeVisible()
      await necessaryBtn.click()
      await expect(necessaryBtn).toBeHidden()

      // Discover gigs & music links inside main content
      await expect(page.locator('main a[href*="/gigs"]').first()).toBeVisible()
      await expect(page.locator('main a[href*="/music"]').first()).toBeVisible()

      // Navigate to Bandet (/about) and Gallery (/gallery)
      await page.goto('/about', { waitUntil: 'domcontentloaded' })
      await expect(page.locator('h1').first()).toBeVisible()
      await assertNoDocumentOverflow(page, `${variant.name} /about`)

      await page.goto('/gallery', { waitUntil: 'load' })
      await expect(page.locator('h1').first()).toBeVisible()
      await assertNoDocumentOverflow(page, `${variant.name} /gallery`)
      await page.waitForTimeout(400)

      // Language switch to EN
      const enBtn = page.locator('button[aria-label="Switch to English"]').first()
      await enBtn.click()
      await expect(page).toHaveURL(/\/en/, { timeout: 8000 })

      // Reading glasses mode toggle
      const glassesBtn = page.locator('button:has-text("👓")').first()
      await glassesBtn.click()
      const hasGlasses = await page.evaluate(() =>
        document.body.classList.contains('reading-glasses-mode'),
      )
      expect(hasGlasses).toBe(true)
      await glassesBtn.click()

      tracker.assertClean()
    })

    test(`2. Musikfan (${variant.name})`, async ({ page }) => {
      const tracker = attachErrorWatchers(page)

      await page.goto('/music', { waitUntil: 'domcontentloaded' })
      await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(300)

      await assertNoDocumentOverflow(page, `${variant.name} /music`)

      // Exercise playback controls (play/pause, next track, mute)
      const playBtn = page
        .locator('button[aria-label*="Spela"], button[aria-label*="Pausa"], button[aria-label*="Play"], button[aria-label*="Pause"]')
        .first()
      await expect(playBtn).toBeVisible()
      await playBtn.click()
      await page.waitForTimeout(200)

      const nextBtn = page
        .locator('button[aria-label*="Nästa"], button[aria-label*="Next"]')
        .first()
      await nextBtn.click()
      await page.waitForTimeout(150)
      await nextBtn.click()
      await page.waitForTimeout(150)

      const muteBtn = page
        .locator('button[aria-label*="Ljud"], button[aria-label*="Sound"], button[aria-label*="Mute"]')
        .first()
      await muteBtn.click()

      // Navigate to Lyrics, Videos, Fan Central
      for (const route of ['/lyrics', '/videos', '/fancentral']) {
        await page.goto(route, { waitUntil: 'domcontentloaded' })
        await expect(page.locator('h1').first()).toBeVisible()
        await assertNoDocumentOverflow(page, `${variant.name} ${route}`)
      }

      tracker.assertClean()
    })

    test(`3. Eventarrangör (${variant.name})`, async ({ page }) => {
      const tracker = attachErrorWatchers(page)

      await page.goto('/contact', { waitUntil: 'domcontentloaded' })
      await dismissCookieBannerNecessaryOnly(page)
      await assertNoDocumentOverflow(page, `${variant.name} /contact`)

      // Email & EPK link discoverable
      await expect(page.locator('a[href^="mailto:"]').first()).toBeVisible()
      const epkLink = page.locator('a[href*="/epk"]').first()
      await expect(epkLink).toBeVisible()
      await epkLink.click()
      await page.waitForURL('**/epk')
      await assertNoDocumentOverflow(page, `${variant.name} /epk`)

      // Switch EPK tabs (Rider & Hospitality)
      const riderTab = page.locator('button:has-text("Rider"), button:has-text("Teknisk")').first()
      await riderTab.click()
      await page.waitForTimeout(150)

      const hospTab = page.locator('button:has-text("Loge"), button:has-text("Hospitality")').first()
      await hospTab.click()
      await page.waitForTimeout(150)

      // Return to /contact and submit mocked booking inquiry (NO real backend write)
      await page.goto('/contact', { waitUntil: 'load' })
      await page.waitForTimeout(400)
      let mockedRequestBody: Record<string, unknown> | null = null
      await page.route('**/api/contact', async (route) => {
        mockedRequestBody = route.request().postDataJSON() as Record<string, unknown>
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true }),
        })
      })

      const bookingForm = page.locator('main form').first()
      await bookingForm.locator('input[name="name"]').fill('Test Arrangör')
      await bookingForm.locator('input[name="email"]').fill('test@example.com')
      await bookingForm.locator('textarea[name="message"]').fill('Hej! Vi vill boka Det 7:e Gunget till blueskväll.')
      await bookingForm.locator('button[type="submit"]').click()

      await expect(bookingForm).toBeHidden()
      expect(mockedRequestBody?.name).toBe('Test Arrangör')

      tracker.assertClean()
    })
  })
}
