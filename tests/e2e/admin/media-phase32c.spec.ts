import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { test, expect } from '@playwright/test'
import { installProductionBlobGuardAsync } from '../helpers/resource-guard'

const PUBLIC_UPLOADS_DIR = path.resolve(process.cwd(), 'public/media/uploads')

let publicUploadsBefore: string[] = []

/**
 * Generates a valid JPEG fixture with deterministic base dimensions/color and a unique
 * pixel signature in the bottom-right region so sequential tests and repeated runs
 * against a shared database never collide on SHA-256 duplicate-media detection while
 * keeping top-left pixel color checks (e.g. R > B) intact.
 */
async function createUniqueJpegFixture(options: {
  width: number
  height: number
  background: { r: number; g: number; b: number }
  label: string
}): Promise<Buffer> {
  const { width, height, background, label } = options
  const channels = 3
  const raw = Buffer.alloc(width * height * channels)
  for (let i = 0; i < raw.length; i += channels) {
    raw[i] = background.r
    raw[i + 1] = background.g
    raw[i + 2] = background.b
  }

  // Stamp a unique 8x8 tile in the bottom-right corner derived from label + random nonce
  const digest = crypto
    .createHash('sha256')
    .update(`${label}:${Date.now()}:${crypto.randomUUID()}`)
    .digest()
  const blockSize = Math.min(8, Math.floor(width / 4), Math.floor(height / 4))
  const startX = width - blockSize * 2
  const startY = height - blockSize * 2
  for (let by = 0; by < 2; by++) {
    for (let bx = 0; bx < 2; bx++) {
      const idx = (by * 2 + bx) * 3
      const pr = digest[idx]!
      const pg = digest[idx + 1]!
      const pb = digest[idx + 2]!
      for (let dy = 0; dy < blockSize; dy++) {
        for (let dx = 0; dx < blockSize; dx++) {
          const offset = ((startY + by * blockSize + dy) * width + (startX + bx * blockSize + dx)) * channels
          raw[offset] = pr
          raw[offset + 1] = pg
          raw[offset + 2] = pb
        }
      }
    }
  }

  return await sharp(raw, { raw: { width, height, channels } })
    .jpeg({ quality: 88 })
    .toBuffer()
}

test.describe('Phase 3.2C — Upload Recovery, Poster Conflicts, Persisted Rendering/IPX & 412x915 Accessibility', () => {
  test.beforeAll(async () => {
    publicUploadsBefore = (await fs.readdir(PUBLIC_UPLOADS_DIR).catch(() => [])).sort()
  })

  test.afterAll(async () => {
    const publicUploadsAfter = (await fs.readdir(PUBLIC_UPLOADS_DIR).catch(() => [])).sort()
    expect(publicUploadsAfter).toEqual(publicUploadsBefore)
  })

  test('F32B1-01 & F32B1-03 HTTP: upload-operation-status auth & gallery uploadOperationId deduplication', async ({ request, playwright, baseURL }) => {
    // 1. Unauthenticated upload-operation-status -> 401
    const unauthContext = await playwright.request.newContext({
      baseURL: baseURL || 'http://127.0.0.1:3000',
      storageState: { cookies: [], origins: [] },
    })
    try {
      const res = await unauthContext.get('/api/admin/media/upload-operation-status?uploadOperationId=op-unauth-check')
      expect(res.status()).toBe(401)
    } finally {
      await unauthContext.dispose()
    }

    // 2. Authenticated status for unknown op -> 200 storage_not_attempted
    const unknownRes = await request.get('/api/admin/media/upload-operation-status?uploadOperationId=op-unknown-p32c-1')
    expect(unknownRes.status()).toBe(200)
    const unknownJson = await unknownRes.json()
    expect(unknownJson).toMatchObject({
      found: false,
      phase: 'storage_not_attempted',
    })

    // 3. Upload a real image via /api/admin/upload, then check status -> verified_awaiting_attachment
    const httpFixtureJpeg = await createUniqueJpegFixture({
      width: 120,
      height: 90,
      background: { r: 175, g: 110, b: 45 },
      label: 'p32c-http-status',
    })
    const opId = `op-p32c-http-${Date.now()}`
    const upRes = await request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: 'p32c-status.jpg',
          mimeType: 'image/jpeg',
          buffer: httpFixtureJpeg,
        },
        uploadOperationId: opId,
      },
    })
    expect(upRes.status()).toBe(200)
    const upJson = await upRes.json()
    expect(upJson.url).toMatch(/^\/api\/e2e-media\//)

    const statusRes = await request.get(`/api/admin/media/upload-operation-status?uploadOperationId=${encodeURIComponent(opId)}`)
    expect(statusRes.status()).toBe(200)
    const statusJson = await statusRes.json()
    expect(statusJson).toMatchObject({
      found: true,
      phase: 'verified_awaiting_attachment',
      url: upJson.url,
      verificationStatus: 'VERIFIED',
    })

    // 4. Gallery POST with uploadOperationId deduplicates repeated submissions
    const galOpId = `batch-http-dedup-${Date.now()}`
    const g1 = await request.post('/api/admin/gallery', {
      data: {
        uploadOperationId: galOpId,
        category: 'photo',
        mediaUrl: upJson.url,
        frameStyle: 'polaroid',
        captionSv: 'Phase 3.2C Dedup Test',
        captionEn: 'Phase 3.2C Dedup Test',
      },
    })
    expect(g1.status()).toBe(200)
    const g1Json = await g1.json()

    const g2 = await request.post('/api/admin/gallery', {
      data: {
        uploadOperationId: galOpId,
        category: 'photo',
        mediaUrl: upJson.url,
        frameStyle: 'polaroid',
        captionSv: 'Phase 3.2C Dedup Test',
        captionEn: 'Phase 3.2C Dedup Test',
      },
    })
    expect(g2.status()).toBe(200)
    const g2Json = await g2.json()
    expect(g2Json.id).toBe(g1Json.id)

    // Cleanup created gallery item
    expect((await request.delete('/api/admin/gallery', { data: { id: g1Json.id } })).ok()).toBeTruthy()
  })

  test('Section 3C Browser: Persisted news image renders with HTTP 200 & naturalWidth > 0 after save, reload, public /news navigation, and reopening editor while IPX remains active for static assets', async ({ page, request }) => {
    await installProductionBlobGuardAsync(page)

    const uniqueTitle = `Phase 3.2C Persisted Image ${Date.now()}`
    const imageResponses: Array<{ url: string; status: number }> = []
    page.on('response', (res) => {
      const url = res.url()
      if (url.includes('/api/e2e-media/') || url.includes('/_ipx/')) {
        imageResponses.push({ url, status: res.status() })
      }
    })

    await page.goto('/admin/news', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Nytt inlägg/i }).click()

    await page.locator('input[placeholder*="Ny singel"], input[placeholder*="Rubrik"], input[type="text"]').first().fill(uniqueTitle)
    const textarea = page.locator('textarea').first()
    await textarea.fill('Verifierar att sparad bild faktiskt laddas med riktiga dimensioner i både admin och publik vy.')

    // A delayed AI result must not replace the subsequent file selection.
    const newsCoverJpeg = await createUniqueJpegFixture({
      width: 120,
      height: 90,
      background: { r: 175, g: 110, b: 45 },
      label: 'p32c-news-cover',
    })
    const newsDelayedAiJpeg = await createUniqueJpegFixture({
      width: 100,
      height: 100,
      background: { r: 50, g: 120, b: 165 },
      label: 'p32c-news-ai-delayed',
    })
    let releaseAi!: () => void
    const aiGate = new Promise<void>((resolve) => { releaseAi = resolve })
    await page.route('**/api/admin/news/generate-image-ai', async (route) => {
      await aiGate
      await route.fulfill({ json: { success: true, previewDataUrl: 'data:image/jpeg;base64,' + newsDelayedAiJpeg.toString('base64') } })
    })
    const aiStarted = page.waitForRequest('**/api/admin/news/generate-image-ai')
    await page.getByRole('button', { name: /Skapa AI-bild/i }).click()
    await aiStarted
    await expect(page.getByRole('button', { name: /Spara inlägg/i })).toBeDisabled()
    // Select local image file -> creates local preview draft without uploading yet
    const fileInput = page.locator('input[type="file"][accept="image/*"]').first()
    await fileInput.setInputFiles({
      name: 'persisted-news-cover.jpg',
      mimeType: 'image/jpeg',
      buffer: newsCoverJpeg,
    })

    const preview = page.getByAltText('Förhandsvisning av omslagsbild')
    await expect(preview).toBeVisible()
    releaseAi()
    // Hold the real POST before forwarding it. Cover edits cannot replace the draft mid-save.
    let releaseSave!: () => void
    const saveGate = new Promise<void>((resolve) => { releaseSave = resolve })
    await page.route('**/api/admin/news', async (route) => {
      if (route.request().method() === 'POST') await saveGate
      await route.continue()
    })
    const saving = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/api/admin/news'))
    await page.getByRole('button', { name: /Spara inlägg/i }).click()
    await saving
    try {
      await expect(fileInput).toBeDisabled()
      await expect(page.getByRole('button', { name: /Skapa AI-bild/i })).toBeDisabled()
      await expect(page.getByRole('button', { name: /\+ Nytt inlägg/i })).toBeDisabled()
    } finally {
      releaseSave()
    }
    await expect(page.getByText(uniqueTitle)).toBeVisible({ timeout: 15000 })

    // Reload /admin/news and assert actual decoded image dimensions > 0
    await page.reload({ waitUntil: 'networkidle' })
    const postCard = page.locator('.stage-card', { hasText: uniqueTitle }).first()
    await expect(postCard).toBeVisible()
    const adminImg = postCard.locator('img').first()
    await expect(adminImg).toBeVisible()

    const adminImgState = await adminImg.evaluate(async (img: HTMLImageElement) => {
      if (!img.complete) {
        await new Promise((r) => {
          img.addEventListener('load', r, { once: true })
          img.addEventListener('error', r, { once: true })
          setTimeout(r, 5000)
        })
      }
      return {
        src: img.currentSrc || img.src,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      }
    })
    expect(adminImgState.src).toContain('/api/e2e-media/')
    expect(adminImgState.src).not.toContain('/_ipx/')
    expect(adminImgState.complete).toBe(true)
    expect(adminImgState.naturalWidth).toBeGreaterThan(0)
    expect(adminImgState.naturalHeight).toBeGreaterThan(0)

    const imageResponse = await request.get(adminImgState.src)
    expect(imageResponse.status()).toBe(200)
    expect(imageResponse.headers()['content-type']).toMatch(/^image\//)
    const decoded = await sharp(await imageResponse.body()).raw().toBuffer({ resolveWithObject: true })
    expect(decoded.info.width / decoded.info.height).toBeCloseTo(4 / 3, 1)
    expect(decoded.data[0]).toBeGreaterThan(decoded.data[2]!)
    // Reopen editor and verify persisted image renders inside editor preview
    await postCard.getByRole('button', { name: /Redigera/i }).click()
    const editorImg = page.getByAltText('Förhandsvisning av omslagsbild')
    await editorImg.evaluate((img: HTMLImageElement) => img.decode())
    await expect(editorImg).toBeVisible()
    const editorDims = await editorImg.evaluate((img: HTMLImageElement) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    }))
    expect(editorDims.complete).toBe(true)
    expect(editorDims.naturalWidth).toBeGreaterThan(0)
    expect(editorDims.naturalHeight).toBeGreaterThan(0)

    // Navigate to public /news and verify persisted image renders with HTTP 200 & naturalWidth > 0
    await page.goto('/news', { waitUntil: 'networkidle' })
    const publicCard = page.locator('article, .stage-card', { hasText: uniqueTitle }).first()
    await expect(publicCard).toBeVisible()
    const publicImg = publicCard.locator('img').first()
    await publicImg.scrollIntoViewIfNeeded()
    const publicDims = await publicImg.evaluate(async (img: HTMLImageElement) => {
      if (!img.complete) {
        await new Promise((r) => {
          img.addEventListener('load', r, { once: true })
          img.addEventListener('error', r, { once: true })
          setTimeout(r, 5000)
        })
      }
      return {
        src: img.currentSrc || img.src,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
      }
    })
    expect(publicDims.src).toContain('/api/e2e-media/')
    expect(publicDims.complete).toBe(true)
    expect(publicDims.naturalWidth).toBeGreaterThan(0)
    expect(publicDims.naturalHeight).toBeGreaterThan(0)

    expect(imageResponses.some(r => r.url.includes('/api/e2e-media/') && r.status === 200)).toBe(true)
    expect(imageResponses.filter(r => r.url.includes('/api/e2e-media/') && r.status >= 400)).toEqual([])
    // Verify static site assets STILL use IPX optimization on home page with HTTP 200
    imageResponses.length = 0
    await page.goto('/', { waitUntil: 'networkidle' })
    const ipxOk = imageResponses.filter((r) => r.url.includes('/_ipx/') && r.status === 200)
    expect(ipxOk.length).toBeGreaterThan(0)
    const e2eMediaFailed = imageResponses.filter((r) => r.url.includes('/api/e2e-media/') && r.status >= 400)
    expect(e2eMediaFailed).toEqual([])

    // Cleanup created news post
    const newsRes = await request.get('/api/admin/news')
    const newsItems = await newsRes.json()
    const created = (newsItems || []).find((n: { titleSv?: string }) => n.titleSv === uniqueTitle)
    expect(created?.id).toBeTruthy()
    expect((await request.delete('/api/admin/news', { data: { id: created.id } })).ok()).toBeTruthy()
  })

  test('F32B1-03 Browser: BatchUploadModal retains successful upload URL on gallery save failure and retries without duplicate upload or duplicate gallery entry', async ({ page, request }) => {
    await installProductionBlobGuardAsync(page)

    let uploadCalls = 0
    let galleryCalls = 0
    let failSecondGallerySaveOnce = true
    const createdGalleryIds: string[] = []

    await page.route('**/api/admin/upload', async (route) => {
      uploadCalls += 1
      await route.continue()
    })
    await page.route('**/api/admin/gallery', async (route) => {
      if (route.request().method() === 'POST') {
        galleryCalls += 1
        if (galleryCalls === 2 && failSecondGallerySaveOnce) {
          failSecondGallerySaveOnce = false
          // Commit first, then lose the acknowledgement. A retry must return the same row.
          const committed = await route.fetch()
          expect(committed.ok()).toBeTruthy()
          createdGalleryIds.push((await committed.json()).id)
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ statusCode: 503, message: 'Tillfälligt databasfel vid gallerisparande' }),
          })
          return
        }
        const resp = await route.fetch()
        const json = await resp.json().catch(() => null)
        if (json?.id) createdGalleryIds.push(json.id)
        await route.fulfill({ response: resp })
        return
      }
      await route.continue()
    })

    await page.goto('/admin/gallery', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /Batch-uppladdning/i }).click()

    const dialog = page.getByRole('dialog', { name: /Massuppladdning av foton/i })
    await expect(dialog).toBeVisible()

    // Select 2 distinct files (unique per test run so duplicate-media modal is not triggered)
    const batchOneJpeg = await createUniqueJpegFixture({
      width: 120,
      height: 90,
      background: { r: 175, g: 110, b: 45 },
      label: 'p32c-batch-one',
    })
    const batchTwoJpeg = await createUniqueJpegFixture({
      width: 100,
      height: 100,
      background: { r: 50, g: 120, b: 165 },
      label: 'p32c-batch-two',
    })
    const batchInput = dialog.locator('input[type="file"][multiple]')
    await batchInput.setInputFiles([
      { name: 'batch-one.jpg', mimeType: 'image/jpeg', buffer: batchOneJpeg },
      { name: 'batch-two.jpg', mimeType: 'image/jpeg', buffer: batchTwoJpeg },
    ])

    await dialog.getByRole('button', { name: /Starta uppladdning/i }).click()

    // Item 1 succeeds, Item 2 uploaded but gallery POST failed -> cached URL indicator visible
    await expect(dialog.getByText(/bild uppladdad — sparas vid omförsök/i)).toBeVisible({ timeout: 15000 })
    expect(uploadCalls).toBe(2)
    expect(galleryCalls).toBe(2)

    // Retry unfinished item -> MUST NOT re-upload (uploadCalls stays 2!), completes gallery save!
    await dialog.getByRole('button', { name: /Försök igen \(1 kvar\)/i }).click()
    await expect(dialog.getByText(/Uppladdningskö \(2 av 2 klara/i)).toBeVisible({ timeout: 15000 })
    expect(uploadCalls).toBe(2)
    expect(galleryCalls).toBe(3)

    expect(createdGalleryIds).toHaveLength(3)
    expect(createdGalleryIds[2]).toBe(createdGalleryIds[1])
    expect(new Set(createdGalleryIds).size).toBe(2)
    // Cleanup created gallery items
    for (const id of new Set(createdGalleryIds)) {
      expect((await request.delete('/api/admin/gallery', { data: { id } })).ok()).toBeTruthy()
    }
  })

  test('Section 3A Browser: GigPosterModal preserves draft & uploaded poster on 409 conflict and verifies saveAsOfficialPoster + publishStory independently', async ({ page, request }) => {
    await installProductionBlobGuardAsync(page)

    const venue = 'Phase 3.2C Test Club ' + Date.now()
    const created = await request.post('/api/admin/gigs', {
      data: { venue, city: 'Ängelholm', date: new Date(Date.now() + 14 * 86_400_000).toISOString(), status: 'upcoming' },
    })
    expect(created.ok()).toBeTruthy()
    const { id: targetGigId } = await created.json()
    expect(targetGigId).toBeTruthy()
    const posterBtn = page.locator('tr:visible, .stage-card:visible:not(:has(table))').filter({ hasText: venue }).getByRole('button', { name: /Affisch/i })
    let uploadCalls = 0
    let posterSaveCalls = 0
    let broadcastCalls = 0
    let failFirstPosterWith409 = true
    let failFirstBroadcast = true

    await page.route('**/api/admin/upload', async (route) => {
      uploadCalls += 1
      await route.continue()
    })
    await page.route('**/api/admin/gigs/poster', async (route) => {
      posterSaveCalls += 1
      if (failFirstPosterWith409) {
        failFirstPosterWith409 = false
        const data = route.request().postDataJSON()
        expect(data.gigId).toBe(targetGigId)
        const competing = await request.post('/api/admin/gigs/poster', { data: { ...data, posterUrl: '/images/competing.png' } })
        expect(competing.ok()).toBeTruthy()
      }
      await route.continue()
    })
    await page.route('**/api/admin/social/broadcast', async (route) => {
      broadcastCalls += 1
      if (failFirstBroadcast) {
        failFirstBroadcast = false
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ statusCode: 503, message: 'Facebook API tillfälligt otillgängligt' }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, social: { success: true, message: 'OK' } }),
      })
    })

    await page.goto('/admin/gigs', { waitUntil: 'networkidle' })
    await posterBtn.click()

    const dialog = page.getByRole('dialog', { name: /Vintage Gig-affisch Studio/i })
    await expect(dialog).toBeVisible()

    // Edit poster headline to verify administrator edits survive 409 conflict
    const headlineInput = dialog.locator('input[placeholder*="LIVE PÅ"]').first()
    await headlineInput.fill('BLUES CONFLICT DRAFT')

    // 1. Trigger 409 conflict on saveAsOfficialPoster
    await dialog.getByRole('button', { name: /Spara som officiell affisch/i }).click()
    const conflictAlert = dialog.getByRole('alert')
    await expect(conflictAlert).toBeVisible({ timeout: 15000 })
    await expect(conflictAlert).toContainText(/En annan administratör har uppdaterat spelningen/i)
    await expect(headlineInput).toHaveValue('BLUES CONFLICT DRAFT')
    expect(uploadCalls).toBe(1)
    expect(posterSaveCalls).toBe(1)

    await page.route('**/api/gigs', route => route.fulfill({ status: 400, json: { message: 'Testfel' } }), { times: 1 })
    const refresh = page.waitForResponse(response => response.url().endsWith('/api/gigs') && response.status() === 400)
    await dialog.getByRole('button', { name: /Ladda senaste spelningen/i }).click()
    await refresh
    await expect(conflictAlert).toBeVisible()
    await expect(headlineInput).toHaveValue('BLUES CONFLICT DRAFT')

    // 2. Explicit overwrite choice reuses cached uploaded poster (ZERO second upload!)
    await dialog.getByRole('button', { name: /Spara min affisch ändå/i }).click()
    await expect(dialog.getByText(/Sparad som officiell affisch/i)).toBeVisible({ timeout: 15000 })
    expect(uploadCalls).toBe(1)
    expect(posterSaveCalls).toBe(2)

    // A second real conflict exercises the successful refresh path separately.
    failFirstPosterWith409 = true
    await dialog.getByRole('button', { name: /Spara som officiell affisch/i }).click()
    await expect(conflictAlert).toBeVisible()
    await dialog.getByRole('button', { name: /Ladda senaste spelningen/i }).click()
    await expect(dialog.getByText(/Senaste versionen av spelningen är inläst/i)).toBeVisible()
    await expect(headlineInput).toHaveValue('BLUES CONFLICT DRAFT')
    await dialog.getByRole('button', { name: /Spara som officiell affisch/i }).click()
    await expect(dialog.getByText(/Sparad som officiell affisch/i)).toBeVisible()
    expect(uploadCalls).toBe(1)
    expect(posterSaveCalls).toBe(4)

    // 3. Independent publishStory: first broadcast fails -> retry reuses cached Story upload (only 1 story upload!)
    await dialog.getByRole('button', { name: /Publicera Story/i }).click()
    await expect(dialog.getByText(/Facebook API tillfälligt otillgängligt/i)).toBeVisible({ timeout: 15000 })
    expect(uploadCalls).toBe(2)
    expect(broadcastCalls).toBe(1)

    await dialog.getByRole('button', { name: /Publicera Story/i }).click()
    await expect(dialog.getByText(/Publicerad som 24h Story/i)).toBeVisible({ timeout: 15000 })
    expect(uploadCalls).toBe(2)
    expect(broadcastCalls).toBe(2)

    if (targetGigId) {
      expect((await request.delete('/api/admin/gigs', { data: { id: targetGigId } })).ok()).toBeTruthy()
    }
  })

  test('Audio selection B wins when upload A completes last', async ({ page }) => {
    await installProductionBlobGuardAsync(page)
    await page.goto('/admin/songs', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Ny låt/i }).click()
    await page.route('**/audio-*.mp3', route => route.fulfill({ status: 204 }))
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    await page.route('**/api/admin/upload', async (route) => {
      const first = ++calls === 1
      if (first) await gate
      await route.fulfill({ json: { success: true, url: first ? '/audio-a.mp3' : '/audio-b.mp3' } })
    })
    const input = page.locator('input[accept^="audio/"]')
    const field = page.getByPlaceholder(/min-lat\.mp3/)
    const firstStarted = page.waitForRequest('**/api/admin/upload')
    await input.setInputFiles({ name: 'a.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('audio-a') })
    await firstStarted
    await input.setInputFiles({ name: 'b.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('audio-b') })
    await expect(field).toHaveValue('/audio-b.mp3')
    const done = page.waitForResponse('**/api/admin/upload')
    release()
    await (await done).finished()
    await page.waitForLoadState('networkidle')
    await expect(field).toHaveValue('/audio-b.mp3')
    expect(calls).toBe(2)
  })

  test('Section 3D Browser: Mobile 412x915 & Desktop responsive layout, overflow, and modal accessibility checks', async ({ page, request }) => {
    const venue = 'Phase 3.2C Test Club ' + Date.now()
    const created = await request.post('/api/admin/gigs', {
      data: { venue, city: 'Ängelholm', date: new Date(Date.now() + 14 * 86_400_000).toISOString(), status: 'upcoming' },
    })
    expect(created.ok()).toBeTruthy()
    const { id: targetGigId } = await created.json()
    expect(targetGigId).toBeTruthy()
    const posterBtn = page.locator('tr:visible, .stage-card:visible:not(:has(table))').filter({ hasText: venue }).getByRole('button', { name: /Affisch/i })

    await installProductionBlobGuardAsync(page)

    for (const vp of [
      { name: 'mobile-412x915', width: 412, height: 915 },
      { name: 'desktop-1366x768', width: 1366, height: 768 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height })

      // 1. Gallery + BatchUploadModal at 412x915 and 1366x768
      await page.goto('/admin/gallery', { waitUntil: 'networkidle' })
      const galOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(galOverflow, `${vp.name} /admin/gallery horizontal overflow`).toBeLessThanOrEqual(2)

      await page.getByRole('button', { name: /Batch-uppladdning/i }).click()
      const batchDialog = page.getByRole('dialog', { name: /Massuppladdning av foton/i })
      await expect(batchDialog).toBeVisible()
      await expect(batchDialog).toHaveAttribute('aria-modal', 'true')
      await page.keyboard.press('Shift+Tab')
      await expect.poll(() => batchDialog.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await expect(batchDialog.getByRole('button', { name: /Stäng batch-uppladdning/i })).toBeVisible()

      const batchModalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(batchModalOverflow, `${vp.name} BatchUploadModal horizontal overflow`).toBeLessThanOrEqual(2)
      await batchDialog.getByRole('button', { name: /Stäng batch-uppladdning/i }).click()
      await expect(batchDialog).toBeHidden()

      // 2. Gigs + GigPosterModal at 412x915 and 1366x768
      await page.goto('/admin/gigs', { waitUntil: 'networkidle' })
      await posterBtn.click()
      const posterDialog = page.getByRole('dialog', { name: /Vintage Gig-affisch Studio/i })
      await expect(posterDialog).toBeVisible()
      await expect(posterDialog).toHaveAttribute('aria-modal', 'true')
      await page.keyboard.press('Shift+Tab')
      await expect.poll(() => posterDialog.evaluate(el => el.contains(document.activeElement))).toBe(true)
      await expect(posterDialog.getByRole('button', { name: /Stäng affischstudio/i })).toBeVisible()
      const posterModalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(posterModalOverflow, `${vp.name} GigPosterModal horizontal overflow`).toBeLessThanOrEqual(2)
      await page.keyboard.press('Escape')
      await expect(posterDialog).toBeHidden()
    }
    expect((await request.delete('/api/admin/gigs', { data: { id: targetGigId } })).ok()).toBeTruthy()
  })

  test('Duplicate-media regression: selecting an already-registered image opens DuplicateImageModal and handles cancel, reuse existing, and upload anyway', async ({ page, request }) => {
    await installProductionBlobGuardAsync(page)

    const duplicateJpeg = await createUniqueJpegFixture({
      width: 120,
      height: 90,
      background: { r: 170, g: 105, b: 40 },
      label: 'p32c-duplicate-regression',
    })
    const registeredName = `dup-reg-${Date.now()}.jpg`
    const seedRes = await request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: registeredName,
          mimeType: 'image/jpeg',
          buffer: duplicateJpeg,
        },
        uploadOperationId: `op-p32c-dup-seed-${Date.now()}`,
      },
    })
    expect(seedRes.status()).toBe(200)
    const seedJson = await seedRes.json()
    expect(seedJson.url).toMatch(/^\/api\/e2e-media\//)

    let uploadRequests = 0
    await page.route('**/api/admin/upload', async (route) => {
      uploadRequests += 1
      await route.continue()
    })

    await page.goto('/admin/news', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: /\+ Nytt inlägg/i }).click()

    const fileInput = page.locator('input[type="file"][accept="image/*"]').first()
    const coverUrlInput = page.locator('input[placeholder*="/media/..."]').first()
    const dupDialog = page.getByRole('dialog', { name: /Bilden finns redan i mediebiblioteket\./i })

    // 1. Selecting the same image triggers DuplicateImageModal; Cancel leaves cover untouched
    await fileInput.setInputFiles({
      name: 'reupload-attempt.jpg',
      mimeType: 'image/jpeg',
      buffer: duplicateJpeg,
    })
    await expect(dupDialog).toBeVisible({ timeout: 10000 })
    await expect(dupDialog).toContainText(registeredName)
    await expect(dupDialog.getByRole('button', { name: 'Använd befintlig bild' })).toBeVisible()
    await expect(dupDialog.getByRole('button', { name: 'Ladda upp ändå' })).toBeVisible()
    await dupDialog.locator('footer').getByRole('button', { name: 'Avbryt', exact: true }).click()
    await expect(dupDialog).toBeHidden()
    await expect(coverUrlInput).toHaveValue('')
    expect(uploadRequests).toBe(0)

    // 2. Re-selecting and choosing "Använd befintlig bild" reuses the registered URL without uploading
    await fileInput.setInputFiles({
      name: 'reupload-reuse.jpg',
      mimeType: 'image/jpeg',
      buffer: duplicateJpeg,
    })
    await expect(dupDialog).toBeVisible({ timeout: 10000 })
    await dupDialog.getByRole('button', { name: 'Använd befintlig bild' }).click()
    await expect(dupDialog).toBeHidden()
    await expect(coverUrlInput).toHaveValue(seedJson.url)
    expect(uploadRequests).toBe(0)

    // 3. Re-selecting and choosing "Ladda upp ändå" prepares a local preview draft (blob: URL)
    await fileInput.setInputFiles({
      name: 'reupload-anyway.jpg',
      mimeType: 'image/jpeg',
      buffer: duplicateJpeg,
    })
    await expect(dupDialog).toBeVisible({ timeout: 10000 })
    await dupDialog.getByRole('button', { name: 'Ladda upp ändå' }).click()
    await expect(dupDialog).toBeHidden()
    const preview = page.getByAltText('Förhandsvisning av omslagsbild')
    await expect(preview).toBeVisible({ timeout: 10000 })
    await expect(preview).toHaveAttribute('src', /^blob:/)
  })
})
