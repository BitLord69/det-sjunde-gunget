import { test, expect } from '@playwright/test'
import { attachErrorWatchers, expectNoHorizontalOverflow } from '../helpers/ui-assert'

const PUBLIC_ROUTES = [
  { path: '/', label: 'Startsidan' },
  { path: '/music', label: 'Jukebox & Musik' },
  { path: '/gigs', label: 'Spelningar' },
  { path: '/news', label: 'Nyheter' },
  { path: '/about', label: 'Om Bandet' },
  { path: '/gallery', label: 'Fotogalleri' },
  { path: '/videos', label: 'Videor' },
  { path: '/lyrics', label: 'Låttexter' },
  { path: '/fancentral', label: 'Fan Central' },
  { path: '/epk', label: 'Presskit / EPK' },
  { path: '/contact', label: 'Kontakt & Bokning' },
  { path: '/privacy', label: 'Integritet & Kakor' },
]

test.describe('Publika sidor — Laddning, Layout & Responsivitet', () => {
  test('Alla 11 publika sidor laddar felfritt på Desktop (1280x900)', async ({ page }) => {
    const tracker = attachErrorWatchers(page)

    for (const route of PUBLIC_ROUTES) {
      tracker.reset()
      const res = await page.goto(route.path, { waitUntil: 'networkidle' })
      expect(res?.status(), `Sidan ${route.path} returnerade oväntad HTTP-status`).toBeLessThan(400)

      await expect(page.locator('header').first()).toBeVisible()
      await expect(page.locator('h1, h2').first()).toBeVisible()
      await expectNoHorizontalOverflow(page, `Desktop ${route.path}`)
      tracker.assertClean()
    }
  })

  test('Alla 11 publika sidor laddar utan horisontell overflow på Mobil (390x844)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const tracker = attachErrorWatchers(page)

    for (const route of PUBLIC_ROUTES) {
      tracker.reset()
      const res = await page.goto(route.path, { waitUntil: 'networkidle' })
      expect(res?.status(), `Mobil ${route.path} returnerade oväntad HTTP-status`).toBeLessThan(400)

      await expect(page.locator('h1, h2').first()).toBeVisible()
      await expectNoHorizontalOverflow(page, `Mobil ${route.path}`)
      tracker.assertClean()
    }
  })
})
