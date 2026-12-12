import { test, expect } from '@playwright/test'

test.describe('Teknisk härdning – SEO, A11Y-modaler & Jukebox', () => {
  test('SEO-01: Genererar korrekt html lang, canonical, hreflang och og:url på SV och EN', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' })
    const htmlLangSv = await page.locator('html').getAttribute('lang')
    expect(htmlLangSv).toMatch(/^sv/i)

    const canonicalSv = await page.locator('link[rel="canonical"]').getAttribute('href')
    expect(canonicalSv).toMatch(/^https:\/\/www\.sjundegunget\.se\/?$/)

    const ogUrlSv = await page.locator('meta[property="og:url"]').getAttribute('content')
    expect(ogUrlSv).toMatch(/^https:\/\/www\.sjundegunget\.se\/?$/)

    const alternatesSv = await page.locator('link[rel="alternate"][hreflang]').count()
    expect(alternatesSv).toBeGreaterThanOrEqual(2)

    await page.goto('/en', { waitUntil: 'networkidle' })
    const htmlLangEn = await page.locator('html').getAttribute('lang')
    expect(htmlLangEn).toMatch(/^en/i)

    const canonicalEn = await page.locator('link[rel="canonical"]').getAttribute('href')
    expect(canonicalEn).toBe('https://www.sjundegunget.se/en')
  })

  test('A11Y-01: PhotoLightboxModal fångar fokus (Tab/Shift+Tab), stänger med Escape och återställer fokus', async ({ page }) => {
    await page.goto('/gallery', { waitUntil: 'networkidle' })

    const trigger = page.locator('[role="button"]:has(img)').first()
    const triggerCount = await trigger.count()
    test.skip(triggerCount === 0, 'Inga gallerifoton i testdatabasen')

    await trigger.focus()
    await trigger.press('Enter')

    const dialog = page.locator('[role="dialog"][aria-modal="true"]')
    await expect(dialog).toBeVisible()

    // Initial focus must be inside dialog
    const focusedInsideAfterOpen = await dialog.evaluate((el) => el.contains(document.activeElement))
    expect(focusedInsideAfterOpen).toBe(true)

    // Tab several times — focus must stay inside dialog
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab')
      const stillInside = await dialog.evaluate((el) => el.contains(document.activeElement))
      expect(stillInside).toBe(true)
    }

    // Shift+Tab — focus must stay inside dialog
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Shift+Tab')
      const stillInside = await dialog.evaluate((el) => el.contains(document.activeElement))
      expect(stillInside).toBe(true)
    }

    // Escape closes modal and restores focus to trigger
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('AUDIO-01: Jukebox klarar snabba spårbyten, behåller sist valda låt efter 1.6s intro och ger inga konsolfel', async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    const songsRes = await request.get('/api/songs')
    expect(songsRes.ok()).toBe(true)
    const songs = (await songsRes.json()) as Array<{ id: string; title: string; isOriginal: boolean; sortOrder?: number }>
    test.skip(songs.length < 2, 'Kräver minst två låtar i testdatabasen')

    // Match the jukebox sorting order (originals first, then sortOrder)
    const sorted = [...songs].sort((a, b) =>
      a.isOriginal !== b.isOriginal ? (a.isOriginal ? -1 : 1) : (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
    )
    const secondTrackTitle = sorted[1]!.title

    await page.goto('/music', { waitUntil: 'networkidle' })

    const trackA1 = page.locator('button').filter({ hasText: /^A1$/ }).first()
    const trackA2 = page.locator('button').filter({ hasText: /^A2$/ }).first()

    await expect(trackA1).toBeVisible()
    await expect(trackA2).toBeVisible()

    // Rapidly select A1, then switch to A2 mid-lead-in (150ms), then wait past the 1.6s vinyl intro
    await trackA1.click()
    await page.waitForTimeout(150)
    await trackA2.click()
    await page.waitForTimeout(1800)

    // Final selected track (A2) must remain displayed/active and NOT hijacked by A1's stale timer
    await expect(page.locator('main')).toContainText(secondTrackTitle)
    expect(pageErrors).toEqual([])
  })
})
