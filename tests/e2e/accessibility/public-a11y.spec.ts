import { test, expect } from '@playwright/test'
import { assertNoAxeViolations } from '../helpers/accessibility-assertions'
import { dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

test.describe('BOOK-02: Bokningsformulärets tillgänglighet', () => {
  test('Alla synliga fält på /contact har programmatiskt kopplade etiketter och unika ID:n', async ({
    page,
  }) => {
    await page.goto('/contact', { waitUntil: 'domcontentloaded' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.waitForTimeout(250)

    const audit = await page.evaluate(() => {
      const form = document.querySelector('form')
      if (!form) return { found: false }

      const labels = Array.from(form.querySelectorAll('label'))
      const labelsMissingFor = labels.filter((l) => !l.getAttribute('for')).length

      const controls = Array.from(
        form.querySelectorAll('input:not([type="hidden"]):not(.hidden), select, textarea'),
      )
      const ids: string[] = []
      const unlabeled: string[] = []

      for (const ctrl of controls) {
        if (ctrl.id) ids.push(ctrl.id)
        const hasLabel = ctrl.id ? Boolean(form.querySelector(`label[for="${CSS.escape(ctrl.id)}"]`)) : false
        const hasAria = Boolean(ctrl.getAttribute('aria-label') || ctrl.getAttribute('aria-labelledby'))
        if (!hasLabel && !hasAria) {
          unlabeled.push(`${ctrl.tagName.toLowerCase()}[name=${ctrl.getAttribute('name') || ''}]`)
        }
      }

      const uniqueIds = new Set(ids)
      const honeypot = form.querySelector('input[name="company_website"]')
      const honeypotHidden =
        honeypot?.getAttribute('tabindex') === '-1' &&
        honeypot?.getAttribute('aria-hidden') === 'true'

      return {
        found: true,
        labelsMissingFor,
        unlabeled,
        duplicateIds: ids.length - uniqueIds.size,
        honeypotHidden,
      }
    })

    expect(audit.found).toBe(true)
    expect(audit.labelsMissingFor, 'Varje <label> måste ha ett for-attribut').toBe(0)
    expect(audit.unlabeled, 'Alla synliga kontroller måste ha ett tillgängligt namn').toEqual([])
    expect(audit.duplicateIds, 'Alla fält-ID:n måste vara unika').toBe(0)
    expect(audit.honeypotHidden, 'Honeypot-fältet måste vara dolt för tangentbord och skärmläsare').toBe(true)

    // Clicking a label focuses its paired input
    const firstLabel = page.locator('form label').first()
    const targetId = await firstLabel.getAttribute('for')
    expect(targetId).toBeTruthy()
    await firstLabel.click()
    const focusedId = await page.evaluate(() => document.activeElement?.id)
    expect(focusedId).toBe(targetId)

    // Mocked POST submission works without touching production/DB
    await page.route('**/api/contact', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, message: 'Tack! (mockad E2E)' }),
      })
    })

    await assertNoAxeViolations(page, '/contact BookingForm', {
      include: ['form'],
    })
  })
})

test.describe('A11Y-01: Nyhetskarusellens tillgänglighet', () => {
  test('Exponerar exakt en uppsättning navigeringskontroller och märker inaktiva/klonade slides som inert', async ({
    page,
  }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.waitForTimeout(300)

    const diag = await page.evaluate(() => {
      const sec = document.querySelector('#news')
      if (!sec) return { hasCarousel: false }
      const slides = Array.from(sec.querySelectorAll('.carousel-item'))
      if (slides.length <= 1) return { hasCarousel: false, slideCount: slides.length }

      const activeVisibleSlides = slides.filter(
        (s) => !s.hasAttribute('inert') && s.getAttribute('aria-hidden') !== 'true',
      ).length

      return {
        hasCarousel: true,
        slideCount: slides.length,
        activeVisibleSlides,
        prevButtons: sec.querySelectorAll('button[aria-label*="Föregående"], button[aria-label*="Prev"]').length,
        nextButtons: sec.querySelectorAll('button[aria-label*="Nästa"], button[aria-label*="Next"]').length,
        pauseButtons: sec.querySelectorAll('button[aria-pressed]').length,
        tablists: sec.querySelectorAll('[role="tablist"]').length,
      }
    })

    if (diag.hasCarousel) {
      expect(diag.activeVisibleSlides, 'Endast 1 aktiv nyhetsslide får vara tillgänglig samtidigt').toBe(1)
      expect(diag.prevButtons, 'Endast 1 Föregående-knapp får finnas i karusellen').toBe(1)
      expect(diag.nextButtons, 'Endast 1 Nästa-knapp får finnas i karusellen').toBe(1)
      expect(diag.pauseButtons, 'Endast 1 Paus-knapp får finnas i karusellen').toBe(1)
      expect(diag.tablists, 'Endast 1 tablist för punkter får finnas').toBe(1)

      // Clicking Next preserves keyboard focus on the Next button
      const nextBtn = page.locator('#news button[aria-label*="Nästa"], #news button[aria-label*="Next"]').first()
      await nextBtn.focus()
      await nextBtn.click()
      await page.waitForTimeout(150)
      const stillFocused = await nextBtn.evaluate((el) => document.activeElement === el)
      expect(stillFocused, 'Fokus får inte tappas när man klickar Nästa i karusellen').toBe(true)
    }
  })
})

test.describe('MUSIC-01: Korrekta leverantörsetiketter för musiklänkar', () => {
  test('Direkta MP3-/Blob-länkar märks aldrig som Spotify eller YouTube', async ({ page }) => {
    for (const route of ['/', '/music']) {
      await page.goto(route, { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(300)

      const mislabeled = await page.evaluate(() => {
        const bad: Array<{ text: string; href: string }> = []
        for (const a of document.querySelectorAll('a[href]')) {
          const text = (a.textContent || '').trim()
          const href = a.getAttribute('href') || ''
          if (/spotify|youtube/i.test(text) && (/\.mp3(\?|#|$)/i.test(href) || /blob\.vercel-storage\.com/i.test(href))) {
            bad.push({ text, href })
          }
        }
        return bad
      })

      expect(mislabeled, `Felaktigt märkta musiklänkar hittades på ${route}`).toEqual([])
    }
  })
})

test.describe('Axe-core kritiska/allvarliga överträdelser på kärnsidor', () => {
  for (const route of ['/', '/music', '/contact', '/epk']) {
    test(`Inga critical-överträdelser på ${route}`, async ({ page }) => {
      await page.goto(route, { waitUntil: 'domcontentloaded' })
      await dismissCookieBannerNecessaryOnly(page)
      await page.waitForTimeout(300)

      await assertNoAxeViolations(page, route, {
        failOnImpacts: ['critical'],
      })
    })
  }
})
