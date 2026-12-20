import test from 'node:test'
import assert from 'node:assert/strict'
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
import { checkDatabaseSchema } from '../../scripts/check-db.mjs'
import { LocalMediaStorageProvider } from '../../server/utils/storage/localProvider.ts'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import {
  DirectUploadValidationError,
  validateDirectUploadPathname,
  verifyDirectUploadedObject,
} from '../../server/utils/directUploadPolicy.ts'
import {
  computeNextUpdatedAt,
  InvalidConcurrencyTokenError,
  parseExpectedUpdatedAtStrict,
} from '../../server/utils/optimisticConcurrency.ts'
import { saveGigWithSetlist, GigConflictError } from '../../server/utils/gigSetlist.ts'
import {
  extractEmbeddedMediaUrls,
  resolveMediaIdentity,
} from '../../server/utils/media/resolver.ts'
import {
  computeRetentionEligibleAt,
  DEFAULT_RETENTION_DAYS,
  evaluateRetentionEligibility,
  formatAdminRetentionDateStockholm,
  isMediaRegistryAvailable,
  MS_PER_DAY,
  registerMediaAsset,
  removeAllEntityMediaReferences,
  setMediaAssetProtection,
  syncFieldMediaReferences,
  syncFieldMediaReferencesIfReady,
} from '../../server/utils/media/registry.ts'
import { runMediaReconciliation } from '../../server/utils/media/reconciliation.ts'

const SYNTHETIC_MEDIA_ENV = {
  MEDIA_OWNED_BLOB_HOSTS: [
    'store1.public.blob.vercel-storage.com',
    'abc123.public.blob.vercel-storage.com',
    'hist.public.blob.vercel-storage.com',
    'curr.public.blob.vercel-storage.com',
  ].join(','),
}

async function createMigratedTempDb() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-phase3-db-'))
  const dbPath = path.join(dir, 'test.db')
  const client = createClient({ url: pathToFileURL(dbPath).href })
  await migrateDatabase(client, { silent: true })
  const db = drizzle(client, { schema })
  return {
    dir,
    client,
    db,
    async cleanup() {
      client.close()
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {})
    },
  }
}

async function makeTinyJpeg() {
  return await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 160, g: 95, b: 30 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer()
}

// =========================================================================
// PHASE 2.1 — ISOLATED STORAGE, DIRECT-UPLOAD PARITY & CONCURRENCY
// =========================================================================

test('PP-05: Isolated LocalMediaStorageProvider writes outside public/media/uploads and serves /api/e2e-media/', async () => {
  const publicUploadsDir = path.resolve(process.cwd(), 'public/media/uploads')
  const beforeFiles = (await fs.readdir(publicUploadsDir)).sort()
  const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-e2e-isolated-'))

  try {
    const provider = new LocalMediaStorageProvider({
      publicRootDir: isolatedRoot,
      defaultPrefix: 'e2e-uploads',
      publicUrlPrefix: '/api/e2e-media/',
      storeNamespace: 'e2e-isolated',
    })
    const jpg = await makeTinyJpeg()
    const uploaded = await provider.upload({
      objectKey: 'e2e-uploads/test-cover.jpg',
      data: jpg,
      contentType: 'image/jpeg',
      uploadOperationId: 'op-iso-1',
    })

    assert.equal(uploaded.publicUrl, '/api/e2e-media/e2e-uploads/test-cover.jpg')
    assert.equal(uploaded.storeNamespace, 'e2e-isolated')
    const head = await provider.headObject(uploaded.publicUrl)
    assert.ok(head)
    assert.equal(head.sizeBytes, jpg.byteLength)
    assert.equal(head.sha256, uploaded.sha256)

    const afterFiles = (await fs.readdir(publicUploadsDir)).sort()
    assert.deepEqual(afterFiles, beforeFiles, 'public/media/uploads must remain completely untouched')
  } finally {
    await fs.rm(isolatedRoot, { recursive: true, force: true })
  }
})

test('PP-10, PP-11, PP-12: Direct-upload pathname policy & post-upload image integrity parity with server fallback', async () => {
  // Valid direct upload paths
  const okImg = validateDirectUploadPathname('media/my-cover.jpg')
  assert.equal(okImg.isImage, true)
  assert.equal(okImg.extension, '.jpg')

  const okAudio = validateDirectUploadPathname('media/track-master.mp3')
  assert.equal(okAudio.isImage, false)
  assert.equal(okAudio.extension, '.mp3')

  // Disallowed extension & traversal rejected BEFORE token generation
  assert.throws(
    () => validateDirectUploadPathname('media/evil.svg'),
    (err) => err instanceof DirectUploadValidationError && err.statusCode === 415,
  )
  assert.throws(
    () => validateDirectUploadPathname('../etc/passwd.jpg'),
    (err) => err instanceof DirectUploadValidationError && err.statusCode === 400,
  )
  assert.throws(
    () => validateDirectUploadPathname('other-bucket/cover.jpg'),
    (err) => err instanceof DirectUploadValidationError && err.statusCode === 400,
  )

  // Untrusted SSRF URL strictly rejected
  await assert.rejects(
    () => verifyDirectUploadedObject({ url: 'https://evil.example.com/payload.jpg' }),
    (err) => err instanceof DirectUploadValidationError && err.code === 'UNTRUSTED_MEDIA_URL',
  )

  // Valid JPEG via mocked direct-upload fetch passes verification
  const validJpeg = await makeTinyJpeg()
  const verifiedImg = await verifyDirectUploadedObject(
    {
      url: 'https://store1.public.blob.vercel-storage.com/media/cover-1.jpg',
      contentType: 'image/jpeg',
      pathname: 'media/cover-1.jpg',
    },
    { fetchBuffer: async () => ({ buffer: validJpeg, contentType: 'image/jpeg' }), env: SYNTHETIC_MEDIA_ENV },
  )
  assert.equal(verifiedImg.verified, true)
  assert.equal(verifiedImg.verificationStatus, 'VERIFIED')
  assert.equal(verifiedImg.detectedFormat, 'jpeg')
  assert.equal(verifiedImg.width, 64)
  assert.equal(verifiedImg.height, 64)

  // Corrupt bytes uploaded to direct Blob are rejected from becoming active
  await assert.rejects(
    () =>
      verifyDirectUploadedObject(
        {
          url: 'https://store1.public.blob.vercel-storage.com/media/corrupt.jpg',
          contentType: 'image/jpeg',
        },
        {
          fetchBuffer: async () => ({ buffer: Buffer.from('not-a-valid-image-buffer'), contentType: 'image/jpeg' }),
          env: SYNTHETIC_MEDIA_ENV,
        },
      ),
    (err) => err instanceof DirectUploadValidationError && err.statusCode === 415,
  )

  // Large audio direct upload verifies via provider headObject metadata without routing 50MB through serverless
  const audioProvider = new InMemoryMediaStorageProvider({
    baseUrl: 'https://store1.public.blob.vercel-storage.com',
    storeNamespace: 'store1.public.blob.vercel-storage.com',
  })
  audioProvider.seedObject({
    objectKey: 'media/blues-master.mp3',
    sizeBytes: 18 * 1024 * 1024,
    contentType: 'audio/mpeg',
  })
  const verifiedAudio = await verifyDirectUploadedObject(
    {
      url: 'https://store1.public.blob.vercel-storage.com/media/blues-master.mp3',
      contentType: 'audio/mpeg',
      sizeBytes: 18 * 1024 * 1024,
    },
    { provider: audioProvider, env: SYNTHETIC_MEDIA_ENV },
  )
  assert.equal(verifiedAudio.verified, true)
  assert.equal(verifiedAudio.verificationStatus, 'VERIFIED')

  // Client-only audio metadata without provider headObject is NEVER treated as verified
  const unverifiedAudio = await verifyDirectUploadedObject(
    {
      url: 'https://store1.public.blob.vercel-storage.com/media/blues-master.mp3',
      contentType: 'audio/mpeg',
      sizeBytes: 18 * 1024 * 1024,
    },
    { env: SYNTHETIC_MEDIA_ENV },
  )
  assert.equal(unverifiedAudio.verified, false)
  assert.equal(unverifiedAudio.verificationStatus, 'UNVERIFIED')

  // Deferred image verification distinguishes UNVERIFIED / UPLOADED_UNVERIFIED from active verified
  const deferredImg = await verifyDirectUploadedObject(
    {
      url: 'https://store1.public.blob.vercel-storage.com/media/pending.jpg',
      contentType: 'image/jpeg',
    },
    { env: SYNTHETIC_MEDIA_ENV },
  )
  assert.equal(deferredImg.verified, false)
  assert.equal(deferredImg.verificationStatus, 'UNVERIFIED')
  assert.equal(deferredImg.recommendedLifecycleStatus, 'UPLOADED_UNVERIFIED')
})

test('PP-13 & PP-14: Strict expectedUpdatedAt rejects invalid tokens (no silent bypass) and guarantees monotonic timestamps', async () => {
  assert.deepEqual(parseExpectedUpdatedAtStrict(undefined), { mode: 'omitted' })
  assert.deepEqual(parseExpectedUpdatedAtStrict(null), { mode: 'omitted' })
  assert.deepEqual(parseExpectedUpdatedAtStrict(''), { mode: 'omitted' })

  const parsedIso = parseExpectedUpdatedAtStrict('2026-12-14T19:00:00.000Z')
  assert.equal(parsedIso.mode, 'expected')

  // Invalid expectedUpdatedAt MUST throw 400 rather than silently bypassing optimistic lock
  for (const bad of ['not-a-date', 'NaN', -1, 0, {}, []]) {
    assert.throws(
      () => parseExpectedUpdatedAtStrict(bad),
      (err) => err instanceof InvalidConcurrencyTokenError && err.statusCode === 400,
    )
  }

  // Strictly monotonic even within identical wall-clock millisecond
  const fixedNow = 1_797_277_000_000
  const next = computeNextUpdatedAt(new Date(fixedNow), fixedNow)
  assert.equal(next.getTime(), fixedNow + 1)
})

// =========================================================================
// PHASE 3 — MEDIA IDENTITY & REFERENCE RESOLVER (MR-20..MR-28)
// =========================================================================

test('MR-20..MR-28: Provider-aware identity resolver normalizes URLs, preserves case, excludes static/external, flags unknown & extracts embedded refs', () => {
  // MR-20 & MR-21: Same Blob object with query string, fragment, percent-encoding, and IPX/Vercel proxy resolves identically
  const baseUrl = 'https://abc123.public.blob.vercel-storage.com/media/My%20Blues%20Cover.jpg'
  const withQuery = `${baseUrl}?download=1&v=2#preview`
  const viaVercelImg = `/_vercel/image?url=${encodeURIComponent(baseUrl)}&w=640&q=75`
  const viaIpx = `/_ipx/w_640,f_webp/${baseUrl}`

  const r1 = resolveMediaIdentity(baseUrl, SYNTHETIC_MEDIA_ENV)
  const r2 = resolveMediaIdentity(withQuery, SYNTHETIC_MEDIA_ENV)
  const r3 = resolveMediaIdentity(viaVercelImg, SYNTHETIC_MEDIA_ENV)
  const r4 = resolveMediaIdentity(viaIpx, SYNTHETIC_MEDIA_ENV)

  assert.ok(r1 && r2 && r3 && r4)
  assert.equal(r1.classification, 'MANAGED_STORAGE')
  assert.equal(r1.identityKey, r2.identityKey)
  assert.equal(r1.identityKey, r3.identityKey)
  assert.equal(r1.identityKey, r4.identityKey)
  assert.equal(r1.objectKey, 'media/My Blues Cover.jpg')

  // MR-22: Case-sensitive object keys remain strictly distinguishable
  const upper = resolveMediaIdentity('https://abc123.public.blob.vercel-storage.com/media/Cover.JPG', SYNTHETIC_MEDIA_ENV)
  const lower = resolveMediaIdentity('https://abc123.public.blob.vercel-storage.com/media/cover.jpg', SYNTHETIC_MEDIA_ENV)
  assert.notEqual(upper.identityKey, lower.identityKey)

  // MR-23: External provider URLs never become managed storage
  const spotify = resolveMediaIdentity('https://open.spotify.com/track/12345')
  const youtube = resolveMediaIdentity('https://www.youtube.com/watch?v=abcdef')
  const spreadshirt = resolveMediaIdentity('https://image.spreadshirtmedia.net/image-server/v1/products/123')
  assert.equal(spotify.classification, 'EXTERNAL_PROVIDER')
  assert.equal(youtube.classification, 'EXTERNAL_PROVIDER')
  assert.equal(spreadshirt.classification, 'EXTERNAL_PROVIDER')
  assert.equal(spotify.isManagedLifecycleEligible, false)

  // MR-24: Static application assets never enter managed cleanup eligibility
  const staticBand = resolveMediaIdentity('/media/band/21..7de Gunget photoshoot1 21-6 26-3.jpg')
  const staticLogo = resolveMediaIdentity('/images/logo.png')
  assert.equal(staticBand.classification, 'APPLICATION_STATIC')
  assert.equal(staticLogo.classification, 'APPLICATION_STATIC')
  assert.equal(staticBand.isManagedLifecycleEligible, false)

  // MR-25: Unknown / malformed references are flagged and protected for review
  const malformed = resolveMediaIdentity('not a valid url at all :::')
  const unknownRel = resolveMediaIdentity('/mystery-folder/asset.bin')
  assert.equal(malformed.classification, 'UNKNOWN_REQUIRES_REVIEW')
  assert.equal(malformed.requiresManualReview, true)
  assert.equal(unknownRel.classification, 'UNKNOWN_REQUIRES_REVIEW')
  assert.equal(unknownRel.requiresManualReview, true)

  // Temporary browser previews are classified as TEMPORARY_PREVIEW
  const blobUrl = resolveMediaIdentity('blob:http://127.0.0.1:3000/1234')
  const dataUrl = resolveMediaIdentity('data:image/jpeg;base64,/9j/4AAQ')
  assert.equal(blobUrl.classification, 'TEMPORARY_PREVIEW')
  assert.equal(dataUrl.classification, 'TEMPORARY_PREVIEW')

  // MR-28: Embedded Markdown, HTML, and nested JSON extraction
  const markdown = 'Kolla omslaget ![omslag](https://abc123.public.blob.vercel-storage.com/media/embedded.jpg) och /media/uploads/local-pic.png!'
  const extractedMd = extractEmbeddedMediaUrls(markdown)
  assert.equal(extractedMd.length, 2)

  const nestedJson = JSON.stringify({
    hero: { image: 'https://abc123.public.blob.vercel-storage.com/media/hero-setting.jpg' },
    slides: [{ src: '/images/static-slide.jpg' }],
  })
  const extractedJson = extractEmbeddedMediaUrls(nestedJson)
  assert.equal(extractedJson.length, 2)
})

// =========================================================================
// PHASE 3 — REGISTRY, SHARED REFS, RETENTION & ATOMICITY (MR-01..MR-55)
// =========================================================================

test('MR-01..MR-19, MR-29..MR-55: Full registry lifecycle, shared refs, 30-day reversible retention, DST, protection & unmigrated DB gating', async () => {
  // MR-30: Unmigrated DB safely gates registry hooks without crashing
  const unmigratedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-unmigrated-'))
  const unmigratedClient = createClient({ url: pathToFileURL(path.join(unmigratedDir, 'bare.db')).href })
  const unmigratedDb = drizzle(unmigratedClient, { schema })
  try {
    assert.equal(await isMediaRegistryAvailable(unmigratedDb), false)
    // Must no-op cleanly without throwing
    await syncFieldMediaReferencesIfReady(unmigratedDb, {
      entityType: 'song',
      entityId: 'song-unmig',
      fieldName: 'cover_image',
      urls: ['https://abc123.public.blob.vercel-storage.com/media/a.jpg'],
    })
  } finally {
    unmigratedClient.close()
    await fs.rm(unmigratedDir, { recursive: true, force: true }).catch(() => {})
  }

  // MR-01..MR-04: Fresh migrated DB passes structural check with media_assets & media_references
  const env = await createMigratedTempDb()
  try {
    const schemaCheck = await checkDatabaseSchema(env.client)
    assert.equal(schemaCheck.ok, true, `Schema check failed: ${JSON.stringify(schemaCheck)}`)
    assert.equal(await isMediaRegistryAvailable(env.db), true)

    let currentTime = new Date('2026-03-01T12:00:00.000Z')
    const clock = () => new Date(currentTime.getTime())

    // MR-31..MR-33: Temporary previews NEVER create registry assets
    const tempReg = await registerMediaAsset(env.db, { url: 'blob:http://127.0.0.1:3000/abc' }, clock)
    assert.equal(tempReg, null)
    const dataReg = await registerMediaAsset(env.db, { url: 'data:image/jpeg;base64,/9j/' }, clock)
    assert.equal(dataReg, null)

    // MR-05, MR-06, MR-34, MR-37: Idempotent registration & duplicate callback suppression
    const urlA = 'https://store1.public.blob.vercel-storage.com/media/shared-photo.jpg'
    const shaShared = 'a'.repeat(64)
    const reg1 = await registerMediaAsset(
      env.db,
      {
        url: urlA,
        contentType: 'image/jpeg',
        sizeBytes: 120_000,
        sha256: shaShared,
        verificationStatus: 'VERIFIED',
        uploadOperationId: 'op-dup-1',
        env: SYNTHETIC_MEDIA_ENV,
      },
      clock,
    )
    const reg2 = await registerMediaAsset(
      env.db,
      {
        url: `${urlA}?v=2`,
        contentType: 'image/jpeg',
        sizeBytes: 120_000,
        sha256: shaShared,
        verificationStatus: 'VERIFIED',
        uploadOperationId: 'op-dup-1',
        env: SYNTHETIC_MEDIA_ENV,
      },
      clock,
    )
    assert.ok(reg1 && reg2)
    assert.equal(reg1.created, true)
    assert.equal(reg2.created, false)
    assert.equal(reg1.id, reg2.id)

    // MR-07: Two byte-identical objects at DIFFERENT URLs remain distinct registry identities!
    const urlB = 'https://store1.public.blob.vercel-storage.com/media/identical-copy.jpg'
    const regB = await registerMediaAsset(
      env.db,
      {
        url: urlB,
        contentType: 'image/jpeg',
        sizeBytes: 120_000,
        sha256: shaShared,
        verificationStatus: 'VERIFIED',
        env: SYNTHETIC_MEDIA_ENV,
      },
      clock,
    )
    assert.ok(regB)
    assert.notEqual(regB.id, reg1.id, 'Byte-identical objects at distinct URLs must NEVER merge')

    // MR-08, MR-09, MR-41: Shared reference across band_member AND song
    await syncFieldMediaReferences(
      env.db,
      { entityType: 'band_member', entityId: 'member-1', fieldName: 'photo_url', urls: [urlA], env: SYNTHETIC_MEDIA_ENV },
      clock,
    )
    await syncFieldMediaReferences(
      env.db,
      { entityType: 'song', entityId: 'song-1', fieldName: 'cover_image', urls: [urlA], env: SYNTHETIC_MEDIA_ENV },
      clock,
    )

    const refsBoth = await env.db.select().from(schema.mediaReferences).where(eq(schema.mediaReferences.mediaAssetId, reg1.id))
    assert.equal(refsBoth.length, 2)

    // Removing song reference MUST NOT start retention because band_member still references it!
    await syncFieldMediaReferences(
      env.db,
      { entityType: 'song', entityId: 'song-1', fieldName: 'cover_image', urls: [urlB], env: SYNTHETIC_MEDIA_ENV },
      clock,
    )
    const assetAfterOneDetach = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, reg1.id)))[0]
    assert.equal(assetAfterOneDetach.lifecycleStatus, 'ACTIVE')
    assert.equal(assetAfterOneDetach.unreferencedSince, null)

    // MR-10, MR-42, MR-43, MR-44, MR-45, MR-49: Removing FINAL reference starts 30-day UTC retention (across DST!)
    // March 1 -> March 31 crosses Europe/Stockholm spring-forward DST (last Sunday of March)
    await removeAllEntityMediaReferences(env.db, 'band_member', 'member-1', clock)
    const assetUnref = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, reg1.id)))[0]
    assert.equal(assetUnref.lifecycleStatus, 'UNREFERENCED')
    assert.ok(assetUnref.unreferencedSince instanceof Date)
    assert.equal(
      assetUnref.retentionEligibleAt.getTime(),
      computeRetentionEligibleAt(currentTime, DEFAULT_RETENTION_DAYS).getTime(),
    )

    // 1 millisecond before 30 days -> NOT eligible yet
    const justBefore30Days = new Date(currentTime.getTime() + 30 * MS_PER_DAY - 1)
    const evalBefore = evaluateRetentionEligibility(assetUnref, 0, justBefore30Days)
    assert.equal(evalBefore.eligibleForManualReview, false)
    assert.equal(evalBefore.effectiveStatus, 'UNREFERENCED')

    // Exactly at 30 days -> eligible for MANUAL REVIEW only (never deleted!)
    const at30Days = new Date(currentTime.getTime() + 30 * MS_PER_DAY)
    const evalAt = evaluateRetentionEligibility(assetUnref, 0, at30Days)
    assert.equal(evalAt.eligibleForManualReview, true)
    assert.equal(evalAt.effectiveStatus, 'RETENTION_ELIGIBLE')

    // Stockholm DST formatting works cleanly
    const formattedStockholm = formatAdminRetentionDateStockholm(at30Days)
    assert.match(formattedStockholm, /^2026-03-31/)

    // MR-14 & MR-46: Reattaching the asset restores ACTIVE and clears retention clock
    currentTime = new Date('2026-04-02T10:00:00.000Z')
    await syncFieldMediaReferences(
      env.db,
      { entityType: 'news_post', entityId: 'news-1', fieldName: 'cover_image_url', urls: [urlA], env: SYNTHETIC_MEDIA_ENV },
      clock,
    )
    const reattached = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, reg1.id)))[0]
    assert.equal(reattached.lifecycleStatus, 'ACTIVE')
    assert.equal(reattached.unreferencedSince, null)
    assert.equal(reattached.retentionEligibleAt, null)

    // MR-15 & MR-48: Deliberately protected asset NEVER becomes cleanup eligible even with 0 references
    await setMediaAssetProtection(env.db, reg1.id, { isProtected: true, reason: 'Historical band archive' }, clock)
    await removeAllEntityMediaReferences(env.db, 'news_post', 'news-1', clock)
    const protectedRow = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, reg1.id)))[0]
    assert.equal(protectedRow.lifecycleStatus, 'PROTECTED')
    assert.equal(protectedRow.retentionEligibleAt, null)
    const evalProt = evaluateRetentionEligibility(protectedRow, 0, new Date('2028-01-01T00:00:00.000Z'))
    assert.equal(evalProt.eligibleForManualReview, false)
    assert.equal(evalProt.effectiveStatus, 'PROTECTED')

    // MR-16, MR-17, MR-18: Stale gig update (409) does NOT corrupt registry relationships
    const gig = await saveGigWithSetlist(env.db, {
      venue: 'Svängen',
      city: 'Ängelholm',
      date: new Date('2027-06-01T19:00:00Z'),
      posterUrl: urlB,
      hasPosterUrl: true,
      parsedSetlist: { mode: 'omit' },
    })
    const gigUpdated = await saveGigWithSetlist(env.db, {
      id: gig.id,
      venue: 'Svängen (Admin A)',
      city: 'Ängelholm',
      date: new Date('2027-06-01T19:00:00Z'),
      posterUrl: urlB,
      hasPosterUrl: true,
      expectedUpdatedAt: gig.updatedAt.toISOString(),
      parsedSetlist: { mode: 'omit' },
    })
    assert.ok(gigUpdated.updatedAt.getTime() > gig.updatedAt.getTime())

    const stalePosterUrl = 'https://store1.public.blob.vercel-storage.com/media/stale-poster.jpg'
    await assert.rejects(
      () =>
        saveGigWithSetlist(env.db, {
          id: gig.id,
          venue: 'Svängen (Admin B stale)',
          city: 'Ängelholm',
          date: new Date('2027-06-01T19:00:00Z'),
          posterUrl: stalePosterUrl,
          hasPosterUrl: true,
          expectedUpdatedAt: gig.updatedAt.toISOString(),
          parsedSetlist: { mode: 'omit' },
        }),
      (err) => err instanceof GigConflictError && err.statusCode === 409,
    )

    // Verify stalePosterUrl was NOT registered or attached to the gig
    const staleAssets = await env.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.canonicalUrl, stalePosterUrl))
    assert.equal(staleAssets.length, 0)
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// PHASE 3 — RECONCILIATION ENGINE (MR-56..MR-75)
// =========================================================================

test('MR-56..MR-72: Synthetic Historical (116/26/90), Current Post-Cleanup (26/26/0), Pagination, Interruption, Duplicates & MIME Mismatch', async () => {
  // A. Historical synthetic inventory: 116 total, 26 referenced, 90 unreferenced
  const envHist = await createMigratedTempDb()
  try {
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: 'https://hist.public.blob.vercel-storage.com',
      storeNamespace: 'hist.public.blob.vercel-storage.com',
    })

    // Seed 26 referenced objects (10 songs covers + 10 songs audio + 6 gallery items)
    for (let i = 1; i <= 26; i++) {
      const key = i <= 20 ? `media/active-${i}.jpg` : `media/active-gallery-${i}.jpg`
      const seeded = provider.seedObject({
        objectKey: key,
        data: Buffer.from(`active-content-${i}`),
        contentType: i === 25 ? 'image/webp' : 'image/jpeg', // Simulate B-115 historical MIME mismatch on #25
      })
      if (i <= 20) {
        await envHist.db.insert(schema.songs).values({
          id: `s-${i}`,
          title: `Låt ${i}`,
          isOriginal: true,
          embedProvider: 'spotify',
          embedUrl: `https://open.spotify.com/track/s${i}`,
          coverImage: seeded.publicUrl,
        })
      } else {
        await envHist.db.insert(schema.galleryItems).values({
          id: `g-${i}`,
          category: 'photo',
          mediaUrl: seeded.publicUrl,
          altTextSv: `Foto ${i}`,
        })
      }
    }

    // Seed 90 unreferenced historical objects (including 2 binary duplicates)
    const dupBytes = Buffer.from('identical-binary-duplicate-bytes-for-mr62')
    for (let i = 1; i <= 90; i++) {
      provider.seedObject({
        objectKey: `media/historical-unused-${i}.jpg`,
        data: i <= 3 ? dupBytes : Buffer.from(`unused-historical-${i}`),
        contentType: 'image/jpeg',
      })
    }

    // Dry-run with small pageLimit (MR-65 pagination, MR-68 0 DB writes, MR-69 0 provider mutations)
    const histReport = await runMediaReconciliation({
      db: envHist.db,
      provider,
      mode: 'dry-run',
      pageLimit: 25,
      env: SYNTHETIC_MEDIA_ENV,
    })

    assert.equal(histReport.providerScanComplete, true)
    assert.equal(histReport.counts.providerObjectsTotal, 116)
    assert.equal(histReport.counts.referencedManagedObjects, 26)
    assert.equal(histReport.counts.unreferencedProviderObjects, 90)
    assert.equal(histReport.counts.missingReferencedObjects, 0)
    assert.equal(histReport.databaseWritesPerformed, 0)
    assert.equal(histReport.providerMutationsPerformed, 0)
    assert.equal(provider.counters.deletes, 0)
    assert.ok(provider.counters.lists >= 5, 'Must paginate across multiple pages')

    // MR-62: Binary duplicates grouped without double-counting (3 copies -> 2 redundant copies)
    assert.equal(histReport.counts.binaryDuplicateGroups, 1)
    assert.equal(histReport.binaryDuplicates[0].objectCount, 3)
    assert.equal(histReport.binaryDuplicates[0].redundantBytesEstimate, dupBytes.byteLength * 2)

    // MR-64: Historical MIME mismatch detected safely
    assert.equal(histReport.counts.mimeMismatches, 1)
    assert.equal(histReport.mimeMismatches[0].extension, '.jpg')
    assert.equal(histReport.mimeMismatches[0].declaredContentType, 'image/webp')
  } finally {
    await envHist.cleanup()
  }

  // B. Current post-cleanup synthetic inventory: 26 total, 26 referenced, 0 unreferenced, 0 false missing!
  const envCurr = await createMigratedTempDb()
  try {
    const provider = new InMemoryMediaStorageProvider({
      baseUrl: 'https://curr.public.blob.vercel-storage.com',
      storeNamespace: 'curr.public.blob.vercel-storage.com',
    })

    let sharedUrl = ''
    for (let i = 1; i <= 26; i++) {
      const seeded = provider.seedObject({
        objectKey: `media/current-${i}.jpg`,
        data: Buffer.from(`current-content-${i}`),
        contentType: 'image/jpeg',
      })
      if (i === 1) sharedUrl = seeded.publicUrl
      await envCurr.db.insert(schema.songs).values({
        id: `cs-${i}`,
        title: `Aktuell Låt ${i}`,
        isOriginal: true,
        embedProvider: 'spotify',
        embedUrl: `https://open.spotify.com/track/cs${i}`,
        coverImage: seeded.publicUrl,
      })
    }
    // Share object #1 with a band member & an unpublished draft news post (MR-27, MR-63)
    await envCurr.db.insert(schema.bandMembers).values({
      id: 'bm-1',
      name: 'Janis',
      role: 'Gitarr',
      bioSv: 'Spelar blues',
      photoUrl: sharedUrl,
    })
    await envCurr.db.insert(schema.newsPosts).values({
      id: 'draft-news-1',
      titleSv: 'Utkast',
      bodySv: `Opublicerad text med bild ${sharedUrl}`,
      publishedAt: null,
    })

    // MR-70: Explicit initialize mode populates registry idempotently
    const init1 = await runMediaReconciliation({ db: envCurr.db, provider, mode: 'initialize', env: SYNTHETIC_MEDIA_ENV })
    assert.equal(init1.providerScanComplete, true)
    assert.equal(init1.counts.providerObjectsTotal, 26)
    assert.equal(init1.counts.referencedManagedObjects, 26)
    assert.equal(init1.counts.unreferencedProviderObjects, 0)
    assert.equal(init1.counts.missingReferencedObjects, 0)
    assert.equal(init1.counts.sharedManagedObjects, 1)
    assert.ok(init1.databaseWritesPerformed > 0)

    const init2 = await runMediaReconciliation({ db: envCurr.db, provider, mode: 'initialize', env: SYNTHETIC_MEDIA_ENV })
    assert.equal(init2.databaseWritesPerformed, 0, 'Repeated initialize must be idempotent')

    // MR-60: Detect genuinely missing referenced object
    await envCurr.db.insert(schema.gigs).values({
      id: 'gig-missing',
      date: new Date('2027-01-01T19:00:00Z'),
      venue: 'Test',
      city: 'Ängelholm',
      posterUrl: 'https://curr.public.blob.vercel-storage.com/media/genuinely-missing.jpg',
    })
    const missingReport = await runMediaReconciliation({ db: envCurr.db, provider, mode: 'dry-run', env: SYNTHETIC_MEDIA_ENV })
    assert.equal(missingReport.counts.missingReferencedObjects, 1)

    // MR-66: Interrupted provider listing MUST NOT produce false orphan or false missing detection!
    const interruptedProvider = new InMemoryMediaStorageProvider({
      baseUrl: 'https://curr.public.blob.vercel-storage.com',
      storeNamespace: 'curr.public.blob.vercel-storage.com',
      failListAfterPages: 1,
    })
    for (let i = 1; i <= 26; i++) {
      interruptedProvider.seedObject({ objectKey: `media/current-${i}.jpg`, contentType: 'image/jpeg' })
    }
    const interruptedReport = await runMediaReconciliation({
      db: envCurr.db,
      provider: interruptedProvider,
      mode: 'dry-run',
      pageLimit: 10,
      env: SYNTHETIC_MEDIA_ENV,
    })
    assert.equal(interruptedReport.providerScanComplete, false)
    assert.ok(interruptedReport.providerError)
    assert.equal(interruptedReport.counts.missingReferencedObjects, 0, 'Incomplete scan must never flag missing objects')
    assert.equal(interruptedReport.counts.unreferencedProviderObjects, 0, 'Incomplete scan must never flag orphans')

    // MR-67: Missing credentials produce controlled error
    const noCredsProvider = new InMemoryMediaStorageProvider({ missingCredentials: true })
    const noCredsReport = await runMediaReconciliation({ db: envCurr.db, provider: noCredsProvider, mode: 'dry-run', env: SYNTHETIC_MEDIA_ENV })
    assert.equal(noCredsReport.providerScanComplete, false)
    assert.match(noCredsReport.providerError || '', /not configured|missing credentials/i)
  } finally {
    await envCurr.cleanup()
  }
})

test('MR-54 & MR-55: Zero permanent storage deletion calls or scheduled purge jobs in Phase 3 modules and admin routes', async () => {
  const filesToCheck = [
    'server/utils/media/resolver.ts',
    'server/utils/media/registry.ts',
    'server/utils/media/reconciliation.ts',
    'server/utils/directUploadPolicy.ts',
    'server/api/admin/upload.post.ts',
    'server/api/admin/blob-upload.post.ts',
    'server/api/admin/media/verify-upload.post.ts',
    'server/api/admin/songs.delete.ts',
    'server/api/admin/gigs.delete.ts',
    'server/api/admin/news/index.delete.ts',
    'server/api/admin/gallery.delete.ts',
    'server/api/admin/epk/documents.delete.ts',
    'server/api/admin/ideas/[id].delete.ts',
  ]
  for (const rel of filesToCheck) {
    const rawSrc = await fs.readFile(path.resolve(process.cwd(), rel), 'utf-8')
    const codeOnly = rawSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.ok(!codeOnly.includes('provider.delete('), `${rel} must NEVER call provider.delete()`)
    assert.ok(!/\bdel\(/.test(codeOnly), `${rel} must NEVER call Vercel Blob del()`)
  }
})
