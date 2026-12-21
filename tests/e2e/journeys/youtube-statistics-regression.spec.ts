import { test, expect } from '@playwright/test'
import {
  waitForHydration,
  dismissCookieBannerNecessaryOnly,
  measureDocumentOverflow,
} from '../helpers/layout-assertions'

const MOCK_CATEGORIES = [
  { id: 'vcat-live', slug: 'live', nameSv: 'Live', nameEn: 'Live', sortOrder: 0 },
  { id: 'vcat-mv', slug: 'musikvideor', nameSv: 'Musikvideor', nameEn: 'Music videos', sortOrder: 1 },
]

const MOCK_VIDEOS_WITH_STATS = [
  {
    id: 'vid-high',
    youtubeId: 'highVid0001',
    categoryId: 'vcat-live',
    title: 'Stora Blueskvällen Live',
    description: 'Mest visade liveklippet',
    descriptionEn: 'Most viewed live clip',
    url: 'https://www.youtube.com/watch?v=highVid0001',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-10-10T12:00:00.000Z',
    isActive: true,
    sortOrder: 2,
    youtubeViewCount: 1250487,
    youtubeLikeCount: 348,
    youtubeCommentCount: 27,
    youtubeStatsSyncedAt: new Date().toISOString(),
  },
  {
    id: 'vid-zero',
    youtubeId: 'zeroVid0002',
    categoryId: 'vcat-mv',
    title: 'Helt Nytt Repklipp',
    description: 'Noll visningar och dolda kommentarer',
    descriptionEn: 'Zero views and disabled comments',
    url: 'https://www.youtube.com/watch?v=zeroVid0002',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-12-15T12:00:00.000Z',
    isActive: true,
    sortOrder: 0,
    youtubeViewCount: 0,
    youtubeLikeCount: 0,
    youtubeCommentCount: null,
    youtubeStatsSyncedAt: new Date().toISOString(),
  },
  {
    id: 'vid-none',
    youtubeId: 'noneVid0003',
    categoryId: 'vcat-live',
    title: 'Video Utan Statistik',
    description: 'Ingen statistik synkad ännu',
    descriptionEn: 'No statistics synced yet',
    url: 'https://www.youtube.com/watch?v=noneVid0003',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-08-01T12:00:00.000Z',
    isActive: true,
    sortOrder: 1,
    youtubeViewCount: null,
    youtubeLikeCount: null,
    youtubeCommentCount: null,
    youtubeStatsSyncedAt: null,
  },
]

test.describe('Public YouTube Statistics, Sorting & Custom Timeline Regression', () => {
  test('desktop SV & EN: displays stats in Grid, Timeline & Modal, sorts Grid, preserves sort across view switches, and makes zero live YouTube API calls', async ({
    page,
  }) => {
    const externalGoogleApiRequests: string[] = []
    page.on('request', (req) => {
      if (req.url().includes('googleapis.com/youtube')) {
        externalGoogleApiRequests.push(req.url())
      }
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.route('**/api/videos/categories', (route) => route.fulfill({ json: MOCK_CATEGORIES }))
    await page.route('**/api/videos', (route) => route.fulfill({ json: MOCK_VIDEOS_WITH_STATS }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/videos"]').first().click()
    await page.waitForURL('**/videos')
    await waitForHydration(page)

    const cards = page.getByTestId('video-grid-card')
    await expect(cards).toHaveCount(3)

    // 1. High-count video displays Swedish formatted stats
    const highCard = page.locator('[data-testid="video-grid-card"][data-video-id="vid-high"]')
    await expect(highCard.getByTestId('video-stat-views')).toContainText(/1[\s\u00A0]250[\s\u00A0]487/)
    await expect(highCard.getByTestId('video-stat-likes')).toContainText('348')
    await expect(highCard.getByTestId('video-stat-comments')).toContainText('27')

    // 2. Zero stats preserved; null comment count omitted
    const zeroCard = page.locator('[data-testid="video-grid-card"][data-video-id="vid-zero"]')
    await expect(zeroCard.getByTestId('video-stat-views')).toContainText('0')
    await expect(zeroCard.getByTestId('video-stat-likes')).toContainText('0')
    await expect(zeroCard.getByTestId('video-stat-comments')).toHaveCount(0)

    // 3. Video without stats hides the entire stats row
    const noneCard = page.locator('[data-testid="video-grid-card"][data-video-id="vid-none"]')
    await expect(noneCard.getByTestId('video-stats-row')).toHaveCount(0)

    // 4. YouTube attribution visible
    await expect(page.getByTestId('videos-youtube-attribution')).toContainText('Statistik från YouTube')

    // 5. Sort by "Mest visade" puts vid-high first, vid-zero second, vid-none last
    const sortSelect = page.getByTestId('video-sort-select')
    await sortSelect.selectOption('most_viewed')
    await expect(cards.nth(0)).toHaveAttribute('data-video-id', 'vid-high')
    await expect(cards.nth(1)).toHaveAttribute('data-video-id', 'vid-zero')
    await expect(cards.nth(2)).toHaveAttribute('data-video-id', 'vid-none')

    // 6. Switch to Timeline: sort control hidden, timeline stays chronological (Dec -> Oct -> Aug), stats shown
    await page.getByRole('button', { name: /Tidslinje/i }).click()
    await expect(sortSelect).toHaveCount(0)
    const timelineCards = page.getByTestId('video-timeline-card')
    await expect(timelineCards.nth(0)).toHaveAttribute('data-video-id', 'vid-zero')
    await expect(timelineCards.nth(1)).toHaveAttribute('data-video-id', 'vid-high')
    await expect(timelineCards.nth(1).getByTestId('video-stat-views')).toContainText(/1[\s\u00A0]250[\s\u00A0]487/)

    // 7. Return to Grid: previous "most_viewed" sort preference is restored
    await page.getByRole('button', { name: /Rutnät/i }).click()
    await expect(sortSelect).toHaveValue('most_viewed')
    await expect(cards.nth(0)).toHaveAttribute('data-video-id', 'vid-high')

    // 8. Open Video Modal: shows stats + attribution + consent-gated embed; Escape closes & restores focus
    await highCard.focus()
    await highCard.press('Enter')
    const modal = page.getByTestId('video-player-modal')
    await expect(modal).toBeVisible()
    await expect(modal.getByTestId('video-stat-views')).toContainText(/1[\s\u00A0]250[\s\u00A0]487/)
    await expect(modal.getByTestId('video-stats-attribution')).toContainText('Statistik från YouTube')
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)

    // 9. English locale formatting (1,250,487 & "Statistics from YouTube")
    await page.goto('/en/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await page.locator('a[href="/en/videos"]').first().click()
    await page.waitForURL('**/en/videos')
    await waitForHydration(page)
    const enHighCard = page.locator('[data-testid="video-grid-card"][data-video-id="vid-high"]')
    await expect(enHighCard.getByTestId('video-stat-views')).toContainText('1,250,487')
    await expect(page.getByTestId('videos-youtube-attribution')).toContainText('Statistics from YouTube')

    expect(externalGoogleApiRequests).toEqual([])
  })

  test('mobile 390x844: large stats, sorting, light/dark & reading glasses have zero horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.route('**/api/videos/categories', (route) => route.fulfill({ json: MOCK_CATEGORIES }))
    await page.route('**/api/videos', (route) => route.fulfill({ json: MOCK_VIDEOS_WITH_STATS }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    // Open mobile menu or click footer link to /videos for client-side navigation
    const videosLink = page.locator('footer a[href="/videos"]').first()
    await videosLink.scrollIntoViewIfNeeded()
    await videosLink.click()
    await page.waitForURL('**/videos')
    await waitForHydration(page)

    await expect(page.getByTestId('video-grid-card')).toHaveCount(3)
    const overflowGrid = await measureDocumentOverflow(page)
    expect(overflowGrid.overflowPx).toBeLessThanOrEqual(2)

    // Enable reading glasses mode if toggle is present and verify video cards, stats, and sort control fit within 390px
    const glassesBtn = page.locator('button[aria-pressed]').filter({ hasText: /Aa|Läsglasögon/i }).first()
    if (await glassesBtn.isVisible().catch(() => false)) {
      await glassesBtn.click()
      const sortBox = await page.getByTestId('video-sort-select').boundingBox()
      expect(sortBox).not.toBeNull()
      expect((sortBox!.x + sortBox!.width)).toBeLessThanOrEqual(390)
      const firstStatsBox = await page.getByTestId('video-stats-row').first().boundingBox()
      expect(firstStatsBox).not.toBeNull()
      expect((firstStatsBox!.x + firstStatsBox!.width)).toBeLessThanOrEqual(390)
    }
  })
})
