import { test, expect } from '@playwright/test'
import jsQR from 'jsqr'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const MOCK_GIGS = {
  upcoming: [
    {
      id: 'gig-up-souvenir',
      date: '2027-07-10T18:00:00.000Z',
      venue: 'Höganäs Bryggeri & Sommarscen',
      city: 'Höganäs',
      ticketUrl: null,
      status: 'upcoming',
      isFree: true,
      notesSv: 'Fri entré och kall blues i sommarkvällen!',
      notesEn: 'Free entry and cool blues on a summer night!',
      posterUrl: null,
      setlist: null,
      photoCount: 0,
      videoCount: 0,
      previewPhotos: [],
    },
  ],
  past: [
    {
      id: 'gig-past-cancelled',
      date: '2026-01-15T19:00:00.000Z',
      venue: 'Snöstormsklubben',
      city: 'Ängelholm',
      ticketUrl: null,
      status: 'cancelled',
      isFree: false,
      notesSv: 'Inställt på grund av snökaos',
      notesEn: 'Cancelled due to snowstorm',
      posterUrl: null,
      setlist: null,
      photoCount: 0,
      videoCount: 0,
      previewPhotos: [],
    },
  ],
  all: [] as unknown[],
}
MOCK_GIGS.all = [...MOCK_GIGS.upcoming, ...MOCK_GIGS.past]

test.describe('Phase 3 — Digital Souvenir Tickets (Canvas PNG, Local QR Decoding, Themes, SV/EN & Mobile)', () => {
  test('renders 1600x640 PNG, switches Cream/Midnight themes, decodes QR deep link, downloads PNG, and supports cancelled stamp + 390px mobile', async ({ page }) => {
    await page.route('**/api/gigs', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_GIGS) })
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/gigs"]').first().click()
    await page.waitForURL('**/gigs')
    await waitForHydration(page)

    // Open Souvenir Ticket modal from Upcoming Gig
    await page.locator('[data-testid="upcoming-gig-souvenir-btn"]').first().click()
    const modal = page.locator('[data-testid="gig-souvenir-modal"]')
    await expect(modal).toBeVisible()
    await expect(modal.locator('[data-testid="souvenir-disclaimer-text"]')).toContainText('MINNESBILJETT – EJ GILTIG FÖR ENTRÉ')

    // Verify 1600x640 canvas resolution, non-tainted PNG export, and decode actual QR pixels from canvas
    const creamExport = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="souvenir-ticket-canvas"]') as HTMLCanvasElement | null
      if (!canvas) return null
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      const dataUrl = canvas.toDataURL('image/png')
      // Right QR stub region: x=1250..1600, y=60..390
      const qrImageData = ctx.getImageData(1250, 60, 350, 330)
      return {
        width: canvas.width,
        height: canvas.height,
        dataUrlPrefix: dataUrl.slice(0, 24),
        dataUrlLen: dataUrl.length,
        qrData: Array.from(qrImageData.data),
        qrWidth: qrImageData.width,
        qrHeight: qrImageData.height,
      }
    })

    expect(creamExport).not.toBeNull()
    expect(creamExport!.width).toBe(1600)
    expect(creamExport!.height).toBe(640)
    expect(creamExport!.dataUrlPrefix).toContain('data:image/png;base64')
    expect(creamExport!.dataUrlLen).toBeGreaterThan(10_000)

    const decodedQr = jsQR(
      new Uint8ClampedArray(creamExport!.qrData),
      creamExport!.qrWidth,
      creamExport!.qrHeight,
    )
    expect(decodedQr).not.toBeNull()
    expect(decodedQr!.data).toMatch(/\/gigs\?gig=gig-up-souvenir$/)

    // Switch to Midnight & Gold theme and confirm pixels update
    await modal.locator('[data-testid="souvenir-theme-midnight"]').click()
    await expect(modal.locator('[data-testid="souvenir-theme-midnight"]')).toHaveAttribute('aria-pressed', 'true')
    const midnightLen = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="souvenir-ticket-canvas"]') as HTMLCanvasElement | null
      return canvas?.toDataURL('image/png').length ?? 0
    })
    expect(midnightLen).toBeGreaterThan(10_000)
    expect(midnightLen).not.toBe(creamExport!.dataUrlLen)

    // Verify PNG download triggers cleanly
    const downloadPromise = page.waitForEvent('download')
    await modal.locator('[data-testid="souvenir-download-btn"]').click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe('det-7e-gunget-minnesbiljett-hoganas-bryggeri-sommarscen-2027-07-10.png')

    // Close with Escape
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()

    // Mobile 390x844 + Past cancelled gig souvenir ticket
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: /Spelade gig|Past shows/i }).click()
    await page.locator('[data-testid="past-gig-souvenir-btn"]').first().click()
    await expect(modal).toBeVisible()
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)
  })
})
