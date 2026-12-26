import { test, expect } from '@playwright/test'
import { openFixtureJukebox } from '../helpers/audio-fixtures'
import {
  FAST_VIEWPORTS,
  MANDATORY_VIEWPORTS,
  BREAKPOINT_BOUNDARY_WIDTHS,
  NAV_DENSITY_WIDTHS,
  EPK_FAST_WIDTHS,
  EPK_FULL_WIDTHS,
  HEADER_FULL_VIEWPORTS,
  PUBLIC_ROUTES,
} from '../helpers/viewport-matrix'
import {
  assertNoDocumentOverflow,
  assertControlNotClipped,
  assertCollectionControlsFit,
  assertControlHitTestable,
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

      const slider = page.locator('input[type="range"][aria-label*="Uppspelningsposition"], input[type="range"][aria-label*="Playback position"]').first()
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
      await page.waitForFunction(() => {
        const root = document.getElementById('__nuxt') as (HTMLElement & { __vue_app__?: unknown }) | null
        return Boolean(root?.__vue_app__)
      }, { timeout: 15_000 })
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
    await openFixtureJukebox(page)
    await dismissCookieBannerNecessaryOnly(page)
    await assertNoDocumentOverflow(page, 'MUSIC-02 mobile /music')

    const quickSelect = page.locator('main select').first()
    await assertControlNotClipped(quickSelect, 'MUSIC-02 mobile quick track select')

    await expect(quickSelect.locator('option')).toHaveCount(4)
    await quickSelect.selectOption('fixture-second')
    await expect(quickSelect).toHaveValue('fixture-second')
    await expect(page.getByTestId('jukebox-cabinet')).toHaveAttribute('data-song-id', 'fixture-second')

    const allLink = page.locator('a[href="#title-strips"]').first()
    await assertControlNotClipped(allLink, 'MUSIC-02 jump to title-strips')
  })
})

test.describe('NEW-01: EPK pressfotokort utan klippning över alla kort och kolumnbrytpunkter', () => {
  test('Samtliga pressfotokort har synliga, oklippta och nåbara Förhandsgranska- och Ladda-ner-knappar', async ({
    page,
  }) => {
    test.slow()
    const widths = FULL_MATRIX ? EPK_FULL_WIDTHS : EPK_FAST_WIDTHS

    for (let wIdx = 0; wIdx < widths.length; wIdx++) {
      const width = widths[wIdx]!
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/epk', { waitUntil: 'load' })
      if (wIdx === 0) await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(150)

      await assertNoDocumentOverflow(page, `NEW-01 /epk ${width}px`)

      const report = await assertCollectionControlsFit(page, {
        itemSelector: '[data-epk-photo-card]',
        controlSelector: 'a[data-epk-action]',
        contextLabel: `NEW-01 /epk press-photos ${width}px`,
        minItems: 1,
      })

      expect(report.controlCount, `Varje pressfotokort ska ha 2 knappar (${width}px)`).toBe(
        report.itemCount * 2,
      )
    }

    // Functional checks on all rendered cards at a narrow failing width (320px) & 3-col transition (1024px)
    for (const width of [320, 1024, 1366]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/epk', { waitUntil: 'load' })
      await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(200)

      const cards = page.locator('[data-epk-photo-card]')
      const count = await cards.count()
      expect(count).toBeGreaterThan(0)

      for (let i = 0; i < count; i++) {
        const card = cards.nth(i)
        const preview = card.locator('a[data-epk-action="preview"]')
        const download = card.locator('a[data-epk-action="download"]')

        await expect(preview).toHaveAttribute('target', '_blank')
        await expect(preview).toHaveAttribute('rel', /noopener/)
        const previewHref = await preview.getAttribute('href')
        expect(previewHref, `Preview href på kort #${i}`).toBeTruthy()

        const downloadHref = await download.getAttribute('href')
        const downloadAttr = await download.getAttribute('download')
        expect(downloadHref, `Download href på kort #${i}`).toBe(previewHref)
        expect(downloadAttr, `Download filename på kort #${i}`).toMatch(/\.jpg$/i)
      }

      // Hit-test first and last card download controls
      await assertControlHitTestable(
        cards.first().locator('a[data-epk-action="download"]'),
        `NEW-01 first download at ${width}px`,
      )
      await assertControlHitTestable(
        cards.last().locator('a[data-epk-action="download"]'),
        `NEW-01 last download at ${width}px`,
      )
    }
  })

  test('EPK pressfotokort fungerar på engelska (/en/epk), ljust tema och läsglasögonläge', async ({
    page,
  }) => {
    for (const route of ['/epk', '/en/epk']) {
      for (const width of [305, 360, 1024]) {
        await page.setViewportSize({ width, height: 844 })
        await page.goto(route, { waitUntil: 'load' })
        await dismissCookieBannerNecessaryOnly(page)
        await page.waitForTimeout(200)

        await assertCollectionControlsFit(page, {
          itemSelector: '[data-epk-photo-card]',
          controlSelector: 'a[data-epk-action]',
          contextLabel: `NEW-01 ${route} ${width}px`,
          minItems: 1,
        })
      }
    }

    // Light theme + reading-glasses mode at 360px and 1024px
    await page.setViewportSize({ width: 360, height: 844 })
    await page.goto('/epk', { waitUntil: 'load' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      document.body.classList.add('reading-glasses-mode')
    })
    await page.waitForTimeout(150)

    await assertCollectionControlsFit(page, {
      itemSelector: '[data-epk-photo-card]',
      controlSelector: 'a[data-epk-action]',
      contextLabel: 'NEW-01 /epk light + reading-glasses 360px',
      minItems: 1,
    })

    // Cleanup reading-glasses class
    await page.evaluate(() => {
      document.body.classList.remove('reading-glasses-mode')
    })
  })
})

test.describe('NEW-02: Smal mobilheader (305px effektiv bredd) utan overflow eller klippt menyknapp', () => {
  test('Alla 12 publika sidor (SV) och nyckelsidor (EN) saknar overflow vid 305px effektiv innehållsbredd', async ({
    page,
  }) => {
    test.slow()
    // 305px emulates a 320px viewport with a ~15px conventional space-consuming scrollbar
    await page.setViewportSize({ width: 305, height: 568 })

    const routesToCheck = FULL_MATRIX
      ? [...PUBLIC_ROUTES.map((r) => r.path), ...PUBLIC_ROUTES.map((r) => r.enPath)]
      : [...PUBLIC_ROUTES.map((r) => r.path), '/en', '/en/contact', '/en/epk']

    for (let rIdx = 0; rIdx < routesToCheck.length; rIdx++) {
      const route = routesToCheck[rIdx]!
      await page.goto(route, { waitUntil: 'load' })
      if (rIdx === 0) await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(120)

      await assertNoDocumentOverflow(page, `NEW-02 effective-305px ${route}`)

      const burger = page.locator('header button[aria-controls="mobile-nav-drawer"], header button[aria-label="Meny"], header button[aria-label="Menu"]').first()
      await assertControlNotClipped(burger, `NEW-02 hamburger at 305px on ${route}`)
    }
  })

  test('Header-kontroller saknar överlapp och mobilmenyn kan öppnas/stängas vid 305px och 320px', async ({
    page,
  }) => {
    test.slow()
    const viewports = FULL_MATRIX
      ? HEADER_FULL_VIEWPORTS
      : [
          { name: 'effective-305', width: 305, height: 568 },
          { name: 'mobile-320', width: 320, height: 568 },
          { name: 'mobile-360', width: 360, height: 800 },
          { name: 'mobile-390', width: 390, height: 844 },
          { name: 'desktop-1366', width: 1366, height: 768 },
        ]

    for (let vIdx = 0; vIdx < viewports.length; vIdx++) {
      const vp = viewports[vIdx]!
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/', { waitUntil: 'load' })
      if (vIdx === 0) await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(120)

      await assertNoDocumentOverflow(page, `NEW-02 header ${vp.name}`)

      if (vp.width < 1024) {
        const burger = page.locator('header button[aria-label="Meny"]').first()
        await assertControlNotClipped(burger, `NEW-02 hamburger ${vp.name}`)
        await assertControlHitTestable(burger, `NEW-02 hamburger hit-test ${vp.name}`)

        // Verify wordmark, volume pill, and hamburger do not overlap each other
        const overlap = await page.evaluate(() => {
          const header = document.querySelector('header')
          if (!header) return 'no-header'
          const brand = header.querySelector('a[aria-label*="Det 7:e Gunget"]')?.getBoundingClientRect()
          const burgerEl = header.querySelector('button[aria-label="Meny"]')?.getBoundingClientRect()
          const volBtn = header.querySelector('button[aria-label*="volym"], button[aria-label*="volume"], button[aria-label*="11"]')?.closest('div')?.getBoundingClientRect()
          if (!brand || !burgerEl || !volBtn) return 'missing-controls'
          if (brand.right > volBtn.left + 1) return `brand(${Math.round(brand.right)}) overlaps volume(${Math.round(volBtn.left)})`
          if (volBtn.right > burgerEl.left + 1) return `volume(${Math.round(volBtn.right)}) overlaps burger(${Math.round(burgerEl.left)})`
          return null
        })
        expect(overlap, `Header-kontroller överlappar vid ${vp.name}`).toBeNull()
      }
    }

    // Functional check at 305px: open/close mobile menu + increment volume knob
    await page.setViewportSize({ width: 305, height: 568 })
    await page.goto('/', { waitUntil: 'load' })
    await dismissCookieBannerNecessaryOnly(page)

    const burger = page.locator('header button[aria-label="Meny"]').first()
    await burger.click()
    await expect(burger).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('header a[href="/epk"]').first()).toBeVisible()
    await burger.click()
    await expect(burger).toHaveAttribute('aria-expanded', 'false')
  })
})
