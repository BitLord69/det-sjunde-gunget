import { test, expect } from '@playwright/test'
import { waitForHydration, dismissCookieBannerNecessaryOnly } from '../helpers/layout-assertions'

function isoDateDaysAgo(daysAgo: number): string {
  const now = new Date()
  const target = new Date(now.getTime() - daysAgo * 86_400_000)
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Stockholm',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return fmt.format(target)
}

function buildMockSongs() {
  return [
    {
      id: 'song-new-1',
      title: 'Nattåg till Skåne',
      isOriginal: true,
      originalArtist: null,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/new1',
      audioUrl: '/media/audio/nonexistent-ok.mp3',
      coverImage: null,
      duration: 180,
      lyrics: null,
      lyricsEn: null,
      chords: null,
      releasedAt: isoDateDaysAgo(2), // Qualifies as new
      sortOrder: 0,
    },
    {
      id: 'song-new-2',
      title: 'Kaffe & Rör',
      isOriginal: true,
      originalArtist: null,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/new2',
      audioUrl: null,
      coverImage: null,
      duration: 210,
      lyrics: null,
      lyricsEn: null,
      chords: null,
      releasedAt: isoDateDaysAgo(29), // Final qualifying day
      sortOrder: 1,
    },
    {
      id: 'song-expired',
      title: 'Gammal Bluesklassiker',
      isOriginal: false,
      originalArtist: 'B.B. King',
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/old1',
      audioUrl: null,
      coverImage: null,
      duration: 200,
      lyrics: null,
      lyricsEn: null,
      chords: null,
      releasedAt: isoDateDaysAgo(35), // Expired
      sortOrder: 2,
    },
    {
      id: 'song-future',
      title: 'Kommande Singel',
      isOriginal: false,
      originalArtist: 'Muddy Waters',
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/future1',
      audioUrl: null,
      coverImage: null,
      duration: 195,
      lyrics: null,
      lyricsEn: null,
      chords: null,
      releasedAt: isoDateDaysAgo(-5), // Future — must NOT qualify
      sortOrder: 3,
    },
  ]
}

test.describe('Phase 3 — New Release Amber Aura Regression', () => {
  test('jukebox (/music SV & /en/music EN): shows NY/NEW on qualifying releases only, preserves A/B numbering & reduced motion', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const mockSongs = buildMockSongs()

    await page.route('**/api/songs', (route) => route.fulfill({ json: mockSongs }))
    await page.route('**/api/setlist', (route) => route.fulfill({ json: [] }))

    // Navigate client-side from /about to /music so useFetch uses page.route
    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/music"]').first().click()
    await page.waitForURL('**/music')
    await waitForHydration(page)

    // Selected song (A1 = Nattåg till Skåne, new) shows inline NYTT SLÄPP badge in display
    await expect(page.getByTestId('jukebox-new-release-badge')).toContainText('NYTT SLÄPP')

    // Title strips show exactly 2 new-release badges (A1 + A2); expired (B1) & future (B2) have none
    const stripBadges = page.getByTestId('strip-new-release-badge')
    await expect(stripBadges).toHaveCount(2)
    await expect(stripBadges.first()).toContainText('NY')

    // Independent jukebox numbering preserved (A1, A2, B1, B2)
    const stripsSection = page.locator('#title-strips')
    await expect(stripsSection.getByText('A1', { exact: true })).toBeVisible()
    await expect(stripsSection.getByText('A2', { exact: true })).toBeVisible()
    await expect(stripsSection.getByText('B1', { exact: true })).toBeVisible()
    await expect(stripsSection.getByText('B2', { exact: true })).toBeVisible()

    // Selecting expired song B1 hides the readout new-release pill
    await stripsSection.getByText('Gammal Bluesklassiker').click()
    await expect(page.getByTestId('jukebox-new-release-badge')).toHaveCount(0)

    // Check reduced-motion disables animation on .gunget-amber-aura-new
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const animName = await page.locator('.gunget-amber-aura-new').first().evaluate((el) =>
      getComputedStyle(el).animationName,
    )
    expect(animName).toBe('none')

    // Verify English labels on /en/music
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto('/en/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await page.locator('a[href="/en/music"]').first().dispatchEvent('click')
    await page.waitForURL('**/en/music')
    await waitForHydration(page)

    await expect(page.getByTestId('jukebox-new-release-badge')).toContainText('NEW RELEASE')
    await expect(page.getByTestId('strip-new-release-badge').first()).toContainText('NEW')
  })

  test('homepage VinylSingleCard displays NY stamp and accessible label only on qualifying new releases', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const mockSongs = buildMockSongs()

    await page.route('**/api/songs', (route) => route.fulfill({ json: mockSongs }))
    await page.route('**/api/settings', (route) =>
      route.fulfill({ json: { newsletterEnabled: false, landingSongCount: 4, landingMerchCount: 4 } }),
    )

    await page.goto('/about', { waitUntil: 'domcontentloaded' })
    await waitForHydration(page)
    await dismissCookieBannerNecessaryOnly(page)
    await page.locator('a[href="/"]').first().dispatchEvent('click')
    await page.waitForURL('**/')
    await waitForHydration(page)

    const musicSection = page.locator('#music')
    await musicSection.scrollIntoViewIfNeeded()
    await expect(musicSection.getByTestId('new-release-badge')).toHaveCount(2)

    // Non-color accessible label includes "(Nytt släpp)" on new release button
    const newCardBtn = musicSection.getByRole('button', { name: /Nattåg till Skåne \(Nytt släpp\)/i })
    await expect(newCardBtn).toBeVisible()
  })
})
