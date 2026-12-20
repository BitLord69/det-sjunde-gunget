import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { test, expect } from '@playwright/test'
import { installProductionBlobGuardAsync } from '../helpers/resource-guard'

const PUBLIC_UPLOADS_DIR = path.resolve(process.cwd(), 'public/media/uploads')

let syntheticJpegBytes: Buffer
let publicUploadsBefore: string[] = []

function extractMultipartField(rawBody: Buffer | null, fieldName: string): string | null {
  if (!rawBody) return null
  const text = rawBody.toString('latin1')
  const marker = `name="${fieldName}"`
  const idx = text.indexOf(marker)
  if (idx === -1) return null
  const start = text.indexOf('\r\n\r\n', idx)
  if (start === -1) return null
  const end = text.indexOf('\r\n--', start + 4)
  if (end === -1) return null
  return text.slice(start + 4, end).trim()
}

test.describe('Phase 3.2B.1 — Isolated Browser, SDK, HTTP & Retry Upload Reliability', () => {
  test.beforeAll(async () => {
    publicUploadsBefore = (await fs.readdir(PUBLIC_UPLOADS_DIR).catch(() => [])).sort()
    syntheticJpegBytes = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 160, g: 95, b: 40 } },
    })
      .jpeg({ quality: 85 })
      .toBuffer()
  })

  test.afterAll(async () => {
    const publicUploadsAfter = (await fs.readdir(PUBLIC_UPLOADS_DIR).catch(() => [])).sort()
    expect(publicUploadsAfter).toEqual(publicUploadsBefore)
  })

  test('F32B-01 & F32B-03 HTTP: capabilities auth/mode and typed upload HTTP error responses', async ({ request, playwright, baseURL }) => {
    // 1. Unauthenticated capabilities request -> HTTP 401 (explicitly clear inherited admin storageState)
    const unauthContext = await playwright.request.newContext({
      baseURL: baseURL || 'http://127.0.0.1:3000',
      storageState: { cookies: [], origins: [] },
    })
    try {
      const unauthCap = await unauthContext.get('/api/admin/upload-capabilities')
      expect(unauthCap.status()).toBe(401)
    } finally {
      await unauthContext.dispose()
    }

    // 2. Authenticated capabilities request in isolated E2E -> 200 server_local
    const authCap = await request.get('/api/admin/upload-capabilities')
    expect(authCap.status()).toBe(200)
    const capJson = await authCap.json()
    expect(capJson).toMatchObject({
      mode: 'server_local',
      directUploadEnabled: false,
      localFallbackAllowed: true,
      reason: 'e2e_local_storage',
    })

    // 3a. Non-image bytes disguised as .jpg -> HTTP 415 (UNSUPPORTED_IMAGE_FORMAT, non-retryable)
    const disguisedRes = await request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: 'disguised.jpg',
          mimeType: 'image/jpeg',
          buffer: Buffer.from('not-a-real-jpeg-image'),
        },
        uploadOperationId: 'op-e2e-disguised-415-check',
      },
    })
    expect(disguisedRes.status()).toBe(415)
    const disguisedBody = await disguisedRes.json()
    expect(disguisedBody?.data?.retryable).toBe(false)
    expect(disguisedBody?.data?.outcome).toBe('definite_failure')

    // 3b. Valid JPEG magic header with truncated/corrupt body -> HTTP 422 (IMAGE_DECODE_FAILED, non-retryable)
    const corruptRes = await request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: 'corrupt.jpg',
          mimeType: 'image/jpeg',
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01]),
        },
        uploadOperationId: 'op-e2e-corrupt-422-check',
      },
    })
    expect(corruptRes.status()).toBe(422)
    const corruptBody = await corruptRes.json()
    expect(corruptBody?.data?.retryable).toBe(false)
    expect(corruptBody?.data?.outcome).toBe('definite_failure')

    // 4. Real persisted isolated upload -> 200 + retrievable bytes + idempotent retry reuses object
    const opId = `op-e2e-http-admin-${Date.now()}`
    const okRes1 = await request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: 'admin-http.jpg',
          mimeType: 'image/jpeg',
          buffer: syntheticJpegBytes,
        },
        uploadOperationId: opId,
      },
    })
    expect(okRes1.status()).toBe(200)
    const okJson1 = await okRes1.json()
    expect(okJson1.success).toBe(true)
    expect(okJson1.url).toMatch(/^\/api\/e2e-media\//)
    expect(okJson1.reusedExisting).toBe(false)

    // Verify uploaded file is actually retrievable over HTTP
    const imgGet = await request.get(okJson1.url)
    expect(imgGet.status()).toBe(200)
    const retrievedBytes = await imgGet.body()
    expect(retrievedBytes.byteLength).toBe(syntheticJpegBytes.byteLength)

    // Retry with same uploadOperationId -> idempotent reuse
    const okRes2 = await request.post('/api/admin/upload', {
      multipart: {
        file: {
          name: 'admin-http.jpg',
          mimeType: 'image/jpeg',
          buffer: syntheticJpegBytes,
        },
        uploadOperationId: opId,
      },
    })
    expect(okRes2.status()).toBe(200)
    const okJson2 = await okRes2.json()
    expect(okJson2.url).toBe(okJson1.url)
    expect(okJson2.reusedExisting).toBe(true)
  })

  test('F32B-01 & F32B-02 Browser: Admin upload uses capabilities, never falls back on direct_blob SDK failure, and preserves uploadOperationId across 503 retry', async ({ page }) => {
    await installProductionBlobGuardAsync(page)

    const capCalls: number[] = []
    const blobCalls: number[] = []
    const uploadOpIds: string[] = []
    let failFirstUpload = true

    await page.route('**/api/admin/upload-capabilities', async (route) => {
      capCalls.push(Date.now())
      await route.continue()
    })
    await page.route('**/api/admin/blob-upload', async (route) => {
      blobCalls.push(Date.now())
      await route.continue()
    })
    await page.route('**/api/admin/upload', async (route) => {
      const opId = extractMultipartField(route.request().postDataBuffer(), 'uploadOperationId')
      if (opId) uploadOpIds.push(opId)
      if (failFirstUpload) {
        failFirstUpload = false
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 503,
            message: 'Tillfälligt databasfel vid uppladdning.',
            data: { code: 'REGISTRY_PERSISTENCE_ERROR', retryable: true, outcome: 'uncertain_completion' },
          }),
        })
        return
      }
      await route.continue()
    })

    await page.goto('/admin/profile', { waitUntil: 'networkidle' })
    const fileInput = page.locator('input[type="file"][accept*="image"]').first()
    await expect(fileInput).toBeAttached()

    // Write a real temp file on disk so both attempts preserve identical name, size, and lastModified (DEFECT-4)
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-e2e-retry-'))
    const retryFilePath = path.join(tmpDir, 'retry-profile.jpg')
    await fs.writeFile(retryFilePath, syntheticJpegBytes)
    try {
      // First attempt -> simulated 503 retryable failure
      await fileInput.setInputFiles(retryFilePath)
      await expect.poll(() => uploadOpIds.length, { timeout: 10_000 }).toBe(1)

      // Second attempt (user retries selecting the exact same file) -> succeeds and MUST reuse exact uploadOperationId!
      await fileInput.setInputFiles(retryFilePath)
      await expect.poll(() => uploadOpIds.length, { timeout: 10_000 }).toBe(2)

      expect(capCalls.length).toBeGreaterThanOrEqual(2)
      expect(blobCalls.length).toBe(0)
      expect(uploadOpIds[0]).toMatch(/^up-/)
      expect(uploadOpIds[1]).toBe(uploadOpIds[0])
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }

    // Now simulate configured direct_blob where /api/admin/blob-upload returns 501 (real installed SDK discards 501)
    // and assert /api/admin/upload is NEVER called!
    const uploadCallsBeforeDirectFail = uploadOpIds.length
    await page.unroute('**/api/admin/upload-capabilities')
    await page.route('**/api/admin/upload-capabilities', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mode: 'direct_blob',
          directUploadEnabled: true,
          localFallbackAllowed: false,
          reason: 'vercel_blob_configured',
        }),
      })
    })
    await page.unroute('**/api/admin/blob-upload')
    let directBlobAttempts = 0
    await page.route('**/api/admin/blob-upload', async (route) => {
      directBlobAttempts += 1
      await route.fulfill({
        status: 501,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 501,
          message: 'Blob not configured',
          data: { code: 'BLOB_NOT_CONFIGURED' },
        }),
      })
    })

    await fileInput.setInputFiles({
      name: 'no-fallback-direct.jpg',
      mimeType: 'image/jpeg',
      buffer: syntheticJpegBytes,
    })
    await expect.poll(() => directBlobAttempts, { timeout: 10_000 }).toBe(1)
    await page.waitForTimeout(400)
    expect(uploadOpIds.length).toBe(uploadCallsBeforeDirectFail)
  })

  test('F32B-02 & F32B-05 Browser: FanPhotoUploadModal submits stable uploadOperationId and reuses it across 503 retry', async ({ page }) => {
    await installProductionBlobGuardAsync(page)

    const fanOpIds: string[] = []
    let failFirstFanUpload = true

    await page.route('**/api/fan-central/upload', async (route) => {
      const opId = extractMultipartField(route.request().postDataBuffer(), 'uploadOperationId')
      if (opId) fanOpIds.push(opId)
      if (failFirstFanUpload) {
        failFirstFanUpload = false
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 503,
            message: 'Bilden laddades upp men kunde inte sparas i databasen just nu. Försök igen.',
            data: { code: 'REGISTRY_PERSISTENCE_ERROR', retryable: true, outcome: 'uncertain_completion' },
          }),
        })
        return
      }
      await route.continue()
    })

    await page.goto('/fancentral', { waitUntil: 'networkidle' })
    // Open Fan Photo Upload Modal ("📌 Nåla upp...")
    const openBtn = page.locator('button:has-text("📌")').first()
    await openBtn.click()

    const modal = page.locator('dialog.modal-open')
    await expect(modal).toBeVisible()

    await modal.locator('input[type="file"]').setInputFiles({
      name: 'fan-retry-test.jpg',
      mimeType: 'image/jpeg',
      buffer: syntheticJpegBytes,
    })
    await modal.locator('input[type="email"]').fill('e2e-fan-retry@example.com')
    await modal.locator('input[type="checkbox"]').check()

    // 1st click -> hits simulated 503
    const submitBtn = modal.locator('button[type="submit"]')
    await submitBtn.click()
    await expect.poll(() => fanOpIds.length, { timeout: 10_000 }).toBe(1)
    await expect(modal.locator('.text-error')).toBeVisible()

    // 2nd click (user retry without changing file/email) -> MUST reuse exact same uploadOperationId and succeed!
    await submitBtn.click()
    await expect.poll(() => fanOpIds.length, { timeout: 10_000 }).toBe(2)
    expect(fanOpIds[0]).toMatch(/^fan-/)
    expect(fanOpIds[1]).toBe(fanOpIds[0])

    // Success screen displayed
    await expect(modal.getByText(/🎉/)).toBeVisible({ timeout: 10_000 })
  })
})
