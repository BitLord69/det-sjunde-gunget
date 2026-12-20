import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import { createLatestSelectionGuard } from '../../app/utils/async-selection-guard.ts'
import { resolveNuxtImgProvider } from '../../app/utils/media-render.ts'
import { executeAdminUpload } from '../../app/utils/upload-client.ts'
import { UploadOperationTracker } from '../../app/utils/upload-operation-id.ts'
import {
  AdminUploadError,
  getAdminUploadOperationStatus,
  handleAdminServerUpload,
  handleVerifyDirectUpload,
} from '../../server/utils/adminUploadHandler.ts'
import { processVercelBlobUploadRequest } from '../../server/utils/blobUploadHandler.ts'
import { saveGalleryItemWithMedia } from '../../server/utils/media/contentTransactions.ts'
import { MediaUploadOperationConflictError } from '../../server/utils/media/registry.ts'
import { computeSha256Hex } from '../../server/utils/storage/index.ts'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import {
  deriveDeterministicObjectKey,
  isDefinitePreWriteStorageFailure,
  parseUploadOperationNote,
  recoverPendingUploadOperation,
  reserveOrRecoverUploadOperation,
} from '../../server/utils/uploadOperations.ts'

const SYNTHETIC_STORE_ID = 'gungetp32c1a'
const SYNTHETIC_STORE_HOST = `${SYNTHETIC_STORE_ID}.public.blob.vercel-storage.com`
const SYNTHETIC_TOKEN = `vercel_blob_rw_${SYNTHETIC_STORE_ID}_syntheticsecretC987654`

function signVercelCallbackBody(body, token) {
  return crypto.createHmac('sha256', token).update(JSON.stringify(body)).digest('hex')
}

function createFakeIncomingRequest(headers = {}, url = '/api/admin/blob-upload') {
  return { url, method: 'POST', headers }
}

async function createDisposableDb() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-p32c-'))
  const dbPath = path.join(dir, 'test.db')
  const dbUrl = pathToFileURL(dbPath).href
  const client = createClient({ url: dbUrl })
  await client.execute('PRAGMA journal_mode = WAL')
  await client.execute('PRAGMA busy_timeout = 5000')
  await migrateDatabase(client, { silent: true })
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

async function makeTinyJpeg(color = { r: 170, g: 110, b: 45 }, width = 64, height = 48) {
  return await sharp({
    create: { width, height, channels: 3, background: color },
  })
    .jpeg({ quality: 85 })
    .toBuffer()
}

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
// F32B1-01: Successful direct storage followed by failed verification
// =========================================================================

test('F32B1-01: Direct upload succeeds then verify-upload fails transiently; retry resumes verification WITHOUT re-uploading to Blob', async () => {
  const jpeg = await makeTinyJpeg()
  const file = new File([jpeg], 'poster-cover.jpg', { type: 'image/jpeg', lastModified: 1700000001 })
  const tracker = new UploadOperationTracker({ prefix: 'up' })

  let blobUploadCalls = 0
  let verifyCalls = 0
  const blobUrl = `https://${SYNTHETIC_STORE_HOST}/media/poster-cover-AbCd1234EfGh.jpg`
  const blobPathname = 'media/poster-cover-AbCd1234EfGh.jpg'

  const fetchFn = async (url, init) => {
    if (url === '/api/admin/upload-capabilities') {
      return { mode: 'direct_blob', directUploadEnabled: true, localFallbackAllowed: false }
    }
    if (url === '/api/admin/media/verify-upload') {
      verifyCalls += 1
      assert.equal(init.body.url, blobUrl)
      assert.equal(init.body.pathname, blobPathname)
      if (verifyCalls === 1) {
        const err = new Error('Transient verification fetch failure')
        err.statusCode = 502
        err.data = { code: 'VERIFICATION_FETCH_FAILED', retryable: true }
        throw err
      }
      return { success: true, verified: true, verificationStatus: 'VERIFIED', url: blobUrl }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const blobUploadFn = async () => {
    blobUploadCalls += 1
    return {
      url: blobUrl,
      pathname: blobPathname,
      contentType: 'image/jpeg',
      contentDisposition: 'inline',
      downloadUrl: blobUrl,
    }
  }

  // Attempt 1: Blob upload succeeds, verify-upload fails transiently (502)
  await assert.rejects(
    () => executeAdminUpload(file, { contextKey: 'songs', userScope: 'admin-1', tracker, fetchFn, blobUploadFn }),
    /Transient verification fetch failure/i,
  )
  assert.equal(blobUploadCalls, 1)
  assert.equal(verifyCalls, 1)

  const stateAfterFail = tracker.inspect({
    contextKey: 'songs',
    userScope: 'admin-1',
    file: { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type },
  })
  assert.equal(stateAfterFail?.phase, 'stored_awaiting_verification')
  assert.equal(stateAfterFail?.storedBlob?.url, blobUrl)

  // Attempt 2: Retry MUST skip blobUploadFn completely and go directly to verify-upload
  const retryRes = await executeAdminUpload(file, {
    contextKey: 'songs',
    userScope: 'admin-1',
    tracker,
    fetchFn,
    blobUploadFn,
  })
  assert.equal(retryRes.url, blobUrl)
  assert.equal(blobUploadCalls, 1, 'Retry after failed verification MUST NOT create a second Blob object')
  assert.equal(verifyCalls, 2)
})

test('F32B1-01: Callback-before-verification & SDK status stripping recovery via /api/admin/media/upload-operation-status (with ownership enforcement)', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN,
    }
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_HOST}`,
      storeNamespace: SYNTHETIC_STORE_HOST,
    })

    const file = new File([jpeg], 'cb-first.jpg', { type: 'image/jpeg', lastModified: 1700000002 })
    const tracker = new UploadOperationTracker({ prefix: 'up' })
    const opId = 'op-f32b1-01-cb-first'
    const storedKey = 'media/cb-first-XyZ987654321.jpg'
    const storedUrl = `https://${SYNTHETIC_STORE_HOST}/${storedKey}`

    let writes = 0
    for (const status of [null, { found: true, phase: 'storage_uncertain' }, null]) {
      await assert.rejects(() => executeAdminUpload(file, {
        uploadOperationId: opId, contextKey: 'news', userScope: 'admin-1', tracker,
        blobUploadFn: async () => { writes++; throw new Error('SDK response lost') },
        fetchFn: async url => {
          if (url === '/api/admin/upload-capabilities') return { mode: 'direct_blob', directUploadEnabled: true }
          if (!status) throw new Error('offline')
          return status
        },
      }))
    }
    assert.equal(writes, 1)
    // 1. Reserve operation via token generation
    const requestToken = () => processVercelBlobUploadRequest({
      body: {
        type: 'blob.generate-client-token',
        payload: {
          pathname: 'media/cb-first.jpg',
          clientPayload: JSON.stringify({ uploadOperationId: opId }),
          multipart: false,
        },
      },
      request: createFakeIncomingRequest({}),
      requireAdminAuth: async () => ({ id: 'admin-1', role: 'admin' }),
      db: fixture.db,
      env,
    })
    await requestToken()
    await assert.rejects(requestToken, err => err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_IN_PROGRESS')

    // 2. Blob storage succeeds and signed callback arrives BEFORE client receives response / calls verify-upload
    provider.seedObject({ objectKey: storedKey, data: jpeg, contentType: 'image/jpeg' })
    const cbBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: storedUrl,
          pathname: storedKey,
          contentType: 'image/jpeg',
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({
          safePathname: 'media/cb-first.jpg',
          isImage: true,
          uploadOperationId: opId,
          ownerUserId: 'admin-1',
        }),
      },
    }
    await processVercelBlobUploadRequest({
      body: cbBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': signVercelCallbackBody(cbBody, SYNTHETIC_TOKEN) }),
      requireAdminAuth: async () => {
        throw new Error('Callback must not require admin auth')
      },
      db: fixture.db,
      env,
    })

    // 3. Ownership check on status endpoint: admin-2 MUST be rejected (409)
    await assert.rejects(
      () => getAdminUploadOperationStatus({ uploadOperationId: opId, ownerUserId: 'admin-2' }, { db: fixture.db, env }),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // 4. admin-1 sees `stored_awaiting_verification` with callbackConfirmed: true
    const statusBeforeVerify = await getAdminUploadOperationStatus(
      { uploadOperationId: opId, ownerUserId: 'admin-1' },
      { db: fixture.db, env },
    )
    assert.equal(statusBeforeVerify.phase, 'stored_awaiting_verification')
    assert.equal(statusBeforeVerify.url, storedUrl)
    assert.equal(statusBeforeVerify.callbackConfirmed, true)

    // 5. Client's blobUploadFn throws SDK-stripped generic error (simulating lost response or 409 stripped by @vercel/blob/client)
    //    -> executeAdminUpload probes status endpoint, recovers storedUrl, calls verify-upload, and succeeds!
    let verifyCalls = 0
    const res = await executeAdminUpload(file, {
      uploadOperationId: opId,
      contextKey: 'news',
      userScope: 'admin-1',
      tracker,
      blobUploadFn: async () => {
        throw new Error('Vercel Blob: Failed to retrieve the client token')
      },
      fetchFn: async (url, init) => {
        if (url === '/api/admin/upload-capabilities') {
          return { mode: 'direct_blob', directUploadEnabled: true, localFallbackAllowed: false }
        }
        if (url.startsWith('/api/admin/media/upload-operation-status')) {
          return await getAdminUploadOperationStatus({ uploadOperationId: opId, ownerUserId: 'admin-1' }, { db: fixture.db, env })
        }
        if (url === '/api/admin/media/verify-upload') {
          verifyCalls += 1
          return await handleVerifyDirectUpload(
            {
              ...init.body,
              ownerUserId: 'admin-1',
            },
            {
              db: fixture.db,
              provider,
              env,
              fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
            },
          )
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
    })

    assert.equal(res.url, storedUrl)
    assert.equal(verifyCalls, 1)
    const statusAfterVerify = await getAdminUploadOperationStatus(
      { uploadOperationId: opId, ownerUserId: 'admin-1' },
      { db: fixture.db, env },
    )
    assert.equal(statusAfterVerify.phase, 'verified_awaiting_attachment')
    assert.equal(statusAfterVerify.verificationStatus, 'VERIFIED')
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B1-02: Standalone pending recovery transient failure semantics
// =========================================================================

test('F32B1-02: recoverPendingUploadOperation preserves PENDING_UPLOAD on transient inspection failure and recovers cleanly on subsequent retry', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN,
    }
    const inner = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_HOST}`,
      storeNamespace: SYNTHETIC_STORE_HOST,
    })
    const vercelLike = createVercelLikeProvider(inner)

    const opId = 'op-f32b1-02-standalone-transient'
    const plannedKey = deriveDeterministicObjectKey('media', opId, '.jpg')
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: opId,
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_HOST,
      binding: {
        ownerUserId: 'admin-1',
        uploadContext: 'admin-upload',
        expectedPathname: 'stand.jpg',
        expectedContentType: 'image/jpeg',
        expectedSizeBytes: jpeg.byteLength,
        expectedSha256: computeSha256Hex(jpeg),
        plannedObjectKey: plannedKey,
      },
      env,
    })
    inner.seedObject({ objectKey: plannedKey, data: jpeg, contentType: 'image/jpeg' })

    // 1. First recovery attempt encounters transient network failure fetching image bytes
    const firstRec = await recoverPendingUploadOperation(fixture.db, opId, {
      provider: vercelLike,
      env,
      fetchBuffer: async () => {
        throw new Error('ETIMEDOUT fetching stored bytes')
      },
    })
    assert.equal(firstRec.status, 'uncertain')
    assert.equal(firstRec.lifecycleStatus, 'PENDING_UPLOAD')

    const [rowAfterTransient] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, opId))
    assert.equal(rowAfterTransient.lifecycleStatus, 'PENDING_UPLOAD', 'MUST NOT promote PENDING_UPLOAD to UPLOADED_UNVERIFIED on transient inspection error')
    assert.equal(rowAfterTransient.sha256, null)

    // 2. Subsequent recovery attempt once fetcher recovers MUST succeed as recovered_verified
    const secondRec = await recoverPendingUploadOperation(fixture.db, opId, {
      provider: vercelLike,
      env,
      fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
    })
    assert.equal(secondRec.status, 'recovered_verified')
    assert.equal(secondRec.verificationStatus, 'VERIFIED')
    assert.equal(secondRec.lifecycleStatus, 'PENDING_ATTACHMENT')

    const [rowAfterSuccess] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, opId))
    assert.equal(rowAfterSuccess.verificationStatus, 'VERIFIED')
    assert.equal(rowAfterSuccess.sha256, computeSha256Hex(jpeg))
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B1-03: Batch gallery submission deduplication
// =========================================================================

test('F32B1-03: saveGalleryItemWithMedia deduplicates retries with the same uploadOperationId without creating duplicate gallery rows', async () => {
  const fixture = await createDisposableDb()
  try {
    const env = { MEDIA_REGISTRY_MODE: 'required' }
    const opId = 'batch-op-f32b1-03-dedup'
    const mediaUrl = '/api/e2e-media/e2e-uploads/op-batch-item-1.jpg'

    const first = await saveGalleryItemWithMedia(
      fixture.db,
      {
        uploadOperationId: opId,
        category: 'photo',
        mediaUrl,
        frameStyle: 'polaroid',
        captionSv: 'Konsertbild 1',
      },
      { env },
    )
    assert.equal(first.updated, false)
    assert.equal(first.deduplicated, undefined)

    // Simulated retry after lost HTTP response for POST /api/admin/gallery
    const retry = await saveGalleryItemWithMedia(
      fixture.db,
      {
        uploadOperationId: opId,
        category: 'photo',
        mediaUrl,
        frameStyle: 'polaroid',
        captionSv: 'Konsertbild 1',
      },
      { env },
    )
    assert.equal(retry.id, first.id)
    assert.equal(retry.deduplicated, true)

    await assert.rejects(() => saveGalleryItemWithMedia(fixture.db, {
      uploadOperationId: opId, category: 'photo', mediaUrl: mediaUrl + '.other', frameStyle: 'polaroid',
    }, { env }), err => err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_CONFLICT')
    const allGallery = await fixture.db.select().from(schema.galleryItems)
    assert.equal(allGallery.length, 1, 'Retried batch gallery submission MUST produce strictly 1 gallery_items row')
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B1-04: Explicit operation identity lifecycle
// =========================================================================

test('F32B1-04: Explicit uploadOperationId callers follow full UploadOperationTracker lifecycle (definite rejection rotation, changed content, expiry, reset)', async () => {
  let fakeNow = 1_700_200_000_000
  const tracker = new UploadOperationTracker({ prefix: 'draft-up', ttlMs: 60_000, now: () => fakeNow })
  const jpegA = await makeTinyJpeg({ r: 100, g: 50, b: 20 })
  const jpegB = await makeTinyJpeg({ r: 20, g: 50, b: 180 })
  const fileA = new File([jpegA], 'draft-a.jpg', { type: 'image/jpeg', lastModified: 100 })
  const fileB = new File([jpegB], 'draft-b.jpg', { type: 'image/jpeg', lastModified: 200 })

  const seenIds = []
  let rotatedTo = null
  let failDefinite = true

  const fetchFn = async (url, init) => {
    if (url === '/api/admin/upload-capabilities') {
      return { mode: 'server_local', directUploadEnabled: false, localFallbackAllowed: true }
    }
    if (url === '/api/admin/upload') {
      const opId = init.body.get('uploadOperationId')
      seenIds.push(opId)
      if (failDefinite) {
        failDefinite = false
        const err = new Error('Invalid image')
        err.statusCode = 422
        err.data = { retryable: false, outcome: 'definite_failure' }
        throw err
      }
      return { success: true, url: `/api/e2e-media/e2e-uploads/${opId}.jpg` }
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  // 1. Definite 422 rejection invalidates explicit ID and notifies caller
  await assert.rejects(() =>
    executeAdminUpload(fileA, {
      uploadOperationId: 'draft-up-explicit-1',
      contextKey: 'admin-song-cover',
      userScope: 'admin-1',
      tracker,
      fetchFn,
      onOperationIdChange: (next) => {
        rotatedTo = next
      },
    }),
  )
  assert.equal(seenIds[0], 'draft-up-explicit-1')
  assert.equal(rotatedTo, '', 'Definite rejection must clear caller explicit ID')

  // 2. Passing the invalidated explicit ID again MUST rotate to a fresh ID
  let rotatedId2 = ''
  const res2 = await executeAdminUpload(fileA, {
    uploadOperationId: 'draft-up-explicit-1',
    contextKey: 'admin-song-cover',
    userScope: 'admin-1',
    tracker,
    fetchFn,
    onOperationIdChange: (next) => {
      rotatedId2 = next
    },
  })
  assert.notEqual(res2.uploadOperationId, 'draft-up-explicit-1', 'Invalidated explicit ID MUST NOT be reused')
  assert.equal(rotatedId2, res2.uploadOperationId)

  // 3. Reusing an explicit ID with DIFFERENT file content rotates automatically
  const rA = tracker.resolveOperation({ contextKey: 'poster', userScope: 'u1', file: fileA }, 'poster-op-shared')
  assert.equal(rA.operationId, 'poster-op-shared')
  const rB = tracker.resolveOperation({ contextKey: 'poster', userScope: 'u1', file: fileB }, 'poster-op-shared')
  assert.notEqual(rB.operationId, 'poster-op-shared', 'Changed content MUST rotate explicit operation ID')
  assert.equal(rB.rotated, true)

  assert.notEqual(tracker.resolveOperation({ contextKey: 'poster', userScope: 'u2', file: fileB }, rB.operationId).operationId, rB.operationId)
  tracker.reset('poster')
  tracker.resolveOperation({ contextKey: 'poster', userScope: 'u1', file: fileA }, 'expiry-op-shared')
  // 4. Expiry and reset clear tracked state
  fakeNow += 61_000
  const rAfterExp = tracker.resolveOperation({ contextKey: 'poster', userScope: 'u1', file: fileA }, 'expiry-op-shared')
  assert.notEqual(rAfterExp.operationId, 'expiry-op-shared')
  tracker.reset('poster')
  assert.equal(tracker.size, 0)
})

// =========================================================================
// F32B1-05: Strengthened direct-upload binding
// =========================================================================

test('F32B1-05: Signed callback enforces owner/context and records callbackConfirmedUrl; verify-upload rejects conflicting URLs & mismatched pathname', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN,
    }
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_HOST}`,
      storeNamespace: SYNTHETIC_STORE_HOST,
    })

    const opId = 'op-f32b1-05-binding'
    await processVercelBlobUploadRequest({
      body: {
        type: 'blob.generate-client-token',
        payload: {
          pathname: 'media/bind.jpg',
          clientPayload: JSON.stringify({ uploadOperationId: opId }),
          multipart: false,
        },
      },
      request: createFakeIncomingRequest({}),
      requireAdminAuth: async () => ({ id: 'admin-1', role: 'admin' }),
      db: fixture.db,
      env,
    })

    const key1 = 'media/bind-AAAA1111BBBB.jpg'
    const key2 = 'media/bind-CCCC2222DDDD.jpg'
    const url1 = `https://${SYNTHETIC_STORE_HOST}/${key1}`
    const url2 = `https://${SYNTHETIC_STORE_HOST}/${key2}`
    provider.seedObject({ objectKey: key1, data: jpeg, contentType: 'image/jpeg' })
    provider.seedObject({ objectKey: key2, data: jpeg, contentType: 'image/jpeg' })

    // Callback with wrong ownerUserId -> rejected 409
    const wrongOwnerCb = {
      type: 'blob.upload-completed',
      payload: {
        blob: { url: url1, pathname: key1, contentType: 'image/jpeg', contentDisposition: 'inline' },
        tokenPayload: JSON.stringify({ safePathname: 'media/bind.jpg', uploadOperationId: opId, ownerUserId: 'admin-2' }),
      },
    }
    await assert.rejects(
      () => processVercelBlobUploadRequest({
        body: wrongOwnerCb,
        request: createFakeIncomingRequest({ 'x-vercel-signature': signVercelCallbackBody(wrongOwnerCb, SYNTHETIC_TOKEN) }),
        requireAdminAuth: async () => { throw new Error('no auth') },
        db: fixture.db,
        env,
      }),
      (err) => err?.statusCode === 409,
    )

    // Legitimate signed callback binds callbackConfirmedUrl = url1
    const goodCb = {
      type: 'blob.upload-completed',
      payload: {
        blob: { url: url1, pathname: key1, contentType: 'image/jpeg', contentDisposition: 'inline' },
        tokenPayload: JSON.stringify({ safePathname: 'media/bind.jpg', uploadOperationId: opId, ownerUserId: 'admin-1' }),
      },
    }
    await processVercelBlobUploadRequest({
      body: goodCb,
      request: createFakeIncomingRequest({ 'x-vercel-signature': signVercelCallbackBody(goodCb, SYNTHETIC_TOKEN) }),
      requireAdminAuth: async () => { throw new Error('no auth') },
      db: fixture.db,
      env,
    })

    const [opRow] = await fixture.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.uploadOperationId, opId))
    const note = parseUploadOperationNote(opRow.adminNote)
    assert.equal(note?.callbackConfirmedUrl, url1)

    // Verify-upload attempting to verify key2 (same stem, different suffix) against callback-confirmed opId -> REJECTED 409!
    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: url2,
          pathname: key2,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opId,
          ownerUserId: 'admin-1',
        },
        { db: fixture.db, provider, env, fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }) },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // Verify-upload with mismatched reported pathname vs URL -> REJECTED 409!
    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: url1,
          pathname: key2,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opId,
          ownerUserId: 'admin-1',
        },
        { db: fixture.db, provider, env, fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }) },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // Verify-upload with missing ownerUserId on user-bound opId -> REJECTED 409!
    await assert.rejects(
      () => handleVerifyDirectUpload(
        {
          url: url1,
          pathname: key1,
          contentType: 'image/jpeg',
          sizeBytes: jpeg.byteLength,
          uploadOperationId: opId,
          ownerUserId: null,
        },
        { db: fixture.db, provider, env, fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }) },
      ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// F32B1-06: Lease expiry, stale workers, and ambiguous storage outcomes
// =========================================================================

test('F32B1-06: Ambiguous post-write failure preserves lease against concurrent duplicate writes, recovers immediately once object appears, and blocks stale worker past 30s lease', async () => {
  const fixture = await createDisposableDb()
  try {
    const jpeg = await makeTinyJpeg()
    const env = {
      MEDIA_REGISTRY_MODE: 'required',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN,
    }
    const inner = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_HOST}`,
      storeNamespace: SYNTHETIC_STORE_HOST,
    })
    const vercelLike = createVercelLikeProvider(inner)
    let nowMs = 1_700_300_000_000
    const clock = () => new Date(nowMs)

    assert.equal(isDefinitePreWriteStorageFailure(new Error('ECONNREFUSED')), true)
    assert.equal(isDefinitePreWriteStorageFailure(new Error('ETIMEDOUT waiting for upstream response')), false)

    // 1. Ambiguous post-write timeout (object not yet visible in headObject) -> lease stays active!
    const opUncertain = 'op-f32b1-06-uncertain-lease'
    const keyUncertain = deriveDeterministicObjectKey('media', opUncertain, '.jpg')
    const timeoutProvider = {
      ...vercelLike,
      async upload() {
        throw new Error('ETIMEDOUT waiting for Blob write response')
      },
    }

    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpeg,
          filename: 'slow.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opUncertain,
          ownerUserId: 'admin-1',
        },
        { db: fixture.db, provider: timeoutProvider, env, clock, leaseMs: 30_000 },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 503 && err.code === 'STORAGE_WRITE_UNCERTAIN',
    )

    // Immediate concurrent retry while lease is STILL active and object hasn't appeared yet -> 409 IN_PROGRESS (no duplicate write!)
    let retryUploads = 0
    const countingProvider = {
      ...vercelLike,
      async upload(inObj) {
        retryUploads += 1
        return vercelLike.upload(inObj)
      },
    }
    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpeg,
          filename: 'slow.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opUncertain,
          ownerUserId: 'admin-1',
        },
        { db: fixture.db, provider: countingProvider, env, clock, leaseMs: 30_000 },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_IN_PROGRESS',
    )
    assert.equal(retryUploads, 0, 'Uncertain post-write lease MUST block concurrent duplicate write')

    // Now delayed remote completion finishes -> object appears in storage BEFORE lease expires -> retry recovers immediately!
    inner.seedObject({ objectKey: keyUncertain, data: jpeg, contentType: 'image/jpeg' })
    const recoveredBeforeExpiry = await handleAdminServerUpload(
      {
        data: jpeg,
        filename: 'slow.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opUncertain,
        ownerUserId: 'admin-1',
      },
      {
        db: fixture.db,
        provider: countingProvider,
        env,
        clock,
        leaseMs: 30_000,
        fetchBuffer: async () => ({ buffer: jpeg, contentType: 'image/jpeg' }),
      },
    )
    assert.equal(recoveredBeforeExpiry.reusedExisting, true)
    assert.equal(retryUploads, 0, 'Delayed remote object recovered via headObject with 0 additional storage writes')

    // 2. Stale worker exceeding 30-second lease BEFORE storage write MUST abort before calling provider.upload()
    const opStale = 'op-f32b1-06-stale-worker'
    let staleUploadAttempted = false
    const staleGuardProvider = {
      ...vercelLike,
      async upload(inObj) {
        staleUploadAttempted = true
        return vercelLike.upload(inObj)
      },
    }

    await assert.rejects(
      () => handleAdminServerUpload(
        {
          data: jpeg,
          filename: 'stale.jpg',
          contentType: 'image/jpeg',
          uploadOperationId: opStale,
          ownerUserId: 'admin-1',
        },
        {
          db: fixture.db,
          provider: staleGuardProvider,
          env,
          clock,
          leaseMs: 30_000,
          beforeStorageUpload: async () => {
            // Simulate Worker A stalling for 35 seconds (exceeding 30s lease)
            nowMs += 35_000
          },
        },
      ),
      (err) => err instanceof AdminUploadError && err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_IN_PROGRESS',
    )
    assert.equal(staleUploadAttempted, false, 'Stale worker whose lease expired MUST abort BEFORE issuing provider.upload()')
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// Phase 3.2C Section 3B & 3C: Async selection races & IPX provider helper
// =========================================================================

test('Phase 3.2C: LatestSelectionGuard resolves reversed async completion order deterministically and revokes stale resources', async () => {
  const guard = createLatestSelectionGuard()
  const committed = []
  const revoked = []

  let resolveSlow
  const slowPromise = new Promise((r) => {
    resolveSlow = r
  })
  let resolveFast
  const fastPromise = new Promise((r) => {
    resolveFast = r
  })

  // Start Selection A (slow) then immediately Selection B (fast)
  const pA = guard.runLatest(
    async () => await slowPromise,
    {
      onCommit: (v) => committed.push(v),
      onStale: (v) => revoked.push(v),
    },
  )
  const pB = guard.runLatest(
    async () => await fastPromise,
    {
      onCommit: (v) => committed.push(v),
      onStale: (v) => revoked.push(v),
    },
  )

  // Complete B first, then A later (reversed completion order)
  resolveFast('blob:selection-B')
  await pB
  resolveSlow('blob:selection-A')
  await pA

  assert.deepEqual(committed, ['blob:selection-B'], 'Latest selection B MUST win')
  assert.deepEqual(revoked, ['blob:selection-A'], 'Superseded selection A MUST invoke onStale cleanup')

  // Invalidation (removal / modal close / unmount) prevents in-flight selection from committing
  let resolveAfterClose
  const pC = guard.runLatest(
    async () => await new Promise((r) => { resolveAfterClose = r }),
    {
      onCommit: (v) => committed.push(v),
      onStale: (v) => revoked.push(v),
    },
  )
  guard.dispose()
  resolveAfterClose('blob:selection-C-after-unmount')
  await pC

  assert.deepEqual(committed, ['blob:selection-B'])
  assert.deepEqual(revoked, ['blob:selection-A', 'blob:selection-C-after-unmount'])
})

test('Phase 3.2C: resolveNuxtImgProvider preserves IPX for static assets and bypasses IPX for API/runtime/blob/remote URLs', () => {
  // Static site assets keep default IPX optimization
  assert.equal(resolveNuxtImgProvider('/media/brand/Logotyp_mini.webp'), undefined)
  assert.equal(resolveNuxtImgProvider('/media/band/1..7de Gunget photoshoot1 21-6 26-21.jpg'), undefined)
  assert.equal(resolveNuxtImgProvider(null), undefined)

  // Dynamic API, runtime uploads, browser previews, and remote CDN URLs use provider="none"
  assert.equal(resolveNuxtImgProvider('/api/e2e-media/e2e-uploads/op-123.jpg'), 'none')
  assert.equal(resolveNuxtImgProvider('/media/uploads/1700000-abc.jpg'), 'none')
  assert.equal(resolveNuxtImgProvider('blob:http://127.0.0.1:3000/abc'), 'none')
  assert.equal(resolveNuxtImgProvider('data:image/jpeg;base64,abc'), 'none')
  assert.equal(resolveNuxtImgProvider(`https://${SYNTHETIC_STORE_HOST}/media/cover.jpg`), 'none')
})
