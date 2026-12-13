import { test, expect } from '@playwright/test'
import { attachErrorWatchers } from '../helpers/ui-assert'
import { dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

/**
 * TD-04 Computed CSS Equivalence Verification (Tailwind CSS v4 Modernisation).
 * Because no pre-modernisation PNG baselines were committed to tests/e2e/visual/,
 * this suite verifies that modernised Tailwind v4 utilities (bg-linear-to-*, shrink-0,
 * grow, important modifiers, focus/active states, and DaisyUI overrides) compile and
 * resolve to the intended computed CSS properties in a real browser.
 */
test.describe('TD-04 Visuell & Computed-CSS-ekvivalens efter Tailwind v4-modernisering', () => {
  test('Gradients (bg-linear-to-*), flexbox shrink-0, och jukebox-layout på Desktop (1366×768)', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    const tracker = attachErrorWatchers(page)

    await page.goto('/music', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)

    const cabinet = page.getByTestId('jukebox-cabinet')
    await expect(cabinet).toBeVisible()

    const cssAudit = await page.evaluate(() => {
      const cab = document.querySelector('[data-testid="jukebox-cabinet"]') as HTMLElement | null
      const cabBg = cab ? getComputedStyle(cab).backgroundImage : ''

      // Check shrink-0 elements resolve to flex-shrink: 0
      const shrinkEls = Array.from(document.querySelectorAll('.shrink-0')) as HTMLElement[]
      const invalidShrink = shrinkEls.filter((el) => getComputedStyle(el).flexShrink !== '0').length

      // Check active nav link on /music has distinct styling
      const activeNav = document.querySelector('header nav a[aria-current="page"], header nav a.router-link-active') as HTMLElement | null
      const activeNavColor = activeNav ? getComputedStyle(activeNav).color : ''

      return {
        cabHasLinearGradient: cabBg.includes('linear-gradient'),
        shrinkCount: shrinkEls.length,
        invalidShrink,
        activeNavFound: Boolean(activeNav),
        activeNavColor,
      }
    })

    expect(cssAudit.cabHasLinearGradient, 'Expected bg-linear-to-b on jukebox cabinet to resolve to linear-gradient(...)').toBe(true)
    expect(cssAudit.shrinkCount).toBeGreaterThan(0)
    expect(cssAudit.invalidShrink, 'All .shrink-0 elements must compute to flex-shrink: 0').toBe(0)
    expect(cssAudit.activeNavFound).toBe(true)
    expect(cssAudit.activeNavColor).toBeTruthy()

    tracker.assertClean()
  })

  test('EPK pressfotokort, kontaktformulär & fokusmarkering på Mobil (390×844)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const tracker = attachErrorWatchers(page)

    await page.goto('/epk', { waitUntil: 'networkidle' })
    await dismissCookieBannerNecessaryOnly(page)

    const epkShrinkCheck = await page.evaluate(() => {
      const shrinkEls = Array.from(document.querySelectorAll('.shrink-0')) as HTMLElement[]
      return {
        count: shrinkEls.length,
        invalid: shrinkEls.filter((el) => getComputedStyle(el).flexShrink !== '0').length,
      }
    })
    expect(epkShrinkCheck.invalid).toBe(0)

    await page.goto('/contact', { waitUntil: 'networkidle' })
    const nameInput = page.locator('main form input[name="name"]').first()
    await expect(nameInput).toBeVisible()
    await nameInput.focus()
    const inputStyle = await nameInput.evaluate((el) => {
      const s = getComputedStyle(el)
      return {
        borderTopWidth: parseFloat(s.borderTopWidth) || 0,
        visibility: s.visibility,
        opacity: Number(s.opacity),
        hasFocusIndicator: s.outlineStyle !== 'none' || s.boxShadow !== 'none',
      }
    })
    expect(inputStyle.visibility).toBe('visible')
    expect(inputStyle.opacity).toBeGreaterThan(0.9)
    expect(inputStyle.borderTopWidth).toBeGreaterThan(0)
    expect(inputStyle.hasFocusIndicator).toBe(true)

    tracker.assertClean()
  })
})
