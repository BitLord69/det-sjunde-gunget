import { test, expect, type Page } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

function buildSyntheticVideos(monthCount = 24, includeUndated = true) {
  const videos: Array<Record<string, unknown>> = []
  const startYear = 2026
  for (let i = 0; i < monthCount; i += 1) {
    const year = startYear - Math.floor(i / 12)
    const month = 12 - (i % 12)
    const mm = String(month).padStart(2, '0')
    videos.push({
      id: `vid-${year}-${mm}`,
      title: `Live Blues Session ${year}-${mm}`,
      youtubeId: `yt${year}${mm}`,
      url: `https://www.youtube.com/watch?v=yt${year}${mm}`,
      thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
      description: `Klipp från ${year}-${mm}`,
      descriptionEn: `Clip from ${year}-${mm}`,
      publishedAt: `${year}-${mm}-15T12:00:00.000Z`,
    })
  }
  if (includeUndated) {
    videos.push({
      id: 'vid-undated-1',
      title: 'Classic Archive Jam',
      youtubeId: 'ytarchive1',
      url: 'https://www.youtube.com/watch?v=ytarchive1',
      thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
      description: 'Odaterat arkivklipp',
      descriptionEn: 'Undated archive clip',
      publishedAt: null,
    })
  }
  return videos
}

/**
 * Verifies that a target timeline section actually settled inside the viewport,
 * positioned appropriately below the sticky header (accounting for bottom-of-page scroll clamping).
 */
async function expectSectionReachedInViewport(page: Page, sectionSelector: string) {
  await expect
    .poll(
      async () => {
        return await page.evaluate((selector) => {
          const el = document.querySelector(selector)
          if (!el) return { found: false, ok: false, reason: 'missing' }
          const rect = el.getBoundingClientRect()
          const header = document.querySelector('header')
          const headerBottom = header ? header.getBoundingClientRect().bottom : 0
          const vh = window.innerHeight
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - vh)
          const atBottom = window.scrollY >= maxScroll - 4

          const intersectsViewport = rect.bottom > headerBottom && rect.top < vh
          // Normal case: section top settles near header/offset (below sticky header top edge, not buried off-screen)
          // Clamped-bottom case: page reached maxScroll and the section is clearly visible inside the viewport
          const wellPositioned = atBottom
            ? rect.top >= headerBottom - 20 && rect.top < vh - 20
            : rect.top >= headerBottom - 20 && rect.top <= headerBottom + 180

          return {
            found: true,
            ok: intersectsViewport && wellPositioned,
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            headerBottom: Math.round(headerBottom),
            vh,
            scrollY: Math.round(window.scrollY),
            maxScroll: Math.round(maxScroll),
            atBottom,
          }
        }, sectionSelector)
      },
      { timeout: 6000, intervals: [100, 150, 250] },
    )
    .toMatchObject({ found: true, ok: true })
}

test.describe('Timeline Navigation Regression Suite', () => {
  test('Desktop constrained height (600px): rail stays within viewport, clicks & drags reach actual sections, keyboard focus works across themes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 })
    const syntheticVideos = buildSyntheticVideos(26, true)

    await page.route('**/api/videos', (route) => route.fulfill({ json: syntheticVideos }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/videos"]').first().dispatchEvent('click')
    await page.waitForURL('**/videos')
    await waitForHydration(page)

    await page.getByRole('button', { name: /Tidslinje|Timeline/i }).click()

    const rail = page.locator('[data-timeline-rail]')
    await expect(rail).toBeVisible()

    // 1. Viewport overflow & sticky-header clearance check at 600px height
    const railBox = await rail.boundingBox()
    const headerBox = await page.locator('header').first().boundingBox()
    expect(railBox).toBeTruthy()
    expect(railBox!.y).toBeGreaterThanOrEqual((headerBox?.y ?? 0) + (headerBox?.height ?? 0))
    expect(railBox!.y + railBox!.height).toBeLessThanOrEqual(600)

    const overflowInfo = await rail.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    }))
    expect(overflowInfo.scrollHeight).toBeGreaterThan(overflowInfo.clientHeight)
    expect(overflowInfo.docOverflowX).toBeLessThanOrEqual(1)

    // 2. Exact marker click actually scrolls destination section into viewport (middle & last/undated with normal animated scroll)
    const middleKey = '2026-07'
    const middleBtn = rail.locator(`button[data-timeline-key="${middleKey}"]`)
    await middleBtn.click()
    await expectSectionReachedInViewport(page, `#video-month-${middleKey}`)
    await expect(middleBtn).toHaveAttribute('aria-current', 'location')

    // Last marker (undated / Arkiv) reaches clamped bottom section and stays active after settling
    const undatedBtn = rail.locator('button[data-timeline-key="undated"]')
    await expect(undatedBtn).toHaveAttribute('aria-label', /Arkiv|Archive/i)
    await undatedBtn.scrollIntoViewIfNeeded()
    await undatedBtn.click()
    await expectSectionReachedInViewport(page, '#video-month-undated')
    await expect(undatedBtn).toHaveAttribute('aria-current', 'location')

    // 3. Keyboard accessibility: visible :focus-visible ring across dark, light, and reading-glasses modes
    const firstBtn = rail.locator('button[data-timeline-key="2026-12"]')
    const secondBtn = rail.locator('button[data-timeline-key="2026-11"]')
    const assertVisibleKeyboardFocus = async () => {
      await firstBtn.focus()
      await page.keyboard.press('Tab')
      await expect(secondBtn).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(firstBtn).toBeFocused()
      const focusInfo = await firstBtn.evaluate((el) => {
        const s = getComputedStyle(el)
        return {
          focusVisible: el.matches(':focus-visible'),
          outlineStyle: s.outlineStyle,
          outlineWidth: Number.parseFloat(s.outlineWidth || '0'),
          ariaLabel: el.getAttribute('aria-label') || '',
        }
      })
      expect(focusInfo.focusVisible).toBe(true)
      expect(focusInfo.ariaLabel).toMatch(/2026/)
      expect(focusInfo.outlineStyle).not.toBe('none')
      expect(focusInfo.outlineWidth).toBeGreaterThanOrEqual(1.5)
    }

    await assertVisibleKeyboardFocus()

    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      document.body.classList.add('reading-glasses-mode')
    })
    await assertVisibleKeyboardFocus()
    await page.evaluate(() => {
      document.body.classList.remove('reading-glasses-mode')
    })

    await page.keyboard.press('Enter')
    await expectSectionReachedInViewport(page, '#video-month-2026-12')
    await expect(firstBtn).toHaveAttribute('aria-current', 'location')

    // 4. Pointer drag across variable-height markers reaches actual rendered section
    const targetDragBtn = rail.locator('button[data-timeline-key="2026-09"]')
    const startBox = await firstBtn.boundingBox()
    const targetBox = await targetDragBtn.boundingBox()
    expect(startBox && targetBox).toBeTruthy()

    await page.mouse.move(startBox!.x + startBox!.width / 2, startBox!.y + startBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2, { steps: 6 })
    await page.mouse.up()
    await expectSectionReachedInViewport(page, '#video-month-2026-09')
    await expect(targetDragBtn).toHaveAttribute('aria-current', 'location')

    // Verify floating hover tooltip is rendered outside the scroll container and not clipped
    const tooltip = page.locator('aside[aria-label] > span[aria-hidden="true"]')
    await expect(tooltip).toBeVisible()
    const tipBox = await tooltip.boundingBox()
    expect(tipBox).toBeTruthy()
    expect(tipBox!.x).toBeGreaterThanOrEqual(0)
    expect(tipBox!.x + tipBox!.width).toBeLessThanOrEqual(railBox!.x)
  })

  test('Pointer lifecycle regressions: outside release before threshold, pointercancel, drag -> Enter/Space/click, and view change cleanup', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1280, height: 720 })
    const syntheticVideos = buildSyntheticVideos(14, false)

    await page.route('**/api/videos', (route) => route.fulfill({ json: syntheticVideos }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/videos"]').first().dispatchEvent('click')
    await page.waitForURL('**/videos')
    await waitForHydration(page)

    await page.getByRole('button', { name: /Tidslinje|Timeline/i }).click()
    const rail = page.locator('[data-timeline-rail]')
    await expect(rail).toBeVisible()

    const btnTop = rail.locator('button[data-timeline-key="2026-12"]')
    const btnMid = rail.locator('button[data-timeline-key="2026-09"]')
    const btnLow = rail.locator('button[data-timeline-key="2026-06"]')
    const btnEnter = rail.locator('button[data-timeline-key="2026-04"]')
    const btnSpace = rail.locator('button[data-timeline-key="2026-02"]')

    // 1. Pointerdown on rail -> leave horizontally BEFORE 4px vertical drag threshold -> release outside -> return & move vertically WITHOUT pressing button
    const topBox = await btnTop.boundingBox()
    const lowBox = await btnLow.boundingBox()
    expect(topBox && lowBox).toBeTruthy()

    await page.mouse.move(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2)
    await page.mouse.down()
    // Move horizontally off the rail (dy = 0, below DRAG_THRESHOLD_PX)
    await page.mouse.move(topBox!.x - 80, topBox!.y + topBox!.height / 2)
    await page.mouse.up()

    const scrollBeforeReturn = await page.evaluate(() => window.scrollY)
    // Return to rail and move vertically without holding any mouse button
    await page.mouse.move(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2)
    await page.mouse.move(lowBox!.x + lowBox!.width / 2, lowBox!.y + lowBox!.height / 2, { steps: 6 })

    // Must NOT have started accidental dragging or jumped to 2026-06
    await expect(btnTop).toHaveAttribute('aria-current', 'location')
    const scrollAfterReturn = await page.evaluate(() => window.scrollY)
    expect(Math.abs(scrollAfterReturn - scrollBeforeReturn)).toBeLessThanOrEqual(2)

    // 2. Dragging followed IMMEDIATELY by keyboard Enter must NOT be swallowed
    const midBox = await btnMid.boundingBox()
    expect(midBox).toBeTruthy()
    await page.mouse.move(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(midBox!.x + midBox!.width / 2, midBox!.y + midBox!.height / 2, { steps: 5 })
    await page.mouse.up()
    await expectSectionReachedInViewport(page, '#video-month-2026-09')
    await expect(btnMid).toHaveAttribute('aria-current', 'location')

    await btnEnter.focus()
    await page.keyboard.press('Enter')
    await expectSectionReachedInViewport(page, '#video-month-2026-04')
    await expect(btnEnter).toHaveAttribute('aria-current', 'location')

    // 3. Dragging followed IMMEDIATELY by keyboard Space must NOT be swallowed
    await page.mouse.move(midBox!.x + midBox!.width / 2, midBox!.y + midBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(lowBox!.x + lowBox!.width / 2, lowBox!.y + lowBox!.height / 2, { steps: 5 })
    await page.mouse.up()
    await expectSectionReachedInViewport(page, '#video-month-2026-06')
    await expect(btnLow).toHaveAttribute('aria-current', 'location')

    await btnSpace.focus()
    await page.keyboard.press('Space')
    await expectSectionReachedInViewport(page, '#video-month-2026-02')
    await expect(btnSpace).toHaveAttribute('aria-current', 'location')

    // 4. Dragging followed IMMEDIATELY by a normal pointer click on another marker works without being swallowed
    await page.mouse.move(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(midBox!.x + midBox!.width / 2, midBox!.y + midBox!.height / 2, { steps: 5 })
    await page.mouse.up()
    await expectSectionReachedInViewport(page, '#video-month-2026-09')

    await btnLow.click()
    await expectSectionReachedInViewport(page, '#video-month-2026-06')
    await expect(btnLow).toHaveAttribute('aria-current', 'location')

    // 5. Pointer cancellation clears active drag and floating hover tooltip, and moving afterward does not drag
    await page.mouse.move(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(midBox!.x - 80, midBox!.y + midBox!.height / 2, { steps: 4 })
    await rail.evaluate((el) => {
      el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'mouse' }))
    })
    await page.mouse.up()
    const tooltip = page.locator('aside[aria-label] > span[aria-hidden="true"]')
    await expect(tooltip).toBeHidden()
    // Returning to rail without pressing button must not resume dragging
    await page.mouse.move(lowBox!.x + lowBox!.width / 2, lowBox!.y + lowBox!.height / 2, { steps: 4 })
    await expect(btnMid).toHaveAttribute('aria-current', 'location')

    // 6. Switching view mode (Timeline -> Grid -> Timeline) during/after navigation keeps clean state
    await page.getByRole('button', { name: /Rutnät|Grid/i }).click()
    await expect(rail).toBeHidden()
    await page.getByRole('button', { name: /Tidslinje|Timeline/i }).click()
    await expect(rail).toBeVisible()
    await expect(rail.locator('button[aria-current="location"]')).toHaveCount(1)
  })

  test('Mobile (390x844): undated Archive is directly accessible in SV & EN without activating a dated year, and search resets selection cleanly', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const syntheticVideos = buildSyntheticVideos(6, true)

    await page.route('**/api/videos', (route) => route.fulfill({ json: syntheticVideos }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/videos"]').first().dispatchEvent('click')
    await page.waitForURL('**/videos')
    await waitForHydration(page)

    await page.getByRole('button', { name: /Tidslinje|Timeline/i }).click()

    const yearGroup = page.getByRole('group', { name: /Välj år|Jump to year/i })
    await expect(yearGroup).toBeVisible()
    const year2026Btn = yearGroup.getByRole('button', { name: '2026', exact: true })
    const arkivBtn = yearGroup.getByRole('button', { name: 'Arkiv', exact: true })
    await expect(year2026Btn).toBeVisible()
    await expect(arkivBtn).toBeVisible()

    // Click Arkiv -> Arkiv becomes pressed, 2026 is NOT pressed, and undated section actually enters viewport
    await arkivBtn.click()
    await expect(arkivBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(year2026Btn).toHaveAttribute('aria-pressed', 'false')
    await expectSectionReachedInViewport(page, '#video-month-undated')

    // Search to single undated result -> navigator hides cleanly (single group)
    const searchInput = page.getByRole('textbox', { name: /Sök bland videoklipp|Search videos/i })
    await searchInput.fill('Classic Archive Jam')
    await expect(yearGroup).toBeHidden()
    await expect(page.getByText('Classic Archive Jam')).toBeVisible()

    // Clear search -> navigator returns cleanly
    await searchInput.fill('')
    await expect(yearGroup).toBeVisible()

    // Verify English localization ("Archive")
    await page.getByRole('button', { name: 'Switch to English' }).click()
    await page.waitForURL('**/en/videos')
    await waitForHydration(page)
    await page.getByRole('button', { name: /Timeline/i }).click()
    const enYearGroup = page.getByRole('group', { name: /Jump to year/i })
    await expect(enYearGroup.getByRole('button', { name: 'Archive', exact: true })).toBeVisible()
  })

  test('News page loads previously unrendered posts on jump, reaches actual destination on rapid selections in both animated and reduced-motion modes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 })

    // 18 posts across 18 months so the oldest 6 posts are initially unrendered (PAGE_SIZE = 12)
    const syntheticNews = Array.from({ length: 18 }, (_, i) => {
      const year = 2026 - Math.floor(i / 12)
      const month = 12 - (i % 12)
      const mm = String(month).padStart(2, '0')
      return {
        id: `news-${year}-${mm}`,
        titleSv: `Nyhet ${year}-${mm}`,
        titleEn: `News ${year}-${mm}`,
        bodySv: `Innehåll för ${year}-${mm}\n\nExtra text för scrollhöjd så att varje sektion tar tydlig plats i viewporten.`,
        bodyEn: `Content for ${year}-${mm}`,
        publishedAt: `${year}-${mm}-10T12:00:00.000Z`,
        createdAt: `${year}-${mm}-10T12:00:00.000Z`,
        coverImageUrl: null,
      }
    })

    await page.route('**/api/news', (route) => route.fulfill({ json: syntheticNews }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/news"]').first().dispatchEvent('click')
    await page.waitForURL('**/news')
    await waitForHydration(page)

    const rail = page.locator('[data-timeline-rail]')
    await expect(rail).toBeVisible()

    // Verify 2025-07 (18th post) is NOT yet rendered in DOM before jumping
    await expect(page.locator('#month-2025-07')).toHaveCount(0)

    // Normal animated scroll: rapid successive clicks settle on the final unrendered destination (2025-07)
    const b1 = rail.locator('button[data-timeline-key="2026-08"]')
    const b2 = rail.locator('button[data-timeline-key="2026-03"]')
    const b3 = rail.locator('button[data-timeline-key="2025-07"]')
    await b1.click()
    await b2.click()
    await b3.click()

    await expect(page.locator('#month-2025-07')).toHaveCount(1)
    await expectSectionReachedInViewport(page, '#month-2025-07')
    await expect(b3).toHaveAttribute('aria-current', 'location')

    // Reduced motion: rapid jump back up settles immediately on final target
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const bTop = rail.locator('button[data-timeline-key="2026-11"]')
    await b2.click()
    await bTop.click()
    await expectSectionReachedInViewport(page, '#month-2026-11')
    await expect(bTop).toHaveAttribute('aria-current', 'location')
  })

  test('Gigs Past tab: timeline jump reaches section and filter change resets active selection cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })

    const syntheticGigs = {
      upcoming: [],
      past: [
        { id: 'g1', date: '2026-03-14T19:00:00.000Z', venue: 'Klubb A', city: 'Stockholm', ticketUrl: null, status: 'completed', notesSv: null, notesEn: null, posterUrl: null, setlist: null },
        { id: 'g2', date: '2025-11-20T19:00:00.000Z', venue: 'Klubb B', city: 'Göteborg', ticketUrl: null, status: 'completed', notesSv: null, notesEn: null, posterUrl: null, setlist: null },
        { id: 'g3', date: '2024-08-10T19:00:00.000Z', venue: 'Klubb C', city: 'Stockholm', ticketUrl: null, status: 'completed', notesSv: null, notesEn: null, posterUrl: null, setlist: null },
      ],
      all: [],
    }

    await page.route('**/api/gigs', (route) => route.fulfill({ json: syntheticGigs }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/gigs"]').first().dispatchEvent('click')
    await page.waitForURL('**/gigs')
    await waitForHydration(page)

    await page.getByRole('button', { name: /Spelade gig|Past shows/i }).click()
    const rail = page.locator('[data-timeline-rail]')
    await expect(rail).toBeVisible()

    const oldestBtn = rail.locator('button[data-timeline-key="2024-08"]')
    await oldestBtn.click()
    await expectSectionReachedInViewport(page, '#gig-month-2024-08')
    await expect(oldestBtn).toHaveAttribute('aria-current', 'location')

    // Filtering by Göteborg leaves only 2025-11 (single group -> rail hides, no stale active selection)
    await page.getByRole('button', { name: 'Göteborg', exact: true }).click()
    await expect(rail).toBeHidden()
    await expect(page.getByText('Klubb B')).toBeVisible()

    // Resetting city filter restores rail and valid active marker
    await page.getByRole('group', { name: /Filtrera efter stad|Filter by city/i }).getByRole('button', { name: /Alla|All/i }).click()
    await expect(rail).toBeVisible()
    await expect(rail.locator('button[aria-current="location"]')).toHaveCount(1)
  })

  test('Time-zone consistency: America/Los_Angeles and Asia/Tokyo browsers agree on Europe/Stockholm year filters, timeline groups, and displayed dates', async ({
    browser,
  }) => {
    const syntheticGigs = {
      upcoming: [],
      past: [
        // 2024-12-31T23:30:00Z is 2025-01-01 00:30 CET in Europe/Stockholm,
        // but 2024-12-31 15:30 PST in America/Los_Angeles!
        { id: 'ny-boundary', date: '2024-12-31T23:30:00.000Z', venue: 'Nyårsscenen', city: 'Stockholm', ticketUrl: null, status: 'completed', notesSv: null, notesEn: null, posterUrl: null, setlist: null },
        // Date-only value must stay 2025-01-01 everywhere
        { id: 'date-only', date: '2025-01-01', venue: 'Nyårsdagen Klubb', city: 'Uppsala', ticketUrl: null, status: 'completed', notesSv: null, notesEn: null, posterUrl: null, setlist: null },
        { id: 'summer-2024', date: '2024-06-15T18:00:00.000Z', venue: 'Sommarscen', city: 'Malmö', ticketUrl: null, status: 'completed', notesSv: null, notesEn: null, posterUrl: null, setlist: null },
      ],
      all: [],
    }

    for (const timezoneId of ['America/Los_Angeles', 'Asia/Tokyo']) {
      const context = await browser.newContext({
        timezoneId,
        viewport: { width: 1280, height: 720 },
      })
      const page = await context.newPage()

      try {
        await page.route('**/api/gigs', (route) => route.fulfill({ json: syntheticGigs }))

        await page.goto('/about', { waitUntil: 'domcontentloaded' })
        await waitForHydration(page)
        await dismissCookieBannerNecessaryOnly(page)
        await page.locator('a[href="/gigs"]').first().dispatchEvent('click')
        await page.waitForURL('**/gigs')
        await waitForHydration(page)

        await page.getByRole('button', { name: /Spelade gig|Past shows/i }).click()

        // Year filter must contain 2025 and 2024
        const yearFilter = page.getByRole('group', { name: /Filtrera efter år|Filter by year/i })
        await expect(yearFilter.getByRole('button', { name: '2025', exact: true })).toBeVisible()
        await expect(yearFilter.getByRole('button', { name: '2024', exact: true })).toBeVisible()

        // Filter to 2025: both boundary gig and date-only gig must appear in #gig-month-2025-01
        await yearFilter.getByRole('button', { name: '2025', exact: true }).click()
        const jan2025Section = page.locator('#gig-month-2025-01')
        await expect(jan2025Section).toBeVisible()
        await expect(jan2025Section.getByText('Nyårsscenen')).toBeVisible()
        await expect(jan2025Section.getByText('Nyårsdagen Klubb')).toBeVisible()
        await expect(page.getByText('Sommarscen')).toBeHidden()

        // Displayed card date stub for Nyårsscenen must agree with 2025-01 (day 1, JAN 2025)
        const nyCard = jan2025Section.locator('article', { hasText: 'Nyårsscenen' })
        await expect(nyCard).toContainText(/JAN.*2025/i)
        await expect(nyCard.locator('div.text-lg.font-heading')).toHaveText('1')
      } finally {
        await context.close()
      }
    }
  })
})
