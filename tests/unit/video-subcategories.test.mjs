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
  deleteVideoCategorySafely,
  listVideoCategories,
  listVideoCategoriesWithCounts,
  reorderVideoCategories,
  saveVideoCategory,
} from '../../server/utils/mediaCategories.ts'
import {
  ContentBadRequestError,
  ContentConflictError,
  saveVideoWithMedia,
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

test('0004_video_subcategories upgrades representative 0003 database preserving existing uncategorized videos', async () => {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 3)
    await client.execute({
      sql: `INSERT INTO videos (id, youtube_id, title, url, is_active, sort_order)
            VALUES (?, ?, ?, ?, 1, 0)`,
      args: ['vid-legacy-1', 'dQw4w9WgXcQ', 'Befintlig video', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    })

    const journal = loadDrizzleJournal()
    const m0004 = journal.find((e) => e.tag === '0004_video_subcategories')
    assert.ok(m0004, '0004_video_subcategories must exist in journal')
    const sql0004 = fs.readFileSync(m0004.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(sql0004)) {
      await client.execute(stmt)
    }

    const [legacy] = await db
      .select({ id: schema.videos.id, title: schema.videos.title, categoryId: schema.videos.categoryId })
      .from(schema.videos)
      .where(eq(schema.videos.id, 'vid-legacy-1'))
    assert.ok(legacy)
    assert.equal(legacy.title, 'Befintlig video')
    assert.equal(legacy.categoryId, null)

    const fkCheck = await client.execute('PRAGMA foreign_key_check')
    assert.equal(fkCheck.rows.length, 0)
  } finally {
    client.close()
  }
})

test('video category CRUD, reordering, assignment, partial update preservation, and safe deletion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-p2-crud-'))
  const dbFile = path.join(tmpDir, 'crud.db')
  const client = createClient({ url: `file:${dbFile}` })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 6)

    const live = await saveVideoCategory(db, { nameSv: 'Live', nameEn: 'Live' })
    const musicVid = await saveVideoCategory(db, { nameSv: 'Musikvideor', nameEn: 'Music videos' })
    assert.equal(live.category.sortOrder, 0)
    assert.equal(musicVid.category.sortOrder, 1)

    await assert.rejects(
      () => saveVideoCategory(db, { nameSv: 'Musikvideor', nameEn: 'Duplicate' }),
      ContentConflictError,
    )

    const reordered = await reorderVideoCategories(db, [musicVid.category.id, live.category.id])
    assert.deepEqual(
      reordered.map((c) => c.id),
      [musicVid.category.id, live.category.id],
    )

    // Save video with category
    const saved = await saveVideoWithMedia(db, {
      youtubeId: 'abc12345678',
      categoryId: live.category.id,
      title: 'Live på Stamstället',
      url: 'https://www.youtube.com/watch?v=abc12345678',
      isActive: true,
    })

    // Partial update omitting categoryId (like toggleActive) preserves existing categoryId
    const toggled = await saveVideoWithMedia(db, {
      id: saved.id,
      expectedUpdatedAt: saved.updatedAt.toISOString(),
      youtubeId: 'abc12345678',
      title: 'Live på Stamstället',
      url: 'https://www.youtube.com/watch?v=abc12345678',
      isActive: false,
    })
    const [afterToggle] = await db.select().from(schema.videos).where(eq(schema.videos.id, saved.id))
    assert.equal(afterToggle.isActive, false)
    assert.equal(afterToggle.categoryId, live.category.id)
    assert.ok(toggled.updated)

    // Invalid categoryId rejected
    await assert.rejects(
      () =>
        saveVideoWithMedia(db, {
          youtubeId: 'xyz98765432',
          categoryId: 'non-existent-vcat',
          title: 'Ogiltig kategori',
          url: 'https://www.youtube.com/watch?v=xyz98765432',
          isActive: true,
        }),
      ContentBadRequestError,
    )

    const withCounts = await listVideoCategoriesWithCounts(db)
    assert.equal(withCounts.find((c) => c.id === live.category.id)?.itemCount, 1)

    // Safe deletion preserves video and sets categoryId = null
    const deleted = await deleteVideoCategorySafely(db, live.category.id)
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.clearedItemCount, 1)

    const [afterDelete] = await db.select().from(schema.videos).where(eq(schema.videos.id, saved.id))
    assert.ok(afterDelete, 'Video must NOT be deleted when its category is deleted')
    assert.equal(afterDelete.categoryId, null)

    const remaining = await listVideoCategories(db)
    assert.equal(remaining.length, 1)
  } finally {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Windows libSQL native handle release may lag briefly
    }
  }
})

test('Phase 7: video category concurrent edit safety blocks stale delete and stale reorder while preserving videos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-vcat-concurrency-'))
  const dbFile = path.join(tmpDir, 'test.db')
  const client = createClient({ url: `file:${dbFile}` })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 6)

    const catA = await saveVideoCategory(db, { nameSv: 'Live', nameEn: 'Live' })
    const catB = await saveVideoCategory(db, { nameSv: 'Backstage', nameEn: 'Backstage' })

    const video = await saveVideoWithMedia(db, {
      youtubeId: 'safeVid0001',
      title: 'Bevarad video',
      url: 'https://www.youtube.com/watch?v=safeVid0001',
      categoryId: catA.category.id,
      isActive: true,
    })

    const staleUpdatedAtA = catA.category.updatedAt.toISOString()
    const staleVersions = {
      [catA.category.id]: catA.category.updatedAt.toISOString(),
      [catB.category.id]: catB.category.updatedAt.toISOString(),
    }

    // Admin 2 updates catA
    const renamedA = await saveVideoCategory(db, {
      id: catA.category.id,
      nameSv: 'Livespelningar',
      nameEn: 'Live shows',
      expectedUpdatedAt: staleUpdatedAtA,
    })

    // Admin 1 stale delete -> ContentConflictError, video retains categoryId
    await assert.rejects(
      () => deleteVideoCategorySafely(db, catA.category.id, undefined, staleUpdatedAtA),
      ContentConflictError,
    )
    const [vidAfterConflict] = await db.select().from(schema.videos).where(eq(schema.videos.id, video.id))
    assert.equal(vidAfterConflict.categoryId, catA.category.id)

    // Admin 1 stale reorder -> ContentConflictError
    await assert.rejects(
      () => reorderVideoCategories(db, [catB.category.id, catA.category.id], undefined, staleVersions),
      ContentConflictError,
    )

    // Admin 1 fresh reorder -> succeeds
    const reordered = await reorderVideoCategories(
      db,
      [catB.category.id, catA.category.id],
      undefined,
      {
        [catA.category.id]: renamedA.category.updatedAt.toISOString(),
        [catB.category.id]: catB.category.updatedAt.toISOString(),
      },
    )
    assert.deepEqual(reordered.map((c) => c.id), [catB.category.id, catA.category.id])

    // Admin 1 fresh delete -> succeeds and preserves video as uncategorized
    const freshA = reordered.find((c) => c.id === catA.category.id)
    const delRes = await deleteVideoCategorySafely(db, catA.category.id, undefined, freshA.updatedAt.toISOString())
    assert.equal(delRes.deleted, true)
    assert.equal(delRes.clearedItemCount, 1)
    const [vidAfterDelete] = await db.select().from(schema.videos).where(eq(schema.videos.id, video.id))
    assert.ok(vidAfterDelete)
    assert.equal(vidAfterDelete.categoryId, null)
  } finally {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})
