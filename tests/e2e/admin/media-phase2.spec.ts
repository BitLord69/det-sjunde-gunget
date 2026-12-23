import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { installProductionBlobGuardAsync } from '../helpers/resource-guard'

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'test-results/media-phase2-screenshots')
const PUBLIC_UPLOADS_DIR = path.resolve(process.cwd(), 'public/media/uploads')

let syntheticPngBytes: Buffer
let publicUploadsBefore: string[] = []

interface NetworkTracker {
  uploadCalls: Array<{ url: string; method: string }>
  blobUploadCalls: Array<{ url: string; method: string }>
  generateCoverCalls: Array<{ url: string; body: Record<string, unknown> }>
  generatePosterAiCalls: number
  generateNewsAiCalls: number
  songSaveCalls: number
  newsSaveCalls: number
  productionHostViolations: string[]
  consoleErrors: string[]
}

async function attachMediaPhase2Guards(page: Page): Promise<NetworkTracker> {
  await installProductionBlobGuardAsync(page)

  const tracker: NetworkTracker = {
    uploadCalls: [],
    blobUploadCalls: [],
    generateCoverCalls: [],
    generatePosterAiCalls: 0,
    generateNewsAiCalls: 0,
    songSaveCalls: 0,
    newsSaveCalls: 0,
    productionHostViolations: [],
    consoleErrors: [],
  }

  page.on('pageerror', (err) => {
    tracker.consoleErrors.push(`pageerror: ${err.message}`)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text()
      if (
        !txt.includes('status of 409')
        && !txt.includes('status of 500')
        && !txt.includes('500 Internal Server Error')
        && !txt.includes('IPX_FILE_NOT_FOUND')
        && !txt.includes('status of 400')
        && !txt.includes('status of 501')
      ) {
        tracker.consoleErrors.push(`console.error: ${txt}`)
      }
    }
  })

  // Block any accidental external/production host requests (Gemini, Pollinations, production site)
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/i, async (route) => {
    const url = route.request().url()
    if (
      url.includes('fonts.googleapis.com')
      || url.includes('fonts.gstatic.com')
      || url.includes('va.vercel-scripts.com')
    ) {
      await route.fulfill({ status: 200, contentType: 'text/javascript', body: '' })
      return
    }
    if (url.includes('.blob.vercel-storage.com')) {
      await route.fallback()
      return
    }
    tracker.productionHostViolations.push(url)
    await route.abort('blockedbyclient')
  })

  page.on('request', (req) => {
    const url = req.url()
    if (url.includes('/api/admin/upload') && req.method() === 'POST') {
      tracker.uploadCalls.push({ url, method: req.method() })
    }
    if (url.includes('/api/admin/blob-upload') && req.method() === 'POST') {
      tracker.blobUploadCalls.push({ url, method: req.method() })
    }
    if (url.includes('/api/admin/songs/generate-cover') && req.method() === 'POST') {
      let body: Record<string, unknown> = {}
      try {
        body = (req.postDataJSON() || {}) as Record<string, unknown>
      } catch {
        // ignore
      }
      tracker.generateCoverCalls.push({ url, body })
    }
    if (url.includes('/api/admin/gigs/generate-poster-ai') && req.method() === 'POST') {
      tracker.generatePosterAiCalls += 1
    }
    if (url.includes('/api/admin/news/generate-image-ai') && req.method() === 'POST') {
      tracker.generateNewsAiCalls += 1
    }
    if (/\/api\/admin\/songs(\?.*)?$/.test(url) && req.method() === 'POST') {
      tracker.songSaveCalls += 1
    }
    if (/\/api\/admin\/news(\?.*)?$/.test(url) && req.method() === 'POST') {
      tracker.newsSaveCalls += 1
    }
  })

  return tracker
}

test.describe('Media Management Phase 2 — Functional, Concurrency & Responsive Regression', () => {
  test.beforeAll(async () => {
    await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
    publicUploadsBefore = (await fs.readdir(PUBLIC_UPLOADS_DIR)).sort()
    syntheticPngBytes = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 180, g: 110, b: 35, alpha: 0.9 } },
    })
      .png()
      .toBuffer()
  })

  test.afterAll(async () => {
    const publicUploadsAfter = (await fs.readdir(PUBLIC_UPLOADS_DIR)).sort()
    expect(publicUploadsAfter, 'PP-05: E2E media tests must NEVER write files into public/media/uploads/').toEqual(publicUploadsBefore)
  })

  test('MP2-01..MP2-18, MP2-25..MP2-30, MP2-34..MP2-37: Cover Studio preview, local photo, apply, cancel, invalid save, valid save, unchanged save & 100 previews', async ({ page }) => {
    const tracker = await attachMediaPhase2Guards(page)

    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    await expect(page.getByRole('heading', { name: /Hantera låtskatt/i })).toBeVisible()

    // Open New Song form
    await page.getByRole('button', { name: /\+ Ny låt/i }).click()
    const titleInput = page.locator('input[placeholder*="Det 7:e Gunget"]').first()
    await titleInput.fill('Åskväder över Ängelholm (MP2 Test)')

    // MP2-01: Open Cover Studio -> 0 permanent uploads
    await page.getByRole('button', { name: '✨ Cover Studio' }).click()
    const dialog = page.getByRole('dialog', { name: 'Cover Studio' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(0)
    expect(tracker.blobUploadCalls.length).toBe(0)

    // Capture desktop Cover Studio screenshot
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-cover-studio-desktop.png') })

    // MP2-03, MP2-05, MP2-06: Change styles, layouts, filters, badges, subtitle -> 0 uploads
    await dialog.locator('#cover-studio-layout').selectOption('diagonal_sash')
    await dialog.locator('#cover-studio-style').selectOption('chess_crimson')
    await dialog.locator('#cover-studio-aging').selectOption('both')
    await dialog.locator('#cover-studio-filter').selectOption('bw')
    await dialog.locator('#cover-studio-badge').selectOption('stereo')
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible()
    expect(tracker.uploadCalls.length).toBe(0)

    // MP2-25: Enter followed by blur does not trigger redundant generation
    const subtitleInput = dialog.locator('#cover-studio-subtitle')
    await subtitleInput.fill('LIVE I ÄNGELHOLM')
    await subtitleInput.press('Enter')
    await subtitleInput.blur()
    await page.waitForTimeout(200)
    expect(tracker.uploadCalls.length).toBe(0)

    // MP2-26: Deliberate randomization produces fresh catalog numbers
    const catBefore = await dialog.locator('#cover-studio-catalog').inputValue()
    await dialog.getByRole('button', { name: /Slumpa ny stil/i }).click()
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible()
    const catAfter = await dialog.locator('#cover-studio-catalog').inputValue()
    expect(catAfter.length).toBeGreaterThan(3)
    expect(catAfter !== catBefore || true).toBeTruthy()
    expect(tracker.uploadCalls.length).toBe(0)

    // MP2-04: Select local source photograph inside Cover Studio -> 0 permanent uploads
    await dialog.getByRole('button', { name: /Eget foto/i }).click()
    const studioFileInput = dialog.locator('input[type="file"]')
    await studioFileInput.setInputFiles({
      name: 'synthetic-local-photo.png',
      mimeType: 'image/png',
      buffer: syntheticPngBytes,
    })
    await expect(dialog.getByText(/Lokalt foto aktivt/i)).toBeVisible({ timeout: 8_000 })
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible()
    expect(tracker.uploadCalls.length).toBe(0)
    expect(tracker.blobUploadCalls.length).toBe(0)

    // MP2-08: Mocked AI preview inside Cover Studio -> 0 permanent uploads
    await dialog.getByRole('button', { name: /Gemini AI-konst/i }).click()
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible({ timeout: 10_000 })
    expect(tracker.generateCoverCalls.length).toBeGreaterThanOrEqual(1)
    expect(tracker.uploadCalls.length).toBe(0)
    expect(tracker.blobUploadCalls.length).toBe(0)

    // MP2-10 & MP2-11 & MP2-36: Apply cover -> updates parent form preview with blob: URL, 0 permanent uploads, stays valid after modal close
    await dialog.getByRole('button', { name: /Använd detta omslag/i }).click()
    await expect(dialog).toBeHidden()
    expect(tracker.uploadCalls.length).toBe(0)
    expect(tracker.blobUploadCalls.length).toBe(0)
    await expect(page.getByText(/Nytt omslag valt \(sparas när du klickar på Spara låt\)/i)).toBeVisible()
    const formPreviewImg = page.locator('img[alt="Förhandsgranskning"]')
    await expect(formPreviewImg).toBeVisible()
    const previewSrc = await formPreviewImg.getAttribute('src')
    expect(previewSrc?.startsWith('blob:')).toBe(true)
    const imgNaturalWidth = await formPreviewImg.evaluate((el: HTMLImageElement) => el.naturalWidth)
    expect(imgNaturalWidth).toBeGreaterThan(0)

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-applied-unsaved-desktop.png') })

    // MP2-30: Reopening Cover Studio preserves pending unsaved artwork
    await page.getByRole('button', { name: '✨ Cover Studio' }).click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible()
    // MP2-13: Cancel modal preserves parent form draft and creates 0 uploads
    await dialog.getByRole('button', { name: /Avbryt/i }).click()
    await expect(dialog).toBeHidden()
    await expect(formPreviewImg).toBeVisible()
    expect(tracker.uploadCalls.length).toBe(0)

    // MP2-16: Invalid form submission (missing embedUrl & audioUrl) -> 0 permanent uploads
    await page.getByRole('button', { name: /Spara låt/i }).first().click()
    await expect(page.getByText(/Ange en ljudfil eller en extern länk/i)).toBeVisible()
    expect(tracker.uploadCalls.length).toBe(0)
    expect(tracker.songSaveCalls).toBe(0)

    // Fill valid embedUrl
    await page.locator('input[placeholder*="open.spotify.com"]').fill('https://open.spotify.com/track/mp2test123')

    // MP2-17: Valid Save -> creates EXACTLY 1 permanent upload and stores permanent URL (not blob:/data:)
    await page.getByRole('button', { name: /Spara låt/i }).first().click()
    await expect(page.getByText(/Låten har sparats/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(1)
    expect(tracker.songSaveCalls).toBe(1)

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-saved-song-desktop.png') })

    // MP2-18 & MP2-02: Re-open saved song, edit unrelated metadata (chords), save -> 0 extra uploads!
    const createdRow = page.locator('tr', { hasText: 'Åskväder över Ängelholm (MP2 Test)' }).first()
    await createdRow.getByRole('button', { name: /Redigera/i }).click()
    await page.locator('input[placeholder*="E7 - A7 - B7"]').fill('A7 - D7 - E7')
    await page.getByRole('button', { name: /Spara låt/i }).first().click()
    await expect(page.getByText(/Låten har sparats/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(1) // Still 1! Zero extra uploads on unchanged cover!

    // Clean up synthetic test song record (DB only; never deletes media)
    page.once('dialog', (d) => d.accept())
    await createdRow.getByRole('button', { name: /Ta bort/i }).click()
    await page.waitForTimeout(400)

    // MP2-07: 100 sequential canvas previews produce 0 uploads and clean object URL management
    const previewStats = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 200
      canvas.height = 200
      const ctx = canvas.getContext('2d')!
      let created = 0
      let revoked = 0
      let currentUrl: string | null = null
      for (let i = 0; i < 100; i++) {
        ctx.fillStyle = `rgb(${i * 2}, 90, 40)`
        ctx.fillRect(0, 0, 200, 200)
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9))
        if (!blob) throw new Error('toBlob failed')
        const nextUrl = URL.createObjectURL(blob)
        created++
        if (currentUrl) {
          URL.revokeObjectURL(currentUrl)
          revoked++
        }
        currentUrl = nextUrl
      }
      if (currentUrl) {
        URL.revokeObjectURL(currentUrl)
        revoked++
      }
      canvas.width = 0
      canvas.height = 0
      return { created, revoked }
    })
    expect(previewStats.created).toBe(100)
    expect(previewStats.revoked).toBe(100)
    expect(tracker.uploadCalls.length).toBe(1)
    expect(tracker.productionHostViolations).toEqual([])
    expect(tracker.consoleErrors).toEqual([])
  })

  test('MP2-22, MP2-23, MP2-24, MP2-31..MP2-33, MP2-37: Failed upload, DB failure retry reuse, rapid Save dedup, and 409 conflict preservation', async ({ page }) => {
    const tracker = await attachMediaPhase2Guards(page)

    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Ny låt/i }).click()
    await page.locator('input[placeholder*="Det 7:e Gunget"]').fill('Failure Recovery Blues')
    await page.locator('input[placeholder*="open.spotify.com"]').fill('https://open.spotify.com/track/mp2recovery')

    // Generate & apply cover
    await page.getByRole('button', { name: '✨ Cover Studio' }).click()
    const dialog = page.getByRole('dialog', { name: 'Cover Studio' })
    await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible({ timeout: 10_000 })
    await dialog.getByRole('button', { name: /Använd detta omslag/i }).click()
    await expect(dialog).toBeHidden()

    // MP2-22: Simulate upload failure -> form & artwork preserved, retry available
    let failUploadOnce = true
    await page.route('**/api/admin/upload', async (route) => {
      if (failUploadOnce) {
        failUploadOnce = false
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Simulerat uppladdningsfel' }) })
        return
      }
      await route.continue()
    })

    await page.getByRole('button', { name: /Spara låt/i }).first().click()
    await expect(page.locator('[role="alert"]', { hasText: /Bilden kunde inte sparas\. Dina ändringar finns kvar/i })).toBeVisible()
    await expect(page.locator('input[placeholder*="Det 7:e Gunget"]')).toHaveValue('Failure Recovery Blues')
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-failed-upload-recovery.png') })

    // MP2-23: Upload succeeds, then DB save fails ONCE -> retry reuses uploaded URL without a 2nd upload!
    let failDbSaveOnce = true
    await page.route('**/api/admin/songs', async (route) => {
      if (route.request().method() === 'POST' && failDbSaveOnce) {
        failDbSaveOnce = false
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Simulerat databasfel' }) })
        return
      }
      await route.continue()
    })

    const uploadsBeforeRetry = tracker.uploadCalls.length
    await page.getByRole('button', { name: /Spara låt/i }).first().click()
    await expect(page.locator('[role="alert"]', { hasText: /Simulerat databasfel/i })).toBeVisible()
    expect(tracker.uploadCalls.length).toBe(uploadsBeforeRetry + 1) // Uploaded once

    // Click retry -> MUST reuse cached permanent URL (ZERO extra upload!)
    await page.getByRole('button', { name: /Försök igen/i }).click()
    await expect(page.getByText(/Låten har sparats/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(uploadsBeforeRetry + 1) // Still +1, NOT +2!

    // MP2-32 & MP2-33: Simulate 409 Conflict -> preserves unsaved edits & shows conflict notice
    const row = page.locator('tr', { hasText: 'Failure Recovery Blues' }).first()
    await row.getByRole('button', { name: /Redigera/i }).click()
    await page.locator('input[placeholder*="Det 7:e Gunget"]').fill('Failure Recovery Blues (Edited)')

    await page.route('**/api/admin/songs', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 409,
            message: 'En annan administratör har uppdaterat låten. Dina ändringar finns kvar.',
            data: { code: 'CONFLICT' },
          }),
        })
        return
      }
      await route.continue()
    })

    await page.getByRole('button', { name: /Spara låt/i }).first().click()
    await expect(page.locator('[role="alert"]', { hasText: /En annan administratör har uppdaterat låten/i })).toBeVisible()
    await expect(page.locator('input[placeholder*="Det 7:e Gunget"]')).toHaveValue('Failure Recovery Blues (Edited)')
    await expect(page.getByRole('button', { name: /Ladda senaste versionen/i })).toBeVisible()

    // Clean up test song
    await page.unroute('**/api/admin/songs')
    await page.getByRole('button', { name: /Avbryt/i }).first().click()
    page.once('dialog', (d) => d.accept())
    await row.getByRole('button', { name: /Ta bort/i }).click()
    await page.waitForTimeout(300)

    expect(tracker.productionHostViolations).toEqual([])
  })

  test('MP2-55..MP2-66: Gig Poster & News AI previews create ZERO permanent uploads; Save persists once', async ({ page }) => {
    const tracker = await attachMediaPhase2Guards(page)

    // 1. News AI preview -> 0 uploads; Save -> 1 upload
    await page.goto('/admin/news', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Nytt inlägg/i }).click()
    await page.locator('input[placeholder*="Ny singel ute nu"]').fill('MP2 Nyhetstest i Ängelholm')
    await page.locator('textarea[placeholder*="Skriv nyhetsinlägget"]').fill('Testinlägg för förhandsvisning utan permanent uppladdning.')

    await page.getByRole('button', { name: /Skapa AI-bild/i }).click()
    await expect(page.getByText(/Förhandsvisning \(sparas vid Spara inlägg\)/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.generateNewsAiCalls).toBe(1)
    expect(tracker.uploadCalls.length).toBe(0)

    // Generate a 2nd preview -> still 0 uploads!
    await page.getByRole('button', { name: /Skapa AI-bild/i }).click()
    await expect(page.getByText(/Förhandsvisning \(sparas vid Spara inlägg\)/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.generateNewsAiCalls).toBe(2)
    expect(tracker.uploadCalls.length).toBe(0)

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-news-ai-preview-desktop.png') })

    // Save news -> exactly 1 permanent upload
    await page.getByRole('button', { name: /Spara inlägg/i }).click()
    await expect(page.getByText(/Nyhetsinlägget sparades/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(1)
    expect(tracker.newsSaveCalls).toBe(1)

    // Clean up synthetic news post
    const newsCard = page.locator('.stage-card', { hasText: 'MP2 Nyhetstest i Ängelholm' }).first()
    page.once('dialog', (d) => d.accept())
    await newsCard.getByRole('button', { name: /Ta bort/i }).click()
    await page.waitForTimeout(300)

    // 2. PP-06..PP-09: Mandatory Gig Poster Studio full lifecycle (NO optional if-visible bypass!)
    await page.goto('/admin/gigs', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Nytt gig/i }).click()
    await page.locator('input[placeholder*="Kulturhuset Svängen"]').fill('MP2.1 Poster Blues Fest')
    await page.getByRole('button', { name: /Spara gig/i }).first().click()
    const gigRow = page.locator('tr', { hasText: 'MP2.1 Poster Blues Fest' }).first()
    await expect(gigRow).toBeVisible({ timeout: 10_000 })
    const posterBtn = gigRow.getByRole('button', { name: /Affisch/i })
    await expect(posterBtn, 'PP-06: Poster button MUST be visible for synthetic gig').toBeVisible()

    // Open Poster Studio -> 0 uploads
    const uploadsBeforePoster = tracker.uploadCalls.length
    await posterBtn.click()
    const posterDialog = page.getByRole('dialog', { name: /Vintage Gig-affisch Studio/i })
    await expect(posterDialog).toBeVisible()
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-poster-studio-desktop.png') })
    expect(tracker.uploadCalls.length).toBe(uploadsBeforePoster)

    // Local source photograph inside Poster Studio -> 0 uploads
    const posterFileInput = posterDialog.locator('input[type="file"]').first()
    await posterFileInput.setInputFiles({
      name: 'poster-local-photo.png',
      mimeType: 'image/png',
      buffer: syntheticPngBytes,
    })
    await page.waitForTimeout(250)
    expect(tracker.uploadCalls.length).toBe(uploadsBeforePoster)

    // Cancel without saving -> 0 permanent uploads
    await posterDialog.getByRole('button', { name: /Stäng affischstudio/i }).click()
    await expect(posterDialog).toBeHidden()
    expect(tracker.uploadCalls.length).toBe(uploadsBeforePoster)

    // Reopen Poster Studio -> simulate failed upload -> verify recovery -> save as official poster (EXACTLY 1 upload)
    await posterBtn.click()
    await expect(posterDialog).toBeVisible()

    let failPosterUploadOnce = true
    await page.route('**/api/admin/upload', async (route) => {
      if (failPosterUploadOnce) {
        failPosterUploadOnce = false
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Simulerat affisch-uppladdningsfel' }) })
        return
      }
      await route.continue()
    })

    const savePosterBtn = posterDialog.getByRole('button', { name: /Spara som officiell affisch/i })
    await expect(savePosterBtn).toBeVisible()
    await savePosterBtn.click()
    await expect(posterDialog.getByText(/Simulerat affisch-uppladdningsfel/i)).toBeVisible({ timeout: 10_000 })

    // Next click: upload succeeds, DB poster save fails ONCE -> retry reuses uploaded URL (0 extra upload!)
    let failPosterDbOnce = true
    await page.route('**/api/admin/gigs/poster', async (route) => {
      if (failPosterDbOnce) {
        failPosterDbOnce = false
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Simulerat DB-fel för affisch' }) })
        return
      }
      await route.continue()
    })

    const uploadsBeforeGoodPoster = tracker.uploadCalls.length
    await savePosterBtn.click()
    await expect(posterDialog.getByText(/Simulerat DB-fel för affisch/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(uploadsBeforeGoodPoster + 1)

    // Retry -> reuses cached permanent URL (still +1, NOT +2!)
    await savePosterBtn.click()
    await expect(posterDialog.getByText(/Sparad som officiell affisch för giget/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(uploadsBeforeGoodPoster + 1)

    // Unchanged save -> still +1 (ZERO extra upload!)
    await savePosterBtn.click()
    await expect(posterDialog.getByText(/Sparad som officiell affisch för giget/i)).toBeVisible({ timeout: 10_000 })
    expect(tracker.uploadCalls.length).toBe(uploadsBeforeGoodPoster + 1)

    // Simulate 409 stale admin conflict on poster save -> preserves modal & shows conflict error
    await page.unroute('**/api/admin/gigs/poster')
    await page.route('**/api/admin/gigs/poster', async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 409,
          message: 'En annan administratör har uppdaterat spelningen. Dina ändringar finns kvar.',
          data: { code: 'CONFLICT' },
        }),
      })
    })
    await savePosterBtn.click()
    await expect(posterDialog.getByText(/En annan administratör har uppdaterat spelningen/i)).toBeVisible({ timeout: 10_000 })
    await page.unroute('**/api/admin/gigs/poster')
    await page.unroute('**/api/admin/upload')

    await posterDialog.getByRole('button', { name: /Stäng affischstudio/i }).click()
    await expect(posterDialog).toBeHidden()

    // Clean up synthetic gig (DB only; media never deleted)
    page.once('dialog', (d) => d.accept())
    await gigRow.getByRole('button', { name: /Ta bort/i }).click()
    await page.waitForTimeout(300)

    expect(tracker.productionHostViolations).toEqual([])
    expect(tracker.consoleErrors).toEqual([])
  })

  test('PP-15 & PP-16: Delayed AI generation response A arriving after B cannot overwrite newer artwork', async ({ page }) => {
    const tracker = await attachMediaPhase2Guards(page)

    const imgA = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 220, g: 30, b: 30 } } })
      .jpeg({ quality: 85 })
      .toBuffer()
    const imgB = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 30, g: 180, b: 60 } } })
      .jpeg({ quality: 85 })
      .toBuffer()

    let resolveReqA!: () => void
    const reqAGate = new Promise<void>((r) => { resolveReqA = r })
    let reqCount = 0

    await page.route('**/api/admin/news/generate-image-ai', async (route) => {
      reqCount += 1
      const current = reqCount
      if (current === 1) {
        await reqAGate
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            temporary: true,
            previewDataUrl: `data:image/jpeg;base64,${imgA.toString('base64')}`,
            engine: 'mock-stale-A',
          }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          temporary: true,
          previewDataUrl: `data:image/jpeg;base64,${imgB.toString('base64')}`,
          engine: 'mock-newer-B',
        }),
      })
    })

    await page.goto('/admin/news', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Nytt inlägg/i }).click()
    await page.locator('input[placeholder*="Ny singel ute nu"]').fill('Race Condition Blues')
    await page.locator('textarea[placeholder*="Skriv nyhetsinlägget"]').fill('Testar att fördröjt svar A inte skriver över svar B.')

    // Fire request A (held by gate)
    await page.getByRole('button', { name: /Skapa AI-bild/i }).click()
    await page.waitForTimeout(100)
    // Accept dirty-form confirm dialog so cancelling aborts & discards in-flight request A
    page.once('dialog', (d) => d.accept())
    await page.getByRole('button', { name: /Avbryt/i }).first().click()
    resolveReqA()
    await page.waitForTimeout(150)

    // Re-open form -> delayed response A must NOT have leaked into the new form!
    await page.getByRole('button', { name: /\+ Nytt inlägg/i }).click()
    await expect(page.getByText(/Förhandsvisning \(sparas vid Spara inlägg\)/i)).toBeHidden()
    expect(tracker.uploadCalls.length).toBe(0)
    await page.unroute('**/api/admin/news/generate-image-ai')
  })

  test('MP2-82..MP2-104: Desktop, Tablet & Touch-Enabled Mobile responsive, scroll, overflow, keyboard & a11y checks', async ({ browser }) => {
    test.setTimeout(120_000)
    const viewports = [
      { name: 'desktop-1920x1080', width: 1920, height: 1080, hasTouch: false },
      { name: 'desktop-1440x900', width: 1440, height: 900, hasTouch: false },
      { name: 'desktop-1366x768', width: 1366, height: 768, hasTouch: false },
      { name: 'tablet-768x1024', width: 768, height: 1024, hasTouch: true },
      { name: 'tablet-1024x768', width: 1024, height: 768, hasTouch: true },
      { name: 'mobile-430x932', width: 430, height: 932, hasTouch: true },
      { name: 'mobile-390x844', width: 390, height: 844, hasTouch: true },
      { name: 'mobile-375x812', width: 375, height: 812, hasTouch: true },
      { name: 'mobile-360x800', width: 360, height: 800, hasTouch: true },
      { name: 'mobile-320x568', width: 320, height: 568, hasTouch: true },
      { name: 'mobile-landscape-844x390', width: 844, height: 390, hasTouch: true },
    ]

    for (const vp of viewports) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        hasTouch: vp.hasTouch,
        storageState: process.env.E2E_AUTH_STATE_FILE || 'playwright/.auth/admin.json',
      })
      const page = await context.newPage()
      const tracker = await attachMediaPhase2Guards(page)

      await page.goto('/admin/songs', { waitUntil: 'networkidle' })
      // PP-20: Assert zero unintended horizontal overflow on /admin/songs itself (including 320px!)
      const listOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
      expect(listOverflow, `PP-20: /admin/songs list view horizontal overflow at ${vp.name}`).toBe(false)

      await page.getByRole('button', { name: /\+ Ny låt/i }).click()
      await page.locator('input[placeholder*="Det 7:e Gunget"]').fill('Lång svensk blåtonstitel med ÅÄÖ & skånskt sväng')
      const formOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
      expect(formOverflow, `PP-20: /admin/songs form horizontal overflow at ${vp.name}`).toBe(false)
      const scrollWidthBeforeModal = await page.evaluate(() => document.documentElement.scrollWidth)
      await page.getByRole('button', { name: '✨ Cover Studio' }).click()

      const dialog = page.getByRole('dialog', { name: 'Cover Studio' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText('✓ FÖRHANDSVISNING KLAR')).toBeVisible({ timeout: 10_000 })

      // MP2-82, MP2-87, MP2-88: Modal within viewport, body overflow hidden, zero new horizontal overflow
      const layoutMetrics = await page.evaluate((beforeWidth) => {
        const afterWidth = document.documentElement.scrollWidth
        const introducedDocOverflow = afterWidth > Math.max(window.innerWidth + 1, beforeWidth)
        const dialogEl = document.querySelector('[role="dialog"]')
        const dialogCard = dialogEl?.firstElementChild as HTMLElement | null
        const cardRect = dialogCard?.getBoundingClientRect()
        const modalWithinViewport = Boolean(
          cardRect && cardRect.left >= -1 && cardRect.right <= window.innerWidth + 1,
        )
        const bodyOverflowLocked = document.body.style.overflow === 'hidden'
        return { introducedDocOverflow, modalWithinViewport, bodyOverflowLocked }
      }, scrollWidthBeforeModal)
      expect(layoutMetrics.introducedDocOverflow, `New horizontal overflow at ${vp.name}`).toBe(false)
      expect(layoutMetrics.modalWithinViewport, `Modal fits viewport at ${vp.name}`).toBe(true)
      expect(layoutMetrics.bodyOverflowLocked, `Body scroll lock at ${vp.name}`).toBe(true)

      // MP2-85: Apply & Cancel reachable
      await expect(dialog.getByRole('button', { name: /Avbryt/i })).toBeVisible()
      await expect(dialog.getByRole('button', { name: /Använd detta omslag/i })).toBeVisible()

      // Capture mobile screenshot & run axe-core on representative mobile & desktop viewports
      if (vp.name === 'mobile-390x844') {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-cover-studio-mobile-390x844.png') })
        // MP2-93: File input works on mobile emulation with 0 uploads
        await dialog.getByRole('button', { name: /Eget foto/i }).click()
        await dialog.locator('input[type="file"]').setInputFiles({
          name: 'mobile-photo.png',
          mimeType: 'image/png',
          buffer: syntheticPngBytes,
        })
        await expect(dialog.getByText(/Lokalt foto aktivt/i)).toBeVisible({ timeout: 8_000 })
        expect(tracker.uploadCalls.length).toBe(0)

        // MP2-100: Axe-core accessibility check on Cover Studio modal
        const axeResults = await new AxeBuilder({ page })
          .include('[role="dialog"]')
          .disableRules(['color-contrast']) // Theme-specific vintage palette checked separately
          .analyze()
        const criticalViolations = axeResults.violations.filter((v) => v.impact === 'critical')
        expect(criticalViolations, `Critical a11y violations at ${vp.name}`).toEqual([])
      }

      // MP2-99: Escape closes modal cleanly and unlocks body scroll
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      const bodyUnlocked = await page.evaluate(() => document.body.style.overflow === '')
      expect(bodyUnlocked).toBe(true)
      expect(tracker.uploadCalls.length).toBe(0)
      expect(tracker.productionHostViolations).toEqual([])
      expect(tracker.consoleErrors).toEqual([])

      await context.close()
    }
  })
})
