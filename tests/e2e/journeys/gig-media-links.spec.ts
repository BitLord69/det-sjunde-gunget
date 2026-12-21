import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

const MOCK_PHOTOS = [
  {
    id: 'p-1',
    mediaUrl: '/media/band/1..7de Gunget photoshoot1 21-6 26-21.jpg',
    captionSv: 'Soundcheck innan insläpp',
    captionEn: 'Soundcheck before doors',
    altTextSv: 'Soundcheck',
    altTextEn: 'Soundcheck',
    takenAt: '2026-06-15T17:00:00.000Z',
    subcategoryId: null,
    sortOrder: 0,
  },
  {
    id: 'p-2',
    mediaUrl: '/media/band/2..7de Gunget photoshoot1 21-6 26-20.jpg',
    captionSv: 'Set 1 i full gång',
    captionEn: 'Set 1 in full swing',
    altTextSv: 'Set 1',
    altTextEn: 'Set 1',
    takenAt: '2026-06-15T20:00:00.000Z',
    subcategoryId: null,
    sortOrder: 1,
  },
  {
    id: 'p-3',
    mediaUrl: '/media/band/6..7de Gunget photoshoot1 21-6 26-12.jpg',
    captionSv: 'Munspelssolo',
    captionEn: 'Harmonica solo',
    altTextSv: 'Munspel',
    altTextEn: 'Harmonica',
    takenAt: '2026-06-15T21:00:00.000Z',
    subcategoryId: null,
    sortOrder: 2,
  },
  {
    id: 'p-4',
    mediaUrl: '/media/band/10..7de Gunget photoshoot1 21-6 26-16.jpg',
    captionSv: 'Extranummer i källaren',
    captionEn: 'Encore in the basement',
    altTextSv: 'Extranummer',
    altTextEn: 'Encore',
    takenAt: '2026-06-15T22:00:00.000Z',
    subcategoryId: null,
    sortOrder: 3,
  },
]

const MOCK_GIG_VIDEOS = [
  {
    id: 'v-1',
    youtubeId: 'gigVid00001',
    title: 'Sväng i källaren (Live i Ängelholm)',
    description: 'Liveinspelning från Kulturhuset Källaren',
    descriptionEn: 'Live recording from Kulturhuset Källaren',
    url: 'https://www.youtube.com/watch?v=gigVid00001',
    thumbnailUrl: '/media/brand/jukebox_diner_bg.webp',
    publishedAt: '2026-06-18T12:00:00.000Z',
    categoryId: null,
    isActive: true,
    youtubeViewCount: 1420,
    youtubeLikeCount: 84,
    youtubeCommentCount: 12,
    youtubeStatsSyncedAt: new Date().toISOString(),
    sortOrder: 0,
  },
]

const MOCK_GIGS_PAYLOAD = {
  upcoming: [
    {
      id: 'gig-upcoming-1',
      date: '2027-07-10T19:00:00.000Z',
      venue: 'Sommarsvängen',
      city: 'Båstad',
      ticketUrl: null,
      status: 'free',
      notesSv: 'Sommarkväll vid hamnen',
      notesEn: 'Summer evening by the harbour',
      posterUrl: null,
      setlist: null,
      photoCount: 0,
      videoCount: 0,
      previewPhotos: [],
    },
  ],
  past: [
    {
      id: 'gig-mixed-1',
      date: '2026-06-15T19:00:00.000Z',
      venue: 'Kulturhuset Källaren',
      city: 'Ängelholm',
      ticketUrl: null,
      status: 'completed',
      notesSv: 'Fullt hus och svettiga rörförstärkare!',
      notesEn: 'Packed house and glowing tube amps!',
      posterUrl: null,
      setlist: JSON.stringify([
        { title: 'Sväng i källaren', isOriginal: true, setName: 'Set 1' },
        { title: 'Kaffe & Rör', isOriginal: true, setName: 'Set 1' },
      ]),
      photoCount: 4,
      videoCount: 1,
      previewPhotos: MOCK_PHOTOS.slice(0, 3),
    },
    {
      id: 'gig-empty-1',
      date: '2025-11-20T19:00:00.000Z',
      venue: 'Gamla Lokalen',
      city: 'Helsingborg',
      ticketUrl: null,
      status: 'cancelled',
      notesSv: 'Inställt pga snöstorm',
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
MOCK_GIGS_PAYLOAD.all = [...MOCK_GIGS_PAYLOAD.upcoming, ...MOCK_GIGS_PAYLOAD.past]

test.describe('Phase 1 — Gig Photos/Videos Connections, Hybrid A+B Timeline, Reverse Links & Deep Links', () => {
  test('desktop: Hybrid A+B teaser strip, lazy media load, gig-scoped lightbox, consent-gated video, and empty actions hidden', async ({ page }) => {
    let mediaApiCalls = 0
    await page.route('**/api/gigs', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_GIGS_PAYLOAD) })
    })
    await page.route('**/api/gigs/gig-mixed-1/media', async (route) => {
      mediaApiCalls += 1
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ gigId: 'gig-mixed-1', photos: MOCK_PHOTOS, videos: MOCK_GIG_VIDEOS }),
      })
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/gigs"]').first().click()
    await page.waitForURL('**/gigs')
    await waitForHydration(page)

    // Switch to Past Gigs tab
    await page.getByRole('button', { name: /Spelade gig|Past shows/i }).click()

    const mixedCard = page.locator('[data-testid="past-gig-card"][data-gig-id="gig-mixed-1"]')
    const emptyCard = page.locator('[data-testid="past-gig-card"][data-gig-id="gig-empty-1"]')

    await expect(mixedCard).toBeVisible()
    await expect(emptyCard).toBeVisible()

    // Media endpoint must NOT have been called before user expands or opens lightbox
    expect(mediaApiCalls).toBe(0)

    // Hybrid B teaser strip: 3 preview thumbnails + "+1 bilder" button on mixedCard, none on emptyCard
    await expect(mixedCard.locator('[data-testid="gig-photo-teaser-strip"] button')).toHaveCount(4)
    await expect(emptyCard.locator('[data-testid="gig-photo-teaser-strip"]')).toHaveCount(0)

    // Hybrid A action row: Setlist, Photos (4), Videos (1) shown on mixedCard; none shown on emptyCard
    await expect(mixedCard.locator('[data-testid="gig-action-setlist"]')).toBeVisible()
    await expect(mixedCard.locator('[data-testid="gig-action-photos"]')).toContainText('(4)')
    await expect(mixedCard.locator('[data-testid="gig-action-videos"]')).toContainText('(1)')
    await expect(emptyCard.locator('[data-testid="gig-action-photos"]')).toHaveCount(0)
    await expect(emptyCard.locator('[data-testid="gig-action-videos"]')).toHaveCount(0)
    await expect(emptyCard).toContainText(/Inställt|Cancelled/i)

    // Click Photos button -> triggers lazy load and shows all 4 photos in drawer
    await mixedCard.locator('[data-testid="gig-action-photos"]').click()
    await expect(mixedCard.locator('[data-testid="gig-panel-photos"]')).toBeVisible()
    await expect(mixedCard.locator('[data-testid="gig-drawer-photo-btn"]')).toHaveCount(4)
    expect(mediaApiCalls).toBe(1)

    // Open gig-scoped PhotoLightboxModal and navigate to next photo
    await mixedCard.locator('[data-testid="gig-drawer-photo-btn"]').first().click()
    const lightbox = page.getByRole('dialog')
    await expect(lightbox).toBeVisible()
    await expect(lightbox).toContainText('1 / 4')
    await page.keyboard.press('ArrowRight')
    await expect(lightbox).toContainText('2 / 4')
    await page.keyboard.press('Escape')
    await expect(lightbox).toBeHidden()

    // Switch to Videos tab (uses cached media, no extra API call) and open consent-gated video modal
    await mixedCard.locator('[data-testid="gig-action-videos"]').click()
    await expect(mixedCard.locator('[data-testid="gig-panel-photos"]')).toHaveCount(0)
    await expect(mixedCard.locator('[data-testid="gig-panel-videos"]')).toBeVisible()
    expect(mediaApiCalls).toBe(1)

    await mixedCard.locator('[data-testid="gig-drawer-video-btn"]').first().click()
    const videoModal = page.locator('[data-testid="gig-video-modal"]')
    await expect(videoModal).toBeVisible()
    await expect(videoModal).toContainText('Sväng i källaren (Live i Ängelholm)')
    await expect(videoModal).toContainText('1 420')
    await page.keyboard.press('Escape')
    await expect(videoModal).toBeHidden()
  })

  test('reverse navigation from /gallery lightbox and /videos modal to /gigs deep link + unavailable gig handling + mobile 390px', async ({ page }) => {
    const linkedGigSummary = [
      { id: 'gig-mixed-1', date: '2026-06-15T19:00:00.000Z', venue: 'Kulturhuset Källaren', city: 'Ängelholm', status: 'completed' },
    ]
    await page.route('**/api/gigs', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_GIGS_PAYLOAD) })
    })
    await page.route('**/api/gallery', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ ...MOCK_PHOTOS[0], category: 'photo', linkedGigs: linkedGigSummary }]),
      })
    })
    await page.route('**/api/gallery/categories', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })
    await page.route('**/api/videos', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ ...MOCK_GIG_VIDEOS[0], linkedGigs: linkedGigSummary }]),
      })
    })
    await page.route('**/api/videos/categories', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })

    // Mobile 390x844 verification (client-nav from /about so Playwright route mocks intercept /api/*)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.evaluate(() => {
      const link = document.querySelector('a[href="/gallery"]') as HTMLAnchorElement | null
      link?.click()
    })
    await page.waitForURL('**/gallery')
    await waitForHydration(page)

    // Open photo lightbox and click linked gig pill -> navigates to /gigs?gig=gig-mixed-1
    await page.locator('button[aria-label*="Soundcheck"]').first().click()
    const gigLinkInLightbox = page.locator('[data-testid="lightbox-linked-gigs"] a').first()
    await expect(gigLinkInLightbox).toBeVisible()
    await gigLinkInLightbox.click()

    await page.waitForURL(/\/gigs\?gig=gig-mixed-1/)
    const targetCard = page.locator('[data-testid="past-gig-card"][data-gig-id="gig-mixed-1"]')
    await expect(targetCard).toBeVisible()

    // Ensure no horizontal overflow on 390px mobile
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)

    // Reverse navigation from /videos modal (client-nav via link)
    await page.evaluate(() => {
      const link = document.querySelector('a[href="/videos"]') as HTMLAnchorElement | null
      link?.click()
    })
    await page.waitForURL('**/videos')
    await waitForHydration(page)
    await page.getByText('Sväng i källaren (Live i Ängelholm)').first().click()
    const gigLinkInVideo = page.locator('[data-testid="video-modal-linked-gigs"] a').first()
    await expect(gigLinkInVideo).toBeVisible()
    await gigLinkInVideo.click()
    await page.waitForURL(/\/gigs\?gig=gig-mixed-1/)
    await expect(targetCard).toBeVisible()

    // Unavailable gig deep link shows friendly notice instead of crashing
    await page.goto('/en/gigs?gig=does-not-exist-999', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await expect(page.locator('[data-testid="gig-deeplink-unavailable"]')).toBeVisible()
    await expect(page.locator('[data-testid="gig-deeplink-unavailable"]')).toContainText(/no longer available/i)
  })
})
