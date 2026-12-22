import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import {
  bulkAssociateGalleryItemsToGig,
  getAdminGigMedia,
  getLinkedGigsByGalleryItemMap,
  getLinkedGigsByVideoMap,
  getPublicGigMedia,
  getPublicGigMediaSummariesMap,
  replaceGalleryItemGigLinks,
  replaceGigMediaLinks,
  replaceVideoGigLinks,
} from '../../server/utils/gigMediaLinks.ts'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
} from '../../server/utils/media/contentTransactions.ts'
import { loadDrizzleJournal, splitDrizzleSqlStatements } from '../../scripts/migrate-database.mjs'

async function applyMigrationsUpTo(client, maxIdx) {
  await client.execute('PRAGMA foreign_keys = ON')
  await client.execute(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at NUMERIC
    )
  `)
  const journal = loadDrizzleJournal()
  for (const entry of journal) {
    if (entry.idx > maxIdx) break
    const rawSql = fs.readFileSync(entry.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(rawSql)) {
      await client.execute(stmt)
    }
    await client.execute({
      sql: 'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
      args: [entry.tag, entry.when],
    })
  }
}

async function seedFixtures(db) {
  const baseDate = new Date('2026-06-15T19:00:00Z')
  const secondDate = new Date('2026-08-20T19:00:00Z')
  await db.insert(schema.gigs).values([
    { id: 'gig-1', date: baseDate, venue: 'Kulturhuset Källaren', city: 'Ängelholm', status: 'completed' },
    { id: 'gig-2', date: secondDate, venue: 'Bluesklubben', city: 'Helsingborg', status: 'completed' },
    { id: 'gig-empty', date: new Date('2026-04-01T19:00:00Z'), venue: 'Tom Scen', city: 'Malmö', status: 'completed' },
  ])

  await db.insert(schema.galleryItems).values([
    { id: 'photo-1', category: 'photo', mediaUrl: '/media/p1.jpg', altTextSv: 'Foto 1', captionSv: 'Soundcheck', takenAt: new Date('2026-06-15T17:00:00Z') },
    { id: 'photo-2', category: 'photo', mediaUrl: '/media/p2.jpg', altTextSv: 'Foto 2', captionSv: 'Set 1', takenAt: new Date('2026-06-16T00:30:00Z') },
    { id: 'photo-3', category: 'photo', mediaUrl: '/media/p3.jpg', altTextSv: 'Foto 3', captionSv: 'Solo', takenAt: new Date('2026-08-20T21:00:00Z') },
    { id: 'photo-4', category: 'photo', mediaUrl: '/media/p4.jpg', altTextSv: 'Foto 4', captionSv: 'Extranummer', takenAt: null },
    { id: 'fan-1', category: 'fan_central', mediaUrl: '/media/fan.jpg', altTextSv: 'Fläkt' },
  ])

  await db.insert(schema.videos).values([
    {
      id: 'vid-1',
      youtubeId: 'abc12345678',
      title: 'Sväng i källaren Live',
      url: 'https://www.youtube.com/watch?v=abc12345678',
      thumbnailUrl: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
      publishedAt: new Date('2026-06-18T12:00:00Z'),
      isActive: true,
      youtubeViewCount: 1420,
      youtubeLikeCount: 84,
      youtubeStatsSyncedAt: new Date(),
    },
    {
      id: 'vid-2',
      youtubeId: 'def12345678',
      title: 'Dold repetition',
      url: 'https://www.youtube.com/watch?v=def12345678',
      isActive: false,
    },
  ])
}

test('0007_gig_media_links upgrades representative 0006 database preserving existing gigs, photos and videos', async () => {
  const client = createClient({ url: ':memory:' })

  try {
    await applyMigrationsUpTo(client, 6)
    await client.execute({
      sql: 'INSERT INTO gigs (id, date, venue, city, status) VALUES (?, ?, ?, ?, ?)',
      args: ['gig-1', Date.parse('2026-06-15T19:00:00Z'), 'Kulturhuset Källaren', 'Ängelholm', 'completed'],
    })
    await client.execute({
      sql: 'INSERT INTO gallery_items (id, category, media_url, alt_text_sv) VALUES (?, ?, ?, ?)',
      args: ['photo-1', 'photo', '/media/p1.jpg', 'Foto 1'],
    })
    await client.execute({
      sql: 'INSERT INTO videos (id, youtube_id, title, url, is_active, sort_order) VALUES (?, ?, ?, ?, 1, 0)',
      args: ['vid-1', 'abc12345678', 'Sväng Live', 'https://www.youtube.com/watch?v=abc12345678'],
    })

    const journal = loadDrizzleJournal()
    const m0007 = journal.find((e) => e.tag === '0007_gig_media_links')
    assert.ok(m0007, '0007_gig_media_links must exist in journal')
    const sql0007 = fs.readFileSync(m0007.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(sql0007)) {
      await client.execute(stmt)
    }

    const gigsRes = await client.execute('SELECT id FROM gigs')
    const photosRes = await client.execute('SELECT id FROM gallery_items')
    const videosRes = await client.execute('SELECT id FROM videos')
    assert.equal(gigsRes.rows.length, 1)
    assert.equal(photosRes.rows.length, 1)
    assert.equal(videosRes.rows.length, 1)

    const fkCheck = await client.execute('PRAGMA foreign_key_check')
    assert.equal(fkCheck.rows.length, 0)
  } finally {
    client.close()
  }
})

test('gig media linking, ordering, preview cap, shared media, reverse lookups, and unpublished video filtering', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-p1-media-'))
  const dbFile = path.join(tmpDir, 'test.db')
  const client = createClient({ url: `file:${dbFile}` })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 8)
    await seedFixtures(db)

    // Suggestions before linking (date-based, never auto-assigned)
    const adminBefore = await getAdminGigMedia(db, 'gig-1')
    assert.equal(adminBefore.photos.length, 0)
    assert.equal(adminBefore.videos.length, 0)
    assert.ok(adminBefore.suggestions.photos.some((p) => p.id === 'photo-1'))
    assert.ok(adminBefore.suggestions.photos.some((p) => p.id === 'photo-2'))
    assert.ok(!adminBefore.suggestions.photos.some((p) => p.id === 'photo-3'))
    assert.ok(adminBefore.suggestions.videos.some((v) => v.id === 'vid-1'))

    // Reject fan_central item or unknown ID (with valid expectedUpdatedAt)
    await assert.rejects(
      () => replaceGigMediaLinks(db, {
        gigId: 'gig-1',
        galleryItemIds: ['fan-1'],
        videoIds: [],
        expectedUpdatedAt: adminBefore.gigUpdatedAt,
      }),
      ContentBadRequestError,
    )
    await assert.rejects(
      () => replaceGigMediaLinks(db, {
        gigId: 'gig-1',
        galleryItemIds: ['missing-photo'],
        videoIds: [],
        expectedUpdatedAt: adminBefore.gigUpdatedAt,
      }),
      ContentBadRequestError,
    )
    // H02: Omitted expectedUpdatedAt must be rejected with 400 and make zero changes
    await assert.rejects(
      () => replaceGigMediaLinks(db, { gigId: 'gig-1', galleryItemIds: [], videoIds: [] }),
      ContentBadRequestError,
    )

    // Link 4 photos (with duplicate ID deduplicated) + 1 active + 1 inactive video
    const saved = await replaceGigMediaLinks(db, {
      gigId: 'gig-1',
      galleryItemIds: ['photo-4', 'photo-1', 'photo-2', 'photo-1', 'photo-3'],
      videoIds: ['vid-1', 'vid-2', 'vid-1'],
      expectedUpdatedAt: adminBefore.gigUpdatedAt,
    })
    assert.equal(saved.photoCount, 4)
    assert.equal(saved.videoCount, 2)

    // Stale expectedUpdatedAt must reject with 409 ContentConflictError
    await assert.rejects(
      () => replaceGigMediaLinks(db, {
        gigId: 'gig-1',
        galleryItemIds: ['photo-1'],
        videoIds: [],
        expectedUpdatedAt: adminBefore.gigUpdatedAt,
      }),
      ContentConflictError,
    )

    // Public summary caps previewPhotos at 3 while photoCount = 4, and excludes inactive vid-2
    const summaries = await getPublicGigMediaSummariesMap(db)
    const g1Summary = summaries.get('gig-1')
    assert.ok(g1Summary)
    assert.equal(g1Summary.photoCount, 4)
    assert.equal(g1Summary.videoCount, 1)
    assert.deepEqual(g1Summary.previewPhotos.map((p) => p.id), ['photo-4', 'photo-1', 'photo-2'])
    assert.equal(summaries.get('gig-empty'), undefined)

    // Public gig media returns all 4 photos in order and only active vid-1
    const pubMedia = await getPublicGigMedia(db, 'gig-1')
    assert.deepEqual(pubMedia.photos.map((p) => p.id), ['photo-4', 'photo-1', 'photo-2', 'photo-3'])
    assert.deepEqual(pubMedia.videos.map((v) => v.id), ['vid-1'])

    // Admin gig media returns both vid-1 and inactive vid-2
    const adminAfter = await getAdminGigMedia(db, 'gig-1')
    assert.deepEqual(adminAfter.videos.map((v) => v.id), ['vid-1', 'vid-2'])

    // Share photo-1 and vid-1 with gig-2 via reverse link editors
    const [p1] = await db.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, 'photo-1'))
    await replaceGalleryItemGigLinks(db, {
      galleryItemId: 'photo-1',
      gigIds: ['gig-1', 'gig-2'],
      expectedUpdatedAt: p1.updatedAt,
    })
    const [v1] = await db.select().from(schema.videos).where(eq(schema.videos.id, 'vid-1'))
    await replaceVideoGigLinks(db, {
      videoId: 'vid-1',
      gigIds: ['gig-1', 'gig-2'],
      expectedUpdatedAt: v1.updatedAt,
    })

    const photoGigMap = await getLinkedGigsByGalleryItemMap(db)
    assert.deepEqual(photoGigMap.get('photo-1')?.map((g) => g.id), ['gig-2', 'gig-1'])
    const videoGigMap = await getLinkedGigsByVideoMap(db)
    assert.deepEqual(videoGigMap.get('vid-1')?.map((g) => g.id), ['gig-2', 'gig-1'])

    // Bulk associate skips photo-1 (already linked to gig-2) and adds photo-2, photo-3
    const bulkRes = await bulkAssociateGalleryItemsToGig(db, {
      gigId: 'gig-2',
      galleryItemIds: ['photo-1', 'photo-2', 'photo-3'],
    })
    assert.equal(bulkRes.addedCount, 2)
    assert.equal(bulkRes.skippedCount, 1)
    assert.equal(bulkRes.totalPhotoCount, 3)

    // Removing association from gig-1 never deletes original photo or video
    const [g1BeforeClear] = await db.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-1'))
    await replaceGigMediaLinks(db, {
      gigId: 'gig-1',
      galleryItemIds: ['photo-1'],
      videoIds: [],
      expectedUpdatedAt: g1BeforeClear.updatedAt,
    })
    const stillExistsPhotos = await db.select().from(schema.galleryItems)
    const stillExistsVideos = await db.select().from(schema.videos)
    assert.equal(stillExistsPhotos.length, 5)
    assert.equal(stillExistsVideos.length, 2)

    // Scoped reverse map returns only requested IDs (L03)
    const scopedPhotoMap = await getLinkedGigsByGalleryItemMap(db, ['photo-1'])
    assert.equal(scopedPhotoMap.size, 1)
    assert.ok(scopedPhotoMap.has('photo-1'))
    assert.equal((await getLinkedGigsByGalleryItemMap(db, [])).size, 0)

    // Deleting gig-1 cascades only join rows and preserves shared photo-1 & vid-1
    await db.delete(schema.gigs).where(eq(schema.gigs.id, 'gig-1'))
    const remainingP1 = await db.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, 'photo-1'))
    assert.equal(remainingP1.length, 1)
    const g2Media = await getPublicGigMedia(db, 'gig-2')
    assert.deepEqual(g2Media.photos.map((p) => p.id), ['photo-1', 'photo-2', 'photo-3'])
    assert.deepEqual(g2Media.videos.map((v) => v.id), ['vid-1'])

    // Deleting photo-2 cascades join row cleanly leaving zero broken public refs
    await db.delete(schema.galleryItems).where(eq(schema.galleryItems.id, 'photo-2'))
    const g2AfterPhotoDel = await getPublicGigMedia(db, 'gig-2')
    assert.deepEqual(g2AfterPhotoDel.photos.map((p) => p.id), ['photo-1', 'photo-3'])

    // Unknown gig throws ContentNotFoundError
    await assert.rejects(() => getPublicGigMedia(db, 'non-existent-gig'), ContentNotFoundError)
  } finally {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Ignore transient Windows libSQL file-lock release delay on temp dir cleanup
    }
  }
})

test('H01 & H02: cross-direction concurrency with two independent DB clients prevents silent link loss', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-p1-race-'))
  const dbFile = path.join(tmpDir, 'race.db')
  const clientA = createClient({ url: `file:${dbFile}` })
  const clientB = createClient({ url: `file:${dbFile}` })
  const dbA = drizzle(clientA, { schema })
  const dbB = drizzle(clientB, { schema })

  try {
    await applyMigrationsUpTo(clientA, 8)
    await seedFixtures(dbA)

    // Initial state: gig-1 has photo-1
    const [g1Init] = await dbA.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-1'))
    const seeded = await replaceGigMediaLinks(dbA, {
      gigId: 'gig-1',
      galleryItemIds: ['photo-1'],
      videoIds: [],
      expectedUpdatedAt: g1Init.updatedAt,
    })

    // 1. Admin A snapshots gig-1 (with photo-1). Admin B links photo-2 to gig-1 via gallery.
    const adminASnapshot = seeded.updatedAt
    const [p2Before] = await dbB.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, 'photo-2'))
    await replaceGalleryItemGigLinks(dbB, {
      galleryItemId: 'photo-2',
      gigIds: ['gig-1'],
      expectedUpdatedAt: p2Before.updatedAt,
    })

    // Admin A now tries to save gig-1 with original [photo-1] + vid-1 -> MUST reject with 409!
    await assert.rejects(
      () => replaceGigMediaLinks(dbA, {
        gigId: 'gig-1',
        galleryItemIds: ['photo-1'],
        videoIds: ['vid-1'],
        expectedUpdatedAt: adminASnapshot,
      }),
      ContentConflictError,
    )
    // Winning link photo-2 survives and rejected vid-1 was not written
    const afterRace1 = await getPublicGigMedia(dbA, 'gig-1')
    assert.deepEqual(afterRace1.photos.map((p) => p.id), ['photo-1', 'photo-2'])
    assert.deepEqual(afterRace1.videos.map((v) => v.id), [])

    // 2. Opposite direction: Admin B snapshots photo-3 (linked to nothing).
    //    Admin A links photo-3 to gig-1 from gig editor.
    const [p3Snapshot] = await dbB.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, 'photo-3'))
    const [g1Current] = await dbA.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-1'))
    await replaceGigMediaLinks(dbA, {
      gigId: 'gig-1',
      galleryItemIds: ['photo-1', 'photo-2', 'photo-3'],
      videoIds: ['vid-1'],
      expectedUpdatedAt: g1Current.updatedAt,
    })

    // Admin B saves stale photo-3 -> [gig-2] -> MUST reject with 409!
    await assert.rejects(
      () => replaceGalleryItemGigLinks(dbB, {
        galleryItemId: 'photo-3',
        gigIds: ['gig-2'],
        expectedUpdatedAt: p3Snapshot.updatedAt,
      }),
      ContentConflictError,
    )
    const afterRace2 = await getPublicGigMedia(dbA, 'gig-1')
    assert.ok(afterRace2.photos.some((p) => p.id === 'photo-3'))

    // 3. Video direction: Admin A snapshots gig-1, Admin B unlinks vid-1 from gig-1 via video editor.
    const [g1BeforeVid] = await dbA.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-1'))
    const [v1Current] = await dbB.select().from(schema.videos).where(eq(schema.videos.id, 'vid-1'))
    await replaceVideoGigLinks(dbB, {
      videoId: 'vid-1',
      gigIds: [],
      expectedUpdatedAt: v1Current.updatedAt,
    })
    await assert.rejects(
      () => replaceGigMediaLinks(dbA, {
        gigId: 'gig-1',
        galleryItemIds: ['photo-1', 'photo-2', 'photo-3'],
        videoIds: ['vid-1'],
        expectedUpdatedAt: g1BeforeVid.updatedAt,
      }),
      ContentConflictError,
    )
    assert.equal((await getPublicGigMedia(dbA, 'gig-1')).videos.length, 0)

    // 4. Bulk associate vs gallery editor: Admin B snapshots photo-4, Admin A bulk-associates photo-4 to gig-2.
    const [p4Snapshot] = await dbB.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, 'photo-4'))
    await bulkAssociateGalleryItemsToGig(dbA, {
      gigId: 'gig-2',
      galleryItemIds: ['photo-4'],
    })
    await assert.rejects(
      () => replaceGalleryItemGigLinks(dbB, {
        galleryItemId: 'photo-4',
        gigIds: [],
        expectedUpdatedAt: p4Snapshot.updatedAt,
      }),
      ContentConflictError,
    )
    assert.ok((await getPublicGigMedia(dbA, 'gig-2')).photos.some((p) => p.id === 'photo-4'))

    // 5. H02: Omitted expectedUpdatedAt rejected on all 3 replace* utilities
    await assert.rejects(
      () => replaceGalleryItemGigLinks(dbB, { galleryItemId: 'photo-4', gigIds: [] }),
      ContentBadRequestError,
    )
    await assert.rejects(
      () => replaceVideoGigLinks(dbB, { videoId: 'vid-1', gigIds: [] }),
      ContentBadRequestError,
    )
  } finally {
    clientA.close()
    clientB.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Ignore transient Windows libSQL file-lock release delay
    }
  }
})
