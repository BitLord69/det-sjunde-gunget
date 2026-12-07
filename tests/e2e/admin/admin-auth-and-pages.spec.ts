import { test, expect } from '@playwright/test'
import { attachErrorWatchers, expectNoHorizontalOverflow } from '../helpers/ui-assert'

const ADMIN_ROUTES = [
  '/admin/songs',
  '/admin/gigs',
  '/admin/news',
  '/admin/band',
  '/admin/setlist',
  '/admin/gallery',
  '/admin/videos',
  '/admin/ideas',
  '/admin/fancentral',
  '/admin/hashtags',
  '/admin/messages',
  '/admin/analytics',
  '/admin/subscribers',
  '/admin/merch',
  '/admin/admins',
  '/admin/settings',
  '/admin/profile',
  '/admin/help',
]

test.describe('Admin-kontrollrummet — Behörighet, Alla Sidor & Responsivitet', () => {
  test('Utloggad besökare omdirigeras till /admin/login', async ({ browser }) => {
    const cleanContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const page = await cleanContext.newPage()
    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    await expect(page).toHaveURL(/\/admin\/login/)
    await expect(page.locator('h1')).toContainText('Band Admin')
    await cleanContext.close()
  })

  test('Alla 17 admin-sidor laddar felfritt på Desktop (1280x900)', async ({ page }) => {
    const tracker = attachErrorWatchers(page)

    for (const path of ADMIN_ROUTES) {
      tracker.reset()
      const res = await page.goto(path, { waitUntil: 'networkidle' })
      expect(res?.status(), `Admin-sidan ${path} gav oväntad HTTP-status`).toBeLessThan(400)
      await expect(page).not.toHaveURL(/\/admin\/login/)

      await expect(page.locator('header').first()).toBeVisible()
      await expect(page.locator('h1, h2').first()).toBeVisible()
      await expect(page.locator('[data-testid="admin-nav-more-btn"]'), `Admin-menyn ska rymmas utan Mer-knapp på 1280px (${path})`).toHaveCount(0)
      await expectNoHorizontalOverflow(page, `Admin Desktop ${path}`)
      tracker.assertClean()
    }
  })

  test('Alla 17 admin-sidor laddar utan horisontell overflow på Mobil (390x844)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const tracker = attachErrorWatchers(page)

    for (const path of ADMIN_ROUTES) {
      tracker.reset()
      const res = await page.goto(path, { waitUntil: 'networkidle' })
      expect(res?.status(), `Admin Mobil ${path} gav oväntad HTTP-status`).toBeLessThan(400)
      await expect(page).not.toHaveURL(/\/admin\/login/)
      await expectNoHorizontalOverflow(page, `Admin Mobil ${path}`)
      tracker.assertClean()
    }

    // Kontrollera mobilens användarmeny på /admin/songs
    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    const userMenuBtn = page.locator('button[aria-label="Öppna användarmeny"]')
    await expect(userMenuBtn).toBeVisible()
    await userMenuBtn.click()
    await expect(page.locator('a[href="/admin/profile"]:has-text("Min profil")')).toBeVisible()
    await expect(page.locator('button:has-text("Logga ut från CMS")')).toBeVisible()
  })

  test('Bandmanualen (/admin/help) visar alla 6 kapitel', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/admin/help', { waitUntil: 'networkidle' })

    for (const id of ['sec-filosofi', 'sec-publika-sidor', 'sec-paskagg', 'sec-admin', 'sec-arbetsfloden', 'sec-drift']) {
      await expect(page.locator(`#${id}`)).toBeAttached()
    }
    tracker.assertClean()
  })
})
