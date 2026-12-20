import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../../server/db/schema.ts'
import {
  listLibraryAssets,
  getLibraryAsset,
  getLibraryUsage,
  updateLibraryAssetDisplayName,
  findDuplicateLibraryImages,
} from '../../server/utils/media/library.ts'
import { parseUploadOperationNote } from '../../server/utils/uploadOperations.ts'

const env = { MEDIA_REGISTRY_MODE: 'required' }
const photo = {
  id: 'a', storageProvider: 'local', storeNamespace: 'local-public',
  objectKey: 'media/uploads/a.jpg', canonicalUrl: '/media/uploads/a.jpg',
  contentType: 'image/jpeg', originalFilename: 'Örebro Blues 100%.jpg', lifecycleStatus: 'ACTIVE',
  verificationStatus: 'VERIFIED', adminNote: 'DO_NOT_RETURN', sha256: 'a'.repeat(64),
}

async function setup(client) {
  const dir = new URL('../../server/db/migrations/', import.meta.url)
  for (const { tag } of JSON.parse(readFileSync(new URL('meta/_journal.json', dir))).entries) {
    await client.executeMultiple(readFileSync(new URL(tag + '.sql', dir), 'utf8'))
  }
  const db = drizzle(client, { schema })
  await db.insert(schema.mediaAssets).values([
    photo,
    { ...photo, id: 'b', originalFilename: 'B.jpg', objectKey: 'media/uploads/b.jpg',
      canonicalUrl: '/media/uploads/b.jpg', isProtected: true },
    { ...photo, id: 'c', originalFilename: 'DO_NOT_RETURN', objectKey: 'media/uploads/fan-c.jpg',
      canonicalUrl: '/media/uploads/fan-c.jpg', sha256: null },
    { ...photo, id: 'd', originalFilename: null, objectKey: 'DO_NOT_RETURN',
      storageProvider: 'external', storeNamespace: 'example.com', classification: 'EXTERNAL_PROVIDER',
      canonicalUrl: 'https://example.com/DO_NOT_RETURN', sha256: null, verificationStatus: 'MISMATCH' },
  ])
  await db.insert(schema.galleryItems).values({
    id: 'g', mediaUrl: photo.canonicalUrl, category: 'photo', altTextSv: 'Bandet',
    showOnBandPage: true, isEpk: true,
  })
  await db.insert(schema.mediaReferences).values({
    id: 'stale', entityId: 'deleted', entityType: 'song', fieldName: 'cover_image', mediaAssetId: 'a',
    referenceKind: 'direct',
  })
  await db.insert(schema.fanSubmissions).values({
    id: 'private', mediaUrl: '/media/uploads/fan-c.jpg', caption: 'DO_NOT_RETURN', uploaderEmail: 'DO_NOT_RETURN',
  })
  await db.insert(schema.siteSettings).values({ key: 'discord_webhook_url', value: 'https://example.com/DO_NOT_RETURN' })
  return db
}

test('4C catalogue is bounded, deterministic, private and separate from live usage', async t => {
  const client = createClient({ url: 'file::memory:' })
  t.after(() => client.close())
  const db = await setup(client)
  await client.execute('PRAGMA query_only=ON')
  const statements = []
  const execute = client.execute.bind(client)
  client.execute = (stmt, ...args) => {
    statements.push(typeof stmt === 'string' ? stmt : stmt.sql)
    return execute(stmt, ...args)
  }
  const page = await listLibraryAssets(db, { limit: '2' }, env)
  assert.deepEqual(page.items.map(row => row.id), ['a', 'b'])
  assert.equal(page.hasMore, true)
  assert.equal(page.items[0].indexedReferenceCount, 1)
  assert.equal(page.items[0].previewUrl, photo.canonicalUrl)
  assert.equal(page.items[1].previewUrl, null)
  assert.equal(statements.filter(s => /from "media_assets"/i.test(s)).length, 1)
  assert.ok(!statements.some(s => /gallery_items|site_settings|fan_submissions/.test(s)))
  const second = await listLibraryAssets(db, { page: '2', limit: '2' }, env)
  assert.equal(second.hasMore, false)
  assert.ok(second.items.every(x => x.previewUrl === null))
  assert.doesNotMatch(JSON.stringify([page, second]), /DO_NOT_RETURN|sha256|adminNote|uploadOperationId/)
  for (const [filters, ids] of [
    [{ q: '%' }, ['a']], [{ q: 'öreBRO' }, ['a']], [{ sort: 'name' }, ['b', 'c', 'd', 'a']],
    [{ q: 'DO_NOT_RETURN' }, []], [{ usage: 'indexed' }, ['a']],
    [{ status: 'protected' }, ['b']], [{ type: 'audio' }, []], [{ status: 'review' }, ['d']],
  ]) {
    assert.deepEqual((await listLibraryAssets(db, filters, env)).items.map(row => row.id), ids)
  }
  const usage = await getLibraryUsage(db, 'a', env)
  assert.deepEqual(usage.counts, { verifiedFields: 1, missing: 1, stale: 1, unverified: 0 })
  assert.equal(usage.needsReview, true)
  assert.deepEqual(usage.locations[0].presentations, ['gallery', 'band', 'epk'])
  assert.deepEqual(usage.separateBinaryDuplicateAssetIds, ['b'])
  const fan = await getLibraryUsage(db, 'c', env)
  assert.equal(fan.locations[0].restricted, true)
  assert.doesNotMatch(JSON.stringify(fan), /DO_NOT_RETURN|private/)
  const settings = await getLibraryUsage(db, 'd', env)
  assert.equal(settings.locations[0].restricted, true)
  assert.doesNotMatch(JSON.stringify(settings), /DO_NOT_RETURN|discord_webhook_url/)
  assert.ok(statements.every(s => /^\s*(select|pragma)/i.test(s)))
})

test('4C refuses invalid queries, unavailable registries and non-ID lookups', async t => {
  const client = createClient({ url: 'file::memory:' })
  t.after(() => client.close())
  const db = drizzle(client, { schema })
  for (const q of [{ page: '0' }, { limit: '61' }, { sort: 'bad' }, { q: ['x'] }, { url: 'x' }]) {
    await assert.rejects(listLibraryAssets(db, q, env), { statusCode: 400 })
  }
  await assert.rejects(getLibraryAsset(db, photo.canonicalUrl, env), { statusCode: 400 })
  await assert.rejects(listLibraryAssets({}, {}, { MEDIA_REGISTRY_MODE: 'disabled' }), { statusCode: 503 })
  await assert.rejects(listLibraryAssets(db, {}, {}), { statusCode: 503 })
  await client.execute('create table media_assets (id text)')
  await assert.rejects(listLibraryAssets(db, {}, env), { code: 'MEDIA_REGISTRY_PARTIAL_SCHEMA' })
})

test('4C GET handlers enforce real session checks, equal access, private caching and safe errors', async t => {
  // Node runs each test file in its own process. Bind the real client before importing any routes.
  process.env.TURSO_DATABASE_URL = 'file::memory:'
  delete process.env.TURSO_AUTH_TOKEN
  process.env.MEDIA_REGISTRY_MODE = 'required'
  delete process.env.MEDIA_REGISTRY_ENABLED
  Object.assign(globalThis, {
    defineEventHandler: fn => fn,
    getCookie: (event, name) => event[name],
    setResponseHeader: (event, name, value) => { event[name] = value },
    getQuery: event => event.query ?? {},
    getRouterParam: (event, key) => event[key],
    createError: args => Object.assign(new Error(args.message), args),
  })
  const { tursoClient } = await import('../../server/db/client.ts')
  t.after(() => tursoClient.close())
  const db = await setup(tursoClient)
  for (const id of ['one', 'two']) {
    await db.insert(schema.admins).values({ id, name: id, username: id, email: id + '@example.test', role: id })
    await db.insert(schema.adminSessions).values({ id, userId: id, token: id, expiresAt: new Date(Date.now() + 60000) })
  }
  await tursoClient.execute('PRAGMA query_only=ON')
  const { default: archive } = await import('../../server/api/admin/media/archive.post.ts')
  globalThis.getHeader = (event, name) => event[name]
  globalThis.readBody = async () => ({ action: 'remove', id: 'a' })
  await assert.rejects(archive({}), { statusCode: 401 })
  for (const admin of ['one', 'two']) {
    const event = { gunget_session: admin, 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }
    await assert.rejects(archive(event), { statusCode: 403 })
    assert.equal(event['Cache-Control'], 'private, no-store')
    await assert.rejects(archive({ ...event, 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' }), { statusCode: 403 })
  }
  for (const path of ['index', '[id]', '[id]/usage']) {
    const { default: handler } = await import('../../server/api/admin/media/assets/' + path + '.get.ts')
    await assert.rejects(handler({}), { statusCode: 401 })
    const event = { gunget_session: 'one', id: 'a' }
    const result = await handler(event)
    assert.equal(event['Cache-Control'], 'private, no-store')
    assert.deepEqual(await handler({ ...event, gunget_session: 'two' }), result)
    if (path !== 'index') await assert.rejects(handler({ ...event, id: 'absent' }), { statusCode: 404 })
    await assert.rejects(handler({ ...event, query: { invalid: 'x' } }), { statusCode: 400 })
    process.env.MEDIA_REGISTRY_MODE = 'disabled'
    await assert.rejects(handler(event), { statusCode: 503 })
    process.env.MEDIA_REGISTRY_MODE = 'required'
  }
})

test('reviewed news cover allows display only and fails closed on drift', async t => {
  const { reviewedCoverHash, reviewedCoverSize, loadReviewedCover } = await import('../../shared/utils/reviewed-cover.ts')
  const client = createClient({ url: 'file::memory:' })
  t.after(() => client.close())
  const db = await setup(client)
  const config = { ...env, DetSjundeGunget_Public_READ_WRITE_TOKEN: 'vercel_blob_rw_example123_syntheticsecret' }
  const storeNamespace = 'example123.public.blob.vercel-storage.com'
  const canonicalUrl = 'https://' + storeNamespace + '/cover.jpg'
  await db.insert(schema.mediaAssets).values({
    ...photo, id: 'cover', canonicalUrl, objectKey: 'cover.jpg', storageProvider: 'vercel-blob',
    storeNamespace, detectedMediaType: 'image/webp', width: 1024, height: 1024,
    sizeBytes: reviewedCoverSize, sha256: reviewedCoverHash,
    lifecycleStatus: 'REQUIRES_REVIEW', verificationStatus: 'MISMATCH',
  })
  await db.insert(schema.mediaReferences).values({
    id: 'news', entityId: 'post', entityType: 'news_post', fieldName: 'cover_image_url', mediaAssetId: 'cover',
  })
  const item = () => getLibraryAsset(db, 'cover', config)
  const cover = await item()
  assert.equal(cover.reviewSource, canonicalUrl)
  assert.equal(cover.previewUrl, null)
  assert.equal((await getLibraryAsset(db, 'cover', env)).reviewSource, null)
  for (const change of ["is_protected=1", "sha256='different'", "detected_media_type='image/jpeg'", "width=1"]) {
    await client.execute('SAVEPOINT drift')
    await client.execute("UPDATE media_assets SET " + change + " WHERE id='cover'")
    assert.equal((await item()).reviewSource, null)
    await client.execute('ROLLBACK TO drift')
    await client.execute('RELEASE drift')
  }
  await client.execute("UPDATE media_references SET entity_type='fan_submission' WHERE id='news'")
  assert.equal((await item()).reviewSource, null)
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(reviewedCoverSize), {
    headers: { 'content-length': String(reviewedCoverSize) },
  }))
  await assert.rejects(loadReviewedCover(canonicalUrl, new AbortController().signal), /Unexpected image contents/)
})

test('status=selectable returns only verified, non-protected, non-restricted images with full pagination', async t => {
  const client = createClient({ url: 'file::memory:' })
  t.after(() => client.close())
  const db = await setup(client)
  await db.insert(schema.mediaAssets).values([
    { ...photo, id: 'eligible-2', objectKey: 'media/uploads/ok2.png', canonicalUrl: '/media/uploads/ok2.png', contentType: 'image/png', originalFilename: 'ok2.png' },
    { ...photo, id: 'prot-img', objectKey: 'media/uploads/prot.jpg', canonicalUrl: '/media/uploads/prot.jpg', isProtected: true, lifecycleStatus: 'PROTECTED', originalFilename: 'prot.jpg' },
    { ...photo, id: 'audio-ok', objectKey: 'media/uploads/track.mp3', canonicalUrl: '/media/uploads/track.mp3', contentType: 'audio/mpeg', originalFilename: 'track.mp3' },
    { ...photo, id: 'mismatch-img', objectKey: 'media/uploads/bad.jpg', canonicalUrl: '/media/uploads/bad.jpg', verificationStatus: 'MISMATCH', lifecycleStatus: 'REQUIRES_REVIEW', originalFilename: 'bad.jpg' },
    { ...photo, id: 'pending-img', objectKey: 'media/uploads/pend.jpg', canonicalUrl: '/media/uploads/pend.jpg', verificationStatus: 'UNVERIFIED', lifecycleStatus: 'PENDING_UPLOAD', originalFilename: 'pend.jpg' },
    { ...photo, id: 'fan-img', objectKey: 'media/uploads/fan-secret.jpg', canonicalUrl: '/media/uploads/fan-secret.jpg', originalFilename: 'fan-secret.jpg' },
    { ...photo, id: 'admin-avatar', objectKey: 'media/uploads/admin-pic.jpg', canonicalUrl: '/media/uploads/admin-pic.jpg', originalFilename: 'admin-pic.jpg' },
  ])
  await db.insert(schema.mediaReferences).values({
    id: 'admin-ref', entityId: 'adm-1', entityType: 'admin', fieldName: 'avatar_url', mediaAssetId: 'admin-avatar', referenceKind: 'direct',
  })
  const res = await listLibraryAssets(db, { type: 'image', status: 'selectable', limit: '2', page: '1' }, env)
  assert.deepEqual(res.items.map(i => i.id).sort(), ['a', 'eligible-2'])
  assert.equal(res.hasMore, false)
  assert.ok(res.items.every(i => Boolean(i.previewUrl) && !i.isProtected))
  assert.equal((await getLibraryAsset(db, 'admin-avatar', env)).previewUrl, null)
})

test('friendly display names support Swedish search/sort, preserve metadata and allow reverting', async t => {
  const client = createClient({ url: 'file::memory:' })
  t.after(() => client.close())
  const db = await setup(client)
  const opMeta = '[UPLOAD_OP_META]{"ownerUserId":"adm-1","uploadContext":"admin-gallery","outcomeState":"completed"}'
  await db.insert(schema.mediaAssets).values([
    {
      ...photo, id: 'e', objectKey: 'media/uploads/e.jpg', canonicalUrl: '/media/uploads/e.jpg',
      originalFilename: 'IMG_4821.jpg', adminNote: opMeta, sha256: 'e'.repeat(64),
    },
    {
      ...photo, id: 'f', objectKey: 'media/uploads/f.jpg', canonicalUrl: '/media/uploads/f.jpg',
      originalFilename: 'zebra.jpg', adminNote: null, sha256: 'f'.repeat(64),
    },
  ])

  // Raw adminNote on 'a' ('DO_NOT_RETURN') must never be treated as a custom display name
  const beforeA = await getLibraryAsset(db, 'a', env)
  assert.equal(beforeA.customName, null)
  assert.equal(beforeA.name, 'Örebro Blues 100%.jpg')
  assert.equal(beforeA.canRename, true)

  // Rename 'e' with Swedish characters; original filename, URL and [UPLOAD_OP_META] must stay intact
  const renamed = await updateLibraryAssetDisplayName(db, 'e', '  Årets Bandfoto – December 2026  ', env)
  assert.equal(renamed.name, 'Årets Bandfoto – December 2026')
  assert.equal(renamed.customName, 'Årets Bandfoto – December 2026')
  assert.equal(renamed.originalName, 'IMG_4821.jpg')
  assert.equal(renamed.previewUrl, '/media/uploads/e.jpg')

  const [rawAfterRename] = await db.select().from(schema.mediaAssets).where(
    (await import('drizzle-orm')).eq(schema.mediaAssets.id, 'e'),
  )
  assert.equal(rawAfterRename.originalFilename, 'IMG_4821.jpg')
  assert.equal(rawAfterRename.objectKey, 'media/uploads/e.jpg')
  assert.equal(rawAfterRename.canonicalUrl, '/media/uploads/e.jpg')
  assert.equal(parseUploadOperationNote(rawAfterRename.adminNote)?.ownerUserId, 'adm-1')

  // Search matches both friendly display name (Swedish folding) and original filename
  assert.deepEqual((await listLibraryAssets(db, { q: 'årets bandfoto' }, env)).items.map(i => i.id), ['e'])
  assert.deepEqual((await listLibraryAssets(db, { q: 'IMG_4821' }, env)).items.map(i => i.id), ['e'])

  // Swedish collation sorts 'zebra.jpg' (f) before 'Årets Bandfoto' (e) before 'Örebro' (a)
  const sorted = (await listLibraryAssets(db, { type: 'image', status: 'selectable', sort: 'name' }, env)).items.map(i => i.id)
  assert.deepEqual(sorted, ['f', 'e', 'a'])

  // Reverting restores original filename and preserves [UPLOAD_OP_META]
  const reverted = await updateLibraryAssetDisplayName(db, 'e', null, env)
  assert.equal(reverted.name, 'IMG_4821.jpg')
  assert.equal(reverted.customName, null)
  const [rawAfterRevert] = await db.select().from(schema.mediaAssets).where(
    (await import('drizzle-orm')).eq(schema.mediaAssets.id, 'e'),
  )
  assert.equal(rawAfterRevert.adminNote, opMeta)

  // Validation and permission boundaries
  for (const bad of ['a/b', 'a\\b', 'mail@test.se', 'x'.repeat(121), 'bad\nline', '[UPLOAD_OP_META]x', 123]) {
    await assert.rejects(updateLibraryAssetDisplayName(db, 'e', bad, env), { statusCode: 400 })
  }
  await assert.rejects(updateLibraryAssetDisplayName(db, 'b', 'Skyddad', env), { statusCode: 403 })
  await assert.rejects(updateLibraryAssetDisplayName(db, 'c', 'Privat', env), { statusCode: 403 })
  await assert.rejects(updateLibraryAssetDisplayName(db, 'd', 'Extern', env), { statusCode: 403 })
  await assert.rejects(updateLibraryAssetDisplayName(db, 'missing', 'Test', env), { statusCode: 404 })
})

test('duplicate upload lookup enforces ownership, privacy, verification and protection safeguards', async t => {
  const client = createClient({ url: 'file::memory:' })
  t.after(() => client.close())
  const db = await setup(client)
  const sharedHash = '1'.repeat(64)

  await db.insert(schema.mediaAssets).values([
    {
      ...photo, id: 'dup-ok', objectKey: 'media/uploads/dup-ok.jpg', canonicalUrl: '/media/uploads/dup-ok.jpg',
      originalFilename: 'live-shot.jpg', adminNote: '[DISPLAY_NAME]Bandfoto – December 2026', sha256: sharedHash,
    },
    {
      ...photo, id: 'dup-prot', objectKey: 'media/uploads/dup-prot.jpg', canonicalUrl: '/media/uploads/dup-prot.jpg',
      isProtected: true, lifecycleStatus: 'PROTECTED', sha256: sharedHash,
    },
    {
      ...photo, id: 'dup-mismatch', objectKey: 'media/uploads/dup-bad.jpg', canonicalUrl: '/media/uploads/dup-bad.jpg',
      verificationStatus: 'MISMATCH', lifecycleStatus: 'REQUIRES_REVIEW', sha256: sharedHash,
    },
    {
      ...photo, id: 'dup-fan', objectKey: 'media/uploads/fan-dup.jpg', canonicalUrl: '/media/uploads/fan-dup.jpg',
      sha256: sharedHash,
    },
    {
      ...photo, id: 'dup-admin-unindexed', objectKey: 'media/uploads/admin-unindexed.jpg',
      canonicalUrl: '/media/uploads/admin-unindexed.jpg', sha256: sharedHash,
    },
  ])
  await db.insert(schema.galleryItems).values({
    id: 'g-dup', mediaUrl: '/media/uploads/dup-ok.jpg', category: 'photo', altTextSv: 'Scenbild',
    showOnBandPage: false, isEpk: false,
  })
  // Even without a media_references row, live discovery detects admins.avatar_url as restricted
  await db.insert(schema.admins).values({
    id: 'adm-dup', name: 'Test Admin', email: 'adm@example.test', username: 'admdup',
    role: 'Admin', avatarUrl: '/media/uploads/admin-unindexed.jpg',
  })

  // Uppercase SHA-256 input is normalized; only dup-ok qualifies
  const found = await findDuplicateLibraryImages(db, sharedHash.toUpperCase(), env)
  assert.equal(found.available, true)
  assert.deepEqual(found.matches.map(m => m.asset.id), ['dup-ok'])
  assert.equal(found.matches[0].asset.name, 'Bandfoto – December 2026')
  assert.equal(found.matches[0].asset.originalName, 'live-shot.jpg')
  assert.equal(found.matches[0].asset.previewUrl, '/media/uploads/dup-ok.jpg')
  assert.equal(found.matches[0].usage.counts.verifiedFields, 1)

  // Disabled registry gracefully returns unavailable without blocking uploads
  const disabled = await findDuplicateLibraryImages(db, sharedHash, { MEDIA_REGISTRY_MODE: 'disabled' })
  assert.deepEqual(disabled, { available: false, matches: [] })

  // Invalid digest rejected with 400
  await assert.rejects(findDuplicateLibraryImages(db, 'not-a-hash', env), { statusCode: 400 })
})
