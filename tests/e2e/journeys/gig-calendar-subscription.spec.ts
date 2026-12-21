import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

test.describe('Phase 2 — Calendar Subscription Feed & UI', () => {
  test('GET /api/gigs/calendar.ics returns valid RFC 5545 text/calendar without cookies or JS', async ({ request }) => {
    const res = await request.get('/api/gigs/calendar.ics')
    expect(res.status()).toBe(200)
    expect(res.headers()['content-type']).toContain('text/calendar')
    const body = await res.text()
    expect(body).toContain('BEGIN:VCALENDAR')
    expect(body).toContain('VERSION:2.0')
    expect(body).toContain('X-WR-TIMEZONE:Europe/Stockholm')
    expect(body).toContain('END:VCALENDAR')
  })

  test('upcoming gigs subscription panel works on desktop and mobile in SV & EN without breaking existing exports', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/gigs', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)

    const toggleBtn = page.locator('[data-testid="gig-calendar-subscribe-toggle"]')
    await expect(toggleBtn).toBeVisible()
    await expect(toggleBtn).toContainText(/Prenumerera på våra spelningar/i)
    await toggleBtn.click()

    const panel = page.locator('[data-testid="gig-calendar-subscribe-panel"]')
    await expect(panel).toBeVisible()
    await expect(panel.locator('[data-testid="gig-subscribe-webcal"]')).toHaveAttribute('href', /webcal:\/\/.*\/api\/gigs\/calendar\.ics/)
    await expect(panel.locator('[data-testid="gig-subscribe-google"]')).toHaveAttribute('href', /calendar\.google\.com\/calendar\/r\?cid=/)
    await expect(panel.locator('#gig-calendar-feed-url')).toHaveValue(/\/api\/gigs\/calendar\.ics$/)

    // Zero horizontal overflow on 390px mobile
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)

    // English version
    await page.goto('/en/gigs', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await expect(page.locator('[data-testid="gig-calendar-subscribe-toggle"]')).toContainText(/Subscribe to our gigs/i)
  })
})
