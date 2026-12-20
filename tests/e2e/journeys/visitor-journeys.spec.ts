import { test, expect } from '@playwright/test'
import { attachErrorWatchers } from '../helpers/ui-assert'
import { mountDeterministicJukeboxFixtures, openFixtureJukebox } from '../helpers/audio-fixtures'
import {
  assertNoDocumentOverflow,
  waitForHydration,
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
      await waitForHydration(page)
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
      await waitForHydration(page)
      await expect(page.locator('h1').first()).toBeVisible()
      await assertNoDocumentOverflow(page, `${variant.name} /about`)

      await page.goto('/gallery', { waitUntil: 'load' })
      await waitForHydration(page)
      await expect(page.locator('h1').first()).toBeVisible()
      await assertNoDocumentOverflow(page, `${variant.name} /gallery`)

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
      const { requestedAudioUrls } = await mountDeterministicJukeboxFixtures(page)

      await openFixtureJukebox(page)
      await dismissCookieBannerNecessaryOnly(page)

      const cabinet = page.getByTestId('jukebox-cabinet')
      await expect(cabinet).toBeVisible()
      await assertNoDocumentOverflow(page, `${variant.name} /music`)

      // Initial state: not autoplaying, first track loaded
      await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
      const initialSongId = await cabinet.getAttribute('data-song-id')
      expect(initialSongId, 'Expected initial song ID to be populated').toBeTruthy()

      // Play and verify actual HTML5 file playback progression past the 1.6s vinyl lead-in
      const playBtn = page
        .locator('button[aria-label*="Spela"], button[aria-label*="Pausa"], button[aria-label*="Play"], button[aria-label*="Pause"]')
        .first()
      await expect(playBtn).toBeVisible()
      await playBtn.click()

      await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
      await expect(cabinet).toHaveAttribute('data-audio-playing', 'true')
      await expect(cabinet).not.toContainText('Blues Preview Groove')
      await expect
        .poll(async () => Number(await cabinet.getAttribute('data-audio-duration')), { timeout: 6000 })
        .toBeLessThan(10)
      await expect
        .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), {
          timeout: 8000,
          message: 'Expected real HTML5 audio playback currentTime to advance past 0.3s',
        })
        .toBeGreaterThan(0.3)

      // Pause and verify playback time stops advancing
      await playBtn.click()
      await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
      const pausedAt = Number(await cabinet.getAttribute('data-audio-time'))
      await page.waitForTimeout(450)
      const afterPauseWait = Number(await cabinet.getAttribute('data-audio-time'))
      expect(Math.abs(afterPauseWait - pausedAt)).toBeLessThanOrEqual(0.15)

      // Resume and verify playback continues advancing
      await playBtn.click()
      await expect(cabinet).toHaveAttribute('data-audio-playing', 'true')
      await expect
        .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), {
          timeout: 6000,
          message: 'Expected resumed playback time to advance beyond paused position',
        })
        .toBeGreaterThan(pausedAt + 0.25)

      // Next track: verify track identity changes, new audio URL requested, and playback progresses
      const nextBtn = page
        .locator('button[aria-label*="Nästa"], button[aria-label*="Next"]')
        .first()
      await nextBtn.click()
      await expect
        .poll(async () => await cabinet.getAttribute('data-song-id'), { timeout: 4000 })
        .not.toBe(initialSongId)
      await expect
        .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), {
          timeout: 8000,
          message: 'Expected track 2 playback time to advance past 0.25s',
        })
        .toBeGreaterThan(0.25)
      expect(new Set(requestedAudioUrls).size).toBeGreaterThanOrEqual(2)

      // Mute & unmute state verification
      const muteBtn = page
        .locator('button[aria-label*="ljud" i], button[aria-label*="sound" i], button[aria-label*="mute" i]')
        .first()
      await muteBtn.click()
      await expect(cabinet).toHaveAttribute('data-audio-muted', 'true')
      await expect(muteBtn).toHaveAttribute('aria-pressed', 'true')
      await muteBtn.click()
      await expect(cabinet).toHaveAttribute('data-audio-muted', 'false')
      await expect(muteBtn).toHaveAttribute('aria-pressed', 'false')

      // Navigate to Lyrics, Videos, Fan Central
      for (const route of ['/lyrics', '/videos', '/fancentral']) {
        await page.goto(route, { waitUntil: 'domcontentloaded' })
        await waitForHydration(page)
        await expect(page.locator('h1').first()).toBeVisible()
        await assertNoDocumentOverflow(page, `${variant.name} ${route}`)
      }

      tracker.assertClean()
    })

    test(`3. Eventarrangör (${variant.name})`, async ({ page }) => {
      const tracker = attachErrorWatchers(page)

      await page.goto('/contact', { waitUntil: 'domcontentloaded' })
      await waitForHydration(page)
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
      await expect(riderTab).toHaveAttribute('aria-selected', 'true')

      const hospTab = page.locator('button:has-text("Loge"), button:has-text("Hospitality")').first()
      await hospTab.click()
      await expect(hospTab).toHaveAttribute('aria-selected', 'true')

      // Return to /contact and submit mocked booking inquiry (NO real backend write)
      await page.goto('/contact', { waitUntil: 'load' })
      await waitForHydration(page)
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

test.describe('Bokning före hydrering', () => {
  test.use({ javaScriptEnabled: false })

  test('Formuläret kan inte skicka kontaktuppgifter via en vanlig GET', async ({ page }) => {
    await page.goto('/contact')
    await expect(page.locator('main form button[type="submit"]').first()).toBeDisabled()
  })
})
