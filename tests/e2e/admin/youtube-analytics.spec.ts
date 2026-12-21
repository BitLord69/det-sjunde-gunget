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

  test('Phase 3: recovers automatically when opened during another admin or cron sync and stops polling once completed', async ({ page }) => {
    let statusCalls = 0
    await page.route('**/api/admin/youtube/stats', (route) => {
      statusCalls += 1
      // First 2 requests report syncInProgress: true (simulating another admin or daily cron running)
      if (statusCalls <= 2) {
        return route.fulfill({
          json: {
            ...MOCK_YT_STATS_OK,
            sync: {
              ...MOCK_YT_STATS_OK.sync,
              syncInProgress: true,
              cooldownUntil: null,
              cooldownRemainingMs: 0,
            },
          },
        })
      }
      // 3rd request reports sync finished with updated view count
      return route.fulfill({
        json: {
          ...MOCK_YT_STATS_OK,
          channel: {
            ...MOCK_YT_STATS_OK.channel,
            viewCount: 51900,
          },
          sync: {
            ...MOCK_YT_STATS_OK.sync,
            syncInProgress: false,
            lastSync: {
              ...MOCK_YT_STATS_OK.sync.lastSync,
              status: 'updated',
              messageSv: 'Statistik uppdaterad för 2 videor samt kanalen.',
            },
          },
          videos: [
            { ...MOCK_YT_STATS_OK.videos[0], youtubeViewCount: 9100 },
            MOCK_YT_STATS_OK.videos[1],
          ],
        },
      })
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    const refreshBtn = section.getByTestId('youtube-manual-refresh-btn')

    // Initially shows active sync state with disabled button
    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('Uppdatering pågår')
    await expect(refreshBtn).toBeDisabled()

    // Automatically polls, detects completion, refreshes stats, and re-enables the button
    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('Uppdaterad', { timeout: 12_000 })
    await expect(section.getByTestId('yt-channel-views')).toContainText(/51[\s\u00A0]900/)
    await expect(section.getByTestId('yt-performance-row').nth(0)).toContainText(/9[\s\u00A0]100/)
    await expect(refreshBtn).toBeEnabled()

    // Verify polling stops once sync is no longer active (no extra requests after 3.5s)
    const callsAfterCompletion = statusCalls
    await page.waitForTimeout(3500)
    expect(statusCalls).toBe(callsAfterCompletion)
  })

  test('Pre-commit Phase 3: stalled polling request times out cleanly and recovers on subsequent poll', async ({ page }) => {
    await page.clock.install()

    let statusCalls = 0
    await page.route('**/api/admin/youtube/stats', async (route) => {
      statusCalls += 1
      if (statusCalls === 1) {
        // Initial load reports active sync
        return route.fulfill({
          json: {
            ...MOCK_YT_STATS_OK,
            sync: { ...MOCK_YT_STATS_OK.sync, syncInProgress: true },
          },
        })
      }
      if (statusCalls === 2) {
        // Stalled poll: never settles (aborted by component's 8s status timeout)
        await new Promise(() => {})
        return
      }
      // 3rd request recovers cleanly with updated stats
      return route.fulfill({
        json: {
          ...MOCK_YT_STATS_OK,
          channel: { ...MOCK_YT_STATS_OK.channel, viewCount: 54321 },
          sync: { ...MOCK_YT_STATS_OK.sync, syncInProgress: false },
        },
      })
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    const refreshBtn = section.getByTestId('youtube-manual-refresh-btn')
    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('Uppdatering pågår')
    await expect(refreshBtn).toBeDisabled()

    // Trigger first poll (2.5s) -> stalls; fast-forward past 8s timeout -> aborts cleanly
    await page.clock.runFor(2600)
    await page.clock.runFor(8200)
    // Trigger next poll (2.5s) -> succeeds and recovers
    await page.clock.runFor(2600)

    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('Uppdaterad')
    await expect(section.getByTestId('yt-channel-views')).toContainText(/54[\s\u00A0]321/)
    await expect(refreshBtn).toBeEnabled()
    expect(statusCalls).toBe(3)
  })

  test('Pre-commit Phase 3: consecutive polling failures stop polling and re-enable refresh button', async ({ page }) => {
    await page.clock.install()

    let statusCalls = 0
    await page.route('**/api/admin/youtube/stats', (route) => {
      statusCalls += 1
      if (statusCalls === 1) {
        return route.fulfill({
          json: {
            ...MOCK_YT_STATS_OK,
            sync: { ...MOCK_YT_STATS_OK.sync, syncInProgress: true },
          },
        })
      }
      return route.fulfill({ status: 503, json: { message: 'Temporary outage' } })
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    const refreshBtn = section.getByTestId('youtube-manual-refresh-btn')
    await expect(refreshBtn).toBeDisabled()

    // Advance through 5 consecutive polling failures (5 * 2.5s)
    for (let i = 0; i < 5; i += 1) {
      await page.clock.runFor(2600)
    }

    await expect(section.getByTestId('youtube-action-feedback')).toContainText('Kunde inte kontrollera synkroniseringsstatus')
    await expect(refreshBtn).toBeEnabled()
    const callsAfterStop = statusCalls
    await page.clock.runFor(6000)
    expect(statusCalls).toBe(callsAfterStop)
  })

  test('Pre-commit Phase 3: manual refresh timeout reconciles server completion without duplicate POST requests', async ({ page }) => {
    await page.clock.install()

    let refreshPostCount = 0
    let statusCalls = 0
    await page.route('**/api/admin/youtube/stats', (route) => {
      statusCalls += 1
      if (statusCalls === 1) {
        return route.fulfill({ json: MOCK_YT_STATS_OK })
      }
      // Reconciliation GET after client timeout shows backend completed with updated count
      return route.fulfill({
        json: {
          ...MOCK_YT_STATS_OK,
          channel: { ...MOCK_YT_STATS_OK.channel, viewCount: 60100 },
          sync: {
            ...MOCK_YT_STATS_OK.sync,
            syncInProgress: false,
            lastSync: {
              ...MOCK_YT_STATS_OK.sync.lastSync,
              status: 'updated',
              messageSv: 'Statistik uppdaterad för 2 videor samt kanalen.',
            },
          },
        },
      })
    })

    await page.route('**/api/admin/youtube/stats/refresh', async () => {
      refreshPostCount += 1
      // Stalled POST response (aborted by 35s manual timeout)
      await new Promise(() => {})
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    const refreshBtn = section.getByTestId('youtube-manual-refresh-btn')
    await refreshBtn.click()
    await expect(refreshBtn).toBeDisabled()

    // Fast-forward past 35s manual refresh timeout -> reconciles via GET without duplicate POST
    await page.clock.runFor(35_500)

    await expect(section.getByTestId('yt-channel-views')).toContainText(/60[\s\u00A0]100/)
    await expect(section.getByTestId('youtube-sync-status-badge')).toContainText('Uppdaterad')
    await expect(refreshBtn).toBeEnabled()
    expect(refreshPostCount).toBe(1)
  })

  test('Pre-commit Phase 3: navigating away during an outstanding refresh aborts cleanly with zero errors', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await page.route('**/api/admin/youtube/stats', (route) => route.fulfill({ json: MOCK_YT_STATS_OK }))
    await page.route('**/api/admin/youtube/stats/refresh', async () => {
      await new Promise(() => {})
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const refreshBtn = page.getByTestId('youtube-manual-refresh-btn')
    await refreshBtn.click()
    await expect(refreshBtn).toBeDisabled()

    // Navigate away while POST refresh is still pending
    await page.goto('/admin/videos', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await expect(page).toHaveURL(/\/admin\/videos/)
    expect(pageErrors).toEqual([])
  })

  test('Pre-commit final: successful POST followed by timed-out GET and timed-out bounded fallback recovers UI without duplicate POST', async ({ page }) => {
    await page.clock.install()

    let refreshPostCount = 0
    let statusGetCount = 0
    await page.route('**/api/admin/youtube/stats', async (route) => {
      statusGetCount += 1
      if (statusGetCount === 1) {
        return route.fulfill({ json: MOCK_YT_STATS_OK })
      }
      // Both the post-refresh GET (#2) and the bounded fallback GET (#3) stall indefinitely
      // and must be aborted by the component's 8s timeout safeguard
      await new Promise(() => {})
    })

    await page.route('**/api/admin/youtube/stats/refresh', (route) => {
      refreshPostCount += 1
      return route.fulfill({
        json: {
          success: true,
          result: {
            ...MOCK_YT_STATS_OK.sync.lastSync,
            trigger: 'manual',
            status: 'updated',
            messageSv: 'Statistik uppdaterad för 2 videor samt kanalen.',
          },
        },
      })
    })

    await page.goto('/admin/analytics', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)

    const section = page.getByTestId('youtube-analytics-section')
    const refreshBtn = section.getByTestId('youtube-manual-refresh-btn')
    await expect(section.getByTestId('yt-channel-views')).toContainText(/48[\s\u00A0]250/)

    // Trigger manual refresh -> POST succeeds immediately, then GET #2 stalls
    await refreshBtn.click()
    await expect(refreshBtn).toBeDisabled()
    expect(refreshPostCount).toBe(1)

    // Advance past 8s timeout on GET #2 -> triggers bounded fallback GET #3 which also stalls
    await page.clock.runFor(8200)
    // Advance past 8s timeout on bounded fallback GET #3 -> recovers cleanly without hanging
    await page.clock.runFor(8200)

    // UI must recover: button re-enabled, cached stats preserved, feedback reflects sync success + reload warning
    await expect(refreshBtn).toBeEnabled()
    await expect(section.getByTestId('yt-channel-views')).toContainText(/48[\s\u00A0]250/)
    await expect(section.getByTestId('yt-performance-row')).toHaveCount(2)
    const feedback = section.getByTestId('youtube-action-feedback')
    await expect(feedback).toContainText('Statistik uppdaterad för 2 videor samt kanalen.')
    await expect(feedback).toContainText('kunde dock inte läsas in i vyn')
    await expect(feedback).not.toContainText('Kunde inte uppdatera YouTube-statistik just nu')
    expect(refreshPostCount).toBe(1)
    expect(statusGetCount).toBe(3)
  })
})
