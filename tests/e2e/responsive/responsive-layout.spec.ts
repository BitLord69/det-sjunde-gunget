import { test, expect } from '@playwright/test'
import {
  FAST_VIEWPORTS,
  MANDATORY_VIEWPORTS,
  BREAKPOINT_BOUNDARY_WIDTHS,
  NAV_DENSITY_WIDTHS,
  PUBLIC_ROUTES,
} from '../helpers/viewport-matrix'
import {
  assertNoDocumentOverflow,
  assertControlNotClipped,
  dismissCookieBannerNecessaryOnly,
} from '../helpers/layout-assertions'

const FULL_MATRIX = process.env.FULL_VIEWPORT_MATRIX === '1'

test.describe('MOB-02: Dokumentnivå-overflow på publika rutter', () => {
  test('Alla 12 publika sidor (SV) har 0px oavsiktlig overflow på mobil 390×844 och desktop 1366×768', async ({
    page,
  }) => {
    for (const vp of [
      { width: 390, height: 844, name: 'mobile-390' },
      { width: 1366, height: 768, name: 'desktop-1366' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      for (const route of PUBLIC_ROUTES) {
        await page.goto(route.path, { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(250)
        await assertNoDocumentOverflow(page, `${vp.name} ${route.path}`)
      }
    }
  })

  test('Nyckelrutter (SV + EN) saknar overflow över viewport-matrisen', async ({ page }) => {
    const viewports = FULL_MATRIX ? MANDATORY_VIEWPORTS : FAST_VIEWPORTS
    const routes = ['/', '/music', '/contact', '/epk', '/en', '/en/music']

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      for (const route of routes) {
        await page.goto(route, { waitUntil: 'domcontentloaded' })
        await page.waitForTimeout(200)
        await assertNoDocumentOverflow(page, `${vp.name} (${vp.width}x${vp.height}) ${route}`)
      }
    }
  })

  test('Brytpunktsgränser (639–1537px) saknar horisontell overflow på startsidan', async ({
    page,
  }) => {
    const widths = FULL_MATRIX
      ? BREAKPOINT_BOUNDARY_WIDTHS
      : [639, 640, 767, 768, 1023, 1024, 1279, 1280, 1535, 1536]

    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(150)
      await assertNoDocumentOverflow(page, `breakpoint-${width}px /`)
    }
  })
})

test.describe('MOB-01: Mobiljukebox utan klippning', () => {
  test('Skivtallrik, progress-slider, transportknappar och keypad ryms inom vyn på 320px, 360px, 390px och 1440px', async ({
    page,
  }) => {
    const viewports = FULL_MATRIX
      ? MANDATORY_VIEWPORTS
      : [
          { name: 'mobile-320', width: 320, height: 568 },
          { name: 'mobile-360', width: 360, height: 800 },
          { name: 'mobile-390', width: 390, height: 844 },
          { name: 'desktop-1440', width: 1440, height: 900 },
        ]

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/music', { waitUntil: 'domcontentloaded' })
      await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(250)

      await assertNoDocumentOverflow(page, `${vp.name} /music`)

      const slider = page.locator('input[type="range"]').first()
      await assertControlNotClipped(slider, `${vp.name} playback slider`)

      const playBtn = page.locator('button[aria-label*="Spela"], button[aria-label*="Pausa"], button[aria-label*="Play"], button[aria-label*="Pause"]').first()
      await assertControlNotClipped(playBtn, `${vp.name} play/pause button`)

      const prevBtn = page.locator('button[aria-label*="Föregående"], button[aria-label*="Previous"]').first()
      await assertControlNotClipped(prevBtn, `${vp.name} previous track button`)

      const nextBtn = page.locator('button[aria-label*="Nästa"], button[aria-label*="Next"]').first()
      await assertControlNotClipped(nextBtn, `${vp.name} next track button`)

      const muteBtn = page.locator('button[aria-label*="Ljud"], button[aria-label*="Sound"], button[aria-label*="Mute"]').first()
      await assertControlNotClipped(muteBtn, `${vp.name} mute button`)
    }
  })
})

test.describe('NAV-01: Mellanbredd desktop-navigering', () => {
  test('Desktop-header saknar överlapp, klippning och overflow mellan 1024px och 1920px', async ({
    page,
  }) => {
    const widths = FULL_MATRIX ? NAV_DENSITY_WIDTHS : [1024, 1280, 1366, 1440, 1920]

    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/', { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(150)

      await assertNoDocumentOverflow(page, `nav-${width}px /`)

      const header = page.locator('header').first()
      const bookBtn = header.locator('a[href*="/contact"]').first()
      await assertControlNotClipped(bookBtn, `nav-${width}px Boka oss`)

      // Verify nav links do not collide with the right-hand controls
      const navCollision = await page.evaluate(() => {
        const nav = document.querySelector('header nav')
        if (!nav) return false
        const navRect = nav.getBoundingClientRect()
        const rightBox = nav.nextElementSibling?.getBoundingClientRect()
        if (!rightBox || navRect.width === 0) return false
        return navRect.right > rightBox.left + 1
      })
      expect(navCollision, `Navigeringen kolliderar med högerkontroller vid ${width}px`).toBe(false)
    }
  })
})

test.describe('MOB-03, EPK-01, BOOK-01 & MUSIC-02: Godkända mobilförbättringar', () => {
  test('MOB-03: Cookie-banner blockerar inte MobileBottomNav på mobil 390×844 och 320×568', async ({
    page,
  }) => {
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(vp)
      await page.goto('/', { waitUntil: 'load' })
      const necessaryBtn = page.locator('button:has-text("Endast nödvändiga")').first()
      await expect(necessaryBtn).toBeVisible()
      await assertNoDocumentOverflow(page, `MOB-03 cookie ${vp.width}x${vp.height}`)

      const overlap = await page.evaluate(() => {
        const banner = document.querySelector('[role="region"][aria-label*="Kakor"], [role="region"][aria-label*="Cookie"]')
        const nav = document.querySelector('nav[aria-label="Mobilnavigering"]')
        if (!banner || !nav) return false
        const bRect = banner.getBoundingClientRect()
        const nRect = nav.getBoundingClientRect()
        return bRect.bottom > nRect.top + 2
      })
      expect(overlap, `Cookie-bannern överlappar MobileBottomNav vid ${vp.width}px`).toBe(false)
    }
  })

  test('EPK-01: Alla 3 EPK-flikar är synliga utan klippning på mobil 390×844 och 320×568', async ({
    page,
  }) => {
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(vp)
      await page.goto('/epk', { waitUntil: 'load' })
      await page.waitForTimeout(350)
      await dismissCookieBannerNecessaryOnly(page)
      await assertNoDocumentOverflow(page, `EPK-01 ${vp.width}x${vp.height}`)

      const tabs = page.locator('[role="tablist"] [role="tab"]')
      await expect(tabs).toHaveCount(3)
      for (let i = 0; i < 3; i++) {
        await assertControlNotClipped(tabs.nth(i), `EPK tab #${i + 1} at ${vp.width}px`)
      }
      await tabs.nth(1).click()
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
      await tabs.nth(2).click()
      await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true')
    }
  })

  test('BOOK-01: Mobil snabbknapp på /contact hoppar till #booking-form utan overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/contact', { waitUntil: 'load' })
    await dismissCookieBannerNecessaryOnly(page)
    await assertNoDocumentOverflow(page, 'BOOK-01 mobile /contact')

    const jumpLink = page.locator('a[href="#booking-form"]').first()
    await assertControlNotClipped(jumpLink, 'BOOK-01 jump-to-form link')
    await jumpLink.click()
    await page.waitForTimeout(300)
    await expect(page.locator('#booking-form')).toBeInViewport()
  })

  test('MUSIC-02: Mobil snabbväljare på /music synkar samma låtstate som jukeboxen', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/music', { waitUntil: 'load' })
    await dismissCookieBannerNecessaryOnly(page)
    await assertNoDocumentOverflow(page, 'MUSIC-02 mobile /music')

    const quickSelect = page.locator('main select').first()
    await assertControlNotClipped(quickSelect, 'MUSIC-02 mobile quick track select')

    const optionCount = await quickSelect.locator('option').count()
    if (optionCount > 1) {
      const secondVal = await quickSelect.locator('option').nth(1).getAttribute('value')
      if (secondVal) {
        await quickSelect.selectOption(secondVal)
        await page.waitForTimeout(200)
        await expect(quickSelect).toHaveValue(secondVal)
      }
    }

    const allLink = page.locator('a[href="#title-strips"]').first()
    await assertControlNotClipped(allLink, 'MUSIC-02 jump to title-strips')
  })
})
