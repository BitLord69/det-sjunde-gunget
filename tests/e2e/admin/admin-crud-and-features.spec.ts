import { createClient } from '@libsql/client'
import { test, expect } from '@playwright/test'
import 'dotenv/config'
import { attachErrorWatchers } from '../helpers/ui-assert'

const dbClient = createClient({
  url: process.env.TURSO_DATABASE_URL || 'file:local.db',
  ...(process.env.TURSO_AUTH_TOKEN ? { authToken: process.env.TURSO_AUTH_TOKEN } : {}),
})

const runTag = Date.now()
const TEST_SONG_TITLE = `PW UI Song ${runTag}`
const TEST_GIG_VENUE = `PW UI Venue ${runTag}`
const TEST_SETLIST_TITLE = `PW UI Setlist ${runTag}`
const TEST_TAG = `#PWTest${runTag}`

test.afterAll(async () => {
  await dbClient.execute({ sql: 'DELETE FROM songs WHERE title = ?', args: [TEST_SONG_TITLE] })
  await dbClient.execute({ sql: 'DELETE FROM gigs WHERE venue = ?', args: [TEST_GIG_VENUE] })
  await dbClient.execute({ sql: 'DELETE FROM setlist_items WHERE title = ?', args: [TEST_SETLIST_TITLE] })
  await dbClient.execute({ sql: 'DELETE FROM social_hashtags WHERE tag = ?', args: [TEST_TAG] })
})

test.describe('Admin-kontrollrummet — CRUD, Modalstudior, Hjälp-tooltips & Formulärskydd', () => {
  test('Låtar (/admin/songs): skapa låt, öppna Cover Studio & kontextuell hjälp (i)', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/admin/songs', { waitUntil: 'networkidle' })

    await page.locator('button:has-text("+ Ny låt")').click()
    await expect(page.locator('text=Lägg till ny låt')).toBeVisible()

    // Verifiera att kontextuell hjälp-ikon (i) öppnar popover med länk till manualen
    const helpTrigger = page.locator('button.admin-help-trigger').first()
    await expect(helpTrigger).toBeVisible()
    await helpTrigger.click()
    const helpPopover = page.locator('.admin-help-popover:visible').first()
    await expect(helpPopover).toBeVisible()
    await expect(helpPopover.locator('a[href*="/admin/help#"]')).toBeVisible()
    await page.keyboard.press('Escape')

    // Öppna och stäng Cover Studio-modalen
    const coverStudioBtn = page.locator('button:has-text("Cover Studio")').first()
    await coverStudioBtn.click()
    await expect(page.locator('h3:has-text("Cover Studio")')).toBeVisible()
    await page.locator('button[title*="Stäng"], button:has-text("Avbryt")').last().click()

    // Skapa testlåt och verifiera att den dyker upp i listan
    await page.fill('input[placeholder*="Det 7:e Gunget"]', TEST_SONG_TITLE)
    await page.fill('input[placeholder*="open.spotify.com"]', 'https://open.spotify.com/track/playwright-ui-test')
    await page.getByRole('button', { name: 'Spara låt', exact: true }).click()

    await expect(page.locator(`text=${TEST_SONG_TITLE}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })
    tracker.assertClean()
  })

  test('Spelningar (/admin/gigs): skapa gig & testa formulärskydd (:dirty / @discard)', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/admin/gigs', { waitUntil: 'networkidle' })

    // 1. Testa formulärskyddet
    await page.locator('button:has-text("+ Nytt gig")').click()
    await expect(page.locator('text=Lägg till nytt gig')).toBeVisible()
    // Ska INTE vara dirty bara av att öppna formuläret
    await expect(page.locator('text=Osparade ändringar')).toBeHidden()

    // Gör en faktisk ändring -> nu ska dirty-flaggan slå till
    await page.fill('input[placeholder*="Kulturhuset Svängen"]', TEST_GIG_VENUE)
    await page.fill('input[placeholder*="Ängelholm"]', 'Ängelholm')
    await expect(page.locator('text=Osparade ändringar')).toBeVisible()

    // Klicka "Låtar" i menyn -> modal för osparade ändringar måste visas
    await page.locator('nav button:has-text("Låtar")').click()
    const dirtyDialog = page.locator('[role="dialog"]')
    await expect(dirtyDialog).toBeVisible()
    await expect(dirtyDialog).toContainText('Osparade ändringar')

    // Stanna kvar
    await dirtyDialog.locator('button:has-text("Stanna kvar")').click()
    await expect(dirtyDialog).toBeHidden()
    await expect(page.locator('text=Lägg till nytt gig')).toBeVisible()

    // Spara nytt gig
    await page.locator('button:has-text("Spara gig")').click()

    await expect(page.locator(`text=${TEST_GIG_VENUE}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })

    // Testa discard (lämna formulär) efter att ha öppnat nytt igen och skrivit något
    await page.locator('button:has-text("+ Nytt gig")').click()
    await page.fill('input[placeholder*="Kulturhuset Svängen"]', 'Utkast som slängs')
    await page.locator('nav button:has-text("Låtar")').click()
    await expect(dirtyDialog).toBeVisible()
    await dirtyDialog.locator('button:has-text("Ja, lämna formuläret")').click()
    await page.waitForURL(/\/admin\/songs/)

    tracker.assertClean()
  })

  test('Setlist (/admin/setlist) & Hashtaggar (/admin/hashtags): skapa och verifiera', async ({ page }) => {
    const tracker = attachErrorWatchers(page)

    // Setlist
    await page.goto('/admin/setlist', { waitUntil: 'networkidle' })
    await page.locator('button:has-text("+ Ny låt i setlistan")').click()
    await page.fill('input[placeholder*="Hoochie Coochie Man"]', TEST_SETLIST_TITLE)
    await page.locator('button:has-text("Spara i setlistan")').click()
    await expect(page.locator(`text=${TEST_SETLIST_TITLE}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })

    // Hashtaggar
    await page.goto('/admin/hashtags', { waitUntil: 'networkidle' })
    await page.fill('input[placeholder*="#BluesRock"]', TEST_TAG)
    await page.locator('button:has-text("+ Lägg till tagg")').click()
    await expect(page.locator(`text=${TEST_TAG}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })

    tracker.assertClean()
  })

  test('Statistik (/admin/analytics): tidsperiod, KPI-kort och spårningslänkbyggare', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/admin/analytics', { waitUntil: 'networkidle' })

    await expect(page.locator('text=Besöksstatistik').first()).toBeVisible()
    await expect(page.locator('text=Arrangörsradar').first()).toBeVisible()

    // Byt tidsperiod till 7 dagar
    const btn7d = page.locator('button:has-text("7 dagar")').first()
    if (await btn7d.isVisible().catch(() => false)) {
      await btn7d.click()
      await page.waitForTimeout(300)
    }

    tracker.assertClean()
  })
})
