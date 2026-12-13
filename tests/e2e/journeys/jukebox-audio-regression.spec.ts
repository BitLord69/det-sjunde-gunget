import { test, expect } from '@playwright/test'
import { attachErrorWatchers, expectNoHorizontalOverflow } from '../helpers/ui-assert'
import { mountDeterministicJukeboxFixtures } from '../helpers/audio-fixtures'
import { dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const PLAY_BTN_SELECTOR =
  'button[aria-label*="Spela"], button[aria-label*="Pausa"], button[aria-label*="Play"], button[aria-label*="Pause"]'
const NEXT_BTN_SELECTOR = 'button[aria-label*="Nästa"], button[aria-label*="Next"]'
const PREV_BTN_SELECTOR = 'button[aria-label*="Föregående"], button[aria-label*="Previous"]'
const MUTE_BTN_SELECTOR = 'button[aria-label*="ljud" i], button[aria-label*="sound" i], button[aria-label*="mute" i]'
const REPEAT_BTN_SELECTOR =
  'button[aria-label*="repeter" i], button[aria-label*="upprep" i], button[aria-label*="repeat" i], button[aria-label*="loop" i]'

test.describe('Jukebox Audio & Bandwidth Regression Suite (JB-01..JB-27, BW-01..BW-12)', () => {
  test('BW-01..BW-08 & JB-01..JB-11, JB-18, JB-22..JB-24, JB-27: Full desktop playback lifecycle, MP3 decoding, keyboard, and bandwidth efficiency', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    const tracker = attachErrorWatchers(page)
    const fixtures = await mountDeterministicJukeboxFixtures(page, { shortTrackPattern: /7e_Gunget/i })

    // BW-01: Open public homepage -> ZERO audio downloads
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await dismissCookieBannerNecessaryOnly(page)
    expect(fixtures.requestedAudioUrls).toHaveLength(0)

    // BW-02 & JB-01: Open music page without pressing Play -> ZERO recording downloads, idle state
    await page.goto('/music', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)
    expect(fixtures.requestedAudioUrls).toHaveLength(0)

    // BW-03 & BW-04: Browse song filter tabs without pressing Play -> ZERO audio downloads
    const originalFilterBtn = page.locator('button:has-text("Egna låtar")').first()
    if (await originalFilterBtn.isVisible().catch(() => false)) {
      await originalFilterBtn.click()
      await page.locator('button:has-text("Alla")').first().click()
    }
    expect(fixtures.requestedAudioUrls).toHaveLength(0)

    const cabinet = page.getByTestId('jukebox-cabinet')
    const playBtn = page.locator(PLAY_BTN_SELECTOR).first()
    const nextBtn = page.locator(NEXT_BTN_SELECTOR).first()
    const prevBtn = page.locator(PREV_BTN_SELECTOR).first()
    const muteBtn = page.locator(MUTE_BTN_SELECTOR).first()
    const repeatBtn = page.locator(REPEAT_BTN_SELECTOR).first()
    const scrubber = page
      .locator('input[type="range"][aria-label*="Uppspelningsposition"], input[type="range"][aria-label*="Playback position"]')
      .first()
    const volumeSlider = page
      .locator('input[type="range"][aria-label*="Volym"], input[type="range"][aria-label*="Volume"]')
      .first()

    // JB-01: Idle state — no fake playing, no synthetic music
    await expect(cabinet).toHaveAttribute('data-audio-status', 'idle')
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    await expect(cabinet).toHaveAttribute('data-audio-error', '')
    await expect(cabinet).not.toContainText('Blues Preview Groove')
    const song1Id = await cabinet.getAttribute('data-song-id')
    expect(song1Id).toBeTruthy()

    // JB-24 & JB-02 & BW-05: Keyboard Play -> real MP3 fixture requested and decoded
    await playBtn.focus()
    await expect(playBtn).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'true')
    await expect(playBtn).toHaveAttribute('aria-pressed', 'true')
    // Only ONE track recording was requested (no catalogue-wide download)
    const uniqueRequestedBeforePause = new Set(fixtures.requestedAudioUrls)
    expect(uniqueRequestedBeforePause.size).toBe(1)

    // JB-27: Real MP3 duration (~6s) and real playback time progression
    await expect
      .poll(async () => Number(await cabinet.getAttribute('data-audio-duration')), { timeout: 6000 })
      .toBeGreaterThan(4)
    await expect
      .poll(async () => Number(await cabinet.getAttribute('data-audio-duration')), { timeout: 6000 })
      .toBeLessThan(10)
    await expect
      .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), { timeout: 8000 })
      .toBeGreaterThan(0.35)

    // JB-04 & JB-05 & BW-06: Pause & Resume reuse buffered audio without full re-download
    const requestCountBeforePause = fixtures.requestedAudioUrls.length
    await playBtn.click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'paused')
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    const pausedTime = Number(await cabinet.getAttribute('data-audio-time'))

    await playBtn.click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing')
    expect(fixtures.requestedAudioUrls.length).toBe(requestCountBeforePause)
    await expect
      .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), { timeout: 6000 })
      .toBeGreaterThan(pausedTime + 0.1)

    // JB-09: Seeking forward & backward
    await scrubber.evaluate((el) => {
      const input = el as HTMLInputElement
      input.value = '3.5'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect
      .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), { timeout: 4000 })
      .toBeGreaterThanOrEqual(3.2)

    // JB-10 & JB-11: Volume & Mute/Unmute restoration
    await volumeSlider.evaluate((el) => {
      const input = el as HTMLInputElement
      input.value = '0.45'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect(cabinet).toHaveAttribute('data-audio-volume', '0.45')
    await muteBtn.click()
    await expect(cabinet).toHaveAttribute('data-audio-muted', 'true')
    await muteBtn.click()
    await expect(cabinet).toHaveAttribute('data-audio-muted', 'false')
    await expect(cabinet).toHaveAttribute('data-audio-volume', '0.45')

    // JB-06 & JB-07 & BW-07: Next & Previous track
    await nextBtn.click()
    const song2Id = await cabinet.getAttribute('data-song-id')
    expect(song2Id).toBeTruthy()
    expect(song2Id).not.toBe(song1Id)
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })

    await prevBtn.click()
    await expect(cabinet).toHaveAttribute('data-song-id', song1Id!)
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })

    // JB-18: Rapid track changes settle cleanly on final track
    await nextBtn.click()
    await nextBtn.click()
    await nextBtn.click()
    await nextBtn.click()
    await expect(cabinet).toHaveAttribute('data-song-id', song1Id!)
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })

    // JB-08 & JB-22: Direct keypad selection B1 (short 2.2s MP3) -> natural completion (repeat off)
    await expect(repeatBtn).toHaveAttribute('aria-pressed', 'false')
    await page.locator('button:has-text("B1")').first().click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
    await expect(cabinet).toHaveAttribute('data-audio-status', 'ended', { timeout: 10_000 })
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')

    // JB-23 & BW-08: Navigation away stops playback and triggers zero extra downloads
    await playBtn.click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
    const requestsBeforeNav = fixtures.requestedAudioUrls.length
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('h1').first()).toBeVisible()
    await page.goto('/music', { waitUntil: 'domcontentloaded' })
    await expect(page.getByTestId('jukebox-cabinet')).toHaveAttribute('data-audio-playing', 'false')
    expect(fixtures.requestedAudioUrls.length).toBe(requestsBeforeNav)

    tracker.assertClean()
  })

  test('JB-13, JB-15, JB-16, JB-17, JB-24, JB-25, BW-10, BW-11: Unavailable track shows approved SV/EN error, Retry succeeds/fails cleanly, switching clears error', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    const fixtures = await mountDeterministicJukeboxFixtures(page, {
      failFirstPattern: /7e_Gunget/i,
      failFirstCount: 2, // Fail initial attempt + first Retry (JB-16), succeed on second Retry (JB-15)
    })

    // Swedish error message verification
    await page.goto('/music', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)

    const cabinet = page.getByTestId('jukebox-cabinet')
    await page.locator('button:has-text("B1")').first().click()

    // JB-13: Error state, approved Swedish heading/message/button, NO fake playing
    await expect(cabinet).toHaveAttribute('data-audio-status', 'error', { timeout: 8000 })
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    await expect(cabinet).toHaveAttribute('data-audio-time', '0.00')
    const errorBox = page.getByTestId('jukebox-audio-error')
    await expect(errorBox).toBeVisible()
    await expect(errorBox).toContainText('Aj då! Nålen hoppade ur spåret.')
    await expect(errorBox).toContainText('Vi kunde inte spela den här låten just nu. Försök igen.')
    const retryBtn = page.getByTestId('jukebox-retry-btn')
    await expect(retryBtn).toBeVisible()
    await expect(retryBtn).toHaveText('Försök igen')
    // Must never leak infrastructure/provider details
    await expect(errorBox).not.toContainText(/vercel|blob|quota|503|404/i)

    // JB-16 & BW-10: First Retry fails again cleanly without uncontrolled loop
    const reqsBeforeRetry1 = fixtures.requestedAudioUrls.length
    await retryBtn.focus()
    await expect(retryBtn).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(cabinet).toHaveAttribute('data-audio-status', 'error', { timeout: 8000 })
    await expect(errorBox).toBeVisible()
    expect(fixtures.requestedAudioUrls.length).toBeLessThanOrEqual(reqsBeforeRetry1 + 2)

    // JB-15: Second Retry succeeds -> error disappears, real audio plays
    await retryBtn.click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
    await expect(errorBox).toBeHidden()
    await expect
      .poll(async () => Number(await cabinet.getAttribute('data-audio-time')), { timeout: 8000 })
      .toBeGreaterThan(0.25)

    // JB-17: Force persistent failure on B1, then switch to A1 -> error clears and A1 plays
    fixtures.setFailPattern(/7e_Gunget/i)
    await page.locator('button:has-text("B1")').first().click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'error', { timeout: 8000 })
    await page.locator('button:has-text("A1")').first().click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
    await expect(errorBox).toBeHidden()

    // JB-25: English error wording verification on /en/music
    await page.goto('/en/music', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('button:has-text("B1")').first().click()
    const enErrorBox = page.getByTestId('jukebox-audio-error')
    await expect(enErrorBox).toBeVisible({ timeout: 8000 })
    await expect(enErrorBox).toContainText('Oops! The needle jumped out of the groove.')
    await expect(enErrorBox).toContainText("We couldn't play this song right now. Please try again.")
    await expect(page.getByTestId('jukebox-retry-btn')).toHaveText('Try again')
  })

  test('JB-14, JB-12, JB-19, JB-20, JB-21, BW-09: Invalid MP3 decode failure, missing recording, delayed load cancellation, and complete storage outage', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 })

    // Inject one song with NO audioUrl into /api/songs response to test JB-12 without touching DB
    await page.route('**/api/songs', async (route) => {
      const res = await route.fetch()
      const songs = await res.json()
      songs.push({
        id: 'song-no-audio-fixture',
        title: 'Unreleased Demo',
        isOriginal: false,
        embedProvider: 'spotify',
        embedUrl: '',
        audioUrl: null,
        coverImage: null,
        duration: null,
        sortOrder: 99,
      })
      await route.fulfill({ response: res, json: songs })
    })

    const fixtures = await mountDeterministicJukeboxFixtures(page, {
      invalidMediaPattern: /7e_Gunget/i,
      delayedTrackPattern: /Himlen_gra_ter/i,
      delayMs: 3500,
    })

    // Navigate client-side from /about -> /music so useFetch('/api/songs') executes in browser
    // and receives the synthetic track with audioUrl: null (without mutating the database)
    await page.goto('/about', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/music"]').first().click()
    await page.waitForURL('**/music')
    await expect(page.locator('button:has-text("C1")').first()).toBeVisible({ timeout: 10_000 })

    const cabinet = page.getByTestId('jukebox-cabinet')

    // JB-14: Invalid corrupt MP3 fails gracefully with NO synthetic playback
    await page.locator('button:has-text("B1")').first().click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'error', { timeout: 8000 })
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    await expect(page.getByTestId('jukebox-audio-error')).toBeVisible()

    // JB-19 & JB-20: Delayed track enters loading state (not playing), and switching cancels cleanly without misleading error
    await page.locator('button:has-text("B2")').first().click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'loading')
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    await expect(page.getByTestId('jukebox-audio-loading')).toBeVisible()

    // Cancel by switching immediately to working track A1
    await page.locator('button:has-text("A1")').first().click()
    fixtures.releaseDelayed()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })
    await expect(page.getByTestId('jukebox-audio-error')).toBeHidden()

    // JB-12: Missing recording shows friendly unavailable message with NO Retry button
    await page.locator('button:has-text("C1")').first().click()
    await expect(cabinet).toHaveAttribute('data-audio-status', 'unavailable')
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    await expect(page.getByTestId('jukebox-audio-unavailable')).toContainText('Den här låten finns inte på skiva ännu.')
    await expect(page.getByTestId('jukebox-retry-btn')).toHaveCount(0)
  })

  test('JB-21 & BW-09: Complete storage outage causes zero automatic catalogue cascade and preserves site navigation', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    const fixtures = await mountDeterministicJukeboxFixtures(page, { outageAll: true })

    await page.goto('/music', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)

    const cabinet = page.getByTestId('jukebox-cabinet')
    await page.locator(PLAY_BTN_SELECTOR).first().click()

    await expect(cabinet).toHaveAttribute('data-audio-status', 'error', { timeout: 8000 })
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    const reqCountAtError = fixtures.requestedAudioUrls.length
    expect(reqCountAtError).toBeGreaterThanOrEqual(1)
    expect(reqCountAtError).toBeLessThanOrEqual(2) // Single track only, never catalogue-wide

    // Wait briefly to confirm no background retry loop fires
    await page.waitForTimeout(1200)
    expect(fixtures.requestedAudioUrls.length).toBe(reqCountAtError)

    // Unrelated navigation remains usable
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('h1').first()).toBeVisible()
  })

  for (const vp of [
    { label: 'Narrow mobile (320×568)', width: 320, height: 568, hasMobileSelect: true },
    { label: 'Small mobile (360×800)', width: 360, height: 800, hasMobileSelect: true },
    { label: 'Modern mobile (390×844)', width: 390, height: 844, hasMobileSelect: true },
    { label: 'Tablet (768×1024)', width: 768, height: 1024, hasMobileSelect: false },
  ]) {
    test(`Mobile/Tablet playback & responsive error-state geometry: ${vp.label}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await mountDeterministicJukeboxFixtures(page, { brokenTrackPattern: /7e_Gunget/i })

      await page.goto('/music', { waitUntil: 'domcontentloaded' })
      await dismissCookieBannerNecessaryOnly(page)

      const cabinet = page.getByTestId('jukebox-cabinet')
      const initialSongId = await cabinet.getAttribute('data-song-id')

      // 1. Valid track playback on mobile/tablet
      if (vp.hasMobileSelect) {
        const quickSelect = cabinet.locator('select').first()
        await expect(quickSelect).toBeVisible()
        const secondOptionVal = await quickSelect.locator('option').nth(1).getAttribute('value')
        expect(secondOptionVal).toBeTruthy()
        await quickSelect.selectOption(secondOptionVal!)
      } else {
        await page.locator('button:has-text("A2")').first().click()
      }

      await expect
        .poll(async () => await cabinet.getAttribute('data-song-id'), { timeout: 4000 })
        .not.toBe(initialSongId)
      await expect(cabinet).toHaveAttribute('data-audio-status', 'playing', { timeout: 10_000 })

      // 2. Trigger error state (B1) and verify geometry, readability, visibility, and zero overflow
      if (vp.hasMobileSelect) {
        const quickSelect = cabinet.locator('select').first()
        const b1OptionVal = await quickSelect.locator('option').nth(2).getAttribute('value')
        if (b1OptionVal) await quickSelect.selectOption(b1OptionVal)
      } else {
        await page.locator('button:has-text("B1")').first().click()
      }

      await expect(cabinet).toHaveAttribute('data-audio-status', 'error', { timeout: 8000 })
      const errorBox = page.getByTestId('jukebox-audio-error')
      const retryBtn = page.getByTestId('jukebox-retry-btn')
      await expect(errorBox).toBeVisible()
      await expect(retryBtn).toBeVisible()

      // Verify Retry button fits cleanly inside viewport without clipping
      const box = await retryBtn.boundingBox()
      expect(box).toBeTruthy()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width)
      expect(box!.height).toBeGreaterThanOrEqual(32)

      await expectNoHorizontalOverflow(page, `music error state ${vp.label}`)
    })
  }
})
