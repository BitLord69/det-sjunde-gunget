import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const MOCK_VIDEO_CATEGORIES = [
  { id: 'vcat-live', slug: 'live', nameSv: 'Live', nameEn: 'Live', sortOrder: 0 },
  { id: 'vcat-mv', slug: 'musikvideor', nameSv: 'Musikvideor', nameEn: 'Music videos', sortOrder: 1 },
  { id: 'vcat-empty', slug: 'intervjuer', nameSv: 'Intervjuer', nameEn: 'Interviews', sortOrder: 2 },
]

const MOCK_VIDEOS = [
  {
    id: 'v-live-dec',
    youtubeId: 'liveDec00001',
    categoryId: 'vcat-live',
    title: 'Blues Live på Stamstället',
    description: 'Liveinspelning i december',
    descriptionEn: 'Live recording in December',
    url: 'https://www.youtube.com/watch?v=liveDec00001',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-12-12T12:00:00.000Z',
    isActive: true,
    sortOrder: 0,
  },
  {
    id: 'v-live-undated',
    youtubeId: 'liveArc00002',
    categoryId: 'vcat-live',
    title: 'Gammalt Live-jam i Källaren',
    description: 'Odaterat liveklipp',
    descriptionEn: 'Undated live clip',
    url: 'https://www.youtube.com/watch?v=liveArc00002',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: null,
    isActive: true,
    sortOrder: 1,
  },
  {
    id: 'v-mv-nov',
    youtubeId: 'mvNov0000003',
    categoryId: 'vcat-mv',
    title: 'Nattåg Musikvideo',
    description: 'Officiell musikvideo',
    descriptionEn: 'Official music video',
    url: 'https://www.youtube.com/watch?v=mvNov0000003',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-11-05T12:00:00.000Z',
    isActive: true,
    sortOrder: 2,
  },
  {
    id: 'v-uncat-oct',
    youtubeId: 'uncatOct0004',
    categoryId: null,
    title: 'Okategoriserat Repklipp',
    description: 'Från replokalen',
    descriptionEn: 'From the rehearsal room',
    url: 'https://www.youtube.com/watch?v=uncatOct0004',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-10-01T12:00:00.000Z',
    isActive: true,
    sortOrder: 3,
  },
]

test.describe('Phase 2 — Video Subcategories, Search & Custom Timeline Regression', () => {
  test('desktop: combines category + search, preserves filters across Grid/Timeline, preserves Archive, and opens modal', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 })

    await page.route('**/api/videos/categories', (route) => route.fulfill({ json: MOCK_VIDEO_CATEGORIES }))
    await page.route('**/api/videos', (route) => route.fulfill({ json: MOCK_VIDEOS }))

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/videos"]').first().click()
    await page.waitForURL('**/videos')
    await waitForHydration(page)

    const catGroup = page.getByRole('group', { name: 'Filtrera videor efter kategori' })
    await expect(catGroup).toBeVisible()
    await expect(catGroup.getByRole('button', { name: 'Alla' })).toHaveAttribute('aria-pressed', 'true')
    await expect(catGroup.getByRole('button', { name: 'Live' })).toBeVisible()
    await expect(catGroup.getByRole('button', { name: 'Musikvideor' })).toBeVisible()
    // Empty category hidden
    await expect(catGroup.getByRole('button', { name: 'Intervjuer' })).toHaveCount(0)

    // Filter to Live in Grid view
    await catGroup.getByRole('button', { name: 'Live' }).click()
    await expect(page.getByText('Blues Live på Stamstället')).toBeVisible()
    await expect(page.getByText('Gammalt Live-jam i Källaren')).toBeVisible()
    await expect(page.getByText('Nattåg Musikvideo')).toHaveCount(0)
    await expect(page.getByText('Okategoriserat Repklipp')).toHaveCount(0)

    // Switch to Timeline view — filter MUST stay active and show December 2026 + Arkiv
    await page.getByRole('button', { name: /Tidslinje/i }).click()
    await expect(catGroup.getByRole('button', { name: 'Live' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { name: /December 2026/i })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Arkiv' })).toBeVisible()
    await expect(page.getByRole('heading', { name: /November 2026/i })).toHaveCount(0)

    // Combine search with active category filter
    const searchInput = page.getByRole('textbox', { name: 'Sök bland videoklipp' })
    await searchInput.fill('Stamstället')
    await expect(page.getByText('Blues Live på Stamstället')).toBeVisible()
    await expect(page.getByText('Gammalt Live-jam i Källaren')).toHaveCount(0)

    // Non-matching search shows graceful empty-filter state + reset button
    await searchInput.fill('FinnsInteAlls')
    await expect(page.getByText('Inga videor matchar ditt filter')).toBeVisible()
    await page.getByRole('button', { name: 'Rensa filter' }).first().click()
    await expect(catGroup.getByRole('button', { name: 'Alla' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('Okategoriserat Repklipp')).toBeVisible()

    // Open video modal playback cleanly
    await page.getByText('Blues Live på Stamstället').click()
    await expect(page.getByRole('button', { name: /Stäng|Close/i })).toBeVisible()
    await page.getByRole('button', { name: /Stäng|Close/i }).click()

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow).toBe(false)
  })

  test('mobile EN (390x844): localized video categories and zero horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })

    await page.route('**/api/videos/categories', (route) => route.fulfill({ json: MOCK_VIDEO_CATEGORIES }))
    await page.route('**/api/videos', (route) => route.fulfill({ json: MOCK_VIDEOS }))

    await page.goto('/en/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/en/videos"]').first().dispatchEvent('click')
    await page.waitForURL('**/en/videos')
    await waitForHydration(page)

    const catGroup = page.getByRole('group', { name: 'Filter videos by category' })
    await expect(catGroup).toBeVisible()
    await expect(catGroup.getByRole('button', { name: 'Music videos' })).toBeVisible()
    await catGroup.getByRole('button', { name: 'Music videos' }).click()
    await expect(page.getByText('Nattåg Musikvideo')).toBeVisible()
    await expect(page.getByText('Blues Live på Stamstället')).toHaveCount(0)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow).toBe(false)
  })
})
