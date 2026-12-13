import { test, expect } from '@playwright/test'
import { dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

/**
 * Visual regression tests for key public components (Section 24).
 * Run `pnpm exec playwright test --project=visual --update-snapshots` ONLY after
 * manually reviewing and approving intended visual changes (see `.agents/skills/design-approval/SKILL.md`).
 * Never establish known broken layouts as approved baselines.
 */
test.describe('Visuell regression — Kärnkomponenter', () => {
  test('Desktop header (1366×768) & Hero', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.waitForTimeout(300)

    const header = page.locator('header').first()
    await expect(header).toBeVisible()
    await expect(header).toHaveScreenshot('desktop-header-1366.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.03,
    })
  })

  test('Mobil jukebox-skivtallrik & kontroller (390×844)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/music', { waitUntil: 'domcontentloaded' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.waitForTimeout(300)

    const jukebox = page.locator('main').first()
    await expect(jukebox).toBeVisible()
    await expect(page).toHaveScreenshot('mobile-jukebox-390.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.03,
    })
  })

  test('Bokningsformulär (390×844)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/contact', { waitUntil: 'domcontentloaded' })
    await dismissCookieBannerNecessaryOnly(page)
    await page.waitForTimeout(300)

    const formCard = page.locator('form').first()
    await formCard.scrollIntoViewIfNeeded()
    await expect(formCard).toHaveScreenshot('mobile-booking-form-390.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.03,
    })
  })
})
