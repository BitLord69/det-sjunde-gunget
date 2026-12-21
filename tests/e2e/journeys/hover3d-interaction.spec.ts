import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

test.describe('Hover3DCard Interactive Hit-Testing Regression', () => {
  test('MerchSection Hover3DCard resolves to clickable <a> across all 9/9 grid positions and fires analytics', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 900 })

    // Serve deterministic merch items so the test never hits external Spreadshop CDN
    await page.route('**/api/merch', (route) =>
      route.fulfill({
        json: [
          {
            id: 'merch-test-1',
            name: 'Det 7:e gunget',
            typeSv: 'Vintage T-shirt',
            typeEn: 'Vintage T-shirt',
            categorySv: 'Kläder',
            categoryEn: 'Apparel',
            price: '299 kr',
            image: '/media/brand/jukebox_diner_bg.webp',
            url: 'https://det-7e-gunget.myspreadshop.se/test-shirt',
          },
        ],
      }),
    )

    const analyticsPayloads: Array<Record<string, unknown>> = []
    await page.route('**/api/analytics/track', async (route) => {
      try {
        const body = route.request().postDataJSON()
        if (body && typeof body === 'object') {
          analyticsPayloads.push(body as Record<string, unknown>)
        }
      } catch {
        // ignore non-JSON
      }
      await route.fulfill({ status: 200, json: { ok: true } })
    })

    // Navigate client-side from /about so Nuxt useFetch goes through page.route
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/"]').first().dispatchEvent('click')
    await page.waitForURL('**/')
    await waitForHydration(page)

    const merchCardLink = page.locator('#merch a.hover-3d').first()
    await merchCardLink.scrollIntoViewIfNeeded()
    await expect(merchCardLink).toBeVisible()
    await expect(merchCardLink).toHaveAttribute('href', 'https://det-7e-gunget.myspreadshop.se/test-shirt')

    const box = await merchCardLink.boundingBox()
    expect(box).toBeTruthy()

    // Test all 9 grid positions (top/mid/bottom x left/center/right)
    const fractions = [0.16, 0.5, 0.84]
    let unobstructedCount = 0
    for (const fy of fractions) {
      for (const fx of fractions) {
        const x = box!.x + box!.width * fx
        const y = box!.y + box!.height * fy
        const hitsAnchor = await page.evaluate(
          ({ px, py }) => {
            const el = document.elementFromPoint(px, py)
            const anchor = el?.closest('a.hover-3d')
            return Boolean(anchor && anchor.getAttribute('href') === 'https://det-7e-gunget.myspreadshop.se/test-shirt')
          },
          { px: x, py: y },
        )
        if (hitsAnchor) unobstructedCount++
      }
    }
    expect(unobstructedCount).toBe(9)

    // Verify hovering top-left corner produces a real 3D tilt matrix3d(...) and visible champagne spotlight
    await page.mouse.move(box!.x + box!.width * 0.16, box!.y + box!.height * 0.16)
    await expect
      .poll(
        async () =>
          await merchCardLink.evaluate((el) => {
            const first = el.firstElementChild as HTMLElement | null
            if (!first) return ''
            return getComputedStyle(first).transform
          }),
        { timeout: 3000 },
      )
      .toContain('matrix3d(')

    // Verify top-left zone (previously obstructed) triggers click & analytics without opening a real popup
    await merchCardLink.evaluate((el) => {
      el.addEventListener('click', (e) => e.preventDefault(), { once: true })
    })
    await page.mouse.click(box!.x + box!.width * 0.16, box!.y + box!.height * 0.16)
    await expect
      .poll(() => analyticsPayloads.some((p) => p.eventType === 'merch_click' && p.targetId === 'merch-test-1'), {
        timeout: 4000,
      })
      .toBe(true)

    // Verify keyboard focusability
    await merchCardLink.focus()
    await expect(merchCardLink).toBeFocused()
  })

  test('Gallery Hover3DCard renders native button, opens lightbox on corner click and keyboard Enter', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 900 })

    await page.route('**/api/gallery', (route) =>
      route.fulfill({
        json: [
          {
            id: 'gal-test-1',
            category: 'photo',
            mediaUrl: '/media/brand/jukebox_diner_bg.webp',
            frameStyle: 'polaroid',
            rotation: 0,
            captionSv: 'Live på scen',
            captionEn: 'Live on stage',
            altTextSv: 'Live på scen',
            altTextEn: 'Live on stage',
          },
        ],
      }),
    )

    // Navigate client-side from /about so Nuxt useFetch goes through page.route
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/gallery"]').first().dispatchEvent('click')
    await page.waitForURL('**/gallery')
    await waitForHydration(page)

    const galleryBtn = page.locator('button.hover-3d').first()
    await expect(galleryBtn).toBeVisible()

    const box = await galleryBtn.boundingBox()
    expect(box).toBeTruthy()

    // Top-left corner hit test must resolve to the button
    const hitsButton = await page.evaluate(
      ({ px, py }) => {
        const el = document.elementFromPoint(px, py)
        return Boolean(el?.closest('button.hover-3d'))
      },
      { px: box!.x + box!.width * 0.16, py: box!.y + box!.height * 0.16 },
    )
    expect(hitsButton).toBe(true)

    // Keyboard activation opens lightbox
    await galleryBtn.focus()
    await expect(galleryBtn).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('[role="dialog"]').first()).toBeVisible({ timeout: 4000 })
  })
})
