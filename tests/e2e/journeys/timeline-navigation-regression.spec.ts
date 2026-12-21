import { test, expect, type CDPSession, type Page } from '@playwright/test'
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
 * Verifies that a target timeline section has genuinely SETTLED inside the viewport:
 * - scrollY stays stable (<= 0.5px drift) across multiple consecutive animation frames
 *   (so transient pass-through during an active animation, overshoot, or rebound fails).
 * - Destination top is positioned appropriately below the sticky header, with tight
 *   unclamped tolerance and accurate top/bottom-of-document scroll clamping.
 * - Optional activeMarkerSelector confirms the expected marker remains active after settlement.
 */
async function expectSectionSettledInViewport(
  page: Page,
  sectionSelector: string,
  options: { timeout?: number; stableFrames?: number; activeMarkerSelector?: string } = {},
) {
  const { timeout = 6000, stableFrames = 6, activeMarkerSelector } = options
  await expect
    .poll(
      async () => {
        return await page.evaluate(
          ({ selector, requiredStableFrames, markerSelector }) =>
            new Promise<Record<string, unknown>>((resolve) => {
              let lastY = window.scrollY
              let stableCount = 0
              let maxDelta = 0

              const checkFrame = () => {
                const currentY = window.scrollY
                const delta = Math.abs(currentY - lastY)
                maxDelta = Math.max(maxDelta, delta)
                lastY = currentY

                if (delta > 0.5) {
                  resolve({
                    found: true,
                    settled: false,
                    ok: false,
                    markerActive: false,
                    reason: 'still-scrolling',
                    delta: Math.round(delta * 10) / 10,
                    scrollY: Math.round(currentY),
                  })
                  return
                }

                stableCount += 1
                if (stableCount < requiredStableFrames) {
                  window.requestAnimationFrame(checkFrame)
                  return
                }

                const el = document.querySelector(selector)
                if (!el) {
                  resolve({ found: false, settled: true, ok: false, markerActive: false, reason: 'missing' })
                  return
                }

                const rect = el.getBoundingClientRect()
                const header = document.querySelector('header')
                const headerBottom = header ? header.getBoundingClientRect().bottom : 0
                const vh = window.innerHeight
                const maxScroll = Math.max(0, document.documentElement.scrollHeight - vh)
                const atTop = currentY <= 2
                const atBottom = currentY >= maxScroll - 2

                const intersectsViewport = rect.bottom > headerBottom && rect.top < vh
                // Normal unclamped scroll targets ~96px offset below top (tightly below sticky header);
                // top-clamped or bottom-clamped pages cannot scroll further so section must remain clearly visible below header.
                const wellPositioned =
                  atTop || atBottom
                    ? rect.top >= headerBottom - 4 && rect.top < vh - 20
                    : rect.top >= headerBottom - 4 && rect.top <= headerBottom + 80

                let markerActive = true
                if (markerSelector) {
                  const marker = document.querySelector(markerSelector)
                  markerActive = Boolean(
                    marker
                    && (marker.getAttribute('aria-current') === 'location'
                      || marker.getAttribute('aria-pressed') === 'true'),
                  )
                }

                resolve({
                  found: true,
                  settled: true,
                  ok: intersectsViewport && wellPositioned && markerActive,
                  markerActive,
                  top: Math.round(rect.top),
                  bottom: Math.round(rect.bottom),
                  headerBottom: Math.round(headerBottom),
                  vh,
                  scrollY: Math.round(currentY),
                  maxScroll: Math.round(maxScroll),
                  atTop,
                  atBottom,
                  stableFrames: stableCount,
                  maxDelta: Math.round(maxDelta * 100) / 100,
                })
              }

              window.requestAnimationFrame(checkFrame)
            }),
          { selector: sectionSelector, requiredStableFrames: stableFrames, markerSelector: activeMarkerSelector ?? null },
        )
      },
      { timeout, intervals: [80, 120, 160] },
    )
    .toEqual(expect.objectContaining({ found: true, settled: true, ok: true, markerActive: true }))
}

async function nextAnimationFrame(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
}

async function cdpTouchDrag(
  page: Page,
  cdp: CDPSession,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  options: { steps?: number; id?: number; release?: boolean } = {},
) {
  const { steps = 6, id = 1, release = true } = options
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: Math.round(startX), y: Math.round(startY), id }],
  })
  await nextAnimationFrame(page)

  for (let i = 1; i <= steps; i += 1) {
    const ratio = i / steps
    const x = Math.round(startX + (endX - startX) * ratio)
    const y = Math.round(startY + (endY - startY) * ratio)
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y, id }],
    })
    await nextAnimationFrame(page)
  }

  if (release) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    await nextAnimationFrame(page)
  }
}

async function cdpPenEvent(
  cdp: CDPSession,
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
  x: number,
  y: number,
  button: 'none' | 'left' | 'right' = 'none',
  buttons = 0,
) {
  await cdp.send('Input.dispatchMouseEvent', {
    type,
    x: Math.round(x),
    y: Math.round(y),
    button,
    buttons,
    pointerType: 'pen',
    clickCount: type === 'mousePressed' || type === 'mouseReleased' ? 1 : 0,
  })
}

async function cdpPenDrag(
  page: Page,
  cdp: CDPSession,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  options: { steps?: number; release?: boolean } = {},
) {
  const { steps = 6, release = true } = options
  await cdpPenEvent(cdp, 'mouseMoved', startX, startY, 'none', 0)
  await cdpPenEvent(cdp, 'mousePressed', startX, startY, 'left', 1)
  await nextAnimationFrame(page)

  for (let i = 1; i <= steps; i += 1) {
    const ratio = i / steps
    const x = startX + (endX - startX) * ratio
    const y = startY + (endY - startY) * ratio
    await cdpPenEvent(cdp, 'mouseMoved', x, y, 'left', 1)
    await nextAnimationFrame(page)
  }

  if (release) {
    await cdpPenEvent(cdp, 'mouseReleased', endX, endY, 'left', 0)
    await nextAnimationFrame(page)
  }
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
    await expectSectionSettledInViewport(page, `#video-month-${middleKey}`, {
      activeMarkerSelector: `[data-timeline-rail] button[data-timeline-key="${middleKey}"]`,
    })

    // Last marker (undated / Arkiv) reaches clamped bottom section and stays active after settling
    const undatedBtn = rail.locator('button[data-timeline-key="undated"]')
    await expect(undatedBtn).toHaveAttribute('aria-label', /Arkiv|Archive/i)
    await undatedBtn.scrollIntoViewIfNeeded()
    await undatedBtn.click()
    await expectSectionSettledInViewport(page, '#video-month-undated', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="undated"]',
    })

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
    await expectSectionSettledInViewport(page, '#video-month-2026-12', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-12"]',
    })

    // 4. Pointer drag across variable-height markers reaches actual rendered section
    const targetDragBtn = rail.locator('button[data-timeline-key="2026-09"]')
    const startBox = await firstBtn.boundingBox()
    const targetBox = await targetDragBtn.boundingBox()
    expect(startBox && targetBox).toBeTruthy()

    await page.mouse.move(startBox!.x + startBox!.width / 2, startBox!.y + startBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2, { steps: 6 })
    await page.mouse.up()
    await expectSectionSettledInViewport(page, '#video-month-2026-09', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-09"]',
    })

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
    await expectSectionSettledInViewport(page, '#video-month-2026-09', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-09"]',
    })

    await btnEnter.focus()
    await page.keyboard.press('Enter')
    await expectSectionSettledInViewport(page, '#video-month-2026-04', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-04"]',
    })

    // 3. Dragging followed IMMEDIATELY by keyboard Space must NOT be swallowed
    await page.mouse.move(midBox!.x + midBox!.width / 2, midBox!.y + midBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(lowBox!.x + lowBox!.width / 2, lowBox!.y + lowBox!.height / 2, { steps: 5 })
    await page.mouse.up()
    await expectSectionSettledInViewport(page, '#video-month-2026-06', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-06"]',
    })

    await btnSpace.focus()
    await page.keyboard.press('Space')
    await expectSectionSettledInViewport(page, '#video-month-2026-02', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-02"]',
    })

    // 4. Dragging followed IMMEDIATELY by a normal pointer click on another marker works without being swallowed
    await page.mouse.move(topBox!.x + topBox!.width / 2, topBox!.y + topBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(midBox!.x + midBox!.width / 2, midBox!.y + midBox!.height / 2, { steps: 5 })
    await page.mouse.up()
    await expectSectionSettledInViewport(page, '#video-month-2026-09', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-09"]',
    })

    await btnLow.click()
    await expectSectionSettledInViewport(page, '#video-month-2026-06', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-06"]',
    })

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

    // Click Arkiv -> Arkiv becomes pressed, 2026 is NOT pressed, and undated section actually settles in viewport
    await arkivBtn.click()
    await expect(arkivBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(year2026Btn).toHaveAttribute('aria-pressed', 'false')
    await expectSectionSettledInViewport(page, '#video-month-undated')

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
    await expectSectionSettledInViewport(page, '#month-2025-07', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2025-07"]',
    })

    // Reduced motion: rapid jump back up settles immediately on final target
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const bTop = rail.locator('button[data-timeline-key="2026-11"]')
    await b2.click()
    await bTop.click()
    await expectSectionSettledInViewport(page, '#month-2026-11', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-11"]',
    })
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
    await expectSectionSettledInViewport(page, '#gig-month-2024-08', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2024-08"]',
    })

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

  test('Scroll settlement rejects transient pass-through and verifies interrupted animated navigation recovery', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    const syntheticVideos = buildSyntheticVideos(24, true)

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

    // 1. Demonstrate that expectSectionSettledInViewport REJECTS an intermediate section
    //    even though the animated scroll passes straight through it on the way to 2026-03.
    const targetBtn = rail.locator('button[data-timeline-key="2026-03"]')
    await targetBtn.click()

    let passThroughRejected = false
    try {
      await expectSectionSettledInViewport(page, '#video-month-2026-09', { timeout: 1400 })
    } catch {
      passThroughRejected = true
    }
    expect(passThroughRejected).toBe(true)

    // The actual final destination settles cleanly below the sticky header with matching active marker
    await expectSectionSettledInViewport(page, '#video-month-2026-03', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-03"]',
    })

    // 2. Interrupt an in-flight animated scroll via user wheel input and verify recovery on next selection
    const topBtn = rail.locator('button[data-timeline-key="2026-12"]')
    await topBtn.click()
    await expectSectionSettledInViewport(page, '#video-month-2026-12', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-12"]',
    })

    const farBtn = rail.locator('button[data-timeline-key="2025-04"]')
    await farBtn.scrollIntoViewIfNeeded()
    const farTargetY = await page.evaluate(() => {
      const el = document.querySelector('#video-month-2025-04')
      return el ? el.getBoundingClientRect().top + window.scrollY - 96 : 0
    })

    await farBtn.click()
    // Wait until animated scroll has genuinely started moving, then interrupt with manual wheel input
    await expect
      .poll(async () => await page.evaluate(() => window.scrollY), { timeout: 2000, intervals: [20, 30] })
      .toBeGreaterThan(20)
    await page.mouse.wheel(0, -120)

    // Wait for scroll to settle well short of 2025-04 (must NOT continue to farTargetY)
    await expect
      .poll(
        async () =>
          await page.evaluate(
            () =>
              new Promise<{ settled: boolean; scrollY: number }>((resolve) => {
                let lastY = window.scrollY
                let stable = 0
                const step = () => {
                  const y = window.scrollY
                  if (Math.abs(y - lastY) > 0.5) {
                    resolve({ settled: false, scrollY: Math.round(y) })
                    return
                  }
                  lastY = y
                  stable += 1
                  if (stable >= 6) resolve({ settled: true, scrollY: Math.round(y) })
                  else window.requestAnimationFrame(step)
                }
                window.requestAnimationFrame(step)
              }),
          ),
        { timeout: 3000, intervals: [80, 120] },
      )
      .toMatchObject({ settled: true })

    const interruptedY = await page.evaluate(() => window.scrollY)
    expect(interruptedY).toBeLessThan(farTargetY - 400)

    // Subsequent timeline navigation recovers cleanly and settles on the new destination
    const recoveryBtn = rail.locator('button[data-timeline-key="2026-07"]')
    await recoveryBtn.scrollIntoViewIfNeeded()
    await recoveryBtn.click()
    await expectSectionSettledInViewport(page, '#video-month-2026-07', {
      activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-07"]',
    })
  })

  test('Touch interaction (browser-emulated CDP + hasTouch): desktop scrubber tap, drag, edge auto-scroll, cancel, mixed input, page scroll, and mobile touch', async ({
    browser,
  }) => {
    // Part A: Desktop-width touch-enabled viewport (1280x600) where the desktop scrubber is rendered & scrollable
    const desktopTouchCtx = await browser.newContext({
      hasTouch: true,
      viewport: { width: 1280, height: 600 },
      reducedMotion: 'reduce',
    })
    const page = await desktopTouchCtx.newPage()
    const cdp = await desktopTouchCtx.newCDPSession(page)

    try {
      const syntheticVideos = buildSyntheticVideos(26, true)
      await page.route('**/api/videos', (route) => route.fulfill({ json: syntheticVideos }))

      await page.goto('/about', { waitUntil: 'domcontentloaded' })
      await waitForHydration(page)
      await dismissCookieBannerNecessaryOnly(page)
      await page.locator('a[href="/videos"]').first().dispatchEvent('click')
      await page.waitForURL('**/videos')
      await waitForHydration(page)

      await page.getByRole('button', { name: /Tidslinje|Timeline/i }).tap()
      const rail = page.locator('[data-timeline-rail]')
      await expect(rail).toBeVisible()
      const tooltip = page.locator('aside[aria-label] > span[aria-hidden="true"]')

      // Instrument test-side window.scrollTo counter to detect duplicate navigation from compatibility mouse/click events
      await page.evaluate(() => {
        const w = window as unknown as { __scrollToCalls?: number }
        w.__scrollToCalls = 0
        const orig = window.scrollTo.bind(window)
        window.scrollTo = ((...args: Parameters<typeof window.scrollTo>) => {
          w.__scrollToCalls = (w.__scrollToCalls ?? 0) + 1
          return orig(...args)
        }) as typeof window.scrollTo
      })

      // 1. Tapping an exact timeline marker: reaches settled destination, single jump (no duplicate compatibility click), no stuck tooltip
      const btn2026_09 = rail.locator('button[data-timeline-key="2026-09"]')
      await btn2026_09.tap()
      await expectSectionSettledInViewport(page, '#video-month-2026-09', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-09"]',
      })
      const tapScrollCalls = await page.evaluate(() => (window as unknown as { __scrollToCalls: number }).__scrollToCalls)
      expect(tapScrollCalls).toBe(1)
      await expect(tooltip).toBeHidden()

      // 2. Touch drag between markers across variable-height year/month buttons
      //    (Directly exercises implicit touch pointer capture transferring from child <button> to rail!)
      const btn2026_12 = rail.locator('button[data-timeline-key="2026-12"]')
      const btn2026_07 = rail.locator('button[data-timeline-key="2026-07"]')
      await btn2026_12.scrollIntoViewIfNeeded()
      const startBox = await btn2026_12.boundingBox()
      const endBox = await btn2026_07.boundingBox()
      expect(startBox && endBox).toBeTruthy()

      await cdpTouchDrag(
        page,
        cdp,
        startBox!.x + startBox!.width / 2,
        startBox!.y + startBox!.height / 2,
        endBox!.x + endBox!.width / 2,
        endBox!.y + endBox!.height / 2,
        { steps: 8 },
      )
      await expectSectionSettledInViewport(page, '#video-month-2026-07', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-07"]',
      })
      await expect(tooltip).toBeHidden()

      // 3. Dragging & holding near bottom scrollable rail edge triggers continued RAF auto-scrolling, then near top edge scrolls back up
      const railBox = await rail.boundingBox()
      expect(railBox).toBeTruthy()
      const initialRailScrollTop = await rail.evaluate((el) => el.scrollTop)
      const railCenterX = railBox!.x + railBox!.width / 2

      // Hold touch near bottom edge (within 28px EDGE_SCROLL_ZONE_PX)
      await cdpTouchDrag(
        page,
        cdp,
        railCenterX,
        railBox!.y + 40,
        railCenterX,
        railBox!.y + railBox!.height - 8,
        { steps: 5, release: false },
      )
      await expect
        .poll(async () => await rail.evaluate((el) => el.scrollTop), { timeout: 2500, intervals: [50, 80] })
        .toBeGreaterThan(initialRailScrollTop + 20)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await nextAnimationFrame(page)

      const scrolledDownRailTop = await rail.evaluate((el) => el.scrollTop)
      // Now hold touch near top edge to auto-scroll back upward
      await cdpTouchDrag(
        page,
        cdp,
        railCenterX,
        railBox!.y + railBox!.height - 40,
        railCenterX,
        railBox!.y + 8,
        { steps: 5, release: false },
      )
      await expect
        .poll(async () => await rail.evaluate((el) => el.scrollTop), { timeout: 2500, intervals: [50, 80] })
        .toBeLessThan(scrolledDownRailTop - 20)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await nextAnimationFrame(page)
      await expect(tooltip).toBeHidden()

      // 4. Competing second touch finger cannot overwrite active drag
      await btn2026_12.scrollIntoViewIfNeeded()
      const b12Box = await btn2026_12.boundingBox()
      const b10Box = await rail.locator('button[data-timeline-key="2026-10"]').boundingBox()
      const b06Box = await rail.locator('button[data-timeline-key="2026-06"]').boundingBox()
      expect(b12Box && b10Box && b06Box).toBeTruthy()

      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: Math.round(b12Box!.x + b12Box!.width / 2), y: Math.round(b12Box!.y + b12Box!.height / 2), id: 1 }],
      })
      await nextAnimationFrame(page)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round(b10Box!.x + b10Box!.width / 2), y: Math.round(b10Box!.y + b10Box!.height / 2), id: 1 }],
      })
      await nextAnimationFrame(page)
      // Introduce competing second touch on 2026-06 while finger 1 remains on 2026-10
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          { x: Math.round(b10Box!.x + b10Box!.width / 2), y: Math.round(b10Box!.y + b10Box!.height / 2), id: 1 },
          { x: Math.round(b06Box!.x + b06Box!.width / 2), y: Math.round(b06Box!.y + b06Box!.height / 2), id: 2 },
        ],
      })
      await nextAnimationFrame(page)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { x: Math.round(b10Box!.x + b10Box!.width / 2), y: Math.round(b10Box!.y + b10Box!.height / 2), id: 1 },
          { x: Math.round(b06Box!.x + b06Box!.width / 2), y: Math.round(b06Box!.y + b06Box!.height / 2 + 10), id: 2 },
        ],
      })
      await nextAnimationFrame(page)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await nextAnimationFrame(page)

      await expectSectionSettledInViewport(page, '#video-month-2026-10', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-10"]',
      })

      // 5. Releasing touch outside the timeline clears drag & tooltip with no stale state
      await cdpTouchDrag(
        page,
        cdp,
        b10Box!.x + b10Box!.width / 2,
        b10Box!.y + b10Box!.height / 2,
        b10Box!.x - 100,
        b06Box!.y + b06Box!.height / 2,
        { steps: 5, release: true },
      )
      await expect(tooltip).toBeHidden()

      // 6. Cancelling an active touch interaction via CDP touchCancel clears drag & tooltip and triggers no delayed navigation
      await cdpTouchDrag(
        page,
        cdp,
        b12Box!.x + b12Box!.width / 2,
        b12Box!.y + b12Box!.height / 2,
        b10Box!.x + b10Box!.width / 2,
        b10Box!.y + b10Box!.height / 2,
        { steps: 4, release: false },
      )
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      await nextAnimationFrame(page)
      await expect(tooltip).toBeHidden()

      const callsAfterCancel = await page.evaluate(() => (window as unknown as { __scrollToCalls: number }).__scrollToCalls)
      await nextAnimationFrame(page)
      await nextAnimationFrame(page)
      const callsLater = await page.evaluate(() => (window as unknown as { __scrollToCalls: number }).__scrollToCalls)
      expect(callsLater).toBe(callsAfterCancel)

      // 7. Touch interaction followed by keyboard activation (Enter) and normal mouse click both work immediately
      const btn2026_08 = rail.locator('button[data-timeline-key="2026-08"]')
      await btn2026_08.focus()
      await page.keyboard.press('Enter')
      await expectSectionSettledInViewport(page, '#video-month-2026-08', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-08"]',
      })

      const btn2026_11 = rail.locator('button[data-timeline-key="2026-11"]')
      await btn2026_11.click()
      await expectSectionSettledInViewport(page, '#video-month-2026-11', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-11"]',
      })

      // 8. Ordinary page touch scrolling outside the timeline remains functional
      const scrollBeforeSwipe = await page.evaluate(() => window.scrollY)
      await cdpTouchDrag(page, cdp, 320, 460, 320, 180, { steps: 6, release: true })
      await expect
        .poll(async () => await page.evaluate(() => window.scrollY), { timeout: 2500, intervals: [50, 80] })
        .toBeGreaterThan(scrollBeforeSwipe + 40)
    } finally {
      await desktopTouchCtx.close()
    }

    // Part B: Mobile touch-enabled viewport (390x844) using mobile year/month controls
    const mobileTouchCtx = await browser.newContext({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
    })
    const mobilePage = await mobileTouchCtx.newPage()

    try {
      const syntheticVideos = buildSyntheticVideos(8, true)
      await mobilePage.route('**/api/videos', (route) => route.fulfill({ json: syntheticVideos }))

      await mobilePage.goto('/about', { waitUntil: 'domcontentloaded' })
      await waitForHydration(mobilePage)
      await dismissCookieBannerNecessaryOnly(mobilePage)
      await mobilePage.locator('a[href="/videos"]').first().dispatchEvent('click')
      await mobilePage.waitForURL('**/videos')
      await waitForHydration(mobilePage)

      await mobilePage.getByRole('button', { name: /Tidslinje|Timeline/i }).tap()
      const yearGroup = mobilePage.getByRole('group', { name: /Välj år|Jump to year/i })
      const monthGroup = mobilePage.getByRole('group', { name: /Hoppa till månad|Jump to month/i })
      await expect(yearGroup).toBeVisible()

      const arkivBtn = yearGroup.getByRole('button', { name: 'Arkiv', exact: true })
      await arkivBtn.tap()
      await expectSectionSettledInViewport(mobilePage, '#video-month-undated')
      await expect(arkivBtn).toHaveAttribute('aria-pressed', 'true')

      const year2026Btn = yearGroup.getByRole('button', { name: '2026', exact: true })
      await year2026Btn.tap()
      await expect(year2026Btn).toHaveAttribute('aria-pressed', 'true')
      const monthButtons = monthGroup.getByRole('button')
      const thirdMonthBtn = monthButtons.nth(2)
      await thirdMonthBtn.tap()
      await expect(thirdMonthBtn).toHaveAttribute('aria-pressed', 'true')
      await expectSectionSettledInViewport(mobilePage, '#video-month-2026-10')
    } finally {
      await mobileTouchCtx.close()
    }
  })

  test('Stylus/pen interaction (browser-emulated CDP + synthetic cancel/pointerId) and mixed-input/filter interruption', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      reducedMotion: 'reduce',
    })
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)

    try {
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
      const tooltip = page.locator('aside[aria-label] > span[aria-hidden="true"]')

      const btn12 = rail.locator('button[data-timeline-key="2026-12"]')
      const btn10 = rail.locator('button[data-timeline-key="2026-10"]')
      const btn08 = rail.locator('button[data-timeline-key="2026-08"]')
      const btn06 = rail.locator('button[data-timeline-key="2026-06"]')
      const btn04 = rail.locator('button[data-timeline-key="2026-04"]')
      const box12 = (await btn12.boundingBox())!
      const box10 = (await btn10.boundingBox())!
      const box08 = (await btn08.boundingBox())!
      const box06 = (await btn06.boundingBox())!

      // 1. Browser-emulated pen hover shows tooltip WITHOUT unintended activation or scroll
      const scrollBeforeHover = await page.evaluate(() => window.scrollY)
      await cdpPenEvent(cdp, 'mouseMoved', box08.x + box08.width / 2, box08.y + box08.height / 2, 'none', 0)
      await expect(tooltip).toBeVisible()
      await expect(btn12).toHaveAttribute('aria-current', 'location')
      expect(Math.abs((await page.evaluate(() => window.scrollY)) - scrollBeforeHover)).toBeLessThanOrEqual(2)

      // 2. Browser-emulated pen tap on an exact marker settles on destination
      await cdpPenEvent(cdp, 'mousePressed', box10.x + box10.width / 2, box10.y + box10.height / 2, 'left', 1)
      await cdpPenEvent(cdp, 'mouseReleased', box10.x + box10.width / 2, box10.y + box10.height / 2, 'left', 0)
      await expectSectionSettledInViewport(page, '#video-month-2026-10', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-10"]',
      })

      // 3. No accidental dragging when primary pen button is NOT pressed (right/barrel button or hover-only)
      const scrollBeforeBarrel = await page.evaluate(() => window.scrollY)
      await cdpPenEvent(cdp, 'mousePressed', box10.x + box10.width / 2, box10.y + box10.height / 2, 'right', 2)
      await cdpPenEvent(cdp, 'mouseMoved', box06.x + box06.width / 2, box06.y + box06.height / 2, 'right', 2)
      await cdpPenEvent(cdp, 'mouseReleased', box06.x + box06.width / 2, box06.y + box06.height / 2, 'right', 0)
      await expect(btn10).toHaveAttribute('aria-current', 'location')
      expect(Math.abs((await page.evaluate(() => window.scrollY)) - scrollBeforeBarrel)).toBeLessThanOrEqual(2)

      // 4. Browser-emulated pen drag between markers + unrelated pointerId synthetic interference ignored
      await cdpPenDrag(
        page,
        cdp,
        box12.x + box12.width / 2,
        box12.y + box12.height / 2,
        box08.x + box08.width / 2,
        box08.y + box08.height / 2,
        { steps: 5, release: false },
      )
      // Synthetic PointerEvent handler check: unrelated pointerId (999) pointerdown + lostpointercapture must NOT interrupt active pen drag
      await rail.evaluate((el) => {
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 999, pointerType: 'pen', button: 0, buttons: 1 }))
        el.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 999, pointerType: 'pen' }))
      })
      // Continue original pen drag to 2026-06 and release outside the rail
      await cdpPenEvent(cdp, 'mouseMoved', box06.x - 90, box06.y + box06.height / 2, 'left', 1)
      await nextAnimationFrame(page)
      await cdpPenEvent(cdp, 'mouseReleased', box06.x - 90, box06.y + box06.height / 2, 'left', 0)
      await nextAnimationFrame(page)

      await expectSectionSettledInViewport(page, '#video-month-2026-06', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-06"]',
      })
      await expect(tooltip).toBeHidden()

      // 5. Pen cancellation (synthetic PointerEvent pointercancel while active CDP pen drag is in progress) clears state & tooltip
      await cdpPenDrag(
        page,
        cdp,
        box12.x + box12.width / 2,
        box12.y + box12.height / 2,
        box10.x + box10.width / 2,
        box10.y + box10.height / 2,
        { steps: 4, release: false },
      )
      await rail.evaluate((el) => {
        el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'pen' }))
      })
      await cdpPenEvent(cdp, 'mouseReleased', box10.x - 90, box10.y + box10.height / 2, 'left', 0)
      await nextAnimationFrame(page)
      await expect(tooltip).toBeHidden()

      // 6. Pen interaction followed immediately by normal mouse click and keyboard activation
      await btn08.click()
      await expectSectionSettledInViewport(page, '#video-month-2026-08', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-08"]',
      })

      await btn04.focus()
      await page.keyboard.press('Enter')
      await expectSectionSettledInViewport(page, '#video-month-2026-04', {
        activeMarkerSelector: '[data-timeline-rail] button[data-timeline-key="2026-04"]',
      })

      // 7. Changing search filter DURING an active pen drag clears drag/tooltip state cleanly
      await cdpPenDrag(
        page,
        cdp,
        box12.x + box12.width / 2,
        box12.y + box12.height / 2,
        box10.x + box10.width / 2,
        box10.y + box10.height / 2,
        { steps: 4, release: false },
      )
      const searchInput = page.getByRole('textbox', { name: /Sök bland videoklipp|Search videos/i })
      await searchInput.fill('2026-12')
      await expect(rail).toBeHidden()
      await expect(tooltip).toBeHidden()
      await cdpPenEvent(cdp, 'mouseReleased', box10.x - 90, box10.y, 'left', 0)

      await searchInput.fill('')
      await expect(rail).toBeVisible()
      await expect(rail.locator('button[aria-current="location"]')).toHaveCount(1)
    } finally {
      await context.close()
    }
  })
})
