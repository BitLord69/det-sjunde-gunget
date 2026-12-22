import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const MOCK_SONGS = [
  {
    id: 'song-v1',
    title: 'Sväng i källaren',
    isOriginal: true,
    lyricsBy: 'Det 7:e Gunget',
    musicBy: 'Det 7:e Gunget',
    releasedAt: '2026-11-15',
    embedProvider: 'spotify',
    embedUrl: 'https://open.spotify.com/track/111',
    audioUrl: '/audio/vinyl-crackle.mp3',
    lyrics: '[00:01.00] En blues i källaren',
    sortOrder: 0,
  },
  {
    id: 'song-v2',
    title: 'Kaffe & Rör',
    isOriginal: true,
    embedProvider: 'spotify',
    embedUrl: 'https://open.spotify.com/track/222',
    audioUrl: '/audio/vinyl-crackle.mp3',
    sortOrder: 1,
  },
]

test.describe('Phase 5 — Vintage Visual Enhancements (VU Meter, Turntable Changer, Odometer, Sleeve Flip & Empty States)', () => {
  test('jukebox renders real analog VU meter, mechanical credit digits, turntable deck, and vintage empty queue state; homepage sleeve flips cleanly', async ({ page }) => {
    await page.route('**/api/songs', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_SONGS) })
    })
    await page.route('**/api/setlist', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)

    // 1. Verify 7" Record Sleeve Reverse Side on Homepage
    await page.locator('a[href="/"]').first().click()
    await page.waitForURL(/\/$/)
    await waitForHydration(page)

    const flipBtn = page.getByRole('button', { name: /Sväng i källaren/i }).filter({ hasText: /Baksida|Framsida/i })
    await expect(flipBtn).toBeVisible()
    await flipBtn.click()
    const reverseSide = page.locator('[data-testid="sleeve-reverse-side"]').first()
    await expect(reverseSide).toBeVisible()
    await expect(reverseSide).toContainText('Sväng i källaren')
    await expect(reverseSide).toContainText('2026-11-15')
    await flipBtn.click()
    await expect(reverseSide).toHaveCount(0)

    // 2. Verify Jukebox Analog VU Meter, Mechanical Credit Counter, Turntable Deck & Vintage Empty Queue
    await page.locator('a[href="/music"]').first().click()
    await page.waitForURL('**/music')
    await waitForHydration(page)

    await expect(page.locator('[data-testid="jukebox-analog-vu-meter"]')).toBeVisible()
    await expect(page.locator('[data-testid="vinyl-turntable-deck"]')).toBeVisible()
    await expect(page.locator('[data-testid="jukebox-credits-count"] .gunget-odo-digit')).toHaveCount(2)

    // Open empty Spelkö drawer -> VintageEmptyState rendered
    await page.locator('[data-testid="jukebox-queue-toggle"]').click()
    await expect(page.locator('[data-testid="jukebox-queue-empty"] [data-testid="vintage-empty-state"]')).toBeVisible()

    // Trigger record switch on turntable without JS errors (A2 starts changer + playback)
    await page.getByRole('button', { name: 'A2', exact: true }).click()
    await expect(page.locator('[data-testid="vinyl-turntable-deck"]')).toBeVisible()
  })
})
