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
import {
  BlobConfigError,
  getBlobToken,
  parseOwnedBlobHostsConfig,
  requireProjectBlobConfig,
  resolveProjectBlobConfig,
} from '../../server/utils/blob.ts'
import {
  BlobUploadHandlerError,
  processVercelBlobUploadRequest,
} from '../../server/utils/blobUploadHandler.ts'
import {
  DirectUploadValidationError,
  verifyDirectUploadedObject,
} from '../../server/utils/directUploadPolicy.ts'
import {
  AdminUploadError,
  handleAdminServerUpload,
  handleVerifyDirectUpload,
} from '../../server/utils/adminUploadHandler.ts'
import {
  FanUploadError,
  handleFanCentralUpload,
} from '../../server/utils/fanUploadHandler.ts'
import {
  getConfiguredOwnedBlobHosts,
  isTrustedMediaUrl,
  resolveStrictMediaStorageProvider,
} from '../../server/utils/storage/index.ts'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import { resolveMediaIdentity } from '../../server/utils/media/resolver.ts'
import {
  MediaUploadOperationConflictError,
  registerMediaAsset,
  setMediaAssetProtection,
  syncFieldMediaReferences,
} from '../../server/utils/media/registry.ts'
import {
  classifyStorageFailure,
  recoverPendingUploadOperation,
  reserveOrRecoverUploadOperation,
} from '../../server/utils/uploadOperations.ts'

// Exclusively synthetic, non-secret test tokens & hostnames
const SYNTHETIC_STORE_A_ID = 'gungetstorea'
const SYNTHETIC_STORE_A_HOST = `${SYNTHETIC_STORE_A_ID}.public.blob.vercel-storage.com`
const SYNTHETIC_TOKEN_A = `vercel_blob_rw_${SYNTHETIC_STORE_A_ID}_syntheticsecretA123456`

const SYNTHETIC_STORE_B_ID = 'gungetstoreb'
const SYNTHETIC_STORE_B_HOST = `${SYNTHETIC_STORE_B_ID}.public.blob.vercel-storage.com`
const SYNTHETIC_FOREIGN_TOKEN = 'vercel_blob_rw_otherproj99_foreignsecret987654321'

function signVercelCallbackBody(body, token) {
  return crypto.createHmac('sha256', token).update(JSON.stringify(body)).digest('hex')
}

function createFakeIncomingRequest(headers = {}, url = '/api/admin/blob-upload') {
  return { url, method: 'POST', headers }
}

async function createDisposableDb({ migrated = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-p32b-'))
  const dbPath = path.join(dir, 'test.db')
  const dbUrl = pathToFileURL(dbPath).href
  const client = createClient({ url: dbUrl })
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

async function makeTinyJpeg(width = 64, height = 64) {
  return await sharp({
    create: { width, height, channels: 3, background: { r: 140, g: 80, b: 30 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer()
}

async function makeTinyPng(width = 48, height = 48) {
  return await sharp({
    create: { width, height, channels: 4, background: { r: 20, g: 120, b: 200, alpha: 1 } },
  })
    .png()
    .toBuffer()
}

async function makeTinyGif() {
  return await sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 50, g: 50, b: 50 } },
  })
    .gif()
    .toBuffer()
}

// =========================================================================
// 1. PHASE 3.2A FINDING A — MALFORMED BLOB OWNERSHIP CONFIGURATION
// =========================================================================

test('P32B-01: Malformed, empty-segment, mixed, and conflicting MEDIA_OWNED_BLOB_HOSTS fail closed across all consumers', () => {
  const allInvalidCases = [
    'not-a-blob-host.example.com',
    '*.blob.vercel-storage.com',
    ',',
    'https://evil.example/path',
    'storea.public.blob.vercel-storage.com:8443',
  ]

  for (const badHosts of allInvalidCases) {
    const parsed = parseOwnedBlobHostsConfig({ MEDIA_OWNED_BLOB_HOSTS: badHosts })
    assert.equal(parsed.configured, true)
    assert.equal(parsed.valid, false)
    assert.equal(parsed.hosts.size, 0)

    // With valid token present: MUST fail closed (cannot bypass store cross-check!)
    const envWithToken = {
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
      MEDIA_OWNED_BLOB_HOSTS: badHosts,
    }
    const cfg = resolveProjectBlobConfig(envWithToken)
    assert.equal(cfg.status, 'invalid', `Expected invalid for "${badHosts}"`)
    assert.equal(cfg.errorCode, 'BLOB_OWNED_HOSTS_MALFORMED')
    assert.equal(cfg.token, undefined)
    assert.ok(!String(cfg.reason || '').includes(SYNTHETIC_TOKEN_A), 'Must never leak token')
    assert.equal(getBlobToken(envWithToken), undefined)
    assert.throws(() => requireProjectBlobConfig(envWithToken), (err) => err instanceof BlobConfigError && err.code === 'BLOB_OWNED_HOSTS_MALFORMED')
    assert.equal(getConfiguredOwnedBlobHosts(envWithToken).size, 0)
    assert.equal(
      resolveMediaIdentity(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, envWithToken)?.classification,
      'UNKNOWN_REQUIRES_REVIEW',
    )
    assert.equal(isTrustedMediaUrl(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, envWithToken), false)
    assert.throws(() => resolveStrictMediaStorageProvider(envWithToken), (err) => err instanceof BlobConfigError)
  }

  // Mixed valid + invalid list MUST also fail closed (never silently discard malformed entries)
  const mixedCases = [
    `${SYNTHETIC_STORE_A_HOST},not-a-blob-host.example`,
    `${SYNTHETIC_STORE_A_HOST},`,
    `,${SYNTHETIC_STORE_A_HOST}`,
    `${SYNTHETIC_STORE_A_HOST},*.blob.vercel-storage.com`,
  ]
  for (const mixed of mixedCases) {
    const envMixed = {
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
      MEDIA_OWNED_BLOB_HOSTS: mixed,
    }
    const cfg = resolveProjectBlobConfig(envMixed)
    assert.equal(cfg.status, 'invalid', `Mixed list "${mixed}" must fail closed`)
    assert.equal(cfg.errorCode, 'BLOB_OWNED_HOSTS_MALFORMED')
    assert.equal(getConfiguredOwnedBlobHosts(envMixed).size, 0)
    assert.equal(isTrustedMediaUrl(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, envMixed), false)
  }

  // Display compatibility vs storage ownership:
  // 1) Legitimately unconfigured env: display-compatible via isTrustedMediaUrl, NOT owned in resolveMediaIdentity
  const unconfiguredEnv = {}
  assert.equal(resolveProjectBlobConfig(unconfiguredEnv).status, 'unconfigured')
  assert.equal(getConfiguredOwnedBlobHosts(unconfiguredEnv).size, 0)
  assert.equal(isTrustedMediaUrl(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, unconfiguredEnv), true)
  assert.equal(
    resolveMediaIdentity(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, unconfiguredEnv)?.classification,
    'UNKNOWN_REQUIRES_REVIEW',
  )

  // 2) Explicitly trusted display host via TRUSTED_MEDIA_HOSTS remains display-compatible even when ownership config is invalid,
  //    but is NEVER promoted to owned MANAGED_STORAGE
  const invalidWithTrusted = {
    MEDIA_OWNED_BLOB_HOSTS: 'bad-host.example',
    TRUSTED_MEDIA_HOSTS: SYNTHETIC_STORE_A_HOST,
  }
  assert.equal(resolveProjectBlobConfig(invalidWithTrusted).status, 'invalid')
  assert.equal(getConfiguredOwnedBlobHosts(invalidWithTrusted).size, 0)
  assert.equal(isTrustedMediaUrl(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, invalidWithTrusted), true)
  assert.equal(
    resolveMediaIdentity(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, invalidWithTrusted)?.classification,
    'UNKNOWN_REQUIRES_REVIEW',
  )

  // 3) Conflicting VERCEL_BLOB_STORE_HOST vs MEDIA_OWNED_BLOB_HOSTS (even without token)
  const conflictHostsEnv = {
    VERCEL_BLOB_STORE_HOST: SYNTHETIC_STORE_A_HOST,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_B_HOST,
  }
  const conflictCfg = resolveProjectBlobConfig(conflictHostsEnv)
  assert.equal(conflictCfg.status, 'conflict')
  assert.equal(conflictCfg.errorCode, 'BLOB_CONFIG_CONFLICT')
  assert.equal(getConfiguredOwnedBlobHosts(conflictHostsEnv).size, 0)
})

// =========================================================================
// 2. PHASE 3.2A FINDING B — UPLOAD CALLBACK ERROR CLASSIFICATION & AUTH DEDUP
// =========================================================================

test('P32B-02: Callback persistence errors & unrelated RangeErrors return retryable 503 (never 400 or 401) and admin auth runs once', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const env = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
  }

  try {
    // 1. Single requireAdminAuth call on blob.generate-client-token (no redundant second call)
    let adminAuthCalls = 0
    const tokenBody = {
      type: 'blob.generate-client-token',
      payload: {
        pathname: 'media/single-auth.jpg',
        callbackUrl: 'https://www.sjundegunget.se/api/admin/blob-upload',
        clientPayload: JSON.stringify({ uploadOperationId: 'op-single-auth-01' }),
        multipart: true,
      },
    }
    const tokenRes = await processVercelBlobUploadRequest({
      body: tokenBody,
      request: createFakeIncomingRequest({ host: 'www.sjundegunget.se' }),
      requireAdminAuth: async () => {
        adminAuthCalls += 1
        return { id: 'admin-janis', username: 'janis' }
      },
      db: fixture.db,
      env,
    })
    assert.equal(tokenRes.type, 'blob.generate-client-token')
    assert.equal(adminAuthCalls, 1, 'requireAdminAuth must be called exactly once per token request')

    // Verify PENDING_UPLOAD reservation was created and bound to admin-janis
    const [pendingRow] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, 'op-single-auth-01'))
    assert.ok(pendingRow)
    assert.equal(pendingRow.lifecycleStatus, 'PENDING_UPLOAD')

    // 2. Signed callback with simulated DB persistence error -> retryable HTTP 503 (NOT 400)
    const completedBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: `https://${SYNTHETIC_STORE_A_HOST}/media/single-auth-xyz.jpg`,
          pathname: 'media/single-auth-xyz.jpg',
          contentType: 'image/jpeg',
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({ uploadOperationId: 'op-single-auth-01' }),
      },
    }
    const validSig = signVercelCallbackBody(completedBody, SYNTHETIC_TOKEN_A)

    const failingDb = {
      ...fixture.db,
      all: async () => {
        throw new Error('SQLITE_BUSY: database is locked')
      },
    }

    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: completedBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': validSig }),
          requireAdminAuth: async () => {
            throw new Error('Must never call requireAdminAuth on upload-completed')
          },
          db: failingDb,
          env,
        }),
      (err) =>
        err instanceof BlobUploadHandlerError
        && err.statusCode === 503
        && err.code === 'CALLBACK_PERSISTENCE_ERROR',
    )

    // 3. Unrelated RangeError thrown inside authenticated callback persistence -> HTTP 503 (NEVER 401!)
    const rangeErrorDb = {
      ...fixture.db,
      all: async () => {
        throw new RangeError('Invalid time value')
      },
    }
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: completedBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': validSig }),
          requireAdminAuth: async () => {
            throw new Error('Must never call requireAdminAuth on upload-completed')
          },
          db: rangeErrorDb,
          env,
        }),
      (err) =>
        err instanceof BlobUploadHandlerError
        && err.statusCode === 503
        && err.code === 'CALLBACK_PERSISTENCE_ERROR',
    )

    // 4. Retry the exact same signed callback after DB recovers -> succeeds & promotes PENDING_UPLOAD!
    const retryRes = await processVercelBlobUploadRequest({
      body: completedBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': validSig }),
      requireAdminAuth: async () => {
        throw new Error('Must never call requireAdminAuth on upload-completed')
      },
      db: fixture.db,
      env,
    })
    assert.deepEqual(retryRes, { type: 'blob.upload-completed', response: 'ok' })

    const [promoted] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, 'op-single-auth-01'))
    assert.equal(promoted.objectKey, 'media/single-auth-xyz.jpg')
    assert.equal(promoted.lifecycleStatus, 'UPLOADED_UNVERIFIED')

    // 5. Invalid hex signature (wrong byte length) BEFORE onUploadCompleted -> still 401 INVALID_CALLBACK_SIGNATURE
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: completedBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': 'deadbeefdeadbeef' }),
          requireAdminAuth: async () => {
            throw new Error('Must never call requireAdminAuth')
          },
          db: fixture.db,
          env,
        }),
      (err) =>
        err instanceof BlobUploadHandlerError
        && err.statusCode === 401
        && err.code === 'INVALID_CALLBACK_SIGNATURE',
    )
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// 3. DIRECT & FALLBACK INTEGRITY PARITY, VERIFIED / UNVERIFIED / MISMATCH
// =========================================================================

test('P32B-03: Direct upload verification validates provider metadata, distinguishes VERIFIED/UNVERIFIED/MISMATCH, and blocks MISMATCH from ACTIVE', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const env = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
  }

  try {
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const jpgBuf = await makeTinyJpeg(80, 60)
    const pngBuf = await makeTinyPng(48, 48)

    // 1. Valid image matching provider headObject + binary inspection -> VERIFIED / PENDING_ATTACHMENT
    provider.seedObject({
      objectKey: 'media/good-cover.jpg',
      data: jpgBuf,
      contentType: 'image/jpeg',
    })
    const verifiedRes = await handleVerifyDirectUpload(
      {
        url: `https://${SYNTHETIC_STORE_A_HOST}/media/good-cover.jpg`,
        pathname: 'media/good-cover.jpg',
        contentType: 'image/jpeg',
        sizeBytes: jpgBuf.byteLength,
        uploadOperationId: 'op-verify-good-01',
        ownerUserId: 'admin-janis',
      },
      {
        db: fixture.db,
        provider,
        fetchBuffer: async () => ({ buffer: jpgBuf, contentType: 'image/jpeg' }),
        env,
      },
    )
    assert.equal(verifiedRes.verified, true)
    assert.equal(verifiedRes.verificationStatus, 'VERIFIED')
    assert.equal(verifiedRes.verificationMethod, 'binary_and_provider_head')
    assert.equal(verifiedRes.width, 80)
    assert.equal(verifiedRes.height, 60)

    // 2. Disguised PNG bytes uploaded as .jpg -> MISMATCH / REQUIRES_REVIEW, rejected 422, NEVER deleted
    provider.seedObject({
      objectKey: 'media/disguised.jpg',
      data: pngBuf,
      contentType: 'image/jpeg',
    })
    await assert.rejects(
      () =>
        handleVerifyDirectUpload(
          {
            url: `https://${SYNTHETIC_STORE_A_HOST}/media/disguised.jpg`,
            pathname: 'media/disguised.jpg',
            contentType: 'image/jpeg',
            sizeBytes: pngBuf.byteLength,
            uploadOperationId: 'op-verify-mismatch-01',
            ownerUserId: 'admin-janis',
          },
          {
            db: fixture.db,
            provider,
            fetchBuffer: async () => ({ buffer: pngBuf, contentType: 'image/jpeg' }),
            env,
          },
        ),
      (err) => err instanceof DirectUploadValidationError && err.statusCode === 422 && err.code === 'UPLOAD_INTEGRITY_MISMATCH',
    )

    const [mismatchRow] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, 'op-verify-mismatch-01'))
    assert.equal(mismatchRow.verificationStatus, 'MISMATCH')
    assert.equal(mismatchRow.lifecycleStatus, 'REQUIRES_REVIEW')
    assert.equal(provider.counters.deletes, 0, 'Must never auto-delete mismatched objects')

    // Even if a content save references the MISMATCH URL, syncFieldMediaReferences MUST NOT promote it to ACTIVE
    await syncFieldMediaReferences(fixture.db, {
      entityType: 'song',
      entityId: 'song-mismatch-test',
      fieldName: 'cover_image',
      urls: [`https://${SYNTHETIC_STORE_A_HOST}/media/disguised.jpg`],
      env,
    })
    const [afterAttach] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, mismatchRow.id))
    assert.equal(afterAttach.verificationStatus, 'MISMATCH')
    assert.equal(afterAttach.lifecycleStatus, 'REQUIRES_REVIEW', 'MISMATCH asset must NEVER become ACTIVE')

    // 3. Size mismatch between expected client size and provider headObject -> MISMATCH
    provider.seedObject({
      objectKey: 'media/size-mismatch.mp3',
      sizeBytes: 4096,
      contentType: 'audio/mpeg',
    })
    const sizeMismatch = await verifyDirectUploadedObject(
      {
        url: `https://${SYNTHETIC_STORE_A_HOST}/media/size-mismatch.mp3`,
        contentType: 'audio/mpeg',
        sizeBytes: 99999,
      },
      { provider, env },
    )
    assert.equal(sizeMismatch.verified, false)
    assert.equal(sizeMismatch.verificationStatus, 'MISMATCH')
    assert.equal(sizeMismatch.recommendedLifecycleStatus, 'REQUIRES_REVIEW')

    // 4. Client-only metadata without provider headObject -> UNVERIFIED (rejected 422 from becoming active)
    await assert.rejects(
      () =>
        handleVerifyDirectUpload(
          {
            url: `https://${SYNTHETIC_STORE_A_HOST}/media/client-only.mp3`,
            contentType: 'audio/mpeg',
            sizeBytes: 12345,
          },
          {
            db: fixture.db,
            // Explicitly pass provider without headObject capability
            provider: {
              providerId: 'memory',
              isAvailable: () => true,
              upload: async () => { throw new Error('unused') },
              delete: async () => { throw new Error('unused') },
              getPublicUrl: (k) => k,
              getCapabilities: () => ({
                supportsDirectClientUpload: true,
                supportsHeadObject: false,
                supportsListObjects: false,
                supportsConditionalWrite: false,
                supportsSha256OnHead: false,
                isLocalOnly: true,
              }),
            },
            env,
          },
        ),
      (err) => err instanceof DirectUploadValidationError && err.statusCode === 422 && err.code === 'UPLOAD_UNVERIFIED',
    )
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// 4. STORAGE SUCCESS + DB FAILURE, LOST RESPONSES, RETRIES & BINDING CONFLICTS
// =========================================================================

test('P32B-04: Storage success followed by DB failure, lost response, and retries reuse object via headObject with zero duplicates', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const env = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
  }

  try {
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const jpgBuf = await makeTinyJpeg(64, 64)
    const opId = 'op-retry-recovery-001'

    // Attempt 1: Storage succeeds, then DB write fails (simulated SQLITE_BUSY on register)
    let failOnInsertOrUpdate = true
    const flakyDb = new Proxy(fixture.db, {
      get(target, prop, receiver) {
        if (prop === 'update' && failOnInsertOrUpdate) {
          return () => {
            throw new Error('SQLITE_BUSY: transient DB failure after storage write')
          }
        }
        const val = Reflect.get(target, prop, receiver)
        return typeof val === 'function' ? val.bind(target) : val
      },
    })

    await assert.rejects(
      () =>
        handleAdminServerUpload(
          {
            data: jpgBuf,
            filename: 'poster.jpg',
            contentType: 'image/jpeg',
            uploadOperationId: opId,
            ownerUserId: 'admin-janis',
          },
          { db: flakyDb, provider, env },
        ),
      (err) =>
        err instanceof AdminUploadError
        && err.statusCode === 503
        && err.code === 'REGISTRY_PERSISTENCE_ERROR'
        && err.retryable === true,
    )
    assert.equal(provider.counters.uploads, 1, 'Storage upload ran once before DB failure')

    // Attempt 2: Retry with SAME uploadOperationId -> checks headObject, recovers object with ZERO duplicate upload!
    failOnInsertOrUpdate = false
    const recovered = await handleAdminServerUpload(
      {
        data: jpgBuf,
        filename: 'poster.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opId,
        ownerUserId: 'admin-janis',
      },
      { db: fixture.db, provider, env },
    )
    assert.equal(recovered.success, true)
    assert.equal(recovered.reusedExisting, true)
    assert.equal(provider.counters.uploads, 1, 'Retry MUST NOT issue a second storage write')
    assert.ok(provider.counters.heads >= 1, 'Retry MUST inspect provider headObject first')

    // Attempt 3: Repeat retry after completion -> returns existing completed asset with ZERO storage writes
    const repeated = await handleAdminServerUpload(
      {
        data: jpgBuf,
        filename: 'poster.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: opId,
        ownerUserId: 'admin-janis',
      },
      { db: fixture.db, provider, env },
    )
    assert.equal(repeated.url, recovered.url)
    assert.equal(repeated.reusedExisting, true)
    assert.equal(provider.counters.uploads, 1)

    // Attempt 4: Unsafe reuse by a DIFFERENT authenticated admin -> HTTP 409 conflict
    await assert.rejects(
      () =>
        handleAdminServerUpload(
          {
            data: jpgBuf,
            filename: 'poster.jpg',
            contentType: 'image/jpeg',
            uploadOperationId: opId,
            ownerUserId: 'admin-bosse',
          },
          { db: fixture.db, provider, env },
        ),
      (err) => err instanceof AdminUploadError && err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_CONFLICT',
    )

    // Attempt 5: Unsafe reuse with DIFFERENT binary content -> HTTP 409 conflict
    const otherJpg = await makeTinyJpeg(96, 96)
    await assert.rejects(
      () =>
        handleAdminServerUpload(
          {
            data: otherJpg,
            filename: 'other.jpg',
            contentType: 'image/jpeg',
            uploadOperationId: opId,
            ownerUserId: 'admin-janis',
          },
          { db: fixture.db, provider, env },
        ),
      (err) => err instanceof AdminUploadError && err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_CONFLICT',
    )

    // Attempt 6: Lost response (storage wrote object but threw ETIMEDOUT) -> classified uncertain, retry recovers cleanly
    const lostOpId = 'op-lost-response-002'
    let simulateLostResponse = true
    const origUpload = provider.upload.bind(provider)
    provider.upload = async (uploadInput) => {
      const res = await origUpload(uploadInput)
      if (simulateLostResponse) {
        simulateLostResponse = false
        throw new Error('ETIMEDOUT: socket hang up after remote write')
      }
      return res
    }
    await assert.rejects(
      () =>
        handleAdminServerUpload(
          {
            data: otherJpg,
            filename: 'lost.jpg',
            contentType: 'image/jpeg',
            uploadOperationId: lostOpId,
            ownerUserId: 'admin-janis',
          },
          { db: fixture.db, provider, env },
        ),
      (err) =>
        err instanceof AdminUploadError
        && err.statusCode === 503
        && err.outcome === 'uncertain_completion'
        && err.retryable === true,
    )
    const uploadsAfterLost = provider.counters.uploads
    const recoveredLost = await handleAdminServerUpload(
      {
        data: otherJpg,
        filename: 'lost.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: lostOpId,
        ownerUserId: 'admin-janis',
      },
      { db: fixture.db, provider, env },
    )
    assert.equal(recoveredLost.reusedExisting, true)
    assert.equal(provider.counters.uploads, uploadsAfterLost, 'Lost-response retry must reuse object without re-uploading')
    assert.equal(provider.counters.deletes, 0)
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// 5. DETERMINISTIC CONCURRENCY INTERLEAVING (ATOMIC CAS VERIFICATION)
// =========================================================================

test('P32B-05: Deterministic concurrency interleaving proves atomic CAS prevents stale writes from reversing VERIFIED or MISMATCH states', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const env = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
  }

  try {
    const url = `https://${SYNTHETIC_STORE_A_HOST}/media/race-cover.jpg`

    // Seed initial PENDING_UPLOAD / UNVERIFIED row
    const seeded = await registerMediaAsset(fixture.db, {
      url,
      contentType: 'application/octet-stream',
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'PENDING_UPLOAD',
      uploadOperationId: 'op-race-001',
      env,
    })
    assert.ok(seeded)

    // Interleaving 1:
    // Writer A (delayed UNVERIFIED / UPLOADED_UNVERIFIED callback) reads stale PENDING_UPLOAD row and pauses BEFORE UPDATE.
    // Writer B (VERIFIED / PENDING_ATTACHMENT with inspected 800x600 JPEG metadata) reads and commits FIRST.
    // Writer A resumes -> CAS detects stale updatedAt/state -> re-reads fresh row -> merges -> returns 'unchanged'!
    let writerAPausedResolve
    const writerAPaused = new Promise((resolve) => {
      writerAPausedResolve = resolve
    })
    let releaseWriterA
    const writerAGate = new Promise((resolve) => {
      releaseWriterA = resolve
    })

    let writerAAttempts = 0
    const writerAPromise = registerMediaAsset(fixture.db, {
      url,
      contentType: 'application/octet-stream',
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'UPLOADED_UNVERIFIED',
      uploadOperationId: 'op-race-001',
      beforeUpdate: async () => {
        writerAAttempts += 1
        writerAPausedResolve()
        await writerAGate
      },
      env,
    })

    await writerAPaused

    const writerBResult = await registerMediaAsset(fixture.db, {
      url,
      contentType: 'image/jpeg',
      detectedMediaType: 'image/jpeg',
      sizeBytes: 42000,
      width: 800,
      height: 600,
      verificationStatus: 'VERIFIED',
      lifecycleStatus: 'PENDING_ATTACHMENT',
      uploadOperationId: 'op-race-001',
      env,
    })
    assert.equal(writerBResult?.action, 'updated')

    releaseWriterA()
    const writerAResult = await writerAPromise
    assert.equal(writerAAttempts, 1)
    assert.equal(writerAResult?.action, 'unchanged', 'Stale UNVERIFIED writer must NOT overwrite VERIFIED row')

    const [rowAfter1] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, seeded.id))
    assert.equal(rowAfter1.verificationStatus, 'VERIFIED')
    assert.equal(rowAfter1.lifecycleStatus, 'PENDING_ATTACHMENT')
    assert.equal(rowAfter1.contentType, 'image/jpeg')
    assert.equal(rowAfter1.width, 800)
    assert.equal(rowAfter1.height, 600)

    // Interleaving 2:
    // Writer C (VERIFIED / PENDING_ATTACHMENT) reads row and pauses BEFORE UPDATE while
    // Writer D (MISMATCH / REQUIRES_REVIEW) commits FIRST.
    // Writer C resumes -> CAS detects stale state -> re-reads MISMATCH -> preserves MISMATCH & REQUIRES_REVIEW!
    let writerCPausedResolve
    const writerCPaused = new Promise((resolve) => {
      writerCPausedResolve = resolve
    })
    let releaseWriterC
    const writerCGate = new Promise((resolve) => {
      releaseWriterC = resolve
    })

    const writerCPromise = registerMediaAsset(fixture.db, {
      url,
      contentType: 'image/jpeg',
      sha256: 'abc123verifiedsha',
      verificationStatus: 'VERIFIED',
      lifecycleStatus: 'PENDING_ATTACHMENT',
      beforeUpdate: async () => {
        writerCPausedResolve()
        await writerCGate
      },
      env,
    })

    await writerCPaused

    const writerDResult = await registerMediaAsset(fixture.db, {
      url,
      contentType: 'image/png',
      verificationStatus: 'MISMATCH',
      lifecycleStatus: 'REQUIRES_REVIEW',
      env,
    })
    assert.equal(writerDResult?.action, 'updated')

    releaseWriterC()
    await writerCPromise

    const [rowAfter2] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, seeded.id))
    assert.equal(rowAfter2.verificationStatus, 'MISMATCH', 'MISMATCH must never be downgraded to VERIFIED by a stale writer')
    assert.equal(rowAfter2.lifecycleStatus, 'REQUIRES_REVIEW', 'REQUIRES_REVIEW must never be downgraded to PENDING_ATTACHMENT')

    // Interleaving 3: Manual protection always dominates
    await setMediaAssetProtection(fixture.db, seeded.id, { isProtected: true, reason: 'Manual admin hold' })
    await registerMediaAsset(fixture.db, {
      url,
      verificationStatus: 'UNVERIFIED',
      lifecycleStatus: 'UPLOADED_UNVERIFIED',
      env,
    })
    const [rowAfter3] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, seeded.id))
    assert.equal(rowAfter3.lifecycleStatus, 'PROTECTED')
    assert.equal(Boolean(rowAfter3.isProtected), true)
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// 6. PENDING_UPLOAD RECOVERY
// =========================================================================

test('P32B-06: recoverPendingUploadOperation safely recovers present, mismatched, missing, and uncertain pending uploads without deleting', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const env = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
  }

  try {
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const jpgBuf = await makeTinyJpeg(32, 32)
    const sha = crypto.createHash('sha256').update(jpgBuf).digest('hex')

    // Case A: Interrupted PENDING_UPLOAD where object landed in storage -> recovers to VERIFIED / PENDING_ATTACHMENT
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: 'op-pend-found',
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-janis',
        uploadContext: 'admin-upload',
        expectedPathname: 'found.jpg',
        expectedContentType: 'image/jpeg',
        expectedSizeBytes: jpgBuf.byteLength,
        expectedSha256: sha,
        plannedObjectKey: 'media/op-pend-found.jpg',
      },
      env,
    })
    provider.seedObject({
      objectKey: 'media/op-pend-found.jpg',
      data: jpgBuf,
      contentType: 'image/jpeg',
    })
    const recFound = await recoverPendingUploadOperation(fixture.db, 'op-pend-found', {
      provider,
      fetchBuffer: async () => ({ buffer: jpgBuf, contentType: 'image/jpeg' }),
      env,
    })
    assert.equal(recFound.status, 'recovered_verified')
    assert.equal(recFound.verificationStatus, 'VERIFIED')
    assert.equal(recFound.lifecycleStatus, 'PENDING_ATTACHMENT')

    // Case A2: Interrupted PENDING_UPLOAD image WITHOUT fetchBuffer -> recovered_unverified (never VERIFIED without binary check)
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: 'op-pend-uninspected-img',
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-janis',
        uploadContext: 'admin-upload',
        expectedPathname: 'uninspected.jpg',
        expectedContentType: 'image/jpeg',
        expectedSizeBytes: jpgBuf.byteLength,
        plannedObjectKey: 'media/op-pend-uninspected.jpg',
      },
      env,
    })
    provider.seedObject({
      objectKey: 'media/op-pend-uninspected.jpg',
      data: jpgBuf,
      contentType: 'image/jpeg',
    })
    const recUninspected = await recoverPendingUploadOperation(fixture.db, 'op-pend-uninspected-img', { provider, env })
    assert.equal(recUninspected.status, 'recovered_unverified')
    assert.equal(recUninspected.verificationStatus, 'UNVERIFIED')
    assert.equal(recUninspected.lifecycleStatus, 'UPLOADED_UNVERIFIED')

    // Case A3: Interrupted direct upload without deterministic plannedObjectKey -> stays uncertain (never false MISSING)
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: 'op-pend-direct-nodet',
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-janis',
        uploadContext: 'admin-direct',
        expectedPathname: 'media/direct-random.jpg',
      },
      env,
    })
    const recDirectUncertain = await recoverPendingUploadOperation(fixture.db, 'op-pend-direct-nodet', { provider, env })
    assert.equal(recDirectUncertain.status, 'uncertain')

    // Case B: Interrupted PENDING_UPLOAD where object is absent in storage -> MISSING / REQUIRES_REVIEW (no delete)
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: 'op-pend-missing',
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-janis',
        uploadContext: 'admin-upload',
        expectedPathname: 'missing.jpg',
        plannedObjectKey: 'media/op-pend-missing.jpg',
      },
      env,
    })
    const recMissing = await recoverPendingUploadOperation(fixture.db, 'op-pend-missing', { provider, env })
    assert.equal(recMissing.status, 'missing_in_storage')
    assert.equal(recMissing.verificationStatus, 'MISSING')
    assert.equal(recMissing.lifecycleStatus, 'REQUIRES_REVIEW')

    // Case C: Interrupted PENDING_UPLOAD where object in storage has wrong size -> MISMATCH / REQUIRES_REVIEW
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: 'op-pend-mismatch',
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-janis',
        uploadContext: 'admin-upload',
        expectedPathname: 'badsize.jpg',
        expectedSizeBytes: 999999,
        plannedObjectKey: 'media/op-pend-mismatch.jpg',
      },
      env,
    })
    provider.seedObject({
      objectKey: 'media/op-pend-mismatch.jpg',
      data: jpgBuf,
      contentType: 'image/jpeg',
    })
    const recMismatch = await recoverPendingUploadOperation(fixture.db, 'op-pend-mismatch', { provider, env })
    assert.equal(recMismatch.status, 'mismatch')
    assert.equal(recMismatch.verificationStatus, 'MISMATCH')
    assert.equal(recMismatch.lifecycleStatus, 'REQUIRES_REVIEW')

    // Case D: Provider headObject throws transient error -> stays PENDING_UPLOAD (uncertain)
    await reserveOrRecoverUploadOperation(fixture.db, {
      uploadOperationId: 'op-pend-uncertain',
      storageProvider: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      binding: {
        ownerUserId: 'admin-janis',
        uploadContext: 'admin-upload',
        plannedObjectKey: 'media/op-pend-uncertain.jpg',
      },
      env,
    })
    const failingHeadProvider = {
      ...provider,
      headObject: async () => {
        throw new Error('ECONNRESET')
      },
    }
    const recUncertain = await recoverPendingUploadOperation(fixture.db, 'op-pend-uncertain', {
      provider: failingHeadProvider,
      env,
    })
    assert.equal(recUncertain.status, 'uncertain')
    const [stillPending] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, 'op-pend-uncertain'))
    assert.equal(stillPending.lifecycleStatus, 'PENDING_UPLOAD')

    assert.equal(provider.counters.deletes, 0)
  } finally {
    await fixture.cleanup()
  }
})

// =========================================================================
// 7. FAN CENTRAL STORAGE INTEGRATION & NO UNINTENDED LOCAL FALLBACK
// =========================================================================

test('P32B-07: Fan Central uses storage abstraction, validates binary images, rejects unintended local fallback, and supports isolated E2E', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-fan-e2e-'))
  const publicUploadsDir = path.resolve(process.cwd(), 'public/media/uploads')
  const beforePublicFiles = (await fs.readdir(publicUploadsDir)).sort()

  try {
    const jpgBuf = await makeTinyJpeg(64, 64)
    const gifBuf = await makeTinyGif()

    // 1. Happy path with controlled provider -> pending submission + VERIFIED ACTIVE media_assets + media_references
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const envProd = {
      NODE_ENV: 'production',
      VERCEL: '1',
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
      MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
    }
    const ok = await handleFanCentralUpload(
      {
        fileData: jpgBuf,
        filename: 'crowd.jpg',
        contentType: 'image/jpeg',
        email: 'fan@example.com',
        caption: 'Bästa spelningen!',
        rulesAccepted: true,
        uploadOperationId: 'fan-op-001',
      },
      { db: fixture.db, provider, env: envProd },
    )
    assert.equal(ok.success, true)
    assert.ok(ok.mediaUrl.startsWith(`https://${SYNTHETIC_STORE_A_HOST}/fan-central/`))
    assert.equal(provider.counters.uploads, 1)

    const [sub] = await fixture.db
      .select()
      .from(schema.fanSubmissions)
      .where(eq(schema.fanSubmissions.id, ok.submissionId))
    assert.equal(sub.status, 'pending')
    assert.equal(sub.mediaUrl, ok.mediaUrl)

    const [asset] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, 'fan-op-001'))
    assert.equal(asset.verificationStatus, 'VERIFIED')
    assert.equal(asset.lifecycleStatus, 'ACTIVE')

    // 2. Spoofed non-image bytes with .jpg extension & GIF bytes rejected BEFORE storage write
    await assert.rejects(
      () =>
        handleFanCentralUpload(
          {
            fileData: Buffer.from('<html>not a jpeg</html>'),
            filename: 'spoof.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            rulesAccepted: true,
          },
          { db: fixture.db, provider, env: envProd },
        ),
      (err) => err instanceof FanUploadError && err.statusCode === 400 && err.code === 'INVALID_FILE_TYPE',
    )
    await assert.rejects(
      () =>
        handleFanCentralUpload(
          {
            fileData: gifBuf,
            filename: 'anim.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            rulesAccepted: true,
          },
          { db: fixture.db, provider, env: envProd },
        ),
      (err) => err instanceof FanUploadError && err.statusCode === 400 && err.code === 'INVALID_FILE_TYPE',
    )
    assert.equal(provider.counters.uploads, 1, 'Rejected files must create zero storage objects')

    // 3. Banned email rejected with 403 BEFORE storage write
    await fixture.db.insert(schema.bannedEmails).values({
      id: 'ban-1',
      email: 'banned@example.com',
      reason: 'spam',
    })
    await assert.rejects(
      () =>
        handleFanCentralUpload(
          {
            fileData: jpgBuf,
            filename: 'crowd.jpg',
            contentType: 'image/jpeg',
            email: 'banned@example.com',
            rulesAccepted: true,
          },
          { db: fixture.db, provider, env: envProd },
        ),
      (err) => err instanceof FanUploadError && err.statusCode === 403 && err.code === 'BANNED_EMAIL',
    )
    assert.equal(provider.counters.uploads, 1)

    // 4. Production with missing Blob token -> fails closed (500), ZERO local filesystem fallback
    await assert.rejects(
      () =>
        handleFanCentralUpload(
          {
            fileData: jpgBuf,
            filename: 'crowd.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            rulesAccepted: true,
          },
          { db: fixture.db, env: { NODE_ENV: 'production', VERCEL: '1' } },
        ),
      (err) => err instanceof FanUploadError && err.statusCode === 500 && err.code === 'BLOB_NOT_CONFIGURED',
    )

    // 5. Ambiguous remote storage failure -> fails with retryable 503, ZERO local filesystem fallback!
    const failingRemoteProvider = {
      ...provider,
      providerId: 'vercel-blob',
      upload: async () => {
        throw new Error('503 Service Unavailable from upstream Blob store')
      },
    }
    await assert.rejects(
      () =>
        handleFanCentralUpload(
          {
            fileData: jpgBuf,
            filename: 'crowd.jpg',
            contentType: 'image/jpeg',
            email: 'fan@example.com',
            rulesAccepted: true,
          },
          { db: fixture.db, provider: failingRemoteProvider, env: { NODE_ENV: 'development' } },
        ),
      (err) => err instanceof FanUploadError && err.statusCode === 503 && err.code === 'STORAGE_WRITE_UNCERTAIN',
    )

    // 6. Isolated E2E mode writes cleanly to isolated E2E_MEDIA_ROOT, NOT public/media/uploads
    const e2eRes = await handleFanCentralUpload(
      {
        fileData: jpgBuf,
        filename: 'e2e-fan.jpg',
        contentType: 'image/jpeg',
        email: 'e2e@example.com',
        rulesAccepted: true,
      },
      {
        db: fixture.db,
        env: {
          NODE_ENV: 'development',
          E2E_LOCAL_STORAGE: '1',
          E2E_MEDIA_ROOT: isolatedRoot,
        },
      },
    )
    assert.equal(e2eRes.success, true)
    assert.ok(e2eRes.mediaUrl.startsWith('/api/e2e-media/e2e-uploads/'))

    const afterPublicFiles = (await fs.readdir(publicUploadsDir)).sort()
    assert.deepEqual(afterPublicFiles, beforePublicFiles, 'public/media/uploads must remain untouched')
    assert.equal(provider.counters.deletes, 0)
  } finally {
    await fixture.cleanup()
    await fs.rm(isolatedRoot, { recursive: true, force: true }).catch(() => {})
  }
})

// =========================================================================
// 8. LEGACY COMPATIBILITY, REGISTRY DISABLED/UNMIGRATED & CROSS-PROJECT ISOLATION
// =========================================================================

test('P32B-08: Registry-disabled/unmigrated compatibility, failure classification, and cross-project storage isolation', async () => {
  const unmigrated = await createDisposableDb({ migrated: false })

  try {
    const jpgBuf = await makeTinyJpeg(32, 32)
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })

    // 1. Unmigrated DB in auto mode: admin server upload still succeeds & deterministic headObject retry still avoids duplicates!
    const r1 = await handleAdminServerUpload(
      {
        data: jpgBuf,
        filename: 'legacy.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: 'op-unmigrated-001',
        ownerUserId: 'admin-janis',
      },
      { db: unmigrated.db, provider, env: { MEDIA_REGISTRY_MODE: 'auto' } },
    )
    assert.equal(r1.success, true)
    assert.equal(provider.counters.uploads, 1)

    const r2 = await handleAdminServerUpload(
      {
        data: jpgBuf,
        filename: 'legacy.jpg',
        contentType: 'image/jpeg',
        uploadOperationId: 'op-unmigrated-001',
        ownerUserId: 'admin-janis',
      },
      { db: unmigrated.db, provider, env: { MEDIA_REGISTRY_MODE: 'disabled' } },
    )
    assert.equal(r2.reusedExisting, true)
    assert.equal(provider.counters.uploads, 1, 'Even with registry disabled, deterministic headObject prevents duplicate upload')

    // 2. Cross-project isolation: unrelated *READ_WRITE_TOKEN is NEVER selected in production or dev
    const foreignOnlyProdEnv = {
      NODE_ENV: 'production',
      VERCEL: '1',
      OTHER_APP_BLOB_READ_WRITE_TOKEN: SYNTHETIC_FOREIGN_TOKEN,
    }
    assert.equal(resolveProjectBlobConfig(foreignOnlyProdEnv).status, 'unconfigured')
    assert.throws(
      () => resolveStrictMediaStorageProvider(foreignOnlyProdEnv),
      (err) => err instanceof BlobConfigError && err.code === 'BLOB_NOT_CONFIGURED',
    )

    // 3. Definite failure vs uncertain completion classification
    assert.equal(classifyStorageFailure(new BlobConfigError('BLOB_NOT_CONFIGURED', 'missing')), 'definite_failure')
    assert.equal(classifyStorageFailure(new DirectUploadValidationError('bad', 415)), 'definite_failure')
    assert.equal(classifyStorageFailure(new MediaUploadOperationConflictError()), 'definite_failure')
    assert.equal(classifyStorageFailure(new Error('ETIMEDOUT')), 'uncertain_completion')
    assert.equal(classifyStorageFailure({ statusCode: 503 }), 'uncertain_completion')
    assert.equal(provider.counters.deletes, 0)
  } finally {
    await unmigrated.cleanup()
  }
})

// =========================================================================
// 9. INDEPENDENT REVIEW HARDENING REGRESSIONS
// =========================================================================

test('P32B-09: Independent review hardening — corrupt direct upload persists MISMATCH, cross-context op rejected, completed token op rejected, Fan Central retry deduplicates submission', async () => {
  const fixture = await createDisposableDb({ migrated: true })
  const env = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST,
  }

  try {
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
      storeNamespace: SYNTHETIC_STORE_A_HOST,
    })
    const jpgBuf = await makeTinyJpeg(48, 48)

    // 1. Corrupt/HTML bytes uploaded under .jpg -> throws 415 AND persists MISMATCH / REQUIRES_REVIEW in media_assets
    const corruptBytes = Buffer.from('<html><body>not an image</body></html>')
    provider.seedObject({
      objectKey: 'media/corrupt-direct.jpg',
      data: corruptBytes,
      contentType: 'image/jpeg',
    })
    await assert.rejects(
      () =>
        handleVerifyDirectUpload(
          {
            url: `https://${SYNTHETIC_STORE_A_HOST}/media/corrupt-direct.jpg`,
            pathname: 'media/corrupt-direct.jpg',
            contentType: 'image/jpeg',
            sizeBytes: corruptBytes.byteLength,
            uploadOperationId: 'op-corrupt-direct-01',
            ownerUserId: 'admin-janis',
          },
          {
            db: fixture.db,
            provider,
            fetchBuffer: async () => ({ buffer: corruptBytes, contentType: 'image/jpeg' }),
            env,
          },
        ),
      (err) => err instanceof DirectUploadValidationError && err.statusCode === 415,
    )
    const [corruptRow] = await fixture.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.uploadOperationId, 'op-corrupt-direct-01'))
    assert.equal(corruptRow.verificationStatus, 'MISMATCH')
    assert.equal(corruptRow.lifecycleStatus, 'REQUIRES_REVIEW')

    // 2. Retrying blob.generate-client-token with an already-completed uploadOperationId -> 409 Conflict
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: {
            type: 'blob.generate-client-token',
            payload: {
              pathname: 'media/corrupt-direct.jpg',
              callbackUrl: 'https://www.sjundegunget.se/api/admin/blob-upload',
              clientPayload: JSON.stringify({ uploadOperationId: 'op-corrupt-direct-01' }),
            },
          },
          request: createFakeIncomingRequest({ host: 'www.sjundegunget.se' }),
          requireAdminAuth: async () => ({ id: 'admin-janis' }),
          db: fixture.db,
          env,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 409 && err.code === 'UPLOAD_OPERATION_ALREADY_COMPLETED',
    )

    // 3. Fan Central retry with same uploadOperationId does NOT create duplicate fan_submissions row
    const fan1 = await handleFanCentralUpload(
      {
        fileData: jpgBuf,
        filename: 'fan-dedup.jpg',
        contentType: 'image/jpeg',
        email: 'dedup@example.com',
        rulesAccepted: true,
        uploadOperationId: 'fan-dedup-op-01',
      },
      { db: fixture.db, provider, env },
    )
    const fan2 = await handleFanCentralUpload(
      {
        fileData: jpgBuf,
        filename: 'fan-dedup.jpg',
        contentType: 'image/jpeg',
        email: 'dedup@example.com',
        rulesAccepted: true,
        uploadOperationId: 'fan-dedup-op-01',
      },
      { db: fixture.db, provider, env },
    )
    assert.equal(fan2.reusedExisting, true)
    assert.equal(fan2.submissionId, fan1.submissionId, 'Retry must reuse existing submission without creating a duplicate row')
    const allSubs = await fixture.db
      .select()
      .from(schema.fanSubmissions)
      .where(eq(schema.fanSubmissions.mediaUrl, fan1.mediaUrl))
    assert.equal(allSubs.length, 1)

    // 4. Cross-context uploadOperationId (fan-central op passed to admin verify-upload) -> 409 Conflict
    await assert.rejects(
      () =>
        handleVerifyDirectUpload(
          {
            url: fan1.mediaUrl,
            uploadOperationId: 'fan-dedup-op-01',
            ownerUserId: 'admin-janis',
          },
          { db: fixture.db, provider, env },
        ),
      (err) => err instanceof MediaUploadOperationConflictError,
    )

    // 5. Fan Central post-upload DB persistence error returns retryable 503 (uncertain_completion)
    const failingTxDb = new Proxy(fixture.db, {
      get(target, prop, receiver) {
        if (prop === 'transaction') {
          return async () => {
            throw new Error('SQLITE_BUSY: database is locked')
          }
        }
        const val = Reflect.get(target, prop, receiver)
        return typeof val === 'function' ? val.bind(target) : val
      },
    })
    await assert.rejects(
      () =>
        handleFanCentralUpload(
          {
            fileData: jpgBuf,
            filename: 'fan-db-fail.jpg',
            contentType: 'image/jpeg',
            email: 'dbfail@example.com',
            rulesAccepted: true,
            uploadOperationId: 'fan-db-fail-op-01',
          },
          { db: failingTxDb, provider, env },
        ),
      (err) => err instanceof FanUploadError && err.statusCode === 503 && err.retryable === true && err.outcome === 'uncertain_completion',
    )

    assert.equal(provider.counters.deletes, 0)
  } finally {
    await fixture.cleanup()
  }
})
