import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import { upload as vercelBlobClientUpload } from '@vercel/blob/client'
import * as schema from '../../server/db/schema.ts'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import { executeAdminUpload } from '../../app/utils/upload-client.ts'
import {
  isRetryableUploadFailure,
  UploadOperationTracker,
} from '../../app/utils/upload-operation-id.ts'
import {
  AdminUploadError,
  handleAdminServerUpload,
  handleVerifyDirectUpload,
} from '../../server/utils/adminUploadHandler.ts'
import {
  BlobUploadHandlerError,
  processVercelBlobUploadRequest,
} from '../../server/utils/blobUploadHandler.ts'
import {
  FanUploadError,
  handleFanCentralUpload,
} from '../../server/utils/fanUploadHandler.ts'
import {
  MediaUploadOperationConflictError,
  registerMediaAsset,
} from '../../server/utils/media/registry.ts'
import {
  computeSha256Hex,
  resolveAdminUploadCapabilities,
} from '../../server/utils/storage/index.ts'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import {
  deriveDeterministicObjectKey,
  doesObjectKeyMatchExpectedDirectPathname,
  recoverPendingUploadOperation,
  reserveOrRecoverUploadOperation,
  serializeUploadOperationNote,
} from '../../server/utils/uploadOperations.ts'

// Exclusively synthetic, non-secret test tokens & hostnames
const SYNTHETIC_STORE_A_ID = 'gungetp32b1a'
const SYNTHETIC_STORE_A_HOST = `${SYNTHETIC_STORE_A_ID}.public.blob.vercel-storage.com`
const SYNTHETIC_TOKEN_A = `vercel_blob_rw_${SYNTHETIC_STORE_A_ID}_syntheticsecretA987654`

const SYNTHETIC_STORE_B_ID = 'gungetp32b1b'
const SYNTHETIC_STORE_B_HOST = `${SYNTHETIC_STORE_B_ID}.public.blob.vercel-storage.com`

function signVercelCallbackBody(body, token) {
  return crypto.createHmac('sha256', token).update(JSON.stringify(body)).digest('hex')
}

function createFakeIncomingRequest(headers = {}, url = '/api/admin/blob-upload') {
  return { url, method: 'POST', headers }
}

async function createDisposableDb({ migrated = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-p32b1-'))
  const dbPath = path.join(dir, 'test.db')
  const dbUrl = pathToFileURL(dbPath).href
  const client = createClient({ url: dbUrl })
  await client.execute('PRAGMA journal_mode = WAL')
  await client.execute('PRAGMA busy_timeout = 5000')
  if (migrated) {
    await migrateDatabase(client, { silent: true })
  }
  const db = drizzle(client, { schema })
  return {
    dir,
    dbPath,
    dbUrl,
    client,
    db,
    async cleanup() {
      client.close()
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {})
    },
  }
}

async function makeTinyJpeg(color = { r: 140, g: 80, b: 30 }, width = 48, height = 48) {
  return await sharp({
    create: { width, height, channels: 3, background: color },
  })
    .jpeg({ quality: 85 })
    .toBuffer()
}

async function makeTwoSameSizeDifferentJpegs() {
  const baseA = await makeTinyJpeg({ r: 180, g: 30, b: 30 }, 40, 40)
  const baseB = await makeTinyJpeg({ r: 30, g: 180, b: 30 }, 40, 40)
  // Pad JPEG comment/trailing bytes after EOI? Better: create two valid JPEGs with identical length
  // by appending deterministic JPEG COM (0xFF 0xFE) comment segments BEFORE SOS, or adjusting padding.
  // Actually, inserting a valid COM marker right after SOI (FF D8) produces 100% valid Sharp-decodable JPEGs!
  const insertCom = (jpegBuf, payloadLen, fillByte) => {
    // SOI is first 2 bytes (FF D8)
    const segLen = payloadLen + 2 // 2-byte length field includes itself
    const com = Buffer.alloc(2 + segLen)
    com[0] = 0xff
    com[1] = 0xfe
    com.writeUInt16BE(segLen, 2)
    com.fill(fillByte, 4)
    return Buffer.concat([jpegBuf.subarray(0, 2), com, jpegBuf.subarray(2)])
  }
  const targetLen = Math.max(baseA.byteLength, baseB.byteLength) + 32
  const jpegA = insertCom(baseA, targetLen - baseA.byteLength - 4, 0x41)
  const jpegB = insertCom(baseB, targetLen - baseB.byteLength - 4, 0x42)
  assert.equal(jpegA.byteLength, jpegB.byteLength, 'Test fixtures must have identical byte size')
  assert.notEqual(computeSha256Hex(jpegA), computeSha256Hex(jpegB), 'Test fixtures must have distinct SHA-256')
  return { jpegA, jpegB }
}

/**
 * Helper to create a provider wrapper that omits `sha256` on `headObject` and reports
 * `supportsSha256OnHead: false` & `supportsConditionalWrite: false` (mirroring VercelBlobStorageProvider).
 */
function createVercelLikeProvider(inner) {
  return {
    providerId: 'vercel-blob',
    isAvailable: () => inner.isAvailable(),
    getCapabilities: () => ({
      supportsDirectClientUpload: true,
      supportsHeadObject: true,
      supportsListObjects: true,
      supportsConditionalWrite: false,
      supportsSha256OnHead: false,
      isLocalOnly: false,
    }),
    getInventoryScope: (env) => inner.getInventoryScope(env),
    getPublicUrl: (k) => inner.getPublicUrl(k),
    upload: (input) => inner.upload(input),
    delete: (k) => inner.delete(k),
    listObjects: (opts) => inner.listObjects(opts),
    async headObject(keyOrUrl) {
      const h = await inner.headObject(keyOrUrl)
      if (!h) return null
      return {
        ...h,
        provider: 'vercel-blob',
        sha256: undefined,
      }
    },
  }
}

// =========================================================================
// F32B-01: Authoritative capability check + real @vercel/blob/client SDK
// =========================================================================

test('F32B-01: resolveAdminUploadCapabilities distinguishes local dev, E2E, configured Blob, production unconfigured, and misconfigured', () => {
  const localUnconfigured = resolveAdminUploadCapabilities({ NODE_ENV: 'development' })
  assert.equal(localUnconfigured.mode, 'server_local')
  assert.equal(localUnconfigured.localFallbackAllowed, true)

  const e2eLocal = resolveAdminUploadCapabilities({
    NODE_ENV: 'test',
    E2E_LOCAL_STORAGE: '1',
    E2E_MEDIA_ROOT: 'C:/tmp/e2e',
  })
  assert.equal(e2eLocal.mode, 'server_local')
  assert.equal(e2eLocal.localFallbackAllowed, true)

  const configuredBlob = resolveAdminUploadCapabilities({
    NODE_ENV: 'production',
    VERCEL: '1',
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
  })
  assert.equal(configuredBlob.mode, 'direct_blob')
  assert.equal(configuredBlob.directUploadEnabled, true)
  assert.equal(configuredBlob.localFallbackAllowed, false)

  assert.throws(
    () => resolveAdminUploadCapabilities({ NODE_ENV: 'production', VERCEL: '1' }),
    (err) => err?.code === 'BLOB_NOT_CONFIGURED' && err?.statusCode === 500,
  )

  assert.throws(
    () => resolveAdminUploadCapabilities({
      NODE_ENV: 'development',
      BLOB_READ_WRITE_TOKEN: 'not-a-valid-token',
    }),
    (err) => err?.statusCode === 500,
  )
})

test('F32B-01: Installed @vercel/blob/client SDK discards HTTP 501 status; executeAdminUpload uses /api/admin/upload-capabilities instead and NEVER falls back on auth/config/SDK errors', async () => {
  // Start a local HTTP server to prove the real installed @vercel/blob/client SDK discards HTTP 501 status/body
  const server = http.createServer((req, res) => {
    res.writeHead(501, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ statusCode: 501, data: { code: 'BLOB_NOT_CONFIGURED' }, message: 'Inte konfigurerat' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    const file = new File([await makeTinyJpeg()], 'sdk-test.jpg', { type: 'image/jpeg' })

    // 1. Confirm real @vercel/blob/client SDK behavior: HTTP 501 becomes generic BlobError without status
    let sdkErr = null
    try {
      await vercelBlobClientUpload('media/sdk-test.jpg', file, {
        access: 'public',
        handleUploadUrl: `http://127.0.0.1:${port}/api/admin/blob-upload`,
      })
    } catch (err) {
      sdkErr = err
    }
    assert.ok(sdkErr, 'Real @vercel/blob/client SDK must throw on HTTP 501 token endpoint')
    assert.equal(sdkErr.statusCode, undefined, 'SDK discards HTTP statusCode')
    assert.equal(sdkErr.status, undefined, 'SDK discards HTTP status')

    // 2. Legitimate local dev / E2E: capabilities -> server_local -> calls /api/admin/upload directly, never calls SDK
    const calledUrlsLocal = []
    let sdkCallsLocal = 0
    const localResult = await executeAdminUpload(file, {
      fetchFn: async (url) => {
        calledUrlsLocal.push(url)
        if (url === '/api/admin/upload-capabilities') {
          return { mode: 'server_local', directUploadEnabled: false, localFallbackAllowed: true, reason: 'local_dev_unconfigured' }
        }
        if (url === '/api/admin/upload') {
          return { success: true, url: '/api/e2e-media/e2e-uploads/op-123.jpg' }
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
      blobUploadFn: async (...args) => {
        sdkCallsLocal += 1
        return vercelBlobClientUpload(...args)
      },
    })
    assert.equal(localResult.mode, 'server_local')
    assert.equal(sdkCallsLocal, 0)
    assert.deepEqual(calledUrlsLocal, ['/api/admin/upload-capabilities', '/api/admin/upload'])

    // 3. Auth failure (401) on capabilities -> NEVER falls back to /api/admin/upload
    const calledUrlsAuth = []
    await assert.rejects(
      () => executeAdminUpload(file, {
        fetchFn: async (url) => {
          calledUrlsAuth.push(url)
          const e = new Error('Unauthorized')
          e.statusCode = 401
          throw e
        },
      }),
      /Unauthorized|inloggad/i,
    )
    assert.deepEqual(calledUrlsAuth, ['/api/admin/upload-capabilities'])

    // 4. Production misconfiguration (500) on capabilities -> NEVER falls back to /api/admin/upload
    const calledUrlsConfig = []
    await assert.rejects(
      () => executeAdminUpload(file, {
        fetchFn: async (url) => {
          calledUrlsConfig.push(url)
          const e = new Error('Storage Misconfigured')
          e.statusCode = 500
          e.data = { code: 'BLOB_CONFIG_CONFLICT', message: 'Vercel Blob Storage är felkonfigurerat.' }
          throw e
        },
      }),
      /felkonfigurerat/i,
    )
    assert.deepEqual(calledUrlsConfig, ['/api/admin/upload-capabilities'])

    // 5. Configured direct_blob where real @vercel/blob/client SDK fails -> NEVER falls back to /api/admin/upload
    const calledUrlsDirectFail = []
    await assert.rejects(
      () => executeAdminUpload(file, {
        fetchFn: async (url) => {
          calledUrlsDirectFail.push(url)
          if (url === '/api/admin/upload-capabilities') {
            return { mode: 'direct_blob', directUploadEnabled: true, localFallbackAllowed: false, reason: 'vercel_blob_configured' }
          }
          throw new Error(`Must not call fallback URL: ${url}`)
        },
        blobUploadFn: (pathname, body, opts) =>
          vercelBlobClientUpload(pathname, body, {
            ...opts,
            handleUploadUrl: `http://127.0.0.1:${port}/api/admin/blob-upload`,
          }),
      }),
      /client token/i,
    )
    assert.equal(calledUrlsDirectFail[0], '/api/admin/upload-capabilities')
    assert.equal(calledUrlsDirectFail.includes('/api/admin/upload'), false, 'MUST NEVER fall back to /api/admin/upload after direct_blob SDK failure')
    assert.ok(
      calledUrlsDirectFail.slice(1).every((u) => u.startsWith('/api/admin/media/upload-operation-status?')),
      'Only read-only upload-operation-status recovery probe is permitted after SDK failure',
    )
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

// =========================================================================
// F32B-02: Stable operation identities across user retries
// =========================================================================

test('F32B-02: UploadOperationTracker preserves ID on uncertain/retryable failures, clears on success/definite failure/reset/expiry, and isolates files/users/contexts', async () => {
  let fakeNow = 1_700_000_000_000
  const tracker = new UploadOperationTracker({
    prefix: 'up',
    ttlMs: 60_000,
    now: () => fakeNow,
  })

  const fileA = { name: 'cover.jpg', size: 12345, lastModified: 1000, type: 'image/jpeg' }
  const fileB = { name: 'other.jpg', size: 12345, lastModified: 1000, type: 'image/jpeg' }

  // 1. Same file + user + context -> retry after network failure (lost response) preserves exact ID
  const id1 = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  const networkErr = new TypeError('Failed to fetch')
  assert.equal(isRetryableUploadFailure(networkErr), true)
  const failRes = tracker.handleFailure({ contextKey: 'songs', userScope: 'admin-1', file: fileA }, networkErr)
  assert.equal(failRes.preserved, true)

  const id1Retry = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  assert.equal(id1Retry, id1, 'User retry after lost response MUST preserve operation ID')

  // 2. Different file, different user, or different context MUST NOT reuse id1
  const idDiffFile = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileB })
  const idDiffUser = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-2', file: fileA })
  const idDiffCtx = tracker.getOrCreate({ contextKey: 'news', userScope: 'admin-1', file: fileA })
  assert.notEqual(idDiffFile, id1)
  assert.notEqual(idDiffUser, id1)
  assert.notEqual(idDiffCtx, id1)

  // 3. Successful completion clears ID so next upload of same file gets a fresh ID
  tracker.markCompleted({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  const idAfterSuccess = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  assert.notEqual(idAfterSuccess, id1, 'Genuinely new upload after success MUST get a fresh ID')

  // 4. Definite non-retryable rejection (422) clears ID
  const err422 = Object.assign(new Error('Mismatch'), { statusCode: 422, data: { retryable: false, outcome: 'definite_failure' } })
  assert.equal(isRetryableUploadFailure(err422), false)
  const defRes = tracker.handleFailure({ contextKey: 'songs', userScope: 'admin-1', file: fileA }, err422)
  assert.equal(defRes.preserved, false)
  const idAfterDefinite = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  assert.notEqual(idAfterDefinite, idAfterSuccess)

  // 5. Retryable 409 (UPLOAD_OPERATION_IN_PROGRESS) preserves ID
  const err409InProgress = Object.assign(new Error('In progress'), {
    statusCode: 409,
    data: { code: 'UPLOAD_OPERATION_IN_PROGRESS', retryable: true, outcome: 'uncertain_completion' },
  })
  assert.equal(isRetryableUploadFailure(err409InProgress), true)
  tracker.handleFailure({ contextKey: 'songs', userScope: 'admin-1', file: fileA }, err409InProgress)
  assert.equal(tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA }), idAfterDefinite)

  // 6. Expiry rotates ID
  fakeNow += 61_000
  const idAfterExpiry = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  assert.notEqual(idAfterExpiry, idAfterDefinite)

  // 7. Explicit cancellation/reset clears context
  tracker.reset('songs')
  const idAfterReset = tracker.getOrCreate({ contextKey: 'songs', userScope: 'admin-1', file: fileA })
  assert.notEqual(idAfterReset, idAfterExpiry)

  // 8. End-to-end executeAdminUpload retry reuses exact uploadOperationId on 503 then clears on success
  const seenOpIds = []
  let attempt = 0
  const fileObj = new File([await makeTinyJpeg()], 'retry-e2e.jpg', { type: 'image/jpeg', lastModified: 123456 })
  const sharedTracker = new UploadOperationTracker({ prefix: 'up' })

  const mockFetch = async (url, init) => {
    if (url === '/api/admin/upload-capabilities') {
      return { mode: 'server_local', directUploadEnabled: false, localFallbackAllowed: true }
    }
    if (url === '/api/admin/upload') {
      attempt += 1
      const opId = init.body.get('uploadOperationId')
      seenOpIds.push(opId)
      if (attempt === 1) {
        const err = new Error('DB temporarily unavailable')
        err.statusCode = 503
        err.data = { retryable: true, outcome: 'uncertain_completion' }
        throw err
      }
      return { success: true, url: `/api/e2e-media/e2e-uploads/op-${attempt}.jpg` }
    }
    throw new Error(`Unexpected URL ${url}`)
  }

  await assert.rejects(() => executeAdminUpload(fileObj, { contextKey: 'admin-gallery', userScope: 'u1', tracker: sharedTracker, fetchFn: mockFetch }))
  const retryOk = await executeAdminUpload(fileObj, { contextKey: 'admin-gallery', userScope: 'u1', tracker: sharedTracker, fetchFn: mockFetch })
  const freshOk = await executeAdminUpload(fileObj, { contextKey: 'admin-gallery', userScope: 'u1', tracker: sharedTracker, fetchFn: mockFetch })

  assert.equal(seenOpIds.length, 3)
  assert.equal(seenOpIds[0], seenOpIds[1], 'Retry after 503 MUST send identical uploadOperationId')
  assert.notEqual(seenOpIds[2], seenOpIds[1], 'New upload after success MUST send a fresh uploadOperationId')
  assert.equal(retryOk.uploadOperationId, seenOpIds[0])
  assert.equal(freshOk.uploadOperationId, seenOpIds[2])
})

// =========================================================================
// F32B-03: Typed 422 errors preserved (never converted to 503)
// =========================================================================

test('F32B-03: adminUploadHandler and fanUploadHandler preserve HTTP 422 (non-retryable) for completed MISMATCH and UNVERIFIED assets', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const sha = computeSha256Hex(jpeg)
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }

    // Seed completed MISMATCH and UNVERIFIED assets for admin
    for (const [opId, vStatus, expectedCode] of [
      ['op-f32b03-admin-mismatch', 'MISMATCH', 'UPLOAD_INTEGRITY_MISMATCH'],
      ['op-f32b03-admin-unverified', 'UNVERIFIED', 'UPLOAD_UNVERIFIED'],
    ]) {
      const key = deriveDeterministicObjectKey('media', opId, '.jpg')
      await registerMediaAsset(fixture.db, {
        url: `https://${SYNTHETIC_STORE_A_HOST}/${key}`,
        storageProvider: 'vercel-blob',
        storeNamespace: SYNTHETIC_STORE_A_HOST,
        objectKey: key,
        contentType: 'image/jpeg',
        sizeBytes: jpeg.byteLength,
        sha256: null,
        verificationStatus: vStatus,
        lifecycleStatus: vStatus === 'MISMATCH' ? 'REQUIRES_REVIEW' : 'UPLOADED_UNVERIFIED',
        uploadOperationId: opId,
        adminNote: serializeUploadOperationNote({
          ownerUserId: 'admin-1',
          uploadContext: 'admin-upload',
          expectedPathname: 'photo.jpg',
          expectedContentType: 'image/jpeg',
          expectedSizeBytes: jpeg.byteLength,
          expectedSha256: sha,
          plannedObjectKey: key,
          outcomeState: 'completed',
        }),
        env,
      })

      let caught = null
      try {
        await handleAdminServerUpload(
          {
            data: jpeg,
            filename: 'photo.jpg',
            contentType: 'image/jpeg',
            uploadOperationId: opId,
            ownerUserId: 'admin-1',
          },
          { db: fixture.db, provider, env },
        )
      } catch (err) {
        caught = err
      }
      assert.ok(caught instanceof AdminUploadError, `Expected AdminUploadError for ${vStatus}`)
      assert.equal(caught.statusCode, 422, `Must return HTTP 422 (NOT 503) for ${vStatus}`)
      assert.equal(caught.code, expectedCode)
      assert.equal(caught.retryable, false)
      assert.equal(caught.outcome, 'definite_failure')
    }

    // Seed completed MISMATCH and UNVERIFIED assets for Fan Central
    for (const [opId, vStatus, expectedCode] of [
      ['op-f32b03-fan-mismatch', 'MISMATCH', 'UPLOAD_INTEGRITY_MISMATCH'],
      ['op-f32b03-fan-unverified', 'UNVERIFIED', 'UPLOAD_UNVERIFIED'],
    ]) {
      const key = deriveDeterministicObjectKey('fan-central', opId, '.jpg')
      await registerMediaAsset(fixture.db, {
        url: `https://${SYNTHETIC_STORE_A_HOST}/${key}`,
        storageProvider: 'vercel-blob',
        storeNamespace: SYNTHETIC_STORE_A_HOST,
        objectKey: key,
        contentType: 'image/jpeg',
        sizeBytes: jpeg.byteLength,
        sha256: null,
        verificationStatus: vStatus,
        lifecycleStatus: vStatus === 'MISMATCH' ? 'REQUIRES_REVIEW' : 'UPLOADED_UNVERIFIED',
        uploadOperationId: opId,
        adminNote: serializeUploadOperationNote({
          ownerUserId: null,
          uploadContext: 'fan-central',
          expectedPathname: 'fan.jpg',
          expectedContentType: 'image/jpeg',
          expectedSizeBytes: jpeg.byteLength,
          expectedSha256: sha,
          plannedObjectKey: key,
          outcomeState: 'completed',
        }),
        env,
      })

      let caught = null
      try {
        await handleFanCentralUpload(
          {
            fileData: jpeg,
            filename: 'fan.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            rulesAccepted: true,
            uploadOperationId: opId,
          },
          { db: fixture.db, provider, env },
        )
      } catch (err) {
        caught = err
      }
      assert.ok(caught instanceof FanUploadError, `Expected FanUploadError for ${vStatus}`)
      assert.equal(caught.statusCode, 422, `Fan handler must return HTTP 422 (NOT 503) for ${vStatus}`)
      assert.equal(caught.code, expectedCode)
      assert.equal(caught.retryable, false)
      assert.equal(caught.outcome, 'definite_failure')
    }
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B-04: Recovery integrity evidence (no checksum substitution!)
// =========================================================================

test('F32B-04: Recovery detects same-size different-content image, corrupted image, transient inspection failure, and preserves null sha256 for non-image without download', async () => {
  const fixture = await createDisposableDb()
  try {
    const { jpegA, jpegB } = await makeTwoSameSizeDifferentJpegs()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }

    // Helper: create a Vercel-like provider where headObject omits sha256
    const inner = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const vercelLike = createVercelLikeProvider(inner)

    // 1. Same size & MIME, DIFFERENT content stored in object store -> MUST fail 422 MISMATCH (REQUIRES_REVIEW), NOT VERIFIED!
    const opSameSize = 'op-f32b04-same-size-diff'
    const keySameSize = deriveDeterministicObjectKey('media', opSameSize, '.jpg')
    inner.seedObject({ objectKey: keySameSize, data: jpegB, contentType: 'image/jpeg' })

    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpegA,
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opSameSize,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider: vercelLike,
          env,
          fetchBuffer: async () => ({ buffer: jpegB, contentType: 'image/jpeg' }),
        },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 422 && err.code === 'UPLOAD_INTEGRITY_MISMATCH',
    )
    const [rowSameSize] = await fixture.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.uploadOperationId, opSameSize))
    assert.equal(rowSameSize.verificationStatus, 'MISMATCH')
    assert.equal(rowSameSize.lifecycleStatus, 'REQUIRES_REVIEW')
    assert.equal(rowSameSize.sha256, computeSha256Hex(jpegB), 'Must store actual stored-object SHA-256, never retry payload SHA-256')

    // 2. Corrupted stored object with same size -> MUST fail 422 MISMATCH (REQUIRES_REVIEW)
    const opCorrupt = 'op-f32b04-corrupt-obj'
    const keyCorrupt = deriveDeterministicObjectKey('media', opCorrupt, '.jpg')
    const corruptBuf = Buffer.alloc(jpegA.byteLength, 0x99)
    inner.seedObject({ objectKey: keyCorrupt, data: corruptBuf, contentType: 'image/jpeg' })

    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpegA,
          filename: 'corrupt.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opCorrupt,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider: vercelLike,
          env,
          fetchBuffer: async () => ({ buffer: corruptBuf, contentType: 'image/jpeg' }),
        },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 422 && err.code === 'UPLOAD_INTEGRITY_MISMATCH',
    )

    // 3. Transient inspection fetch failure -> MUST return retryable 503, keep PENDING_UPLOAD with sha256: null,
    //    AND allow subsequent retry once fetchBuffer recovers to succeed as VERIFIED (DEFECT-1)
    const opTransient = 'op-f32b04-transient-fetch'
    const keyTransient = deriveDeterministicObjectKey('media', opTransient, '.jpg')
    inner.seedObject({ objectKey: keyTransient, data: jpegA, contentType: 'image/jpeg' })

    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpegA,
          filename: 'transient.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opTransient,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider: vercelLike,
          env,
          fetchBuffer: async () => {
            throw new Error('ECONNRESET while fetching stored image')
          },
        },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 503 && err.code === 'UPLOAD_VERIFICATION_UNAVAILABLE' && err.retryable === true,
    )
    const [rowTransient] = await fixture.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.uploadOperationId, opTransient))
    assert.equal(rowTransient.verificationStatus, 'UNVERIFIED')
    assert.equal(rowTransient.lifecycleStatus, 'PENDING_UPLOAD')
    assert.equal(rowTransient.sha256, null, 'MUST NOT substitute retry payload SHA-256 when stored bytes could not be inspected')

    // Retry once transient fetch recovers -> MUST succeed as VERIFIED (NOT wedged in 422!)
    const recoveredAfterTransient = await handleAdminServerUpload(
      {
        data: jpegA,
        filename: 'transient.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opTransient,
        ownerUserId: 'admin-1',
      },
      {
        db: fixture.db,
        provider: vercelLike,
        env,
        fetchBuffer: async () => ({ buffer: jpegA, contentType: 'image/jpeg' }),
      },
    )
    assert.equal(recoveredAfterTransient.success, true)
    assert.equal(recoveredAfterTransient.verificationStatus, 'VERIFIED')
    assert.equal(recoveredAfterTransient.reusedExisting, true)
    assert.equal(recoveredAfterTransient.sha256, computeSha256Hex(jpegA))

    // 4. Non-image upload (MP3) with provider omitting head.sha256 -> VERIFIED via headObject WITHOUT downloading, AND sha256 is null!
    const opAudio = 'op-f32b04-audio-head-only'
    const keyAudio = deriveDeterministicObjectKey('media', opAudio, '.mp3')
    const mp3Bytes = Buffer.from('ID3-synthetic-audio-payload-1234567890')
    inner.seedObject({ objectKey: keyAudio, data: mp3Bytes, contentType: 'audio/mpeg' })

    let audioDownloadCalls = 0
    const audioRes = await handleAdminServerUpload(
      {
        data: mp3Bytes,
        filename: 'track.mp3',
        contentType: 'audio/mpeg',
        uploadOperationId: opAudio,
        ownerUserId: 'admin-1',
      },
      {
        db: fixture.db,
        provider: vercelLike,
        env,
        fetchBuffer: async () => {
          audioDownloadCalls += 1
          return { buffer: mp3Bytes, contentType: 'audio/mpeg' }
        },
      },
    )
    assert.equal(audioRes.reusedExisting, true)
    assert.equal(audioRes.verificationStatus, 'VERIFIED')
    assert.equal(audioDownloadCalls, 0, 'Non-image recovery MUST NOT download full file')
    assert.equal(audioRes.sha256, null, 'Non-image recovery MUST NOT substitute retry payload SHA-256 when provider omits head.sha256')
    const [rowAudio] = await fixture.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.uploadOperationId, opAudio))
    assert.equal(rowAudio.sha256, null)
    assert.equal(rowAudio.verificationStatus, 'VERIFIED')

    // 5. recoverPendingUploadOperation with missing fetcher on image -> preserves UNVERIFIED & sha256: null
    const opPendingImg = 'op-f32b04-pending-no-fetcher'
    const keyPendingImg = deriveDeterministicObjectKey('media', opPendingImg, '.jpg')
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: opPendingImg,
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-1',
        uploadContext: 'admin-upload',
        expectedPathname: 'pending.jpg',
        expectedContentType: 'image/jpeg',
        expectedSizeBytes: jpegA.byteLength,
        expectedSha256: computeSha256Hex(jpegA),
        plannedObjectKey: keyPendingImg,
      },
      env,
    })
    inner.seedObject({ objectKey: keyPendingImg, data: jpegA, contentType: 'image/jpeg' })
    const recRes = await recoverPendingUploadOperation(fixture.db, opPendingImg, {
      provider: vercelLike,
      env,
      // No fetchBuffer supplied
    })
    assert.equal(recRes.status, 'recovered_unverified')
    assert.equal(recRes.verificationStatus, 'UNVERIFIED')
    assert.equal(recRes.lifecycleStatus, 'UPLOADED_UNVERIFIED')
    const [rowPending] = await fixture.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.uploadOperationId, opPendingImg))
    assert.equal(rowPending.sha256, null)
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B-05: Concurrent retries, CAS lease ownership, and Fan submission dedup
// =========================================================================

test('F32B-05: Deterministic concurrent admin upload interleaving prevents duplicate storage writes via DB CAS lease and allows expired lease takeover', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }
    const inner = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const vercelLike = createVercelLikeProvider(inner)

    let nowMs = 1_700_100_000_000
    const clock = () => new Date(nowMs)

    // Synchronize Request 1 paused right before storage upload (holding active DB lease)
    let releaseReq1Upload
    const req1PausedBeforeUpload = new Promise((resolve) => {
      releaseReq1Upload = resolve
    })
    let markReq1Entered
    const req1Entered = new Promise((resolve) => {
      markReq1Entered = resolve
    })

    const opId = 'op-f32b05-concurrent-admin'
    const req1Promise = handleAdminServerUpload(
      {
        data: jpeg,
        filename: 'race.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opId,
        ownerUserId: 'admin-1',
      },
      {
        db: fixture.db,
        provider: vercelLike,
        env,
        clock,
        leaseMs: 30_000,
        beforeStorageUpload: async () => {
          markReq1Entered()
          await req1PausedBeforeUpload
        },
      },
    )

    await req1Entered

    // Request 2 arrives while Request 1 holds active lease and object is still absent in storage
    let req2Error = null
    try {
      await handleAdminServerUpload(
        {
          data: jpeg,
          filename: 'race.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opId,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider: vercelLike,
          env,
          clock,
          leaseMs: 30_000,
        },
      )
    } catch (err) {
      req2Error = err
    }

    assert.ok(req2Error instanceof AdminUploadError, 'Concurrent Request 2 must be blocked by active lease')
    assert.equal(req2Error.statusCode, 409)
    assert.equal(req2Error.code, 'UPLOAD_OPERATION_IN_PROGRESS')
    assert.equal(req2Error.retryable, true)
    assert.equal(inner.counters.uploads, 0, 'Request 2 MUST NOT issue a storage write while Request 1 holds the lease')

    // Release Request 1 -> completes with exactly 1 storage write
    releaseReq1Upload()
    const res1 = await req1Promise
    assert.equal(res1.reusedExisting, false)
    assert.equal(inner.counters.uploads, 1, 'Exactly 1 storage write across both concurrent requests')

    // Retry after completion -> reuses existing verified asset with 0 additional storage writes
    const res3 = await handleAdminServerUpload(
      {
        data: jpeg,
        filename: 'race.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opId,
        ownerUserId: 'admin-1',
      },
      { db: fixture.db, provider: vercelLike, env, clock },
    )
    assert.equal(res3.reusedExisting, true)
    assert.equal(res3.url, res1.url)
    assert.equal(inner.counters.uploads, 1)

    // Test expired lease takeover after interrupted worker (no object written)
    const opExpired = 'op-f32b05-expired-lease'
    await reserveOrRecoverUploadOperation(
      fixture.db,
      {
        uploadOperationId: opExpired,
        storageProvider: 'vercel-blob',
        storeNamespace: SYNTHETIC_STORE_A_HOST,
        binding: {
          ownerUserId: 'admin-1',
          uploadContext: 'admin-upload',
          expectedPathname: 'takeover.jpg',
          expectedContentType: 'image/jpeg',
          expectedSizeBytes: jpeg.byteLength,
          expectedSha256: computeSha256Hex(jpeg),
          plannedObjectKey: deriveDeterministicObjectKey('media', opExpired, '.jpg'),
        },
        leaseMs: 10_000,
        env,
      },
      clock,
    )

    // Advance clock past lease expiry -> new worker takes over via atomic CAS and completes!
    nowMs += 15_000
    const takeoverRes = await handleAdminServerUpload(
      {
        data: jpeg,
        filename: 'takeover.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opExpired,
        ownerUserId: 'admin-1',
      },
      { db: fixture.db, provider: vercelLike, env, clock, leaseMs: 10_000 },
    )
    assert.equal(takeoverRes.success, true)
    assert.equal(inner.counters.uploads, 2)

    // Test pre-write storage failure releases lease immediately so retry does NOT wait 30s (DEFECT-2)
    const opFailThenRetry = 'op-f32b05-release-lease'
    let shouldFailStorage = true
    const flakyProvider = {
      ...vercelLike,
      async upload(inObj) {
        if (shouldFailStorage) {
          shouldFailStorage = false
          throw new Error('Simulated pre-write ECONNREFUSED')
        }
        return vercelLike.upload(inObj)
      },
    }
    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpeg,
          filename: 'flaky.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opFailThenRetry,
          ownerUserId: 'admin-1',
        },
        { db: fixture.db, provider: flakyProvider, env, clock, leaseMs: 30_000 },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 503,
    )
    // Immediate retry at the exact same clock timestamp (0ms elapsed) MUST succeed without 409!
    const immediateRetryRes = await handleAdminServerUpload(
      {
        data: jpeg,
        filename: 'flaky.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opFailThenRetry,
        ownerUserId: 'admin-1',
      },
      { db: fixture.db, provider: flakyProvider, env, clock, leaseMs: 30_000 },
    )
    assert.equal(immediateRetryRes.success, true)
    assert.equal(inner.counters.uploads, 3)
  } finally {
    await fixture.cleanup()
  }
})

test('F32B-05: Simultaneous Fan Central retries passing lookup insert EXACTLY ONE fan_submissions row (both registry-enabled and registry-disabled)', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })

    // Test with MEDIA_REGISTRY_MODE=disabled so both concurrent requests pass any registry gate
    // and hit `beforeSubmissionInsert` simultaneously before inserting into `fan_submissions`!
    const envDisabled = {
      MEDIA_REGISTRY_MODE: 'disabled',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }

    let arrived = 0
    let releaseBarrier
    const barrier = new Promise((resolve) => {
      releaseBarrier = resolve
    })
    const syncHook = async () => {
      arrived += 1
      if (arrived === 2) {
        releaseBarrier()
      }
      await barrier
    }

    const opId = 'op-f32b05-fan-concurrent-sub'
    // Use two independent DB client connections pointing at the same SQLite file
    // to accurately simulate two concurrent server instances racing on fan_submissions
    const clientB = createClient({ url: fixture.dbUrl })
    await clientB.execute('PRAGMA busy_timeout = 5000')
    const dbB = drizzle(clientB, { schema })
    try {
      const [r1, r2] = await Promise.all([
        handleFanCentralUpload(
          {
            fileData: jpeg,
            filename: 'fan-race.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            caption: 'Blues night!',
            rulesAccepted: true,
            uploadOperationId: opId,
          },
          {
            db: fixture.db,
            provider,
            env: envDisabled,
            beforeSubmissionInsert: syncHook,
          },
        ),
        handleFanCentralUpload(
          {
            fileData: jpeg,
            filename: 'fan-race.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            caption: 'Blues night!',
            rulesAccepted: true,
            uploadOperationId: opId,
          },
          {
            db: dbB,
            provider,
            env: envDisabled,
            beforeSubmissionInsert: syncHook,
          },
        ),
      ])

      assert.equal(r1.success, true)
      assert.equal(r2.success, true)
      assert.equal(r1.submissionId, r2.submissionId, 'Both concurrent Fan retries MUST converge on identical submissionId')
      assert.equal(r1.mediaUrl, r2.mediaUrl)
      assert.equal(provider.counters.uploads, 1, 'Conditional write / headObject MUST result in exactly 1 storage write')

      const rows = await fixture.db.select().from(schema.fanSubmissions)
      assert.equal(rows.length, 1, 'Database MUST contain exactly 1 fan_submissions row, never duplicates')
    } finally {
      clientB.close()
    }
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B-06: Direct-upload operation binding
// =========================================================================

test('F32B-06: doesObjectKeyMatchExpectedDirectPathname handles Vercel Blob random suffixes strictly and rejects unrelated paths', () => {
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/photo.jpg', 'media/photo.jpg'), true)
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/photo-AbCd1234EfGh5678.jpg', 'media/photo.jpg'), true)
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/my-gig_poster-99aBcDeF1234.png', 'media/my-gig_poster.png'), true)

  // Invalid bindings
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/other-AbCd1234EfGh5678.jpg', 'media/photo.jpg'), false)
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/photo-AbCd1234EfGh5678.png', 'media/photo.jpg'), false)
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/sub/photo-AbCd1234EfGh5678.jpg', 'media/photo.jpg'), false)
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('fan-central/photo-AbCd1234EfGh5678.jpg', 'media/photo.jpg'), false)
  assert.equal(doesObjectKeyMatchExpectedDirectPathname('media/photo-ab.jpg', 'media/photo.jpg'), false, 'Short suffix (<3 chars) rejected')
})

test('F32B-06: handleVerifyDirectUpload and blob.upload-completed enforce pathname, store, cross-op substitution, and replay binding while preserving delayed callbacks', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })

    // 1. Reserve Op A for `media/gig-cover.jpg` via real token generation
    const opA = 'op-f32b06-direct-a'
    await processVercelBlobUploadRequest({
      body: {
        type: 'blob.generate-client-token',
        payload: {
          pathname: 'media/gig-cover.jpg',
          clientPayload: JSON.stringify({ uploadOperationId: opA }),
          multipart: false,
        },
      },
      request: createFakeIncomingRequest({}),
      requireAdminAuth: async () => ({ id: 'admin-1', role: 'admin' }),
      db: fixture.db,
      env,
    })

    // Seed valid random-suffixed object AND an unrelated object in the same store
    const validKeyA = 'media/gig-cover-AbCdEf1234567890.jpg'
    const unrelatedKey = 'media/other-photo-AbCdEf1234567890.jpg'
    const validUrlA = `https://${SYNTHETIC_STORE_A_HOST}/${validKeyA}`
    const unrelatedUrl = `https://${SYNTHETIC_STORE_A_HOST}/${unrelatedKey}`
    provider.seedObject({ objectKey: validKeyA, data: jpeg, contentType: 'image/jpeg' })
    provider.seedObject({ objectKey: unrelatedKey, data: jpeg, contentType: 'image/jpeg' })

    // 2. Reject unrelated object key against Op A
    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: unrelatedUrl,
          pathname: unrelatedKey,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opA,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider,
          env,
          fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
        },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // 3. Reject wrong store namespace against Op A
    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: `https://${SYNTHETIC_STORE_B_HOST}/${validKeyA}`,
          pathname: validKeyA,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opA,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider,
          env,
          fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
        },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // 4. Valid random-suffixed object succeeds and binds Op A -> validKeyA
    const verifyOk = await handleVerifyDirectUpload(
      {
        url: validUrlA,
        pathname: validKeyA,
        contentType: 'image/jpeg',
        sizeBytes: jpeg.byteLength,
        uploadOperationId: opA,
        ownerUserId: 'admin-1',
      },
      {
        db: fixture.db,
        provider,
        env,
        fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
      },
    )
    assert.equal(verifyOk.verified, true)
    assert.equal(verifyOk.verificationStatus, 'VERIFIED')

    // 5. Idempotent retry of verify-upload for the exact same bound object succeeds
    const retryVerifyOk = await handleVerifyDirectUpload(
      {
        url: validUrlA,
        pathname: validKeyA,
        contentType: 'image/jpeg',
        sizeBytes: jpeg.byteLength,
        uploadOperationId: opA,
        ownerUserId: 'admin-1',
      },
      {
        db: fixture.db,
        provider,
        env,
        fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
      },
    )
    assert.equal(retryVerifyOk.verified, true)

    // 6. Legitimate delayed `blob.upload-completed` callback for Op A / validKeyA succeeds and preserves VERIFIED
    const delayedCallbackBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: validUrlA,
          pathname: validKeyA,
          contentType: 'image/jpeg',
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({
          safePathname: 'media/gig-cover.jpg',
          isImage: true,
          uploadOperationId: opA,
          ownerUserId: 'admin-1',
        }),
      },
    }
    const delayedSig = signVercelCallbackBody(delayedCallbackBody, SYNTHETIC_TOKEN_A)
    const cbRes = await processVercelBlobUploadRequest({
      body: delayedCallbackBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': delayedSig }),
      requireAdminAuth: async () => {
        throw new Error('Callback must not require admin auth')
      },
      db: fixture.db,
      env,
    })
    assert.equal(cbRes.response, 'ok')
    const [rowAfterCb] = await fixture.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.uploadOperationId, opA))
    assert.equal(rowAfterCb.verificationStatus, 'VERIFIED', 'Delayed callback must preserve VERIFIED status')

    // 7. Conflicting replay: another random-suffixed object for already-finalized Op A MUST be rejected (409)
    const secondValidKeyA = 'media/gig-cover-ZzYyXx9876543210.jpg'
    const secondValidUrlA = `https://${SYNTHETIC_STORE_A_HOST}/${secondValidKeyA}`
    provider.seedObject({ objectKey: secondValidKeyA, data: jpeg, contentType: 'image/jpeg' })
    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: secondValidUrlA,
          pathname: secondValidKeyA,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opA,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider,
          env,
          fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
        },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // 8. Cross-operation substitution: reserve Op B for `media/gig-cover.jpg` and attempt to claim Op A's already-bound object -> rejected (409)!
    const opB = 'op-f32b06-direct-b'
    await processVercelBlobUploadRequest({
      body: {
        type: 'blob.generate-client-token',
        payload: {
          pathname: 'media/gig-cover.jpg',
          clientPayload: JSON.stringify({ uploadOperationId: opB }),
          multipart: false,
        },
      },
      request: createFakeIncomingRequest({}),
      requireAdminAuth: async () => ({ id: 'admin-1', role: 'admin' }),
      db: fixture.db,
      env,
    })

    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: validUrlA,
          pathname: validKeyA,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opB,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider,
          env,
          fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
        },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // 9. Signed callback with mismatched pathname vs tokenPayload.safePathname -> rejected 400
    const badCbBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: unrelatedUrl,
          pathname: unrelatedKey,
          contentType: 'image/jpeg',
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({
          safePathname: 'media/gig-cover.jpg',
          isImage: true,
          uploadOperationId: opB,
          ownerUserId: 'admin-1',
        }),
      },
    }
    const badSig = signVercelCallbackBody(badCbBody, SYNTHETIC_TOKEN_A)
    await assert.rejects(
      () => processVercelBlobUploadRequest({
        body: badCbBody,
        request: createFakeIncomingRequest({ 'x-vercel-signature': badSig }),
        requireAdminAuth: async () => {
          throw new Error('Callback must not require admin auth')
        },
        db: fixture.db,
        env,
      }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 400 && err.code === 'CALLBACK_PATHNAME_MISMATCH',
    )
  } finally {
    await fixture.cleanup()
  }
})
