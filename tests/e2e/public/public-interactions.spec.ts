import { createClient } from '@libsql/client'
import { test, expect } from '@playwright/test'
import 'dotenv/config'
import { acceptCookieConsentIfVisible, attachErrorWatchers } from '../helpers/ui-assert'
import { mountDeterministicJukeboxFixtures } from '../helpers/audio-fixtures'

const dbClient = createClient({
  url: process.env.TURSO_DATABASE_URL || 'file:local.db',
  ...(process.env.TURSO_AUTH_TOKEN ? { authToken: process.env.TURSO_AUTH_TOKEN } : {}),
})

test.describe('Publika UI-flöden — Interaktioner & Funktioner', () => {
  test('Språkväxling (SV ↔ EN) och Mörkt/Ljust tema fungerar', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/', { waitUntil: 'networkidle' })
    await acceptCookieConsentIfVisible(page)

    // Byt till engelska via språkknappen i övre verktygsfältet
    const enBtn = page.getByRole('button', { name: 'EN', exact: true }).first()
    if (await enBtn.isVisible().catch(() => false)) {
      await enBtn.click()
      await page.waitForURL(/\/en/)
      await expect(page).toHaveURL(/\/en/)

      const svBtn = page.getByRole('button', { name: 'SV', exact: true }).first()
      await svBtn.click()
      await page.waitForURL(/^https?:\/\/[^/]+\/?$/)
    }

    // Testa tema-knapp i headern
    const themeBtn = page.locator('header button[aria-label*="läge"], header button[title*="läge"]').first()
    if (await themeBtn.isVisible().catch(() => false)) {
      const beforeTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
      await themeBtn.click()
      await page.waitForTimeout(150)
      const afterTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
      expect(afterTheme).not.toBe(beforeTheme)
    }

    tracker.assertClean()
  })

  test('Jukebox (/music): filtrering, titelremsor och vinylspelare fungerar', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await mountDeterministicJukeboxFixtures(page)
    await page.goto('/music', { waitUntil: 'networkidle' })
    await acceptCookieConsentIfVisible(page)

    const strips = page.locator('.vintage-title-strip')
    const stripCount = await strips.count()
    expect(stripCount).toBeGreaterThan(0)

    // Klicka på första titelremsan
    await strips.first().click()
    await page.waitForTimeout(200)

    // Filtrera Sida A (Original) och tillbaka till Alla
    const sideABtn = page.locator('button:has-text("Sida A"), button:has-text("Side A")').first()
    if (await sideABtn.isVisible().catch(() => false)) {
      await sideABtn.click()
      await page.waitForTimeout(150)
    }
    const allBtn = page.locator('button:has-text("Alla"), button:has-text("All")').first()
    if (await allBtn.isVisible().catch(() => false)) {
      await allBtn.click()
      await page.waitForTimeout(150)
      expect(await strips.count()).toBe(stripCount)
    }

    tracker.assertClean()
  })

  test('Spelningar (/gigs) & Affisch-studio (Canvas-rendering) öppnas och stängs rent', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/gigs', { waitUntil: 'networkidle' })
    await acceptCookieConsentIfVisible(page)

    const posterBtn = page.locator('button:has-text("Affisch"), button:has-text("Poster")').first()
    if (await posterBtn.isVisible().catch(() => false)) {
      await posterBtn.click()
      const modalCanvas = page.locator('canvas').first()
      await expect(modalCanvas).toBeVisible()

      // Stäng modalen
      const closeBtn = page.locator('button:has-text("Stäng"), button:has-text("Close")').first()
      await closeBtn.click()
      await expect(modalCanvas).toBeHidden()
    }

    tracker.assertClean()
  })

  test('Presskit / EPK (/epk): växling mellan Presskit, Teknisk Rider och Hospitality', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/epk', { waitUntil: 'networkidle' })
    await acceptCookieConsentIfVisible(page)

    // Tab 2: Teknisk Rider
    const riderTab = page.locator('button:has-text("Teknisk Rider"), button:has-text("Technical Rider")').first()
    await expect(riderTab).toBeVisible()
    await riderTab.click()
    await expect(page.locator('text=INPUT LIST • 13 CHANNELS')).toBeVisible()

    // Tab 3: Hospitality
    const hospTab = page.locator('button:has-text("Hospitality")').first()
    await expect(hospTab).toBeVisible()
    await hospTab.click()
    await expect(page.locator('text=HOSPITALITY & LOGE')).toBeVisible()

    tracker.assertClean()
  })

  test('Fan Central (/fancentral): korktavlan och uppladdningsmodalen fungerar', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/fancentral', { waitUntil: 'networkidle' })
    await acceptCookieConsentIfVisible(page)

    const uploadBtn = page.locator('button:has-text("Nåla upp ditt fan-foto"), button:has-text("Pin your fan photo")').first()
    await expect(uploadBtn).toBeVisible()
    await uploadBtn.click()
    const emailInput = page.locator('input[type="email"]').first()
    await expect(emailInput).toBeVisible()
    const closeBtn = page.locator('form button:has-text("Avbryt"), .fixed button:has-text("✕")').first()
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click()
    } else {
      await page.keyboard.press('Escape')
    }

    tracker.assertClean()
  })

  test('Publikt bokningsformulär (/contact): skicka förfrågan & städning', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    const testEmail = `playwright-booking-${Date.now()}@example.com`

    await page.goto('/contact', { waitUntil: 'networkidle' })
    await acceptCookieConsentIfVisible(page)

    await page.locator('form input[type="text"]:visible').first().fill('Playwright Test Arrangör')
    await page.locator('form input[type="email"]:visible').first().fill(testEmail)
    await page.locator('form textarea:visible').first().fill('Automatiskt Playwright-test av bokningsformuläret.')

    const submitBtn = page.locator('form button[type="submit"]').first()
    await submitBtn.click()

    await expect(page.locator('h3:has-text("Tack för din förfrågan")').first()).toBeVisible({ timeout: 10_000 })

    // Städa bort testmeddelandet direkt ur databasen
    await dbClient.execute({ sql: 'DELETE FROM messages WHERE email = ?', args: [testEmail] })
    tracker.assertClean()
  })
})
