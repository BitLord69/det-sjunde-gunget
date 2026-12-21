import { test, expect } from '@playwright/test'
import { waitForHydration, measureDocumentOverflow } from '../helpers/layout-assertions'

const MOCK_YT_STATS_OK = {
  channel: {
    channelId: 'UCFbpKRd0ggDlw4RPIXwIauQ',
    subscriberCount: 640,
    hiddenSubscriberCount: false,
    viewCount: 48250,
    videoCount: 18,
    syncedAt: Date.now() - 60_000,
  },
  sync: {
    hasApiKey: true,
    syncInProgress: false,
    cooldownUntil: null,
    cooldownRemainingMs: 0,
    lastSync: {
      status: 'updated',
      trigger: 'cron',
      lastAttemptedAt: Date.now() - 60_000,
      lastSucceededAt: Date.now() - 60_000,
      updatedCount: 2,
      unavailableCount: 0,
      failedCount: 0,
      totalEligible: 2,
      batchCount: 1,
      channelUpdated: true,
      messageSv: 'Statistik uppdaterad för 2 videor samt kanalen.',
      errorCode: null,
    },
  },
  categories: [
    { id: 'vcat-live', slug: 'live', nameSv: 'Live', nameEn: 'Live' },
  ],
  videos: [
    {
      id: 'vid-admin-1',
      youtubeId: 'admVid00001',
      categoryId: 'vcat-live',
      title: 'Live på Tivoli',
      url: 'https://www.youtube.com/watch?v=admVid00001',
      thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
      publishedAt: '2026-11-12T12:00:00.000Z',
      isActive: true,
      sortOrder: 0,
      youtubeViewCount: 8420,
      youtubeLikeCount: 215,
      youtubeCommentCount: 14,
      youtubeStatsSyncedAt: new Date(Date.now() - 60_000).toISOString(),
      updatedAt: new Date(Date.now() - 120_000).toISOString(),
    },
    {
      id: 'vid-admin-2',
      youtubeId: 'admVid00002',
      categoryId: null,
      title: 'Replokalsjam',
      url: 'https://www.youtube.com/watch?v=admVid00002',
      thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
      publishedAt: '2026-12-01T12:00:00.000Z',
      isActive: true,
      sortOrder: 1,
      youtubeViewCount: 1200,
      youtubeLikeCount: null,
      youtubeCommentCount: null,
      youtubeStatsSyncedAt: new Date(Date.now() - 60_000).toISOString(),
      updatedAt: new Date(Date.now() - 120_000).toISOString(),
    },
  ],
}

test.describe('CMS YouTube Analytics & Read-Only Video Statistics', () => {
  test('renders Channel Overview, Sync Status, sortable table, manual refresh, and cooldown', async ({ page }) => {
    let refreshCalled = 0
    await page.route('**/api/admin/youtube/stats', (route) => {
      const payload = refreshCalled > 0
        ? {
            ...MOCK_YT_STATS_OK,
            sync: {
              ...MOCK_YT_STATS_OK.sync,
              cooldownUntil: Date.now() + 60_000,
              cooldownRemainingMs: 60_000,
            },
          }
        : MOCK_YT_STATS_OK
      return route.fulfill({ json: payload })
    })

    await page.route('**/api/admin/youtube/stats/refresh', (route) => {
      refreshCalled++
      return route.fulfill({
        json: {
          success: true,
          result: {
            ...MOCK_YT_STATS_OK.sync.lastSync,
            trigger: 'manual',
            messageSv: 'Statistik uppdaterad för 2 videor samt kanalen.',
          },
        },
      })
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    await expect(section).toBeVisible()
    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('Uppdaterad')
    await expect(section.getByTestId('yt-channel-subscribers')).toContainText('640')
    await expect(section.getByTestId('yt-channel-views')).toContainText(/48[\s\u00A0]250/)
    await expect(section.getByTestId('yt-channel-videos')).toContainText('18')

    // Performance table sorted by views descending by default
    const rows = section.getByTestId('yt-performance-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('Live på Tivoli')

    // Search filters table
    await section.getByTestId('yt-table-search').fill('Replokalsjam')
    await expect(rows).toHaveCount(1)
    await expect(rows.nth(0)).toContainText('Replokalsjam')
    await section.getByTestId('yt-table-search').fill('')
    await expect(rows).toHaveCount(2)

    // Manual refresh triggers POST and enters cooldown
    const refreshBtn = section.getByTestId('youtube-manual-refresh-btn')
    await refreshBtn.click()
    await expect(section.getByTestId('youtube-action-feedback')).toContainText('Statistik uppdaterad')
    await expect(refreshBtn).toBeDisabled()
    await expect(refreshBtn).toContainText(/Vänta \d+s/)
  })

  test('displays Missing API Key state and Hidden Subscribers cleanly on mobile without overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.route('**/api/admin/youtube/stats', (route) =>
      route.fulfill({
        json: {
          ...MOCK_YT_STATS_OK,
          channel: {
            ...MOCK_YT_STATS_OK.channel,
            subscriberCount: null,
            hiddenSubscriberCount: true,
          },
          sync: {
            hasApiKey: false,
            syncInProgress: false,
            cooldownUntil: null,
            cooldownRemainingMs: 0,
            lastSync: {
              ...MOCK_YT_STATS_OK.sync.lastSync,
              status: 'missing_api_key',
              messageSv: 'YouTube API-nyckel (YOUTUBE_API_KEY) är inte konfigurerad.',
              errorCode: 'MISSING_API_KEY',
            },
          },
        },
      }),
    )

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('API-nyckel saknas')
    await expect(section.getByTestId('youtube-missing-api-key-alert')).toBeVisible()
    await expect(section.getByTestId('yt-channel-subscribers')).toContainText('Dold')
    await expect(section.getByTestId('yt-performance-mobile-list')).toBeVisible()
    const overflow = await measureDocumentOverflow(page)
    expect(overflow.overflowPx).toBeLessThanOrEqual(2)
  })

  test('video editor displays read-only YouTube statistics when opened via ?edit=<id>', async ({ page }) => {
    await page.route('**/api/admin/videos', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: MOCK_YT_STATS_OK.videos })
      }
      return route.continue()
    })

    await page.goto('/admin/videos?edit=vid-admin-1', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const readonlyBox = page.getByTestId('admin-video-readonly-stats')
    await expect(readonlyBox).toBeVisible()
    await expect(readonlyBox).toContainText(/8[\s\u00A0]420/)
    await expect(readonlyBox).toContainText('215')
    await expect(readonlyBox).toContainText('14')
    // Must contain zero editable inputs inside the read-only stats box
    await expect(readonlyBox.locator('input, textarea, select')).toHaveCount(0)
  })
})
