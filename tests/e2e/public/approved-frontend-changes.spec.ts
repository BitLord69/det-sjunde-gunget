import { test, expect, type Page } from '@playwright/test'
import { mountDeterministicJukeboxFixtures } from '../helpers/audio-fixtures'
import { attachErrorWatchers, expectNoHorizontalOverflow } from '../helpers/ui-assert'

const CAPTURE_DIR = process.env.CAPTURE_COMPARISON_DIR || ''

async function maybeCapture(page: Page, filename: string) {
  if (!CAPTURE_DIR) return
  await page.screenshot({ path: `${CAPTURE_DIR}/${filename}` })
}

async function setCookieConsent(page: Page, media = false) {
  const prefs = JSON.stringify({ necessary: true, media, answered: true, updatedAt: Date.now() })
  const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000'
  const url = new URL(baseUrl)
  await page.context().addCookies([
    {
      name: 'gunget_cookie_consent',
      value: encodeURIComponent(prefs),
      domain: url.hostname,
      path: '/',
    },
  ])
  await page.addInitScript((val: string) => {
    localStorage.setItem('gunget_cookie_consent', val)
  }, prefs)
}

function assertCleanIgnoringOfflineDns(tracker: ReturnType<typeof attachErrorWatchers>) {
  tracker.consoleErrors = tracker.consoleErrors.filter((msg) => !/ERR_NAME_NOT_RESOLVED/i.test(msg))
  tracker.assertClean()
}

async function waitForHydration(page: Page) {
  await page.waitForFunction(() => {
    const root = document.getElementById('__nuxt') as (HTMLElement & { __vue_app__?: unknown }) | null
    return Boolean(root?.__vue_app__)
  }, { timeout: 15_000 })
}

async function navigateClientSide(page: Page, targetPath: string) {
  await page.goto('/about', { waitUntil: 'networkidle' })
  await waitForHydration(page)
  await page.evaluate((path) => {
    const nuxtApp = (window as unknown as { useNuxtApp?: () => { $router: { push: (p: string) => Promise<void> } } }).useNuxtApp?.()
    if (nuxtApp?.$router) {
      return nuxtApp.$router.push(path)
    }
    window.location.href = path
  }, targetPath)
  await page.waitForURL((u) => u.pathname === targetPath, { timeout: 15_000 })
  await page.waitForLoadState('networkidle')
}

test.describe('Approved Public Frontend Changes (Phases 1–3)', () => {
  test('1. Booking B: light mode retains dark amp contact panel & warm parchment form even with OS dark preference', async ({ browser }) => {
    const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1366, height: 768 } })
    const page = await context.newPage()
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)
    await page.addInitScript(() => {
      localStorage.setItem('nuxt-color-mode', 'light')
    })

    await page.goto('/contact', { waitUntil: 'networkidle' })
    await waitForHydration(page)

    // Ensure light theme is active
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      document.documentElement.classList.remove('dark')
      document.documentElement.classList.add('light')
    })

    const nameInput = page.locator('input[name="name"]').first()
    await expect(nameInput).toBeVisible()
    const inputBg = await nameInput.evaluate((el) => getComputedStyle(el).backgroundColor)
    const inputColor = await nameInput.evaluate((el) => getComputedStyle(el).color)
    // Ivory background (rgb(253, 250, 243)), NOT black from OS dark preference
    expect(inputBg).toBe('rgb(253, 250, 243)')
    expect(inputColor).toBe('rgb(40, 31, 24)')

    // Contact details card retains dark amplifier panel
    const contactHeading = page.getByRole('heading', { name: /Kontaktuppgifter/i })
    await expect(contactHeading).toBeVisible()
    const headingColor = await contactHeading.evaluate((el) => getComputedStyle(el).color)
    expect(headingColor).toBe('rgb(235, 210, 156)')

    // Verify optional accordion opens and stays readable
    const optionalToggle = page.locator('input[type="checkbox"][aria-label*="Valfria uppgifter"]').first()
    await maybeCapture(page, '1-booking-desktop-light.png')
    await optionalToggle.click({ force: true })
    await expect(page.locator('input[name="phone"]').first()).toBeVisible()

    // Check shared BookingForm on homepage
    await page.goto('/', { waitUntil: 'networkidle' })
    await waitForHydration(page)
    const homeInputBg = await page.locator('#contact input[name="name"]').evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(homeInputBg).toBe('rgb(253, 250, 243)')

    assertCleanIgnoringOfflineDns(tracker)
    await context.close()
  })

  test('2. Homepage latest gig A: wraps complete long venue and city on phones without ellipsis or overflow', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)
    await page.setViewportSize({ width: 390, height: 844 })

    const longVenue = 'SupercalifragilisticBluesFestivalenExtraLongVenueName'
    const pastGig = {
      id: 'past-long-1',
      date: '2026-12-14T19:00:00.000Z',
      venue: longVenue,
      city: 'Ängelholm',
      status: 'completed',
      posterUrl: null,
      notesSv: null,
      notesEn: null,
    }
    await page.route('**/api/gigs', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ upcoming: [], past: [pastGig], all: [pastGig] }),
      }),
    )

    await navigateClientSide(page, '/')

    const heading = page.locator('#gigs h4', { hasText: longVenue })
    await expect(heading).toBeVisible()
    await heading.scrollIntoViewIfNeeded()
    await maybeCapture(page, '2-gigs-home-mobile-390.png')
    const textOverflow = await heading.evaluate((el) => getComputedStyle(el).textOverflow)
    expect(textOverflow).not.toBe('ellipsis')
    await expectNoHorizontalOverflow(page, 'home-latest-gig-390')

    await page.setViewportSize({ width: 320, height: 568 })
    await expectNoHorizontalOverflow(page, 'home-latest-gig-320')
    assertCleanIgnoringOfflineDns(tracker)
  })

  test('3. Merch B: horizontal single-column cards on phones and compact desktop row', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)

    const mockMerch = [
      { id: 'm1', name: 'Ekologisk premium-T-shirt dam', typeSv: 'Ekologisk premium-T-shirt dam', typeEn: "Women's Organic Premium T-Shirt", categorySv: 'Kläder & Mode', categoryEn: 'Apparel & Clothing', price: '301 kr', image: '/media/brand/Logotyp.webp', url: 'https://det-7e-gunget.myspreadshop.se' },
      { id: 'm2', name: 'Kontrastluvtröja', typeSv: 'Kontrastluvtröja', typeEn: 'Contrast Hoodie', categorySv: 'Kläder & Mode', categoryEn: 'Apparel & Clothing', price: '460 kr', image: '/media/brand/Logotyp.webp', url: 'https://det-7e-gunget.myspreadshop.se' },
      { id: 'm3', name: 'Basebollinne herr', typeSv: 'Basebollinne herr', typeEn: "Men's Baseball Tank Top", categorySv: 'Kläder & Mode', categoryEn: 'Apparel & Clothing', price: '305 kr', image: '/media/brand/Logotyp.webp', url: 'https://det-7e-gunget.myspreadshop.se' },
      { id: 'm4', name: 'T-shirt herr', typeSv: 'T-shirt herr', typeEn: "Men's T-Shirt", categorySv: 'Kläder & Mode', categoryEn: 'Apparel & Clothing', price: '258 kr', image: '/media/brand/Logotyp.webp', url: 'https://det-7e-gunget.myspreadshop.se' },
    ]
    await page.route('**/api/merch', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockMerch) }),
    )

    // Mobile 390px: 1 horizontal card per row
    await page.setViewportSize({ width: 390, height: 844 })
    await navigateClientSide(page, '/')

    const cards = page.locator('#merch .stage-card')
    await expect(cards).toHaveCount(4)
    await page.locator('#merch').scrollIntoViewIfNeeded()
    await maybeCapture(page, '3-merch-mobile-390.png')
    const box0 = await cards.nth(0).boundingBox()
    const box1 = await cards.nth(1).boundingBox()
    expect(box0).toBeTruthy()
    expect(box1).toBeTruthy()
    expect(box1!.y).toBeGreaterThan(box0!.y + 40)
    await expectNoHorizontalOverflow(page, 'merch-mobile-390')

    // Desktop 1366px: all 4 cards in 1 single row
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.locator('#merch').scrollIntoViewIfNeeded()
    await maybeCapture(page, '3-merch-desktop-1366.png')
    const dBox0 = await cards.nth(0).boundingBox()
    const dBox3 = await cards.nth(3).boundingBox()
    expect(Math.abs(dBox0!.y - dBox3!.y)).toBeLessThan(5)
    assertCleanIgnoringOfflineDns(tracker)
  })

  test('4. Press kit A: equal-width tabs, no close marks/breadcrumb, keyboard navigation & readable Hospitality', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)

    for (const width of [390, 640, 768, 1366]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/epk', { waitUntil: 'networkidle' })
      await waitForHydration(page)

      const tabs = page.locator('[role="tablist"] [role="tab"]')
      await expect(tabs).toHaveCount(3)

      const widths = await Promise.all([0, 1, 2].map((i) => tabs.nth(i).boundingBox().then((b) => b!.width)))
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(3)

      // No decorative close marks or filename breadcrumb
      await expect(page.locator('[role="tablist"]')).not.toContainText('✕')
      await expect(page.locator('[role="tablist"]')).not.toContainText('presskit-media.json')
      await expectNoHorizontalOverflow(page, `epk-${width}`)
    }

    // Keyboard navigation reaches Hospitality tab
    const pressTab = page.locator('#epk-tab-press')
    await pressTab.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('#epk-tab-rider')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('#epk-tab-hospitality')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('#epk-panel-hospitality')).toBeVisible()
    await maybeCapture(page, '4-epk-desktop-1366.png')

    assertCleanIgnoringOfflineDns(tracker)
  })

  test('5. Lyrics A: vintage punched-paper empty search state (SV & EN), escaped query, clear restores focus & selection', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)

    const mockSongs = [
      { id: 'song-1', title: 'Blues från alla håll', isOriginal: true, originalArtist: null, embedProvider: 'none', embedUrl: '', audioUrl: null, duration: 180, lyrics: '[Vers 1]\nSpelar blues i natt', lyricsEn: '[Verse 1]\nPlaying blues tonight', chords: 'A7 D7 E7', sortOrder: 1 },
      { id: 'song-2', title: 'Mancold Blues', isOriginal: true, originalArtist: null, embedProvider: 'none', embedUrl: '', audioUrl: null, duration: 200, lyrics: '[Vers 1]\nFeber och snuva', lyricsEn: null, chords: null, sortOrder: 2 },
    ]
    await page.route('**/api/songs', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockSongs) }),
    )

    await page.setViewportSize({ width: 390, height: 844 })
    await navigateClientSide(page, '/lyrics')

    // Select second song first so we verify clear restores prior selection
    await page.getByRole('button', { name: /Mancold Blues/ }).click()
    await expect(page.locator('h2', { hasText: 'Mancold Blues' })).toBeVisible()

    const searchInput = page.locator('input[type="text"]').first()
    await searchInput.fill('<b>Mancolld</b>')

    const emptyBox = page.getByTestId('lyrics-search-empty')
    await expect(emptyBox).toBeVisible()
    await expect(emptyBox).toHaveAttribute('aria-live', 'polite')
    await expect(emptyBox).toContainText('Inga träffar på ”<b>Mancolld</b>”')
    await expect(emptyBox).toContainText('Vi har letat bakom stärkarn också. Prova ett annat ord eller en rad ur låten.')
    // Verify HTML was escaped, not injected
    await expect(emptyBox.locator('b')).toHaveCount(0)

    await emptyBox.getByRole('button', { name: 'Rensa sökningen' }).click()
    await expect(emptyBox).toBeHidden()
    await expect(searchInput).toBeFocused()
    await expect(page.locator('h2', { hasText: 'Mancold Blues' })).toBeVisible()

    // English locale check
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto('/en/lyrics', { waitUntil: 'networkidle' })
    await waitForHydration(page)
    await page.locator('input[type="text"]').first().fill('Mancolld')
    const enEmpty = page.getByTestId('lyrics-search-empty')
    await expect(enEmpty).toContainText('No matches for “Mancolld”')
    await expect(enEmpty).toContainText('We even checked behind the amp. Try another word or a line from the song.')
    await expect(enEmpty.getByRole('button', { name: 'Clear search' })).toBeVisible()
    await maybeCapture(page, '5-lyrics-empty-en-1366.png')

    assertCleanIgnoringOfflineDns(tracker)
  })

  test('6. Gig page A: consolidated booth empty state & centred single-line mobile sign', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)

    const pastGig = {
      id: 'past-1',
      date: '2026-12-14T19:00:00.000Z',
      venue: 'MP2.1 Poster Blues Fest',
      city: 'Ängelholm',
      ticketUrl: null,
      status: 'completed',
      notesSv: null,
      notesEn: null,
      posterUrl: null,
      setlist: null,
    }
    await page.route('**/api/gigs', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ upcoming: [], past: [pastGig], all: [pastGig] }),
      }),
    )

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/gigs', { waitUntil: 'networkidle' })
    await waitForHydration(page)

    // Exactly ONE "Replokalen kokar..." notice (consolidated inside booth)
    await expect(page.getByText('Replokalen kokar...')).toHaveCount(1)

    // Sign label stays on one line at 390px
    const signLabel = page.locator('.ticket-booth-sign-label')
    await expect(signLabel).toBeVisible()
    const signBox = await signLabel.boundingBox()
    expect(signBox!.height).toBeLessThan(40)
    await expectNoHorizontalOverflow(page, 'gigs-empty-390')
    await maybeCapture(page, '6-gigs-empty-mobile-390.png')

    assertCleanIgnoringOfflineDns(tracker)
  })

  test('7. Jukebox A & revised mobile strips: Play visible at 1366×768 and mobile transport above deck', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)

    const mockSongs = [
      { id: 's1', title: 'Blues från alla håll', isOriginal: true, originalArtist: null, lyricsBy: 'Marcus Wikholm Windus', musicBy: 'Marcus Wikholm Windus', embedProvider: 'none', embedUrl: '', audioUrl: '/tests/audio/mock.mp3', duration: 180, lyrics: '[Vers 1]\nTest', sortOrder: 1 },
    ]
    await page.route('**/api/songs', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockSongs) }),
    )

    // Desktop 1366×768: Play button visible above fold
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto('/music', { waitUntil: 'networkidle' })
    await waitForHydration(page)

    const playBtn = page.getByTestId('jukebox-cabinet').locator('button[aria-label="Spela"], button[aria-label="Play"]').first()
    await expect(playBtn).toBeVisible()
    const playBox = await playBtn.boundingBox()
    expect(playBox!.y + playBox!.height).toBeLessThanOrEqual(768)
    await maybeCapture(page, '7-jukebox-desktop-1366.png')

    // Mobile 390×844: transport above deck, mobile strip play button visible at lower left
    await page.setViewportSize({ width: 390, height: 844 })
    await maybeCapture(page, '7-jukebox-mobile-390.png')
    const mobilePlayBox = await playBtn.boundingBox()
    const deckBox = await page.locator('.vinyl-deck, [class*="aspect-square"]').first().boundingBox()
    expect(mobilePlayBox).toBeTruthy()
    if (deckBox) {
      expect(mobilePlayBox!.y).toBeLessThan(deckBox.y)
    }

    const stripMobilePlay = page.getByTestId('strip-mobile-play-btn').first()
    const stripEnqueue = page.getByTestId('strip-enqueue-btn').first()
    await expect(stripMobilePlay).toBeVisible()
    await expect(stripEnqueue).toBeVisible()
    await stripMobilePlay.scrollIntoViewIfNeeded()
    await maybeCapture(page, '7-jukebox-strips-mobile-390.png')
    const spBox = await stripMobilePlay.boundingBox()
    const sqBox = await stripEnqueue.boundingBox()
    expect(spBox!.x).toBeLessThan(sqBox!.x)
    await expectNoHorizontalOverflow(page, 'jukebox-mobile-390')

    assertCleanIgnoringOfflineDns(tracker)
  })

  test('7b. Mobile jukebox strip Play/Pause starts, pauses without resetting position, resumes, and switches tracks without duplicate playback or credit loss', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)
    await mountDeterministicJukeboxFixtures(page)

    const mockSongs = [
      { id: 's1', title: 'Blues från alla håll', isOriginal: true, originalArtist: null, lyricsBy: 'Marcus Wikholm Windus', musicBy: 'Marcus Wikholm Windus', embedProvider: 'none', embedUrl: '', audioUrl: '/media/audio/fixture-track-a.mp3', duration: 180, lyrics: '[Vers 1]\nTest 1', sortOrder: 1 },
      { id: 's2', title: 'Mancold Blues', isOriginal: true, originalArtist: null, lyricsBy: 'Janis', musicBy: 'Janis', embedProvider: 'none', embedUrl: '', audioUrl: '/media/audio/fixture-track-b.mp3', duration: 200, lyrics: '[Vers 1]\nTest 2', sortOrder: 2 },
    ]
    await page.route('**/api/songs', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockSongs) }),
    )

    await page.setViewportSize({ width: 390, height: 844 })
    await navigateClientSide(page, '/music')

    const cabinet = page.getByTestId('jukebox-cabinet')
    const stripPlayButtons = page.getByTestId('strip-mobile-play-btn')
    await expect(stripPlayButtons).toHaveCount(2)

    const creditDigits = page.locator('.gunget-odo-box').first()
    const initialCredits = (await creditDigits.innerText()).replace(/\s+/g, '')

    // 1. Play track 1 via mobile strip button and verify real playback advancement
    await stripPlayButtons.nth(0).click()
    await expect(cabinet).toHaveAttribute('data-song-id', 's1')
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'true')
    await expect.poll(async () => Number(await cabinet.getAttribute('data-audio-time'))).toBeGreaterThan(0.35)

    // 2. Pause track 1 via mobile strip button and verify position is preserved (not reset to 0)
    await stripPlayButtons.nth(0).click()
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'false')
    const pausedTime = Number(await cabinet.getAttribute('data-audio-time'))
    expect(pausedTime).toBeGreaterThan(0.3)
    await page.waitForTimeout(350)
    const afterWaitTime = Number(await cabinet.getAttribute('data-audio-time'))
    expect(Math.abs(afterWaitTime - pausedTime)).toBeLessThan(0.15)

    // 3. Resume track 1 via mobile strip button and verify playback continues from paused position
    await stripPlayButtons.nth(0).click()
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'true')
    await expect.poll(async () => Number(await cabinet.getAttribute('data-audio-time'))).toBeGreaterThan(pausedTime + 0.2)

    // 4. Switch to track 2 via mobile strip button and verify single active playback without credit consumption
    await stripPlayButtons.nth(1).click()
    await expect(cabinet).toHaveAttribute('data-song-id', 's2')
    await expect(cabinet).toHaveAttribute('data-audio-playing', 'true')
    await expect.poll(async () => Number(await cabinet.getAttribute('data-audio-time'))).toBeGreaterThan(0.2)

    const finalCredits = (await creditDigits.innerText()).replace(/\s+/g, '')
    expect(finalCredits).toBe(initialCredits)

    // Verify no duplicate active audio elements
    const activeAudioCount = await page.evaluate(() =>
      Array.from(document.querySelectorAll('audio')).filter((a) => !a.paused).length,
    )
    expect(activeAudioCount).toBeLessThanOrEqual(1)

    assertCleanIgnoringOfflineDns(tracker)
  })

  test('8. Mobile navigation A: exact link order, fits at 375×667, Escape restores focus', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await setCookieConsent(page)
    await page.setViewportSize({ width: 375, height: 667 })
    await page.goto('/gigs', { waitUntil: 'networkidle' })
    await waitForHydration(page)

    const toggle = page.locator('header button[aria-controls="mobile-nav-drawer"]')
    await toggle.click()

    const drawer = page.locator('#mobile-nav-drawer')
    await expect(drawer).toBeVisible()

    const linkTexts = await drawer.locator('nav a').allInnerTexts()
    const normalized = linkTexts.map((s) => s.replace(/\s+/g, ' ').trim())
    expect(normalized[0]).toContain('Boka oss')
    expect(normalized[1]).toContain('Presskit & Rider (EPK)')
    expect(normalized[2]).toContain('Nyheter')
    expect(normalized[3]).toContain('Gig')
    expect(normalized[4]).toContain('Jukebox')
    expect(normalized[5]).toContain('Låttexter')
    expect(normalized[6]).toContain('Bandet')
    expect(normalized[7]).toContain('Galleri')
    expect(normalized[8]).toContain('Videor')
    expect(normalized[9]).toContain('Fan Central')
    expect(normalized[10]).toContain('Merch')
    expect(normalized[11]).toContain('Admin-inloggning')

    // All links fit without internal clipping at 375×667
    const metrics = await drawer.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }))
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 2)
    await maybeCapture(page, '8-mobile-nav-375.png')

    // Escape closes and returns focus to toggle button
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(toggle).toBeFocused()

    assertCleanIgnoringOfflineDns(tracker)
  })

  test('9. Cookie banner B: in-flow below header, scrolls away, equal gold choices & persistence', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 375, height: 667 } })
    const page = await context.newPage()
    const tracker = attachErrorWatchers(page)

    await page.goto('/', { waitUntil: 'networkidle' })
    await waitForHydration(page)

    const banner = page.getByTestId('cookie-consent-banner')
    await expect(banner).toBeVisible()
    await maybeCapture(page, '9-cookie-banner-375.png')

    // In normal document flow (not fixed)
    const position = await banner.evaluate((el) => getComputedStyle(el).position)
    expect(position).not.toBe('fixed')

    // Directly below header and above main
    const headerBox = await page.locator('header').boundingBox()
    const bannerBoxBefore = await banner.boundingBox()
    const mainBox = await page.locator('main').boundingBox()
    expect(bannerBoxBefore!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 2)
    expect(mainBox!.y).toBeGreaterThanOrEqual(bannerBoxBefore!.y + bannerBoxBefore!.height - 2)

    // Scrolls away with the page
    await page.evaluate(() => window.scrollTo(0, 400))
    const bannerBoxAfter = await banner.boundingBox()
    expect(bannerBoxAfter!.y).toBeLessThan(bannerBoxBefore!.y - 100)

    // Scroll back and verify two equally prominent gold buttons
    await page.evaluate(() => window.scrollTo(0, 0))
    const necessaryBtn = banner.getByRole('button', { name: 'Endast nödvändiga' })
    const acceptBtn = banner.getByRole('button', { name: 'Acceptera alla' })
    await expect(necessaryBtn).toBeVisible()
    await expect(acceptBtn).toBeVisible()

    const necBg = await necessaryBtn.evaluate((el) => getComputedStyle(el).backgroundColor)
    const accBg = await acceptBtn.evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(necBg).toBe(accBg)

    // Clicking necessary-only dismisses and persists across reload
    await necessaryBtn.click()
    await expect(banner).toBeHidden()
    await page.reload({ waitUntil: 'networkidle' })
    await expect(banner).toBeHidden()

    assertCleanIgnoringOfflineDns(tracker)
    await context.close()
  })
})
