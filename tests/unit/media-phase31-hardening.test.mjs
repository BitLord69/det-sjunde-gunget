import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import { resolveMediaIdentity } from '../../server/utils/media/resolver.ts'
import {
  checkMediaRegistryAvailability,
  computeRetentionEligibleAt,
  DEFAULT_RETENTION_DAYS,
  isMediaRegistryAvailable,
  MediaRegistryStateError,
  registerMediaAsset,
  syncMediaSlotsIfReady,
} from '../../server/utils/media/registry.ts'
import {
  discoverApplicationMediaSnapshot,
  discoverMediaAssetUsageLocations,
} from '../../server/utils/media/references.ts'
import { runMediaReconciliation } from '../../server/utils/media/reconciliation.ts'
import {
  banEmailAndRejectSubmissionsWithMedia,
  ContentConflictError,
  ContentNotFoundError,
  createAdminUserWithMedia,
  createFanSubmissionWithMedia,
  createVoiceMemoWithMedia,
  deleteAdminUserWithMedia,
  deleteEpkDocumentWithMedia,
  deleteGalleryItemWithMedia,
  deleteGigWithMedia,
  deleteNewsPostWithMedia,
  deleteSongWithMedia,
  deleteVideoWithMedia,
  deleteVoiceMemoWithMedia,
  reviewFanSubmissionWithMedia,
  saveBandMemberWithMedia,
  saveEpkDocumentWithMedia,
  saveGalleryItemWithMedia,
  saveGigPosterWithMedia,
  saveNewsPostWithMedia,
  saveSiteSettingsWithMedia,
  saveSongWithMedia,
  saveVideoWithMedia,
  toggleEpkDocumentActiveWithMedia,
  updateAdminProfileWithMedia,
} from '../../server/utils/media/contentTransactions.ts'
import { saveGigWithSetlist } from '../../server/utils/gigSetlist.ts'

const OWNED_ENV = {
  MEDIA_OWNED_BLOB_HOSTS: [
    'owned-a.public.blob.vercel-storage.com',
    'owned-b.public.blob.vercel-storage.com',
  ].join(','),
}

const OWNED_HOST_A = 'https://owned-a.public.blob.vercel-storage.com'
const OWNED_HOST_B = 'https://owned-b.public.blob.vercel-storage.com'
const EXTERNAL_BLOB_HOST = 'https://unrelated-org.public.blob.vercel-storage.com'

/**
 * Wraps a real @libsql/client instance to independently record every executed SQL statement
 * (including statements executed inside transactions and batches).
 */
function instrumentLibSqlClient(rawClient) {
  const statements = []

  const recordSql = (stmt) => {
    const sqlText = typeof stmt === 'string' ? stmt : (stmt?.sql ?? '')
    const normalized = String(sqlText).trim()
    if (!normalized) return
    const firstWord = normalized.split(/\s+/)[0]?.toUpperCase() || ''
    statements.push({ sql: normalized, kind: firstWord })
  }

  const wrapTx = (tx) => {
    const origExecute = tx.execute.bind(tx)
    tx.execute = async (stmt) => {
      recordSql(stmt)
      return await origExecute(stmt)
    }
    if (typeof tx.batch === 'function') {
      const origBatch = tx.batch.bind(tx)
      tx.batch = async (stmts, ...rest) => {
        for (const s of stmts) recordSql(s)
        return await origBatch(stmts, ...rest)
      }
    }
    return tx
  }

  const proxy = new Proxy(rawClient, {
    get(target, prop, receiver) {
      if (prop === 'execute') {
        return async (stmt) => {
          recordSql(stmt)
          return await target.execute(stmt)
        }
      }
      if (prop === 'batch') {
        return async (stmts, ...rest) => {
          for (const s of stmts) recordSql(s)
          return await target.batch(stmts, ...rest)
        }
      }
      if (prop === 'transaction') {
        return async (...args) => {
          const tx = await target.transaction(...args)
          return wrapTx(tx)
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  return {
    client: proxy,
    getStatements: () => [...statements],
    getMutatingStatements: () =>
      statements.filter((s) => s.kind === 'INSERT' || s.kind === 'UPDATE' || s.kind === 'DELETE'),
    getSqliteMasterQueries: () =>
      statements.filter((s) => /sqlite_master/i.test(s.sql)),
    reset: () => {
      statements.length = 0
    },
  }
}

async function createInstrumentedTempDb(options = { migrate: true }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-phase31-db-'))
  const dbPath = path.join(dir, 'test.db')
  const rawClient = createClient({ url: pathToFileURL(dbPath).href })
  if (options.migrate) {
    await migrateDatabase(rawClient, { silent: true })
  }
  const sqlLog = instrumentLibSqlClient(rawClient)
  const db = drizzle(sqlLog.client, { schema })
  return {
    dir,
    rawClient,
    client: sqlLog.client,
    sqlLog,
    db,
    async cleanup() {
      rawClient.close()
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {})
    },
  }
}

// =========================================================================
// 1. ATOMIC TRANSACTIONS & ROLLBACK ON INJECTED / MULTI-FIELD FAILURES
// =========================================================================

test('P31-01: Injected failure between parent write and media sync rolls back BOTH parent and registry across all content entities', async () => {
  const env = await createInstrumentedTempDb()
  try {
    const injectedError = new Error('Simulated registry synchronization failure')
    const failAfterParent = async () => {
      throw injectedError
    }

    // Song create rollback
    await assert.rejects(
      () =>
        saveSongWithMedia(
          env.db,
          {
            title: 'Rollback Blues',
            isOriginal: true,
            embedProvider: 'spotify',
            embedUrl: 'https://open.spotify.com/track/rb1',
            coverImage: `${OWNED_HOST_A}/media/rb-cover.jpg`,
            audioUrl: `${OWNED_HOST_A}/media/rb-audio.mp3`,
          },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.songs)).length, 0)
    assert.equal((await env.db.select().from(schema.mediaAssets)).length, 0)
    assert.equal((await env.db.select().from(schema.mediaReferences)).length, 0)

    // News post create rollback
    await assert.rejects(
      () =>
        saveNewsPostWithMedia(
          env.db,
          {
            titleSv: 'Rollback Nyhet',
            bodySv: `Text med bild ${OWNED_HOST_A}/media/rb-news-body.jpg`,
            coverImageUrl: `${OWNED_HOST_A}/media/rb-news-cover.jpg`,
            publishedAt: new Date('2026-01-01T10:00:00Z'),
          },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.newsPosts)).length, 0)
    assert.equal((await env.db.select().from(schema.mediaReferences)).length, 0)

    // Gig + setlist create rollback
    await assert.rejects(
      () =>
        saveGigWithSetlist(
          env.db,
          {
            venue: 'Rollback Club',
            city: 'Malmö',
            date: new Date('2027-03-01T19:00:00Z'),
            posterUrl: `${OWNED_HOST_A}/media/rb-poster.jpg`,
            notesSv: `Affisch: ${OWNED_HOST_A}/media/rb-note.jpg`,
            hasPosterUrl: true,
            parsedSetlist: {
              mode: 'replace',
              items: [{ title: 'Setlist Track', songId: null, artist: null, isOriginal: true, setName: 'Set 1', notes: null, sortOrder: 0 }],
              setlistJson: '[{"title":"Setlist Track"}]',
            },
          },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.gigs)).length, 0)
    assert.equal((await env.db.select().from(schema.gigSetlistItems)).length, 0)
    assert.equal((await env.db.select().from(schema.mediaReferences)).length, 0)

    // Gig poster update rollback (parent gig stays at old posterUrl)
    const gig = await saveGigWithSetlist(
      env.db,
      {
        venue: 'Stable Club',
        city: 'Lund',
        date: new Date('2027-04-01T19:00:00Z'),
        posterUrl: `${OWNED_HOST_A}/media/old-poster.jpg`,
        hasPosterUrl: true,
        parsedSetlist: { mode: 'omit' },
      },
      { env: OWNED_ENV },
    )
    await assert.rejects(
      () =>
        saveGigPosterWithMedia(
          env.db,
          {
            gigId: gig.id,
            posterUrl: `${OWNED_HOST_A}/media/new-poster-rb.jpg`,
            expectedUpdatedAt: gig.updatedAt.toISOString(),
          },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    const gigAfter = (await env.db.select().from(schema.gigs).where(eq(schema.gigs.id, gig.id)))[0]
    assert.equal(gigAfter.posterUrl, `${OWNED_HOST_A}/media/old-poster.jpg`)

    // Gallery, EPK, Voice Memo, Fan Submission, Video, Site Settings rollbacks
    await assert.rejects(
      () =>
        saveGalleryItemWithMedia(
          env.db,
          { mediaUrl: `${OWNED_HOST_A}/media/gal-rb.jpg` },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.galleryItems)).length, 0)

    await assert.rejects(
      () =>
        saveEpkDocumentWithMedia(
          env.db,
          { titleSv: 'Rider', fileUrl: `${OWNED_HOST_A}/media/rider-rb.pdf`, isActive: true },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.epkDocuments)).length, 0)

    await assert.rejects(
      () =>
        createVoiceMemoWithMedia(
          env.db,
          { id: 'memo-rb-1', title: 'Riff', audioUrl: `${OWNED_HOST_A}/media/riff-rb.mp3` },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.voiceMemos)).length, 0)

    await assert.rejects(
      () =>
        createFanSubmissionWithMedia(
          env.db,
          { id: 'fan-rb-1', mediaUrl: `${OWNED_HOST_A}/media/fan-rb.jpg`, uploaderEmail: 'fan@example.com' },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.fanSubmissions)).length, 0)

    await assert.rejects(
      () =>
        saveVideoWithMedia(
          env.db,
          {
            youtubeId: 'dQw4w9WgXcQ',
            title: 'Live',
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            thumbnailUrl: `${OWNED_HOST_A}/media/vid-thumb-rb.jpg`,
            isActive: true,
          },
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.videos)).length, 0)

    await assert.rejects(
      () =>
        saveSiteSettingsWithMedia(
          env.db,
          [{ key: 'hero_banner', value: JSON.stringify({ image: `${OWNED_HOST_A}/media/hero-rb.jpg` }) }],
          { env: OWNED_ENV, afterParentWrite: failAfterParent },
        ),
      /Simulated registry synchronization failure/,
    )
    assert.equal((await env.db.select().from(schema.siteSettings)).length, 0)
  } finally {
    await env.cleanup()
  }
})

test('P31-02: Exception during multi-field media synchronization (SQLite trigger on 2nd field) rolls back parent AND 1st field atomically', async () => {
  const env = await createInstrumentedTempDb()
  try {
    // Real SQLite trigger that aborts when the 2nd media_references field (audio_url) is inserted
    await env.rawClient.execute(`
      CREATE TRIGGER fail_on_audio_url_ref
      BEFORE INSERT ON media_references
      WHEN NEW.field_name = 'audio_url'
      BEGIN
        SELECT RAISE(ABORT, 'Injected SQLite trigger failure on second field');
      END;
    `)

    await assert.rejects(
      () =>
        saveSongWithMedia(
          env.db,
          {
            title: 'Multi-field Rollback',
            isOriginal: true,
            embedProvider: 'spotify',
            embedUrl: 'https://open.spotify.com/track/multi',
            coverImage: `${OWNED_HOST_A}/media/first-field-cover.jpg`,
            audioUrl: `${OWNED_HOST_A}/media/second-field-audio.mp3`,
          },
          { env: OWNED_ENV },
        ),
      (err) => /Injected SQLite trigger failure on second field/.test(String(err?.cause?.message || err?.message || '')),
    )

    // Parent song, 1st-field asset, AND 1st-field reference must ALL be rolled back
    assert.equal((await env.db.select().from(schema.songs)).length, 0)
    assert.equal((await env.db.select().from(schema.mediaAssets)).length, 0)
    assert.equal((await env.db.select().from(schema.mediaReferences)).length, 0)
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// 2. COMPLETE REFERENCE COVERAGE, TRANSITIONS, MISSING PARENTS & CONFLICTS
// =========================================================================

test('P31-03: Full create/update/transition/delete reference coverage across all 11 entity types, missing parents (404), and stale edits (409)', async () => {
  const env = await createInstrumentedTempDb()
  try {
    let now = new Date('2026-05-01T12:00:00.000Z')
    const clock = () => new Date(now.getTime())

    // 1. Song: cover_image + audio_url + managed embed_url
    const song = await saveSongWithMedia(
      env.db,
      {
        title: 'Embed Blues',
        isOriginal: true,
        embedProvider: 'spotify',
        embedUrl: `${OWNED_HOST_A}/media/song-embed-asset.mp3`,
        audioUrl: `${OWNED_HOST_A}/media/song-audio.mp3`,
        coverImage: `${OWNED_HOST_A}/media/song-cover.jpg`,
      },
      { clock, env: OWNED_ENV },
    )
    const songRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, song.id))
    assert.deepEqual(songRefs.map((r) => r.fieldName).sort(), ['audio_url', 'cover_image', 'embed_url'])

    // Stale song edit -> 409 and zero changes
    const songV2 = await saveSongWithMedia(
      env.db,
      {
        id: song.id,
        title: 'Embed Blues v2',
        isOriginal: true,
        embedProvider: 'spotify',
        embedUrl: `${OWNED_HOST_A}/media/song-embed-asset.mp3`,
        audioUrl: `${OWNED_HOST_A}/media/song-audio.mp3`,
        coverImage: `${OWNED_HOST_A}/media/song-cover.jpg`,
        expectedUpdatedAt: song.updatedAt.toISOString(),
      },
      { clock, env: OWNED_ENV },
    )
    await assert.rejects(
      () =>
        saveSongWithMedia(
          env.db,
          {
            id: song.id,
            title: 'Stale Overwrite',
            isOriginal: true,
            embedProvider: 'spotify',
            embedUrl: `${OWNED_HOST_A}/media/stale.mp3`,
            coverImage: `${OWNED_HOST_A}/media/stale-cover.jpg`,
            expectedUpdatedAt: song.updatedAt.toISOString(),
          },
          { clock, env: OWNED_ENV },
        ),
      (err) => err instanceof ContentConflictError && err.statusCode === 409,
    )
    assert.ok(songV2.updatedAt.getTime() > song.updatedAt.getTime())

    // 2. Gig: poster_url + notes_sv + notes_en embedded media
    const gig = await saveGigWithSetlist(
      env.db,
      {
        venue: 'Blueskällaren',
        city: 'Ängelholm',
        date: new Date('2027-07-01T19:00:00Z'),
        posterUrl: `${OWNED_HOST_A}/media/gig-poster.jpg`,
        notesSv: `Se kartan ${OWNED_HOST_A}/media/gig-map-sv.png`,
        notesEn: `See venue map ${OWNED_HOST_A}/media/gig-map-en.png`,
        hasPosterUrl: true,
        parsedSetlist: { mode: 'omit' },
      },
      { clock, env: OWNED_ENV },
    )
    const gigRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, gig.id))
    assert.deepEqual(
      gigRefs.map((r) => `${r.fieldName}:${r.locale}:${r.referenceKind}`).sort(),
      ['notes_en:en:embedded', 'notes_sv:sv:embedded', 'poster_url::direct'],
    )

    // 3. News post: draft -> published -> draft referenceKind transitions
    const news = await saveNewsPostWithMedia(
      env.db,
      {
        titleSv: 'Utkast',
        bodySv: `Bild i text ${OWNED_HOST_A}/media/news-body-sv.jpg`,
        bodyEn: `English body ${OWNED_HOST_A}/media/news-body-en.jpg`,
        coverImageUrl: `${OWNED_HOST_A}/media/news-cover.jpg`,
        publishedAt: null,
      },
      { clock, env: OWNED_ENV },
    )
    let newsRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, news.id))
    assert.deepEqual(
      newsRefs.map((r) => `${r.fieldName}:${r.locale}:${r.referenceKind}`).sort(),
      ['body_en:en:draft', 'body_sv:sv:draft', 'cover_image_url::draft'],
    )

    // Publish the news post -> draft transitions to direct / embedded
    await saveNewsPostWithMedia(
      env.db,
      {
        id: news.id,
        titleSv: 'Publicerad',
        bodySv: `Bild i text ${OWNED_HOST_A}/media/news-body-sv.jpg`,
        bodyEn: `English body ${OWNED_HOST_A}/media/news-body-en.jpg`,
        coverImageUrl: `${OWNED_HOST_A}/media/news-cover.jpg`,
        publishedAt: new Date('2026-05-01T10:00:00.000Z'),
        expectedUpdatedAt: news.updatedAt.toISOString(),
      },
      { clock, env: OWNED_ENV },
    )
    newsRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, news.id))
    assert.deepEqual(
      newsRefs.map((r) => `${r.fieldName}:${r.locale}:${r.referenceKind}`).sort(),
      ['body_en:en:embedded', 'body_sv:sv:embedded', 'cover_image_url::direct'],
    )

    // 4. EPK document: active -> toggled inactive -> deleted
    const epk = await saveEpkDocumentWithMedia(
      env.db,
      { titleSv: 'Stageplot', fileUrl: `${OWNED_HOST_A}/media/stageplot.pdf`, isActive: true },
      { clock, env: OWNED_ENV },
    )
    let epkRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, epk.id))
    assert.equal(epkRefs[0].referenceKind, 'direct')

    await toggleEpkDocumentActiveWithMedia(env.db, epk.id, { clock, env: OWNED_ENV })
    epkRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, epk.id))
    assert.equal(epkRefs[0].referenceKind, 'unpublished')

    // 5. Fan submission: pending (unpublished) -> approved (direct) -> banned/rejected (unpublished) -> deleted
    const fan = await createFanSubmissionWithMedia(
      env.db,
      { mediaUrl: `${OWNED_HOST_A}/media/fan-photo.jpg`, uploaderEmail: 'rocker@example.com' },
      { clock, env: OWNED_ENV },
    )
    let fanRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, fan.id))
    assert.equal(fanRefs[0].referenceKind, 'unpublished')

    await reviewFanSubmissionWithMedia(env.db, { id: fan.id, action: 'approve' }, { clock, env: OWNED_ENV })
    fanRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, fan.id))
    assert.equal(fanRefs[0].referenceKind, 'direct')

    await banEmailAndRejectSubmissionsWithMedia(
      env.db,
      { email: 'rocker@example.com', reason: 'Spam', bannedBy: 'Janis' },
      { clock, env: OWNED_ENV },
    )
    fanRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, fan.id))
    assert.equal(fanRefs[0].referenceKind, 'unpublished')

    // 6. Video: managed thumbnail + active/inactive + delete
    const vid = await saveVideoWithMedia(
      env.db,
      {
        youtubeId: 'abcDEF12345',
        title: 'Live video',
        url: 'https://www.youtube.com/watch?v=abcDEF12345',
        thumbnailUrl: `${OWNED_HOST_A}/media/custom-thumb.jpg`,
        isActive: false,
      },
      { clock, env: OWNED_ENV },
    )
    const vidRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, vid.id))
    assert.equal(vidRefs.length, 1)
    assert.equal(vidRefs[0].fieldName, 'thumbnail_url')
    assert.equal(vidRefs[0].referenceKind, 'unpublished')

    // 7. Site settings (nested JSON)
    await saveSiteSettingsWithMedia(
      env.db,
      [{ key: 'promo_config', value: JSON.stringify({ banner: `${OWNED_HOST_A}/media/promo.jpg` }) }],
      { clock, env: OWNED_ENV },
    )
    const settingRefs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, 'promo_config'))
    assert.equal(settingRefs.length, 1)
    assert.equal(settingRefs[0].referenceKind, 'embedded')

    // 8. Admin avatar: create -> profile update -> delete
    const admin1 = await createAdminUserWithMedia(
      env.db,
      {
        name: 'Janis',
        email: 'janis@example.com',
        username: 'janis',
        role: 'Sång & Munspel',
        passwordHash: 'hash1',
        salt: 'salt1',
        avatarUrl: `${OWNED_HOST_A}/media/avatar-janis.jpg`,
      },
      { clock, env: OWNED_ENV },
    )
    const admin2 = await createAdminUserWithMedia(
      env.db,
      {
        name: 'Bosse',
        email: 'bosse@example.com',
        username: 'bosse',
        role: 'Bas',
        passwordHash: 'hash2',
        salt: 'salt2',
        avatarUrl: '/media/brand/Logotyp_mini.webp', // Static app asset -> must NOT create managed asset
      },
      { clock, env: OWNED_ENV },
    )
    const admin1Refs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, admin1.id))
    const admin2Refs = await env.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.entityId, admin2.id))
    assert.equal(admin1Refs.length, 1)
    assert.equal(admin2Refs.length, 0, 'Static /media/brand/ avatar must not create managed registry row')

    await updateAdminProfileWithMedia(
      env.db,
      {
        id: admin1.id,
        name: 'Janis',
        email: 'janis@example.com',
        username: 'janis',
        avatarUrl: `${OWNED_HOST_A}/media/avatar-janis-v2.jpg`,
      },
      { clock, env: OWNED_ENV },
    )
    await deleteAdminUserWithMedia(env.db, admin1.id, { clock, env: OWNED_ENV })
    assert.equal(
      (await env.db.select().from(schema.mediaReferences).where(eq(schema.mediaReferences.entityId, admin1.id))).length,
      0,
    )

    // 9. Missing parent updates MUST throw 404 and NEVER create phantom references
    const refCountBefore404 = (await env.db.select().from(schema.mediaReferences)).length
    await assert.rejects(
      () =>
        saveBandMemberWithMedia(
          env.db,
          { id: 'nonexistent-member', name: 'Ghost', role: 'Ghost', photoUrl: `${OWNED_HOST_A}/media/phantom-1.jpg` },
          { clock, env: OWNED_ENV },
        ),
      (err) => err instanceof ContentNotFoundError && err.statusCode === 404,
    )
    await assert.rejects(
      () =>
        saveGalleryItemWithMedia(
          env.db,
          { id: 'nonexistent-gal', mediaUrl: `${OWNED_HOST_A}/media/phantom-2.jpg` },
          { clock, env: OWNED_ENV },
        ),
      (err) => err instanceof ContentNotFoundError && err.statusCode === 404,
    )
    await assert.rejects(
      () =>
        saveEpkDocumentWithMedia(
          env.db,
          { id: 'nonexistent-doc', titleSv: 'Ghost', fileUrl: `${OWNED_HOST_A}/media/phantom-3.pdf`, isActive: true },
          { clock, env: OWNED_ENV },
        ),
      (err) => err instanceof ContentNotFoundError && err.statusCode === 404,
    )
    await assert.rejects(
      () =>
        saveVideoWithMedia(
          env.db,
          {
            id: 'nonexistent-vid',
            youtubeId: 'zzzYYY99999',
            title: 'Ghost',
            url: 'https://www.youtube.com/watch?v=zzzYYY99999',
            thumbnailUrl: `${OWNED_HOST_A}/media/phantom-4.jpg`,
            isActive: true,
          },
          { clock, env: OWNED_ENV },
        ),
      (err) => err instanceof ContentNotFoundError && err.statusCode === 404,
    )
    await assert.rejects(
      () =>
        saveGigPosterWithMedia(
          env.db,
          { gigId: 'nonexistent-gig', posterUrl: `${OWNED_HOST_A}/media/phantom-5.jpg` },
          { clock, env: OWNED_ENV },
        ),
      (err) => err instanceof ContentNotFoundError && err.statusCode === 404,
    )
    assert.equal((await env.db.select().from(schema.mediaReferences)).length, refCountBefore404, '404 updates must create ZERO phantom references')

    // 10. Deletes clean up references and start 30-day retention
    await deleteSongWithMedia(env.db, song.id, { clock, env: OWNED_ENV })
    await deleteGigWithMedia(env.db, gig.id, { clock, env: OWNED_ENV })
    await deleteNewsPostWithMedia(env.db, news.id, { clock, env: OWNED_ENV })
    await deleteEpkDocumentWithMedia(env.db, epk.id, { clock, env: OWNED_ENV })
    await reviewFanSubmissionWithMedia(env.db, { id: fan.id, action: 'delete' }, { clock, env: OWNED_ENV })
    await deleteVideoWithMedia(env.db, vid.id, { clock, env: OWNED_ENV })
    const gal = await saveGalleryItemWithMedia(env.db, { mediaUrl: `${OWNED_HOST_A}/media/gal-ok.jpg` }, { clock, env: OWNED_ENV })
    await deleteGalleryItemWithMedia(env.db, gal.id, { clock, env: OWNED_ENV })
    const memo = await createVoiceMemoWithMedia(env.db, { title: 'Demo', audioUrl: `${OWNED_HOST_A}/media/demo.mp3` }, { clock, env: OWNED_ENV })
    await deleteVoiceMemoWithMedia(env.db, memo.id, { clock, env: OWNED_ENV })

    // Only promo_config setting ref should remain
    const remainingRefs = await env.db.select().from(schema.mediaReferences)
    assert.equal(remainingRefs.length, 1)
    assert.equal(remainingRefs[0].entityType, 'site_setting')
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// 3. REGISTRY AVAILABILITY, PARTIAL SCHEMA, DISABLED & REQUIRED MODES
// =========================================================================

test('P31-04: Registry availability distinguishes disabled, unmigrated, ready, partial schema, and unexpected DB failures; single check per multi-field sync', async () => {
  // A. Unmigrated DB (0 of 2 tables)
  const unmig = await createInstrumentedTempDb({ migrate: false })
  try {
    const availAuto = await checkMediaRegistryAvailability(unmig.db, { MEDIA_REGISTRY_MODE: 'auto' })
    assert.equal(availAuto.status, 'unmigrated')
    assert.equal(availAuto.available, false)
    assert.equal(await isMediaRegistryAvailable(unmig.db, { MEDIA_REGISTRY_MODE: 'auto' }), false)

    // Required mode MUST throw on unmigrated DB
    await assert.rejects(
      () => checkMediaRegistryAvailability(unmig.db, { MEDIA_REGISTRY_MODE: 'required' }),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_UNMIGRATED',
    )

    // Disabled mode returns disabled with ZERO DB queries
    unmig.sqlLog.reset()
    const availDisabled = await checkMediaRegistryAvailability(unmig.db, { MEDIA_REGISTRY_MODE: 'disabled' })
    assert.equal(availDisabled.status, 'disabled')
    assert.equal(availDisabled.available, false)
    assert.equal(unmig.sqlLog.getStatements().length, 0, 'Disabled mode must issue zero DB queries')
  } finally {
    await unmig.cleanup()
  }

  // B. Partially migrated DB (1 of 2 tables -> media_assets exists, media_references missing)
  const partial = await createInstrumentedTempDb({ migrate: true })
  try {
    await partial.rawClient.execute('DROP TABLE media_references')
    await assert.rejects(
      () => checkMediaRegistryAvailability(partial.db, { MEDIA_REGISTRY_MODE: 'auto' }),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_PARTIAL_SCHEMA',
    )

    // Content save MUST roll back on partial schema instead of silently skipping registry!
    await assert.rejects(
      () =>
        saveSongWithMedia(
          partial.db,
          {
            title: 'Should Roll Back',
            isOriginal: true,
            embedProvider: 'spotify',
            embedUrl: 'https://open.spotify.com/track/p1',
            coverImage: `${OWNED_HOST_A}/media/p1.jpg`,
          },
          { env: { ...OWNED_ENV, MEDIA_REGISTRY_MODE: 'auto' } },
        ),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_PARTIAL_SCHEMA',
    )
    assert.equal((await partial.db.select().from(schema.songs)).length, 0, 'Parent song must roll back on partial schema')
  } finally {
    await partial.cleanup()
  }

  // C. Unexpected operational DB failure (closed client) MUST propagate, never return false
  const broken = await createInstrumentedTempDb({ migrate: true })
  broken.rawClient.close()
  await assert.rejects(
    () => isMediaRegistryAvailable(broken.db, { MEDIA_REGISTRY_MODE: 'auto' }),
  )
  await fs.rm(broken.dir, { recursive: true, force: true }).catch(() => {})

  // D. Multi-field sync performs ONLY ONE sqlite_master availability check per transaction
  const ready = await createInstrumentedTempDb({ migrate: true })
  try {
    ready.sqlLog.reset()
    await syncMediaSlotsIfReady(
      ready.db,
      [
        { entityType: 'song', entityId: 's1', fieldName: 'cover_image', urls: [`${OWNED_HOST_A}/media/c1.jpg`] },
        { entityType: 'song', entityId: 's1', fieldName: 'audio_url', urls: [`${OWNED_HOST_A}/media/a1.mp3`] },
        { entityType: 'song', entityId: 's1', fieldName: 'embed_url', urls: [`${OWNED_HOST_A}/media/e1.mp3`] },
      ],
      undefined,
      OWNED_ENV,
    )
    assert.equal(ready.sqlLog.getSqliteMasterQueries().length, 1, 'Multi-field sync must check availability once')
  } finally {
    await ready.cleanup()
  }
})

// =========================================================================
// 4. GENUINE ZERO-WRITE IDEMPOTENCY, CONCURRENCY & METADATA AUTHORITY
// =========================================================================

test('P31-05: registerMediaAsset preserves verified metadata, handles concurrent duplicates, and performs ZERO SQL writes when unchanged', async () => {
  const env = await createInstrumentedTempDb()
  try {
    let now = new Date('2026-06-01T10:00:00.000Z')
    const clock = () => new Date(now.getTime())
    const url = `${OWNED_HOST_A}/media/verified-photo.jpg`

    // 1. Authoritative verified registration
    const first = await registerMediaAsset(
      env.db,
      {
        url,
        contentType: 'image/jpeg',
        detectedMediaType: 'image/jpeg',
        sizeBytes: 54321,
        sha256: 'b'.repeat(64),
        width: 1200,
        height: 800,
        verificationStatus: 'VERIFIED',
        lifecycleStatus: 'PENDING_ATTACHMENT',
        uploadOperationId: 'op-auth-1',
        env: OWNED_ENV,
      },
      clock,
    )
    assert.equal(first.action, 'inserted')
    assert.equal(first.created, true)
    assert.equal(first.updated, false)

    const rowAfterFirst = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, first.id)))[0]

    // 2. Advance clock and send delayed UNVERIFIED callback with generic content-type -> MUST be 0 SQL writes & preserve metadata!
    now = new Date('2026-06-01T10:05:00.000Z')
    env.sqlLog.reset()
    const delayed = await registerMediaAsset(
      env.db,
      {
        url,
        contentType: 'application/octet-stream',
        sizeBytes: 99999,
        verificationStatus: 'UNVERIFIED',
        lifecycleStatus: 'UPLOADED_UNVERIFIED',
        uploadOperationId: 'op-auth-1',
        env: OWNED_ENV,
      },
      clock,
    )
    assert.equal(delayed.id, first.id)
    assert.equal(delayed.action, 'unchanged')
    assert.equal(delayed.created, false)
    assert.equal(delayed.updated, false)
    assert.equal(env.sqlLog.getMutatingStatements().length, 0, 'Unchanged / less-authoritative callback must execute ZERO SQL writes')

    const rowAfterDelayed = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, first.id)))[0]
    assert.equal(rowAfterDelayed.verificationStatus, 'VERIFIED')
    assert.equal(rowAfterDelayed.contentType, 'image/jpeg')
    assert.equal(rowAfterDelayed.sizeBytes, 54321)
    assert.equal(rowAfterDelayed.width, 1200)
    assert.equal(rowAfterDelayed.updatedAt.getTime(), rowAfterFirst.updatedAt.getTime(), 'updatedAt must remain untouched')

    // 3. Concurrent duplicate registration under UNIQUE constraints
    const concurrentUrl = `${OWNED_HOST_A}/media/concurrent-race.jpg`
    const results = await Promise.all([
      registerMediaAsset(env.db, { url: concurrentUrl, contentType: 'image/jpeg', uploadOperationId: 'op-race-1', env: OWNED_ENV }, clock),
      registerMediaAsset(env.db, { url: concurrentUrl, contentType: 'image/jpeg', uploadOperationId: 'op-race-1', env: OWNED_ENV }, clock),
      registerMediaAsset(env.db, { url: concurrentUrl, contentType: 'image/jpeg', uploadOperationId: 'op-race-1', env: OWNED_ENV }, clock),
    ])
    const uniqueIds = new Set(results.map((r) => r.id))
    assert.equal(uniqueIds.size, 1, 'Concurrent duplicate registrations must converge on one asset row')
    const insertedCount = results.filter((r) => r.created).length
    assert.equal(insertedCount, 1)
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// 5. RECONCILIATION: SQL-INSTRUMENTED ZERO-WRITE REPEAT, OBSOLETE CLEANUP,
//    INTERRUPTED INIT ROLLBACK & PREFIX-LIMITED INVENTORIES
// =========================================================================

test('P31-06: Reconciliation detects cleared fields & deleted parents, rolls back interrupted initialize, handles prefix-limited scans, and executes ZERO SQL writes on repeated initialize', async () => {
  const env = await createInstrumentedTempDb()
  try {
    let now = new Date('2026-07-01T12:00:00.000Z')
    const clock = () => new Date(now.getTime())

    const provider = new InMemoryMediaStorageProvider({
      baseUrl: OWNED_HOST_A,
      storeNamespace: 'owned-a.public.blob.vercel-storage.com',
    })

    const objA = provider.seedObject({ objectKey: 'media/a.jpg', contentType: 'image/jpeg', data: Buffer.from('aaa') })
    const objB = provider.seedObject({ objectKey: 'media/b.jpg', contentType: 'image/jpeg', data: Buffer.from('bbb') })
    const objC = provider.seedObject({ objectKey: 'media/sub/c.jpg', contentType: 'image/jpeg', data: Buffer.from('ccc') })

    await env.db.insert(schema.songs).values({
      id: 's-1',
      title: 'Song 1',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/1',
      coverImage: objA.publicUrl,
    })
    await env.db.insert(schema.galleryItems).values({
      id: 'g-1',
      category: 'photo',
      mediaUrl: objB.publicUrl,
      altTextSv: 'Photo B',
    })

    // A. Dry-run MUST execute ZERO mutating SQL statements
    env.sqlLog.reset()
    const dry1 = await runMediaReconciliation({ db: env.db, provider, mode: 'dry-run', clock, env: OWNED_ENV })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0, 'Dry-run must execute ZERO mutating SQL statements')
    assert.equal(dry1.databaseWritesPerformed, 0)
    assert.equal(dry1.beforeCounts.missingRegistryReferences, 2)
    assert.equal(dry1.afterCounts.missingRegistryReferences, 2)

    // B. Interrupted initialization rolls back completely (ZERO partial rows left)
    await assert.rejects(
      () =>
        runMediaReconciliation({
          db: env.db,
          provider,
          mode: 'initialize',
          clock,
          env: OWNED_ENV,
          afterInitializeWritesHook: async () => {
            throw new Error('Simulated crash mid-initialization')
          },
        }),
      /Simulated crash mid-initialization/,
    )
    assert.equal((await env.db.select().from(schema.mediaAssets)).length, 0, 'Interrupted initialize must leave 0 partial assets')
    assert.equal((await env.db.select().from(schema.mediaReferences)).length, 0, 'Interrupted initialize must leave 0 partial refs')

    // C. Safe retry succeeds cleanly & reports accurate before/after counts
    env.sqlLog.reset()
    const init1 = await runMediaReconciliation({ db: env.db, provider, mode: 'initialize', clock, env: OWNED_ENV })
    const init1SqlWrites = env.sqlLog.getMutatingStatements().length
    assert.ok(init1SqlWrites > 0)
    assert.equal(init1.databaseWritesPerformed, init1SqlWrites, 'Reported write count must match actual SQL mutating statements')
    assert.equal(init1.beforeCounts.registeredAssetsCount, 0)
    assert.equal(init1.afterCounts.registeredAssetsCount, 3)
    assert.equal(init1.afterCounts.registeredReferencesCount, 2)
    assert.equal(init1.afterCounts.missingRegistryReferences, 0)
    assert.equal(init1.afterCounts.obsoleteRegistryReferences, 0)

    // Snapshot updatedAt timestamps of all assets and references
    const assetsSnap1 = (await env.db.select().from(schema.mediaAssets)).map((a) => [a.id, a.updatedAt.getTime()])
    const refsSnap1 = (await env.db.select().from(schema.mediaReferences)).map((r) => [r.id, r.updatedAt.getTime()])

    // D. Unchanged second initialization at a LATER timestamp -> ZERO mutating SQL statements!
    now = new Date('2026-07-02T12:00:00.000Z')
    env.sqlLog.reset()
    const init2 = await runMediaReconciliation({ db: env.db, provider, mode: 'initialize', clock, env: OWNED_ENV })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0, 'Repeated unchanged initialize must perform ZERO mutating SQL statements')
    assert.equal(init2.databaseWritesPerformed, 0)
    assert.equal(init2.writes.totalMutatingStatements, 0)

    const assetsSnap2 = (await env.db.select().from(schema.mediaAssets)).map((a) => [a.id, a.updatedAt.getTime()])
    const refsSnap2 = (await env.db.select().from(schema.mediaReferences)).map((r) => [r.id, r.updatedAt.getTime()])
    assert.deepEqual(assetsSnap2, assetsSnap1, 'Asset updatedAt timestamps must be preserved on unchanged initialize')
    assert.deepEqual(refsSnap2, refsSnap1, 'Reference updatedAt timestamps must be preserved on unchanged initialize')

    // E. Clear a field AND delete a parent directly in DB (bypassing routes) -> dry-run detects both, initialize cleans both!
    await env.db.update(schema.songs).set({ coverImage: null }).where(eq(schema.songs.id, 's-1'))
    await env.db.delete(schema.galleryItems).where(eq(schema.galleryItems.id, 'g-1'))

    env.sqlLog.reset()
    const driftDry = await runMediaReconciliation({ db: env.db, provider, mode: 'dry-run', clock, env: OWNED_ENV })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0)
    assert.equal(driftDry.counts.obsoleteRegistryReferences, 2)
    const reasons = driftDry.obsoleteRegistryReferenceItems.map((i) => i.reason).sort()
    assert.deepEqual(reasons, ['cleared_field', 'deleted_parent'])

    const cleanupInit = await runMediaReconciliation({ db: env.db, provider, mode: 'initialize', clock, env: OWNED_ENV })
    assert.equal(cleanupInit.beforeCounts.obsoleteRegistryReferences, 2)
    assert.equal(cleanupInit.afterCounts.obsoleteRegistryReferences, 0)
    assert.equal(cleanupInit.afterCounts.registeredReferencesCount, 0)
    assert.equal(cleanupInit.writes.referencesDeleted, 2)

    // Both detached assets must now be UNREFERENCED with 30-day UTC retention started
    const allAssetsAfter = await env.db.select().from(schema.mediaAssets)
    const assetA = allAssetsAfter.find((a) => a.objectKey === 'media/a.jpg')
    const assetB = allAssetsAfter.find((a) => a.objectKey === 'media/b.jpg')
    assert.equal(assetA.lifecycleStatus, 'UNREFERENCED')
    assert.equal(assetB.lifecycleStatus, 'UNREFERENCED')
    assert.equal(
      assetA.retentionEligibleAt.getTime(),
      computeRetentionEligibleAt(now, DEFAULT_RETENTION_DAYS).getTime(),
    )

    // F. Prefix-limited scan MUST NOT claim complete inventory, MUST NOT flag missing/orphans, MUST NOT mutate!
    env.sqlLog.reset()
    const prefixReport = await runMediaReconciliation({
      db: env.db,
      provider,
      mode: 'initialize',
      prefix: 'media/sub/',
      clock,
      env: OWNED_ENV,
    })
    assert.equal(prefixReport.providerScanComplete, false)
    assert.equal(prefixReport.providerInventoryScope, 'prefix-limited')
    assert.equal(prefixReport.counts.missingReferencedObjects, 0)
    assert.equal(prefixReport.counts.unreferencedProviderObjects, 0)
    assert.equal(env.sqlLog.getMutatingStatements().length, 0, 'Prefix-limited initialize must perform ZERO writes')
    assert.equal(provider.counters.deletes, 0)

    // Registry rows must NEVER count as application usage!
    const snapshot = await discoverApplicationMediaSnapshot(env.db, OWNED_ENV, now)
    assert.equal(
      snapshot.references.filter((r) => r.identity.classification === 'MANAGED_STORAGE').length,
      0,
      'Existing media_assets/media_references rows must never count as application usage',
    )

    // Ensure objC stayed untouched and provider never deleted anything
    assert.ok(objC.publicUrl)
    assert.equal(provider.counters.deletes, 0)
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// 6. MEDIA IDENTITY, OWNERSHIP, ENCODING & SHARED-PHOTO USAGE DISCOVERY
// =========================================================================

test('P31-07: Storage ownership distinction, distinct stores, %2F encoding preservation, proxy unwrapping, and Phase 4 shared-photo usage discovery', async () => {
  // Ownership: owned store A & B -> MANAGED_STORAGE; unrelated Vercel Blob store -> UNKNOWN_REQUIRES_REVIEW (protected)
  const ownedA = resolveMediaIdentity(`${OWNED_HOST_A}/media/Photo.JPG`, OWNED_ENV)
  const ownedB = resolveMediaIdentity(`${OWNED_HOST_B}/media/Photo.JPG`, OWNED_ENV)
  const foreignBlob = resolveMediaIdentity(`${EXTERNAL_BLOB_HOST}/media/Photo.JPG`, OWNED_ENV)

  assert.equal(ownedA.classification, 'MANAGED_STORAGE')
  assert.equal(ownedB.classification, 'MANAGED_STORAGE')
  assert.notEqual(ownedA.identityKey, ownedB.identityKey, 'Different stores with same key must stay distinct')
  assert.equal(foreignBlob.classification, 'UNKNOWN_REQUIRES_REVIEW')
  assert.equal(foreignBlob.isManagedLifecycleEligible, false)
  assert.equal(foreignBlob.requiresManualReview, true)

  // Encoded slash %2F must NOT collapse with literal /
  const slashLiteral = resolveMediaIdentity(`${OWNED_HOST_A}/media/a/b.jpg`, OWNED_ENV)
  const slashEncoded = resolveMediaIdentity(`${OWNED_HOST_A}/media/a%2Fb.jpg`, OWNED_ENV)
  assert.notEqual(slashLiteral.identityKey, slashEncoded.identityKey)

  // Full site-owned proxy URL unwraps to exact underlying asset
  const fullProxy = `https://www.sjundegunget.se/_vercel/image?url=${encodeURIComponent(`${OWNED_HOST_A}/media/Photo.JPG`)}&w=800&q=80`
  const unwrapped = resolveMediaIdentity(fullProxy, OWNED_ENV)
  assert.equal(unwrapped.identityKey, ownedA.identityKey)

  // Future Phase 4 Shared-Photo Replacement usage discovery
  const env = await createInstrumentedTempDb()
  try {
    const clock = () => new Date('2026-08-01T12:00:00.000Z')
    const sharedPhotoUrl = `${OWNED_HOST_A}/media/band-live-shared.jpg`
    const identicalCopyUrl = `${OWNED_HOST_A}/media/band-live-copy.jpg`
    const generatedCoverUrl = `${OWNED_HOST_A}/records/generated-cover-from-photo.jpg`
    const sharedSha = 'f'.repeat(64)

    // Register shared photo, a separate identical-bytes copy, and independently generated artwork
    const sharedReg = await registerMediaAsset(
      env.db,
      { url: sharedPhotoUrl, contentType: 'image/jpeg', sha256: sharedSha, verificationStatus: 'VERIFIED', env: OWNED_ENV },
      clock,
    )
    const copyReg = await registerMediaAsset(
      env.db,
      { url: identicalCopyUrl, contentType: 'image/jpeg', sha256: sharedSha, verificationStatus: 'VERIFIED', env: OWNED_ENV },
      clock,
    )
    const genReg = await registerMediaAsset(
      env.db,
      { url: generatedCoverUrl, contentType: 'image/jpeg', sha256: 'e'.repeat(64), verificationStatus: 'VERIFIED', env: OWNED_ENV },
      clock,
    )

    // Seed usage locations: band member photo + published news cover + draft news embedded SV body + gallery item
    const now = clock()
    await env.db.insert(schema.bandMembers).values({
      id: 'bm-janis',
      updatedAt: now,
      name: 'Janis',
      role: 'Sång',
      bioSv: 'Blues',
      photoUrl: sharedPhotoUrl,
    })
    await saveBandMemberWithMedia(
      env.db,
      { id: 'bm-janis', expectedUpdatedAt: now, name: 'Janis', role: 'Sång', bioSv: 'Blues', photoUrl: sharedPhotoUrl },
      { clock, env: OWNED_ENV },
    )
    const draftNews = await saveNewsPostWithMedia(
      env.db,
      {
        titleSv: 'Höstturné Utkast',
        bodySv: `Kolla bilden ![live](${sharedPhotoUrl})`,
        coverImageUrl: null,
        publishedAt: null,
      },
      { clock, env: OWNED_ENV },
    )
    const galItem = await saveGalleryItemWithMedia(
      env.db,
      { captionSv: 'Live på Svängen', mediaUrl: sharedPhotoUrl },
      { clock, env: OWNED_ENV },
    )
    // Independently generated artwork used on a song cover
    await saveSongWithMedia(
      env.db,
      {
        title: 'Generated Cover Track',
        isOriginal: true,
        embedProvider: 'spotify',
        embedUrl: 'https://open.spotify.com/track/gen1',
        coverImage: generatedCoverUrl,
      },
      { clock, env: OWNED_ENV },
    )
    // Identical-copy asset used on a separate gallery item
    await saveGalleryItemWithMedia(
      env.db,
      { captionSv: 'Separat kopia', mediaUrl: identicalCopyUrl },
      { clock, env: OWNED_ENV },
    )

    const usage = await discoverMediaAssetUsageLocations(env.db, sharedReg.id, { now: clock(), env: OWNED_ENV })
    assert.ok(usage.asset)
    assert.equal(usage.asset.id, sharedReg.id)
    assert.equal(usage.isSharedAcrossMultipleLocations, true)
    assert.equal(usage.usageLocations.length, 3)

    // Verify exact entity, field, locale, publication status, and direct-vs-embedded distinction
    const bmLoc = usage.usageLocations.find((u) => u.entityType === 'band_member')
    assert.equal(bmLoc.entityId, 'bm-janis')
    assert.equal(bmLoc.fieldName, 'photo_url')
    assert.equal(bmLoc.publicationStatus, 'published')
    assert.equal(bmLoc.entityLabel, 'Janis')
    assert.equal(bmLoc.isDirectReference, true)

    const newsLoc = usage.usageLocations.find((u) => u.entityType === 'news_post')
    assert.equal(newsLoc.entityId, draftNews.id)
    assert.equal(newsLoc.fieldName, 'body_sv')
    assert.equal(newsLoc.locale, 'sv')
    assert.equal(newsLoc.referenceKind, 'draft')
    assert.equal(newsLoc.publicationStatus, 'draft')
    assert.equal(newsLoc.entityLabel, 'Höstturné Utkast')
    assert.equal(newsLoc.isDirectReference, false)

    const galLoc = usage.usageLocations.find((u) => u.entityType === 'gallery_item')
    assert.equal(galLoc.entityId, galItem.id)
    assert.equal(galLoc.fieldName, 'media_url')
    assert.equal(galLoc.publicationStatus, 'published')
    assert.equal(galLoc.isDirectReference, true)

    // Separate identical-bytes copy is reported separately, NEVER conflated into usageLocations
    assert.deepEqual(usage.separateBinaryDuplicateAssetIds, [copyReg.id])
    // Independently generated artwork is completely separate
    assert.ok(!usage.usageLocations.some((u) => u.mediaAssetId === genReg.id))
    assert.ok(!usage.separateBinaryDuplicateAssetIds.includes(genReg.id))
  } finally {
    await env.cleanup()
  }
})

test('P31-08: Zero permanent storage deletion calls across all Phase 3.1 modules and content routes', async () => {
  const filesToCheck = [
    'server/utils/media/resolver.ts',
    'server/utils/media/registry.ts',
    'server/utils/media/references.ts',
    'server/utils/media/reconciliation.ts',
    'server/utils/media/contentTransactions.ts',
    'server/utils/gigSetlist.ts',
    'server/utils/youtubeSync.ts',
    'server/api/admin/songs.post.ts',
    'server/api/admin/songs.delete.ts',
    'server/api/admin/news/index.post.ts',
    'server/api/admin/news/index.delete.ts',
    'server/api/admin/gigs.post.ts',
    'server/api/admin/gigs.delete.ts',
    'server/api/admin/gigs/poster.post.ts',
    'server/api/admin/band.post.ts',
    'server/api/admin/gallery.post.ts',
    'server/api/admin/gallery.delete.ts',
    'server/api/admin/epk/documents.post.ts',
    'server/api/admin/epk/documents/toggle-active.post.ts',
    'server/api/admin/epk/documents.delete.ts',
    'server/api/admin/ideas/index.post.ts',
    'server/api/admin/ideas/[id].delete.ts',
    'server/api/admin/fan-central/review.post.ts',
    'server/api/admin/fan-central/ban-email.post.ts',
    'server/api/admin/videos.post.ts',
    'server/api/admin/videos.delete.ts',
    'server/api/admin/settings.post.ts',
    'server/api/auth/profile.put.ts',
    'server/api/admin/users.post.ts',
    'server/api/admin/users.delete.ts',
    'server/api/fan-central/upload.post.ts',
  ]
  for (const rel of filesToCheck) {
    const rawSrc = await fs.readFile(path.resolve(process.cwd(), rel), 'utf-8')
    const codeOnly = rawSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.ok(!codeOnly.includes('provider.delete('), `${rel} must NEVER call provider.delete()`)
    assert.ok(!/\bdel\(/.test(codeOnly), `${rel} must NEVER call Vercel Blob del()`)
  }
})
