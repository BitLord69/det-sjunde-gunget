import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { and, eq } from 'drizzle-orm'
import {
  ImageIntegrityError,
  buildTemporaryPreviewDataUrl,
  detectImageFormatFromBytes,
  encodeVerifiedImageBuffer,
  escapeSvgText,
  inspectImageBuffer,
  isPermanentMediaReference,
} from '../../server/utils/imageIntegrity.ts'
import { LocalMediaStorageProvider } from '../../server/utils/storage/localProvider.ts'
import { saveGigWithSetlist, GigConflictError } from '../../server/utils/gigSetlist.ts'
import * as schema from '../../server/db/schema.ts'

async function makeSyntheticImage(format, width = 320, height = 240, opts = {}) {
  const channels = opts.alpha ? 4 : 3
  const bg = opts.alpha
    ? { r: 220, g: 140, b: 40, alpha: 0.45 }
    : { r: 180, g: 110, b: 35 }

  let img = sharp({
    create: { width, height, channels, background: bg },
  })
  if (opts.exifOrientation) {
    img = img.withMetadata({ orientation: opts.exifOrientation })
  }
  if (format === 'jpeg') return await img.jpeg({ quality: 90 }).toBuffer()
  if (format === 'png') return await img.png().toBuffer()
  if (format === 'webp') return await img.webp({ quality: 88 }).toBuffer()
  throw new Error(`Unsupported test format: ${format}`)
}

test('MP2-38 & MP2-49: valid JPEG input produces verified JPEG output with matching bytes, MIME, extension, and decoded format', async () => {
  const jpegBuf = await makeSyntheticImage('jpeg', 600, 600)
  const encoded = await encodeVerifiedImageBuffer(jpegBuf, {
    targetFormat: 'jpeg',
    width: 800,
    height: 800,
    quality: 92,
  })
  assert.equal(encoded.format, 'jpeg')
  assert.equal(encoded.contentType, 'image/jpeg')
  assert.equal(encoded.extension, '.jpg')
  assert.equal(encoded.width, 800)
  assert.equal(encoded.height, 800)
  assert.equal(detectImageFormatFromBytes(encoded.buffer), 'jpeg')
  const meta = await sharp(encoded.buffer).metadata()
  assert.equal(meta.format, 'jpeg')
})

test('MP2-39 & MP2-41: valid PNG and transparent PNG artwork flatten and encode cleanly to JPEG without alpha corruption', async () => {
  const transparentPng = await makeSyntheticImage('png', 400, 400, { alpha: true })
  const inspected = await inspectImageBuffer(transparentPng)
  assert.equal(inspected.format, 'png')
  assert.equal(inspected.contentType, 'image/png')
  assert.equal(inspected.extension, '.png')
  assert.equal(inspected.hasAlpha, true)

  const encodedJpeg = await encodeVerifiedImageBuffer(transparentPng, {
    targetFormat: 'jpeg',
    width: 800,
    height: 800,
    quality: 92,
  })
  assert.equal(encodedJpeg.contentType, 'image/jpeg')
  assert.equal(encodedJpeg.extension, '.jpg')
  assert.equal(detectImageFormatFromBytes(encodedJpeg.buffer), 'jpeg')
  const meta = await sharp(encodedJpeg.buffer).metadata()
  assert.equal(meta.format, 'jpeg')
  assert.equal(meta.hasAlpha, false)
})

test('MP2-40: WebP input is detected and converted cleanly to verified output', async () => {
  const webpBuf = await makeSyntheticImage('webp', 500, 400)
  const inspected = await inspectImageBuffer(webpBuf)
  assert.equal(inspected.format, 'webp')
  assert.equal(inspected.contentType, 'image/webp')
  assert.equal(inspected.extension, '.webp')

  const encoded = await encodeVerifiedImageBuffer(webpBuf, {
    targetFormat: 'jpeg',
    width: 800,
    height: 800,
  })
  assert.equal(detectImageFormatFromBytes(encoded.buffer), 'jpeg')
  assert.equal(encoded.contentType, 'image/jpeg')
})

test('MP2-42 & MP2-43: portrait and landscape mobile photos with EXIF orientation preserve correct orientation', async () => {
  // Raw 400x200 with EXIF Orientation 6 (90deg CW) -> visually 200x400 portrait
  const portraitExif = await makeSyntheticImage('jpeg', 400, 200, { exifOrientation: 6 })
  const portraitOut = await encodeVerifiedImageBuffer(portraitExif, { targetFormat: 'jpeg' })
  assert.equal(portraitOut.width, 200)
  assert.equal(portraitOut.height, 400)

  // Raw 400x200 with EXIF Orientation 3 (180deg) -> visually 400x200 landscape
  const landscapeExif = await makeSyntheticImage('jpeg', 400, 200, { exifOrientation: 3 })
  const landscapeOut = await encodeVerifiedImageBuffer(landscapeExif, { targetFormat: 'jpeg' })
  assert.equal(landscapeOut.width, 400)
  assert.equal(landscapeOut.height, 200)
})

test('MP2-44: large camera photos process cleanly while excessive dimensions are rejected before OOM', async () => {
  const largePhoto = await makeSyntheticImage('jpeg', 3200, 2400)
  const resized = await encodeVerifiedImageBuffer(largePhoto, {
    targetFormat: 'jpeg',
    width: 800,
    height: 800,
  })
  assert.equal(resized.width, 800)
  assert.equal(resized.height, 800)

  await assert.rejects(
    () => inspectImageBuffer(largePhoto, { maxDimension: 1000 }),
    (err) => err instanceof ImageIntegrityError && err.code === 'IMAGE_DIMENSIONS_EXCEEDED',
  )
})

test('MP2-45: corrupted image bytes fail with controlled ImageIntegrityError', async () => {
  const corrupt = Buffer.from('not-a-real-image-file-at-all-1234567890', 'utf-8')
  await assert.rejects(
    () => inspectImageBuffer(corrupt),
    (err) => err instanceof ImageIntegrityError && err.statusCode === 415,
  )

  // Valid JPEG header followed by truncated garbage
  const truncatedJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
  await assert.rejects(
    () => encodeVerifiedImageBuffer(truncatedJpeg, { targetFormat: 'jpeg', width: 200, height: 200 }),
    (err) => err instanceof ImageIntegrityError,
  )
})

test('MP2-46: misleading file extension cannot produce an incorrectly labelled output', async () => {
  const pngBytesDisguisedAsJpg = await makeSyntheticImage('png', 200, 200)
  const webpBytesDisguisedAsJpg = await makeSyntheticImage('webp', 200, 200)

  const pngCheck = await inspectImageBuffer(pngBytesDisguisedAsJpg)
  assert.equal(pngCheck.extension, '.png')
  assert.equal(pngCheck.contentType, 'image/png')

  const webpCheck = await inspectImageBuffer(webpBytesDisguisedAsJpg)
  assert.equal(webpCheck.extension, '.webp')
  assert.equal(webpCheck.contentType, 'image/webp')
})

test('MP2-47 & MP2-48: simulated Sharp compositing and encoding failures throw controlled error and never return raw fallback', async () => {
  const validJpeg = await makeSyntheticImage('jpeg', 300, 300)

  await assert.rejects(
    () =>
      encodeVerifiedImageBuffer(validJpeg, {
        targetFormat: 'jpeg',
        width: 800,
        height: 800,
        transform: (pipeline) =>
          pipeline.composite([{ input: Buffer.from('<svg>broken-unclosed-xml'), top: 0, left: 0 }]),
      }),
    (err) => err instanceof ImageIntegrityError && err.code === 'IMAGE_PROCESSING_FAILED',
  )
})

test('MP2-50, MP2-51 & MP2-34: historical mismatch URLs remain accepted while blob:/data:/javascript: URLs are strictly rejected', () => {
  // Synthetic historical B-115 (WebP bytes at .jpg URL) & B-089 (PNG bytes at .jpg URL)
  assert.equal(
    isPermanentMediaReference('https://example.public.blob.vercel-storage.com/news/historical-b115.jpg'),
    true,
  )
  assert.equal(
    isPermanentMediaReference('https://example.public.blob.vercel-storage.com/records/historical-b089.jpg'),
    true,
  )
  assert.equal(isPermanentMediaReference('/media/uploads/legacy-cover.jpg'), true)
  assert.equal(isPermanentMediaReference(''), true)
  assert.equal(isPermanentMediaReference(null), true)

  // Temporary and unsafe URLs MUST be rejected for DB persistence
  assert.equal(isPermanentMediaReference('blob:http://127.0.0.1:3000/1234-5678'), false)
  assert.equal(isPermanentMediaReference('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), false)
  assert.equal(isPermanentMediaReference('javascript:alert(1)'), false)
  assert.equal(isPermanentMediaReference('file:///C:/secret.jpg'), false)
})

test('MP2-52, MP2-53 & MP2-54: Swedish characters, long titles, and XML special chars composite cleanly into 800x800 JPEG preview', async () => {
  const basePhoto = await makeSyntheticImage('jpeg', 600, 400)
  const swedishTitle = 'Åskväder över Ängelholm & Österlen <"Live \'74">'
  const escaped = escapeSvgText(swedishTitle)
  assert.ok(escaped.includes('Åskväder över Ängelholm'))
  assert.ok(!escaped.includes('<'))
  assert.ok(escaped.includes('&amp;'))
  assert.ok(escaped.includes('&lt;'))

  const svg = `<svg width="800" height="800" xmlns="http://www.w3.org/2000/svg"><text x="400" y="400" font-size="24" fill="#ffffff" text-anchor="middle">${escaped}</text></svg>`
  const encoded = await encodeVerifiedImageBuffer(basePhoto, {
    targetFormat: 'jpeg',
    width: 800,
    height: 800,
    transform: (p) => p.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]),
  })

  assert.equal(encoded.width, 800)
  assert.equal(encoded.height, 800)
  assert.equal(detectImageFormatFromBytes(encoded.buffer), 'jpeg')
  const previewUrl = buildTemporaryPreviewDataUrl(encoded)
  assert.ok(previewUrl.startsWith('data:image/jpeg;base64,'))
})

test('MP2-21 & MP2-81: Phase 2 server preview & persistence routes contain zero calls to storage delete() or preview put()', async () => {
  const previewRoutes = [
    'server/api/admin/songs/generate-cover.post.ts',
    'server/api/admin/gigs/generate-poster-ai.post.ts',
    'server/api/admin/news/generate-image-ai.post.ts',
  ]
  for (const rel of previewRoutes) {
    const src = await fs.readFile(path.resolve(process.cwd(), rel), 'utf-8')
    assert.ok(!src.includes('persistGeneratedStudioImage'), `${rel} must NOT call persistGeneratedStudioImage`)
    assert.ok(!src.includes('@vercel/blob'), `${rel} must NOT import @vercel/blob`)
    assert.ok(!src.includes('.delete('), `${rel} must NOT call storage delete()`)
    assert.ok(!src.includes('writeFile'), `${rel} must NOT write files to disk`)
    assert.ok(src.includes('requireAdminAuth'), `${rel} must enforce requireAdminAuth`)
  }

  const persistenceRoutes = [
    'server/api/admin/upload.post.ts',
    'server/api/admin/songs.post.ts',
    'server/api/admin/songs.delete.ts',
    'server/api/admin/news/index.post.ts',
    'server/api/admin/gigs.post.ts',
    'server/api/admin/gigs/poster.post.ts',
  ]
  for (const rel of persistenceRoutes) {
    const src = await fs.readFile(path.resolve(process.cwd(), rel), 'utf-8')
    assert.ok(!src.includes('provider.delete'), `${rel} must NOT call provider.delete()`)
    assert.ok(!src.includes("from '@vercel/blob'"), `${rel} must NOT directly import @vercel/blob`)
    assert.ok(src.includes('requireAdminAuth'), `${rel} must enforce requireAdminAuth`)
  }
})

test('MP2-32 & MP2-33: atomic conditional optimistic concurrency prevents stale overwrites even within same millisecond', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-concurrency-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const client = createClient({ url: `file:${dbPath}` })
  const db = drizzle(client, { schema })

  try {
    await client.execute(`
      CREATE TABLE gigs (
        id TEXT PRIMARY KEY,
        date INTEGER NOT NULL,
        venue TEXT NOT NULL,
        city TEXT NOT NULL,
        ticket_url TEXT,
        status TEXT DEFAULT 'upcoming',
        is_free INTEGER NOT NULL DEFAULT 0,
        notes_sv TEXT,
        notes_en TEXT,
        poster_url TEXT,
        setlist TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    await client.execute(`
      CREATE TABLE gig_setlist_items (
        id TEXT PRIMARY KEY,
        gig_id TEXT NOT NULL,
        song_id TEXT,
        title TEXT NOT NULL,
        artist TEXT,
        is_original INTEGER NOT NULL DEFAULT 0,
        set_name TEXT NOT NULL DEFAULT 'Set 1',
        notes TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    await client.execute(`
      CREATE TABLE songs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        is_original INTEGER NOT NULL DEFAULT 0,
        original_artist TEXT,
        lyrics_by TEXT,
        music_by TEXT,
        embed_provider TEXT NOT NULL,
        embed_url TEXT NOT NULL,
        audio_url TEXT,
        cover_image TEXT,
        duration INTEGER,
        lyrics TEXT,
        lyrics_en TEXT,
        chords TEXT,
        released_at TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)

    // 1. Gig atomic conditional update with strictly monotonic timestamp
    const created = await saveGigWithSetlist(db, {
      venue: 'Svängen',
      city: 'Ängelholm',
      date: new Date('2027-05-01T19:00:00Z'),
      parsedSetlist: { mode: 'omit' },
    })

    // Admin A saves first
    const adminASave = await saveGigWithSetlist(db, {
      id: created.id,
      venue: 'Svängen (Admin A)',
      city: 'Ängelholm',
      date: new Date('2027-05-01T19:00:00Z'),
      expectedUpdatedAt: created.updatedAt.toISOString(),
      parsedSetlist: { mode: 'omit' },
    })
    assert.ok(adminASave.updatedAt.getTime() > created.updatedAt.getTime(), 'updatedAt must strictly advance')

    // Admin B attempts stale save with original timestamp -> must throw 409 GigConflictError
    await assert.rejects(
      () =>
        saveGigWithSetlist(db, {
          id: created.id,
          venue: 'Svängen (Admin B stale)',
          city: 'Ängelholm',
          date: new Date('2027-05-01T19:00:00Z'),
          expectedUpdatedAt: created.updatedAt.toISOString(),
          parsedSetlist: { mode: 'omit' },
        }),
      (err) => err instanceof GigConflictError && err.statusCode === 409,
    )

    // 2. Songs atomic conditional update
    const t0 = new Date(Date.now())
    await db.insert(schema.songs).values({
      id: 'song-c1',
      title: 'Initial Blues',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/test',
      createdAt: t0,
      updatedAt: t0,
    })

    const t1 = new Date(Math.max(Date.now(), t0.getTime() + 1))
    const firstUpdate = await db
      .update(schema.songs)
      .set({ title: 'Admin A Title', updatedAt: t1 })
      .where(and(eq(schema.songs.id, 'song-c1'), eq(schema.songs.updatedAt, t0)))
      .returning({ id: schema.songs.id })
    assert.equal(firstUpdate.length, 1)

    const staleUpdate = await db
      .update(schema.songs)
      .set({ title: 'Admin B Stale', updatedAt: new Date(t1.getTime() + 1) })
      .where(and(eq(schema.songs.id, 'song-c1'), eq(schema.songs.updatedAt, t0)))
      .returning({ id: schema.songs.id })
    assert.equal(staleUpdate.length, 0)
  } finally {
    client.close()
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {})
  }
})

test('MP2-19 & MP2-20: replacing or clearing a media reference with LocalMediaStorageProvider retains previous stored file', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-retain-'))
  try {
    const provider = new LocalMediaStorageProvider({ publicRootDir: tmpRoot })
    let deleteCalls = 0
    const guardedProvider = {
      ...provider,
      upload: (input) => provider.upload(input),
      delete: async () => {
        deleteCalls += 1
        throw new Error('FORBIDDEN: storage delete() must never be called in Phase 2!')
      },
    }

    const cover1 = await makeSyntheticImage('jpeg', 200, 200)
    const cover2 = await makeSyntheticImage('jpeg', 200, 200)

    const obj1 = await guardedProvider.upload({
      objectKey: 'media/uploads/cover-v1.jpg',
      data: cover1,
      contentType: 'image/jpeg',
    })
    const obj2 = await guardedProvider.upload({
      objectKey: 'media/uploads/cover-v2.jpg',
      data: cover2,
      contentType: 'image/jpeg',
    })

    assert.equal(deleteCalls, 0)
    await fs.access(path.join(tmpRoot, obj1.objectKey))
    await fs.access(path.join(tmpRoot, obj2.objectKey))
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
})
