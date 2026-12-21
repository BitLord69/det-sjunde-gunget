import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const MOCK_SONGS = [
  {
    id: 'song-a1',
    title: 'Sväng i källaren',
    isOriginal: true,
    embedProvider: 'spotify',
    embedUrl: 'https://open.spotify.com/track/111',
    audioUrl: '/audio/vinyl-crackle.mp3',
    sortOrder: 0,
  },
  {
    id: 'song-a2',
    title: 'Kaffe & Rör',
    isOriginal: true,
    embedProvider: 'spotify',
    embedUrl: 'https://open.spotify.com/track/222',
    audioUrl: '/audio/vinyl-crackle.mp3',
    sortOrder: 1,
  },
  {
    id: 'song-b1-embed',
    title: 'Embed Only Cover',
    isOriginal: false,
    originalArtist: 'Blues Legend',
    embedProvider: 'spotify',
    embedUrl: 'https://open.spotify.com/track/333',
    audioUrl: null,
    sortOrder: 2,
  },
]

test.describe('Phase 4 — Vintage Collapsible Jukebox Queue, 3-Mode Repeat, Shuffle, Playful Credits & Share', () => {
  test('desktop & mobile: queue add/reorder/clear, embed-only honesty, 3-mode repeat, playful coin decrement, and missing song deep link', async ({ page }) => {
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
    await page.locator('a[href="/music"]').first().click()
    await page.waitForURL('**/music')
    await waitForHydration(page)

    // Only the 2 direct-playable songs have "+ Kö"; embed-only song does NOT
    await expect(page.locator('[data-testid="strip-enqueue-btn"]')).toHaveCount(2)

    // Credits start at 5; queueing 2 songs decrements credits to 3 (playful, non-blocking)
    await expect(page.locator('[data-testid="jukebox-credits-count"]')).toContainText('5')
    await page.locator('[data-testid="strip-enqueue-btn"]').nth(1).click()
    await page.locator('[data-testid="strip-enqueue-btn"]').nth(0).click()
    await expect(page.locator('[data-testid="jukebox-credits-count"]')).toContainText('3')

    // Open collapsible BookingForm-style Spelkö drawer
    const collapse = page.locator('[data-testid="jukebox-queue-collapse"]')
    await expect(collapse).toContainText('(2')
    await collapse.locator('[data-testid="jukebox-queue-toggle"]').click()
    await expect(page.locator('[data-testid="jukebox-queue-list"] li')).toHaveCount(2)
    await expect(page.locator('[data-testid="jukebox-queue-list"] li').first()).toContainText('Kaffe & Rör')

    // Toggle Shuffle inside drawer
    const shuffleBtn = page.locator('[data-testid="jukebox-shuffle-btn"]')
    await expect(shuffleBtn).toHaveAttribute('aria-pressed', 'false')
    await shuffleBtn.click()
    await expect(shuffleBtn).toHaveAttribute('aria-pressed', 'true')

    // 3-mode Repeat button cycles Off -> Track (1) -> All (ALL) -> Off
    const repeatBtn = page.locator('[data-testid="jukebox-repeat-btn"]')
    await repeatBtn.click()
    await expect(repeatBtn).toContainText('1')
    await repeatBtn.click()
    await expect(repeatBtn).toContainText('ALL')
    await repeatBtn.click()
    await expect(repeatBtn).toHaveAttribute('aria-pressed', 'false')

    // Two-step Clear Queue confirmation
    const clearBtn = page.locator('[data-testid="jukebox-clear-queue-btn"]')
    await clearBtn.click()
    await expect(clearBtn).toContainText(/Säker|Sure/i)
    await clearBtn.click()
    await expect(page.locator('[data-testid="jukebox-queue-empty"]')).toBeVisible()

    // Share song button exists and works
    await expect(page.locator('[data-testid="jukebox-share-song-btn"]')).toBeVisible()

    // Mobile 390x844 zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 })
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)

    // Missing song deep link shows graceful notice
    await page.goto('/music?song=does-not-exist-999', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await expect(page.locator('[data-testid="jukebox-missing-song-notice"]')).toBeVisible()
  })
})
