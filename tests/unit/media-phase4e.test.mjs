import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../../server/db/schema.ts'
import { applyReplacement, previewReplacement } from '../../server/utils/media/replacement.ts'
import { replacementOffsets } from '../../server/utils/media/replacementText.ts'
import { syncMediaSlotsIfReady } from '../../server/utils/media/registry.ts'
import { buildNewsPostMediaSlots, buildGalleryItemMediaSlots, discoverMediaAssetUsageLocations, buildBandMemberMediaSlots, buildVideoMediaSlots } from '../../server/utils/media/references.ts'
import { saveGalleryItemWithMedia, saveBandMemberWithMedia, saveVideoWithMedia } from '../../server/utils/media/contentTransactions.ts'

const env = { MEDIA_REGISTRY_MODE: 'required' }
const from = '/media/uploads/a.jpg'
const to = '/media/uploads/b.jpg'
const pair = { sourceId: 'a', targetId: 'b' }
const post = {
  id: 'post', titleSv: 'Hej!', coverImageUrl: from,
  bodySv: 'Skoj [ett](' + from + ') och [två](' + from + ')!',
  bodyEn: '<img src="' + from + '" alt="Unchanged">',
}
const gallery = { id: 'g', mediaUrl: from, category: 'photo', altTextSv: 'Bandet', isEpk: true, showOnBandPage: true }

// libSQL moves transactions to their own connection. Keep a second handle open.
const url = 'file::memory:?cache=shared'
const anchor = createClient({ url })
before(async () => {
  const dir = new URL('../../server/db/migrations/', import.meta.url)
  for (const { tag } of JSON.parse(readFileSync(new URL('meta/_journal.json', dir))).entries) {
    await anchor.executeMultiple(readFileSync(new URL(tag + '.sql', dir), 'utf8'))
  }
})
after(() => anchor.close())

async function fixture(t) {
  const client = createClient({ url })
  t.after(() => client.close())
  await client.executeMultiple('DROP TRIGGER IF EXISTS stop_update; DELETE FROM media_references; DELETE FROM media_assets; DELETE FROM gallery_items; DELETE FROM news_posts; DELETE FROM band_members; DELETE FROM videos;')
  const db = drizzle(client, { schema })
  for (const id of ['a', 'b', 'c']) {
    await db.insert(schema.mediaAssets).values({
      id, storageProvider: 'local', storeNamespace: 'local-public', contentType: 'image/jpeg',
      canonicalUrl: '/media/uploads/' + id + '.jpg', objectKey: 'media/uploads/' + id + '.jpg',
      sha256: (id === 'b' ? 'b' : 'a').repeat(64), lifecycleStatus: 'ACTIVE', verificationStatus: 'VERIFIED',
    })
  }
  await db.insert(schema.newsPosts).values(post)
  await db.insert(schema.galleryItems).values(gallery)
  await syncMediaSlotsIfReady(db, [...buildNewsPostMediaSlots(post), ...buildGalleryItemMediaSlots(gallery)], undefined, env)
  const preview = input => previewReplacement(db, input, 'janis', env)
  const apply = input => applyReplacement(db, input, 'janis', env)
  const plan = async (scope, select = () => true) => {
    const { choices, revision } = await preview(pair)
    const input = { ...pair, revision, scope, keys: choices.filter(select).map(c => c.key) }
    const { token } = await preview(input)
    return { ...input, token }
  }
  return { db, client, preview, apply, plan }
}

test('4E preview is read only, shows linked presentations and edits a single occurrence', async t => {
  const { db, client, preview, apply, plan } = await fixture(t)
  await client.execute('PRAGMA query_only=ON')
  const { choices } = await preview(pair)
  assert.equal(choices.length, 5)
  assert.deepEqual(choices.find(c => c.field === 'media_url').views, ['gallery', 'band', 'epk'])
  const request = await plan('here', c => c.occurrence === 2)
  await client.execute('PRAGMA query_only=OFF')
  assert.deepEqual(await apply(request), { fields: 1, occurrences: 1 })
  const [after] = await db.select().from(schema.newsPosts)
  assert.equal(after.bodySv, post.bodySv.replace('[två](' + from, '[två](' + to))
  assert.equal(after.bodyEn, post.bodyEn)
  assert.equal(after.coverImageUrl, from)
  await assert.rejects(apply(request))
  assert.equal((await discoverMediaAssetUsageLocations(db, 'a', { env })).verifiedUsageCount, 4)
})

test('4E selected fields on one parent preserve editorial data, gallery and independent duplicates', async t => {
  const { db, plan, apply } = await fixture(t)
  const result = await apply(await plan('selected', c => ['body_en', 'cover_image_url'].includes(c.field)))
  assert.equal(result.fields, 2)
  const [after] = await db.select().from(schema.newsPosts)
  assert.equal(after.bodyEn, post.bodyEn.replace(from, to))
  assert.equal(after.bodySv, post.bodySv)
  assert.equal(after.titleSv, post.titleSv)
  assert.equal(after.coverImageUrl, to)
  assert.equal((await db.select().from(schema.galleryItems))[0].mediaUrl, from)
  assert.deepEqual((await discoverMediaAssetUsageLocations(db, 'a', { env })).separateBinaryDuplicateAssetIds, ['c'])
})

test('4E everywhere is atomic across entities and leaves physical assets alone', async t => {
  const { db, client, plan, apply } = await fixture(t)
  const request = await plan('everywhere')
  await client.execute("CREATE TRIGGER stop_update BEFORE INSERT ON media_references WHEN NEW.media_asset_id='b' AND (SELECT count(*) FROM media_references WHERE media_asset_id='b') > 0 BEGIN SELECT RAISE(ABORT,'boom'); END")
  await assert.rejects(apply(request))
  assert.equal((await db.select().from(schema.newsPosts))[0].bodySv, post.bodySv)
  assert.equal((await db.select().from(schema.galleryItems))[0].mediaUrl, from)
  assert.equal((await db.select().from(schema.mediaReferences)).filter(r => r.mediaAssetId === 'b').length, 0)
  await client.execute('DROP TRIGGER stop_update')
  assert.deepEqual(await apply(request), { fields: 4, occurrences: 5 })
  assert.equal((await db.select().from(schema.mediaAssets)).length, 3)
  assert.equal((await discoverMediaAssetUsageLocations(db, 'a', { env })).verifiedUsageCount, 0)
  assert.equal((await discoverMediaAssetUsageLocations(db, 'b', { env })).verifiedUsageCount, 4)
  await assert.rejects(apply(request))
})

test('4E refuses tampering, role-independent session changes, competing edits and new uses', async t => {
  const { db, client, plan, apply, preview } = await fixture(t)
  const request = await plan('everywhere')
  await assert.rejects(apply({ ...request, keys: request.keys.slice(1) }))
  await assert.rejects(apply({ ...request, scope: 'selected' }))
  await assert.rejects(applyReplacement(db, request, 'other', env))
  await assert.rejects(applyReplacement(db, request, 'janis', { MEDIA_REGISTRY_MODE: 'disabled' }))
  await client.execute("update gallery_items set caption_sv='changed' where id='g'")
  await assert.rejects(apply(request), { statusCode: 409 })
  const next = await plan('everywhere')
  await db.insert(schema.galleryItems).values({ ...gallery, id: 'g2' })
  await assert.rejects(apply(next))
  await syncMediaSlotsIfReady(db, buildGalleryItemMediaSlots({ ...gallery, id: 'g2' }), undefined, env)
  await assert.rejects(apply(next), { statusCode: 409 })
  await client.execute("update media_assets set is_protected=1 where id='b'")
  await assert.rejects(preview(pair))
  assert.equal((await db.select().from(schema.newsPosts))[0].coverImageUrl, from)
})

test('4E only edits exact supported text destinations', () => {
  for (const text of ['{"photoUrl": "' + from + '"}', from + '.', '![bild](' + from + ')']) {
    assert.equal(replacementOffsets(text, from, to, env).length, 1)
  }
  for (const text of ['{"token":"' + from + '"}', from + '?q=1', from + '2', '<script>' + from + '</script>', 'https://other.invalid' + from]) {
    assert.deepEqual(replacementOffsets(text, from, to, env), [])
  }
})

test('4E unsupported embedded syntax prevents everywhere while safe choices remain available', async t => {
  const { client, preview, plan, apply } = await fixture(t)
  await client.execute({ sql: 'UPDATE news_posts SET body_en=?', args: ['<code>' + from + '</code>'] })
  const result = await preview(pair)
  assert.equal(result.blocked, 1)
  await assert.rejects(plan('everywhere'))
  await apply(await plan('here', c => c.field === 'media_url'))
  assert.equal((await client.execute('select body_en from news_posts')).rows[0].body_en, '<code>' + from + '</code>')
})

for (const [table, field, slot, build, save, values] of [
  ['galleryItems', 'mediaUrl', 'media_url', buildGalleryItemMediaSlots, saveGalleryItemWithMedia, gallery],
  ['bandMembers', 'photoUrl', 'photo_url', buildBandMemberMediaSlots, saveBandMemberWithMedia, { name: 'Band', role: 'Music', bioSv: 'Bio' }],
  ['videos', 'thumbnailUrl', 'thumbnail_url', buildVideoMediaSlots, saveVideoWithMedia, { title: 'Video', url: 'https://www.youtube.com/watch?v=abcdefghijk', youtubeId: 'abcdefghijk', isActive: true }],
]) {
  test('4F.1 stale editor and stale replacement both fail for ' + table, async t => {
    const { db, plan, apply } = await fixture(t)
    if (table !== 'galleryItems') {
      const row = { ...values, id: 'item', [field]: from }
      await db.insert(schema[table]).values(row)
      await syncMediaSlotsIfReady(db, build(row), undefined, env)
    }
    const current = async () => (await db.select().from(schema[table]))[0]
    const before = await current()
    const oldPlan = await plan('here', c => c.field === slot)
    const options = { env, clock: () => before.updatedAt }
    for (const expectedUpdatedAt of [undefined, 'broken']) {
      await assert.rejects(save(db, { ...before, expectedUpdatedAt }, options), { statusCode: 400 })
    }
    await save(db, { ...before, expectedUpdatedAt: before.updatedAt.toISOString() }, options)
    const stale = await current()
    assert.ok(stale.updatedAt > before.updatedAt)
    await assert.rejects(apply(oldPlan), { statusCode: 409 })
    await apply(await plan('here', c => c.field === slot))
    const after = await current()
    assert.equal(after[field], to)
    await assert.rejects(save(db, { ...stale, expectedUpdatedAt: stale.updatedAt, captionSv: 'Edited', title: 'Edited', bioSv: 'Edited' }, options), { statusCode: 409 })
    assert.deepEqual(await current(), after)
    assert.equal((await discoverMediaAssetUsageLocations(db, 'b', { env })).verifiedUsageCount, 1)
  })
}
