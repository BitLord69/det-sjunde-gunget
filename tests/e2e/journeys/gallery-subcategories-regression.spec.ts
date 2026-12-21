import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const MOCK_CATEGORIES = [
  { id: 'cat-live', slug: 'live', nameSv: 'Live', nameEn: 'Live', sortOrder: 0 },
  { id: 'cat-studio', slug: 'studio', nameSv: 'Studio', nameEn: 'Studio', sortOrder: 1 },
  // Empty category — must NOT appear in the public filter bar
  { id: 'cat-empty', slug: 'backstage', nameSv: 'Backstage', nameEn: 'Backstage', sortOrder: 2 },
]

const MOCK_PHOTOS = [
  {
    id: 'p-live-dec',
    category: 'photo',
    subcategoryId: 'cat-live',
    mediaUrl: '/media/brand/jukebox_diner_bg.webp',
    frameStyle: 'polaroid',
    rotation: 0,
    captionSv: 'Live på Stamstället',
    captionEn: 'Live at Stamstallet',
    altTextSv: 'Livefoto december',
    altTextEn: 'Live photo December',
    takenAt: '2026-12-10T12:00:00.000Z',
    isEpk: false,
    showOnBandPage: false,
  },
  {
    id: 'p-live-nov',
    category: 'photo',
    subcategoryId: 'cat-live',
    mediaUrl: '/media/brand/jukebox_diner_bg.webp',
    frameStyle: 'taped',
    rotation: 0,
    captionSv: 'Live på Blueskällaren',
    captionEn: 'Live at Blueskallaren',
    altTextSv: 'Livefoto november',
    altTextEn: 'Live photo November',
    takenAt: '2026-11-15T12:00:00.000Z',
    isEpk: false,
    showOnBandPage: false,
  },
  {
    id: 'p-studio-dec',
    category: 'photo',
    subcategoryId: 'cat-studio',
    mediaUrl: '/media/brand/jukebox_diner_bg.webp',
    frameStyle: 'black',
    rotation: 0,
    captionSv: 'Inspelning i studion',
    captionEn: 'Recording in the studio',
    altTextSv: 'Studiofoto',
    altTextEn: 'Studio photo',
    takenAt: '2026-12-05T12:00:00.000Z',
    isEpk: false,
    showOnBandPage: false,
  },
  {
    id: 'p-uncat-archive',
    category: 'photo',
    subcategoryId: null,
    mediaUrl: '/media/brand/jukebox_diner_bg.webp',
    frameStyle: 'polaroid',
    rotation: 0,
    captionSv: 'Okategoriserat arkivfoto',
    captionEn: 'Uncategorized archive photo',
    altTextSv: 'Arkivfoto',
    altTextEn: 'Archive photo',
    takenAt: null,
    isEpk: false,
    showOnBandPage: false,
  },
  // Fan Central item — must never appear in /gallery
  {
    id: 'p-fan-1',
    category: 'fan_central',
    subcategoryId: null,
    mediaUrl: '/media/brand/jukebox_diner_bg.webp',
    frameStyle: 'pinned',
    rotation: 0,
    captionSv: 'Fan Central foto',
    captionEn: 'Fan Central photo',
    altTextSv: 'Fanfoto',
    altTextEn: 'Fan photo',
    takenAt: '2026-12-01T12:00:00.000Z',
    isEpk: false,
    showOnBandPage: false,
  },
]

test.describe('Phase 1 — Gallery Subcategories & 3-Column Timeline Regression', () => {
  test('desktop: filters subcategories, hides empty categories, updates 3-column timeline & lightbox, and resets cleanly', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 })

    await page.route('**/api/gallery/categories', (route) => route.fulfill({ json: MOCK_CATEGORIES }))
    await page.route('**/api/gallery', (route) => route.fulfill({ json: MOCK_PHOTOS }))

    // Client-side navigation so Nuxt useFetch goes through page.route
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/gallery"]').first().click()
    await page.waitForURL('**/gallery')
    await waitForHydration(page)

    const filterGroup = page.getByRole('group', { name: 'Filtrera foton efter kategori' })
    await expect(filterGroup).toBeVisible()

    // Non-empty categories shown; empty "Backstage" hidden
    await expect(filterGroup.getByRole('button', { name: 'Alla' })).toHaveAttribute('aria-pressed', 'true')
    await expect(filterGroup.getByRole('button', { name: 'Live' })).toBeVisible()
    await expect(filterGroup.getByRole('button', { name: 'Studio' })).toBeVisible()
    await expect(filterGroup.getByRole('button', { name: 'Backstage' })).toHaveCount(0)

    // Uncategorized photo is visible under "Alla" in Arkiv; Fan Central is excluded
    await expect(page.getByText('Okategoriserat arkivfoto')).toBeVisible()
    await expect(page.getByText('Fan Central foto')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: /December 2026/i })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Arkiv' })).toBeVisible()

    // Desktop side TimelineNavigator is visible
    await expect(page.getByRole('complementary', { name: 'Tidslinjenavigering för galleriet' })).toBeVisible()

    // Filter to "Live" (2 photos: Dec 2026 + Nov 2026)
    await filterGroup.getByRole('button', { name: 'Live' }).click()
    await expect(filterGroup.getByRole('button', { name: 'Live' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('Live på Stamstället')).toBeVisible()
    await expect(page.getByText('Live på Blueskällaren')).toBeVisible()
    await expect(page.getByText('Inspelning i studion')).toHaveCount(0)
    await expect(page.getByText('Okategoriserat arkivfoto')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Arkiv' })).toHaveCount(0)

    // Lightbox navigation respects filtered collection (1 / 2 -> 2 / 2)
    await page.getByRole('button', { name: 'Live på Stamstället' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('1 / 2')).toBeVisible()
    await dialog.getByRole('button', { name: /Nästa|Next/i }).click()
    await expect(dialog.getByText('2 / 2')).toBeVisible()
    await expect(dialog.getByText('Live på Blueskällaren')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    // Reset filters restores all 4 gallery photos
    await page.getByRole('button', { name: /Rensa filter/i }).click()
    await expect(filterGroup.getByRole('button', { name: 'Alla' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('Okategoriserat arkivfoto')).toBeVisible()

    // Zero horizontal overflow
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow).toBe(false)
  })

  test('mobile EN (390x844): localized labels, no horizontal overflow, and clean filtering', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })

    await page.route('**/api/gallery/categories', (route) => route.fulfill({ json: MOCK_CATEGORIES }))
    await page.route('**/api/gallery', (route) => route.fulfill({ json: MOCK_PHOTOS }))

    await page.goto('/en/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    // Open mobile menu or click footer/nav link to /en/gallery for client-side navigation through page.route
    await page.locator('a[href="/en/gallery"]').first().dispatchEvent('click')
    await page.waitForURL('**/en/gallery')
    await waitForHydration(page)

    const filterGroup = page.getByRole('group', { name: 'Filter photos by category' })
    await expect(filterGroup).toBeVisible()
    await expect(filterGroup.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    await expect(filterGroup.getByRole('button', { name: 'Studio' })).toBeVisible()

    await filterGroup.getByRole('button', { name: 'Studio' }).click()
    await expect(page.getByText('Recording in the studio')).toBeVisible()
    await expect(page.getByText('Live at Stamstallet')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Clear filters/i })).toBeVisible()

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(overflow).toBe(false)
  })
})
