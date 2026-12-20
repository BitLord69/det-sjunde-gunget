import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { archiveRequest } from '../../server/utils/media/archive.ts'
import { listLibraryAssets } from '../../server/utils/media/library.ts'
import { mediaAssets } from '../../server/db/schema.ts'

const env = { MEDIA_REGISTRY_MODE: 'required', DetSjundeGunget_Public_READ_WRITE_TOKEN: 'vercel_blob_rw_example123_syntheticsecret' }
const storeNamespace = 'example123.public.blob.vercel-storage.com'
const sha256 = 'a'.repeat(64)
const asset = {
  id: 'archive', objectKey: 'media/photo.jpg', storageProvider: 'vercel-blob', storeNamespace,
  canonicalUrl: 'https://' + storeNamespace + '/media/photo.jpg', contentType: 'image/jpeg',
  detectedMediaType: 'image/jpeg', sha256, sizeBytes: 123, verificationStatus: 'VERIFIED',
  lifecycleStatus: 'PROTECTED', isProtected: true, protectionReason: 'Historical object pending manual review',
}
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
  await client.executeMultiple('DELETE FROM media_references; DELETE FROM media_assets; DELETE FROM gigs; DELETE FROM songs;')
  const db = drizzle(client)
  await db.insert(mediaAssets).values(asset)
  const removed = []
  const head = {
    ...asset, provider: 'vercel-blob', publicUrl: asset.canonicalUrl,
    etag: 'version-one', uploadedAt: '2026-01-02T00:00:00.000Z',
  }
  const store = {
    signingKey: 'fixture', head: async () => head, checksum: async () => sha256,
    remove: async (...args) => { removed.push(args) },
  }
  const run = (action, data = {}, actor = 'admin') =>
    archiveRequest(db, { id: asset.id, action, ...data }, actor, store, env)
  const confirm = async () => {
    const { token, expires } = await run('check')
    return { token, expires, confirmation: 'RADERA' }
  }
  const list = async () => (await listLibraryAssets(db, {}, env)).items
  return { client, db, removed, store, head, run, confirm, list }
}

test('archive preview is separate from replacement and limited to historical imports', async t => {
  const { db, list, run, head, removed } = await fixture(t)
  assert.deepEqual(await run('details'), { uploadedAt: head.uploadedAt })
  for (const [id, key, props] of [
    ['audio', 'song.mp3', { contentType: 'audio/mpeg', detectedMediaType: 'audio/mpeg' }],
    ['manual', 'manual.jpg', { protectionReason: 'Do not delete' }],
    ['fan', 'fan-private.jpg', {}],
    ['drift', 'other.jpg', { verificationStatus: 'MISMATCH' }],
    ['hidden', 'hidden.jpg', { adminNote: 'Private' }],
  ]) {
    await db.insert(mediaAssets).values({ ...asset, id, ...props, objectKey: 'media/' + key,
      canonicalUrl: 'https://' + storeNamespace + '/media/' + key })
  }
  const rows = await list()
  assert.deepEqual((await listLibraryAssets(db, { q: 'SONG.mp3' }, env)).items.map(i => i.id), ['audio'])
  assert.deepEqual((await listLibraryAssets(db, { q: 'fan-private' }, env)).items, [])
  assert.deepEqual(rows.filter(i => i.archiveSource).map(i => i.name).sort(), ['photo.jpg', 'song.mp3'])
  assert.ok(rows.every(i => i.isProtected && !i.previewUrl))
  assert.equal(removed.length, 0)
})

test('one expiring actor-bound confirmation removes only the reviewed version', async t => {
  const { list, run, confirm, removed, head, store } = await fixture(t)
  const input = await confirm()
  await assert.rejects(run('remove'))
  await assert.rejects(run('remove', { ...input, confirmation: 'yes' }))
  await assert.rejects(run('remove', { ...input, expires: 0 }))
  const now = Date.now()
  t.mock.method(Date, 'now', () => input.expires + 1)
  await assert.rejects(run('remove', input))
  Date.now.mock.restore()
  assert.ok(now < input.expires)
  await assert.rejects(run('remove', input, 'another'))
  head.etag = 'changed'
  await assert.rejects(run('remove', input))
  head.etag = 'version-one'
  store.checksum = async () => 'b'.repeat(64)
  await assert.rejects(run('remove', input))
  assert.equal(removed.length, 0)
  store.checksum = async () => sha256
  assert.deepEqual(await run('remove', input), { removed: true })
  assert.deepEqual(removed, [[asset.canonicalUrl, 'version-one']])
  assert.deepEqual(await list(), [])
  await assert.rejects(run('remove', input))
  assert.equal(removed.length, 1)
})

for (const [kind, statement] of [
  ['live song', "insert into songs(id,title,embed_provider,embed_url,cover_image) values ('s','s','youtube','x',?)"],
  ['ticket', "insert into gigs(id,date,city,venue,ticket_url) values ('g',1,'c','v',?)"],
  ['indexed', "insert into media_references(id,media_asset_id,entity_type,entity_id,field_name) values ('r','archive','song',?,'cover_image')"],
  ['protection', "update media_assets set protection_reason=?"],
]) {
  test('a new ' + kind + ' blocks removal even after the initial check', async t => {
    const { client, run, confirm, removed, list } = await fixture(t)
    const input = await confirm()
    await client.execute({ sql: statement, args: [asset.canonicalUrl] })
    await assert.rejects(run('remove', input))
    assert.equal(removed.length, 0)
    assert.equal((await list())[0].isProtected, true)
  })
}

test('conditional storage failure rolls back registry removal', async t => {
  const { run, confirm, store, list } = await fixture(t)
  const input = await confirm()
  store.remove = async () => { throw new Error('version changed') }
  await assert.rejects(run('remove', input), /version changed/)
  assert.equal((await list())[0].isProtected, true)
})

test('tampered token, percent-encoded embedded reference, and competing admin removal are safely rejected', async t => {
  const { client, run, confirm, removed } = await fixture(t)
  const input = await confirm()
  const tampered = (input.token[0] === '0' ? '1' : '0') + input.token.slice(1)
  await assert.rejects(run('remove', { ...input, token: tampered }))
  assert.equal(removed.length, 0)

  const secondAdminCheck = await run('check', {}, 'admin-two')
  const secondAdminInput = { token: secondAdminCheck.token, expires: secondAdminCheck.expires, confirmation: 'RADERA' }

  await client.execute({
    sql: "insert into news_posts(id,title_sv,body_sv) values ('n1','Test','Se media/photo%2ejpg här')",
  })
  await assert.rejects(run('remove', input))
  assert.equal(removed.length, 0)

  await client.execute("delete from news_posts where id = 'n1'")
  assert.deepEqual(await run('remove', input), { removed: true })
  assert.equal(removed.length, 1)
  await assert.rejects(run('remove', secondAdminInput, 'admin-two'))
  assert.equal(removed.length, 1)
})
