import crypto from 'node:crypto'
import { createClient } from '@libsql/client'
import { test, expect } from '@playwright/test'
import 'dotenv/config'
import { attachErrorWatchers, expectNoHorizontalOverflow } from '../helpers/ui-assert'

const configuredDbUrl = process.env.TURSO_DATABASE_URL || 'file:local.db'
if (!configuredDbUrl.startsWith('file:')) {
  throw new Error(`[CMS Test Safety] Refusing to run write-capable CMS tests against non-local DB: ${configuredDbUrl}`)
}

const dbClient = createClient({ url: configuredDbUrl })

const tag = Date.now()
const PERSIST_SONG_TITLE = `E2E Persist Song ${tag}`
const FAN_SUB_ID = `fan-e2e-${tag}`
const IDEA_ID = `idea-e2e-${tag}`
const MSG_ID = `msg-e2e-${tag}`

test.afterAll(async () => {
  await dbClient.execute({ sql: 'DELETE FROM songs WHERE title = ?', args: [PERSIST_SONG_TITLE] })
  await dbClient.execute({ sql: 'DELETE FROM fan_submissions WHERE id = ?', args: [FAN_SUB_ID] })
  await dbClient.execute({ sql: 'DELETE FROM voice_memos WHERE id = ?', args: [IDEA_ID] })
  await dbClient.execute({ sql: 'DELETE FROM messages WHERE id = ?', args: [MSG_ID] })
})

test.describe('TD-03 Autentiserad CMS — Persistens, Arbetsflöden, Integrationer & Responsivitet', () => {
  test('Låtar (/admin/songs): skapa -> ladda om -> verifiera DB-persistens', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    await page.goto('/admin/songs', { waitUntil: 'networkidle' })

    // Create synthetic song via UI
    await page.locator('button:has-text("+ Ny låt")').click()
    await page.fill('input[placeholder*="Det 7:e Gunget"]', PERSIST_SONG_TITLE)
    await page.fill('input[placeholder*="open.spotify.com"]', 'https://open.spotify.com/track/e2e-persist-test')
    await page.getByRole('button', { name: 'Spara låt', exact: true }).click()
    await expect(page.locator(`text=${PERSIST_SONG_TITLE}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })

    // Reload page and confirm persistence from isolated SQLite DB (not just optimistic UI)
    await page.reload({ waitUntil: 'networkidle' })
    await expect(page.locator(`text=${PERSIST_SONG_TITLE}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })

    const dbRow = await dbClient.execute({
      sql: 'SELECT id, title FROM songs WHERE title = ?',
      args: [PERSIST_SONG_TITLE],
    })
    expect(dbRow.rows.length).toBe(1)

    tracker.assertClean()
  })

  test('Fan Central (/admin/fancentral): godkänn syntetisk inlämning och verifiera persistens efter omladdning', async ({ page }) => {
    const now = Date.now()
    await dbClient.execute({
      sql: `INSERT INTO fan_submissions (id, uploader_email, uploader_name, media_url, caption, location, taken_when, status, rotation, fastener_type, pin_color, is_machine_fan, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, 'pin', 'red', 0, ?)`,
      args: [FAN_SUB_ID, `fan-${tag}@example.test`, 'E2E Fan', '/media/og/og-share.jpg', `E2E Fan Caption ${tag}`, 'Ängelholm', '2026', now],
    })

    const tracker = attachErrorWatchers(page)
    await page.goto('/admin/fancentral', { waitUntil: 'networkidle' })
    await expect(page.locator(`text=E2E Fan Caption ${tag}`).first()).toBeVisible({ timeout: 10_000 })

    // Approve the synthetic submission
    const approveBtn = page.locator('button:has-text("Godkänn")').first()
    await expect(approveBtn).toBeVisible()
    await approveBtn.click()
    await expect(page.locator(`text=E2E Fan Caption ${tag}`)).toHaveCount(0, { timeout: 10_000 })

    // Reload and verify status persisted in DB as approved
    await page.reload({ waitUntil: 'networkidle' })
    const dbCheck = await dbClient.execute({
      sql: 'SELECT status FROM fan_submissions WHERE id = ?',
      args: [FAN_SUB_ID],
    })
    expect(String(dbCheck.rows[0]?.status)).toBe('approved')

    // Switch to approved tab and confirm visible
    const approvedTab = page.locator('button:has-text("Publicerade Fan-bilder")').first()
    await approvedTab.click()
    await expect(page.locator(`text=E2E Fan Caption ${tag}`).first()).toBeVisible({ timeout: 10_000 })

    tracker.assertClean()
  })

  test('Riff- & Idébank (/admin/ideas) & Meddelanden (/admin/messages): laddning och visning av syntetiska poster', async ({ page }) => {
    const now = Date.now()
    await dbClient.execute({
      sql: `INSERT INTO voice_memos (id, title, audio_url, duration, key, bpm, tags, notes, recorded_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [IDEA_ID, `E2E Blues Riff ${tag}`, '/audio/vinyl-crackle.mp3', 12, 'A', 112, 'Riff, E2E', 'Syntetisk testidé', 'Janis', now, now],
    })
    await dbClient.execute({
      sql: `INSERT INTO messages (id, name, email, body, status, created_at)
            VALUES (?, ?, ?, ?, 'unread', ?)`,
      args: [MSG_ID, `E2E Arrangör ${tag}`, `arrangor-${tag}@example.test`, 'Syntetisk bokningsförfrågan för E2E-test.', now],
    })

    const tracker = attachErrorWatchers(page)

    // Ideas page loads synthetic idea cleanly after cleanup of unused bindings
    await page.goto('/admin/ideas', { waitUntil: 'networkidle' })
    await expect(page.locator(`text=E2E Blues Riff ${tag}`).first()).toBeVisible({ timeout: 10_000 })

    // Messages page loads synthetic message cleanly
    await page.goto('/admin/messages', { waitUntil: 'networkidle' })
    await expect(page.locator(`text=E2E Arrangör ${tag}`).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })

    tracker.assertClean()
  })

  test('Uppladdningsvalidering (/api/admin/upload): avvisar otillåten .svg (415) utan att röra Vercel Blob', async ({ page }) => {
    await page.goto('/admin/gallery', { waitUntil: 'networkidle' })
    const res = await page.request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: 'malicious.svg',
          mimeType: 'image/svg+xml',
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        },
      },
    })
    expect(res.status()).toBe(415)
  })

  test('Externa integrationer (/admin/videos): kontrollerad mock för YouTube-felhantering och återhämtning', async ({ page }) => {
    let syncCalled = false
    await page.route('**/api/admin/youtube/sync', async (route) => {
      syncCalled = true
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 502, message: 'Simulerat YouTube API-fel (E2E)' }),
      })
    })

    await page.goto('/admin/videos', { waitUntil: 'networkidle' })
    const syncBtn = page.locator('button:has-text("Synka från YouTube")').first()
    await expect(syncBtn).toBeVisible()
    await syncBtn.click()

    await expect.poll(() => syncCalled, { timeout: 5000 }).toBe(true)
    await expect(page.locator('text=Simulerat YouTube API-fel (E2E)').first()).toBeVisible({ timeout: 5000 })
    // Verify button recovers and is no longer stuck in syncing state
    await expect(syncBtn).toBeEnabled()
  })

  test('Utloggning återkallar sessionen och skyddad sida omdirigerar till /admin/login', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    const page = await ctx.newPage()

    // Create a dedicated disposable session just for logout verification
    const adminsRes = await dbClient.execute({ sql: 'SELECT id FROM admins LIMIT 1', args: [] })
    const adminId = String(adminsRes.rows[0]?.id || 'admin-janis')
    const token = crypto.randomBytes(32).toString('hex')
    const sessionId = `sess-pw-logout-${Date.now()}`
    const now = Date.now()
    await dbClient.execute({
      sql: 'INSERT INTO admin_sessions (id, token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [sessionId, token, adminId, now + 3600_000, now],
    })

    const parsedBase = new URL(baseURL || 'http://127.0.0.1:3000')
    await ctx.addCookies([
      { name: 'gunget_session', value: token, domain: parsedBase.hostname, path: '/', httpOnly: true, sameSite: 'Lax' },
    ])

    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    await expect(page).not.toHaveURL(/\/admin\/login/)

    // Trigger logout via API and verify redirect
    const logoutRes = await page.request.post('/api/auth/logout')
    expect(logoutRes.ok()).toBe(true)

    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    await expect(page).toHaveURL(/\/admin\/login/)
    await ctx.close()
  })

  test('Admin-responsivitet över kritiska bredder (320, 360, 390, 768, 1024, 1366 px)', async ({ page }) => {
    const tracker = attachErrorWatchers(page)
    const routes = ['/admin/songs', '/admin/fancentral', '/admin/gigs', '/admin/ideas', '/admin/messages']
    const widths = [320, 360, 390, 768, 1024, 1366]

    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 })
      for (const route of routes) {
        tracker.reset()
        await page.goto(route, { waitUntil: 'networkidle' })
        await expect(page.locator('h1, h2').first()).toBeVisible()
        await expectNoHorizontalOverflow(page, `Admin ${width}px ${route}`)
        tracker.assertClean()
      }
    }
  })
})
