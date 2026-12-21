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
  deleteGalleryCategorySafely,
  listGalleryCategories,
  listGalleryCategoriesWithCounts,
  normalizeCategorySlug,
  reorderGalleryCategories,
  saveGalleryCategory,
} from '../../server/utils/mediaCategories.ts'
import {
  ContentBadRequestError,
  ContentConflictError,
  saveGalleryItemWithMedia,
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

test('normalizeCategorySlug handles Swedish diacritics and punctuation safely', () => {
  assert.equal(normalizeCategorySlug('Övrigt'), 'ovrigt')
  assert.equal(normalizeCategorySlug('  Årets Bästa Live!  '), 'arets-basta-live')
  assert.equal(normalizeCategorySlug('Repetitioner & Jam'), 'repetitioner-jam')
  assert.equal(normalizeCategorySlug(''), '')
})

test('0003_gallery_subcategories upgrades representative 0002 database preserving existing uncategorized photos', async () => {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })

  try {
    // 1. Create representative 0002 schema & insert existing photo
    await applyMigrationsUpTo(client, 2)
    await client.execute({
      sql: `INSERT INTO gallery_items (id, category, media_url, alt_text_sv, is_epk, show_on_band_page)
            VALUES (?, 'photo', '/media/existing.jpg', 'Befintlig bild', 0, 0)`,
      args: ['gal-legacy-1'],
    })

    // 2. Apply 0003_gallery_subcategories
    const journal = loadDrizzleJournal()
    const m0003 = journal.find((e) => e.tag === '0003_gallery_subcategories')
    assert.ok(m0003, '0003_gallery_subcategories must exist in journal')
    const sql0003 = fs.readFileSync(m0003.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(sql0003)) {
      await client.execute(stmt)
    }

    // 3. Verify existing photo survived with subcategoryId = null
    const [legacy] = await db.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, 'gal-legacy-1'))
    assert.ok(legacy)
    assert.equal(legacy.mediaUrl, '/media/existing.jpg')
    assert.equal(legacy.subcategoryId, null)

    // 4. Verify FK integrity check passes
    const fkCheck = await client.execute('PRAGMA foreign_key_check')
    assert.equal(fkCheck.rows.length, 0)
  } finally {
    client.close()
  }
})

test('gallery category CRUD, optimistic concurrency, reordering, photo assignment, and safe deletion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-p1-crud-'))
  const dbFile = path.join(tmpDir, 'crud.db')
  const client = createClient({ url: `file:${dbFile}` })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 3)

    // Create categories
    const live = await saveGalleryCategory(db, { nameSv: 'Live', nameEn: 'Live' })
    const studio = await saveGalleryCategory(db, { nameSv: 'Studio', nameEn: 'Studio' })
    assert.equal(live.updated, false)
    assert.equal(live.category.slug, 'live')
    assert.equal(live.category.sortOrder, 0)
    assert.equal(studio.category.sortOrder, 1)

    // Reject duplicate Swedish/English/slug
    await assert.rejects(
      () => saveGalleryCategory(db, { nameSv: 'live', nameEn: 'Concert' }),
      ContentConflictError,
    )
    await assert.rejects(
      () => saveGalleryCategory(db, { nameSv: 'Konsert', nameEn: 'LIVE' }),
      ContentConflictError,
    )

    // Rename with optimistic concurrency
    const renamed = await saveGalleryCategory(db, {
      id: live.category.id,
      nameSv: 'Live på scen',
      nameEn: 'Live on stage',
      expectedUpdatedAt: live.category.updatedAt.toISOString(),
    })
    assert.equal(renamed.updated, true)
    assert.equal(renamed.category.nameSv, 'Live på scen')

    // Stale edit rejected with 409
    await assert.rejects(
      () =>
        saveGalleryCategory(db, {
          id: live.category.id,
          nameSv: 'Stale',
          nameEn: 'Stale',
          expectedUpdatedAt: live.category.updatedAt.toISOString(),
        }),
      ContentConflictError,
    )

    // Reorder categories
    const reordered = await reorderGalleryCategories(db, [studio.category.id, live.category.id])
    assert.deepEqual(
      reordered.map((c) => c.id),
      [studio.category.id, live.category.id],
    )

    // Assign category to photo + verify invalid reference rejected
    const savedPhoto = await saveGalleryItemWithMedia(db, {
      category: 'photo',
      subcategoryId: studio.category.id,
      mediaUrl: '/media/studio-1.jpg',
      altTextSv: 'Studiofoto',
      takenAt: '2026-12-10',
    })
    const [photoRow] = await db.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, savedPhoto.id))
    assert.equal(photoRow.subcategoryId, studio.category.id)
    assert.ok(photoRow.takenAt instanceof Date)

    await assert.rejects(
      () =>
        saveGalleryItemWithMedia(db, {
          category: 'photo',
          subcategoryId: 'non-existent-cat',
          mediaUrl: '/media/bad.jpg',
          altTextSv: 'Fel kategori',
        }),
      ContentBadRequestError,
    )

    // Fan Central item never receives a gallery subcategory
    const fanItem = await saveGalleryItemWithMedia(db, {
      category: 'fan_central',
      subcategoryId: studio.category.id,
      mediaUrl: '/media/fan-1.jpg',
      altTextSv: 'Fanfoto',
    })
    const [fanRow] = await db.select().from(schema.galleryItems).where(eq(schema.galleryItems.id, fanItem.id))
    assert.equal(fanRow.subcategoryId, null)

    // Counts reflect only non-fan_central gallery photos
    const withCounts = await listGalleryCategoriesWithCounts(db)
    const studioCount = withCounts.find((c) => c.id === studio.category.id)
    assert.equal(studioCount?.itemCount, 1)

    // Safe deletion preserves photo and clears subcategoryId to null
    const deleted = await deleteGalleryCategorySafely(db, studio.category.id)
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.clearedItemCount, 1)

    const [photoAfterDelete] = await db
      .select()
      .from(schema.galleryItems)
      .where(eq(schema.galleryItems.id, savedPhoto.id))
    assert.ok(photoAfterDelete, 'Photo must NOT be deleted when its category is deleted')
    assert.equal(photoAfterDelete.subcategoryId, null)

    const remainingCats = await listGalleryCategories(db)
    assert.equal(remainingCats.length, 1)
  } finally {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Windows libSQL native handle release may lag briefly after close()
    }
  }
})

test('Phase 7: gallery category concurrent edit safety blocks stale delete and stale reorder while preserving items', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-gcat-concurrency-'))
  const dbFile = path.join(tmpDir, 'test.db')
  const client = createClient({ url: `file:${dbFile}` })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 3)

    const catA = await saveGalleryCategory(db, { nameSv: 'Live', nameEn: 'Live' })
    const catB = await saveGalleryCategory(db, { nameSv: 'Studio', nameEn: 'Studio' })

    const photo = await saveGalleryItemWithMedia(db, {
      category: 'photo',
      subcategoryId: catA.category.id,
      mediaUrl: '/media/photo-safe.jpg',
      altTextSv: 'Säkert foto',
    })

    // Admin 1 captures stale updatedAt before Admin 2 renames catA
    const staleUpdatedAtA = catA.category.updatedAt.toISOString()
    const staleVersions = {
      [catA.category.id]: catA.category.updatedAt.toISOString(),
      [catB.category.id]: catB.category.updatedAt.toISOString(),
    }

    // Admin 2 renames catA
    const renamedA = await saveGalleryCategory(db, {
      id: catA.category.id,
      nameSv: 'Konsert',
      nameEn: 'Concert',
      expectedUpdatedAt: staleUpdatedAtA,
    })

    // Admin 1 attempts stale delete -> MUST fail with ContentConflictError and preserve BOTH category and photo!
    await assert.rejects(
      () => deleteGalleryCategorySafely(db, catA.category.id, undefined, staleUpdatedAtA),
      ContentConflictError,
    )
    const [photoAfterConflict] = await db
      .select()
      .from(schema.galleryItems)
      .where(eq(schema.galleryItems.id, photo.id))
    assert.equal(photoAfterConflict.subcategoryId, catA.category.id, 'Stale delete conflict must NOT clear photo subcategoryId')

    // Admin 1 attempts stale reorder -> MUST fail with ContentConflictError!
    await assert.rejects(
      () => reorderGalleryCategories(db, [catB.category.id, catA.category.id], undefined, staleVersions),
      ContentConflictError,
    )

    // With fresh versions, reorder succeeds
    const freshVersions = {
      [catA.category.id]: renamedA.category.updatedAt.toISOString(),
      [catB.category.id]: catB.category.updatedAt.toISOString(),
    }
    const reordered = await reorderGalleryCategories(db, [catB.category.id, catA.category.id], undefined, freshVersions)
    assert.deepEqual(reordered.map((c) => c.id), [catB.category.id, catA.category.id])

    // Deleting with fresh updatedAt succeeds and preserves photo as uncategorized
    const freshA = reordered.find((c) => c.id === catA.category.id)
    const delRes = await deleteGalleryCategorySafely(db, catA.category.id, undefined, freshA.updatedAt.toISOString())
    assert.equal(delRes.deleted, true)
    assert.equal(delRes.clearedItemCount, 1)
    const [photoAfterDelete] = await db
      .select()
      .from(schema.galleryItems)
      .where(eq(schema.galleryItems.id, photo.id))
    assert.ok(photoAfterDelete)
    assert.equal(photoAfterDelete.subcategoryId, null)
  } finally {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})
