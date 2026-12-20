import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { DatabaseSync } from 'node:sqlite'

function invoke(args, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(PATH|SystemRoot|TEMP|TMP|HOME|USERPROFILE|NODE_OPTIONS)$/i.test(k)) env[k] = v
  }
  const result = spawnSync(process.execPath, [
    '--import', './scripts/lib/register-ts.mjs', 'scripts/reconcile-media.mjs', ...args,
  ], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 })
  assert.ifError(result.error)
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_FIXTURE|sensitive\.webp/)
  const audit = JSON.parse(result.stdout)
  assert.equal(result.status, audit.status === 'ok' ? 0 : 1)
  return audit
}

async function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'reconcile-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, 'registry.sqlite')
  const uploads = path.join(root, 'public/media/uploads')
  mkdirSync(uploads, { recursive: true })
  const photo = path.join(uploads, 'sensitive.webp')
  writeFileSync(photo, 'synthetic')
  async function withDb(fn) {
    const client = new DatabaseSync(file)
    try { return await fn(client) } finally { client.close() }
  }
  await withDb(c => {
    const dir = new URL('../../server/db/migrations/', import.meta.url)
    for (const { tag } of JSON.parse(readFileSync(new URL('meta/_journal.json', dir))).entries) {
      c.exec(readFileSync(new URL(tag + '.sql', dir), 'utf8'))
    }
    c.exec("INSERT INTO gallery_items(id,category,media_url,alt_text_sv) VALUES ('g','photo','/media/uploads/sensitive.webp','PRIVATE_FIXTURE')")
  })
  const args = ['--provider', 'local', '--workspace', root]
  const run = (...flags) => invoke([...args, ...flags])
  const apply = token => run('--initialize', '--confirm', token)
  return { file, photo, args, withDb, run, apply }
}

test('reconciliation CLI dry-run is read-only, scoped, redacted and bound to the reviewed inputs', async t => {
  const { file, photo, run, apply, withDb } = await fixture(t)
  const original = readFileSync(file)
  const preview = run()
  assert.equal(preview.status, 'ok', preview.reason)
  assert.equal(preview.mode, 'dry-run')
  assert.equal(preview.before.missingRegistryReferences, 1)
  assert.equal(preview.databaseWritesPerformed, 0)
  assert.deepEqual(readFileSync(file), original)
  writeFileSync(photo, 'different')
  assert.equal(apply(preview.confirmation).reason, 'STALE_CONFIRMATION')
  assert.deepEqual(readFileSync(file), original)
  const current = run()
  await withDb(c => c.exec("UPDATE gallery_items SET alt_text_sv='changed'"))
  assert.equal(apply(current.confirmation).reason, 'STALE_CONFIRMATION')
  const applied = apply(run().confirmation)
  assert.equal(applied.status, 'ok')
  assert.ok(applied.databaseWritesPerformed > 0)
  assert.equal(applied.repeatWrites, 0)
  assert.equal(applied.after.missingRegistryReferences, 0)
  assert.equal(applied.after.registeredReferencesCount, 1)
  const again = apply(run().confirmation)
  assert.equal(again.databaseWritesPerformed, 0)
  assert.equal(readFileSync(photo, 'utf8'), 'different')
})

test('reconciliation CLI refuses implicit, remote, ambiguous and unconfirmed targets', async t => {
  const { args, file, run } = await fixture(t)
  const original = readFileSync(file)
  assert.equal(invoke([]).reason, 'LOCAL_PROVIDER_REQUIRED')
  assert.equal(invoke(['--provider', 'vercel-blob']).reason, 'LOCAL_PROVIDER_REQUIRED')
  assert.equal(invoke(['--provider', 'local', '--workspace', 'libsql://PRIVATE_FIXTURE']).reason,
    'ABSOLUTE_LOCAL_WORKSPACE_REQUIRED')
  assert.equal(invoke(args, { TURSO_DATABASE_URL: 'libsql://PRIVATE_FIXTURE' }).reason, 'UNSAFE_ENVIRONMENT')
  assert.equal(run('--initialize').reason, 'INVALID_CONFIRMATION')
  assert.equal(run('--prefix', 'media').reason, 'INVALID_ARGUMENTS')
  assert.equal(run('--provider', 'local').reason, 'INVALID_ARGUMENTS')
  assert.deepEqual(readFileSync(file), original)
})

test('missing objects, aliased files and a partial registry cannot authorize initialization', async t => {
  const { photo, run, withDb } = await fixture(t)
  linkSync(photo, photo + '.copy')
  assert.equal(run().reason, 'UNSAFE_PATH')
  rmSync(photo + '.copy')
  rmSync(photo)
  const blocked = run()
  assert.equal(blocked.status, 'refused')
  assert.deepEqual(blocked.blockers, ['missingReferencedObjects', 'emptyInventory'])
  assert.equal(blocked.confirmation, undefined)
  await withDb(c => c.exec('DROP INDEX media_assets_identity_unique'))
  assert.equal(run().reason, 'MEDIA_REGISTRY_PARTIAL_SCHEMA')
})

test('failure during initialization rolls back earlier inserts and redacts SQLite errors', async t => {
  const { run, apply, withDb } = await fixture(t)
  await withDb(c => c.exec("CREATE TRIGGER fail_write BEFORE INSERT ON media_references BEGIN SELECT RAISE(ABORT, 'PRIVATE_FIXTURE'); END"))
  const review = run()
  assert.equal(review.status, 'ok', review.reason)
  const result = apply(review.confirmation)
  assert.equal(result.status, 'refused')
  await withDb(c => {
    for (const table of ['media_assets', 'media_references']) {
      assert.equal(c.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0)
    }
  })
})

test('new songs and covers require fresh review and survive reconciliation', async t => {
  const { photo, withDb, run, apply } = await fixture(t)
  const prior = run()
  assert.equal(prior.status, 'ok', prior.reason)
  const cover = path.join(path.dirname(photo), 'new.webp')
  writeFileSync(cover, 'new image')
  await withDb(c => c.exec("INSERT INTO songs(id,title,embed_provider,embed_url,cover_image) VALUES ('new','Ny låt','youtube','','/media/uploads/new.webp')"))
  assert.equal(apply(prior.confirmation).reason, 'STALE_CONFIRMATION')
  const preview = run()
  assert.equal(preview.before.missingRegistryReferences, 2)
  const result = apply(preview.confirmation)
  assert.equal(result.status, 'ok', result.reason)
  assert.equal(result.after.registeredReferencesCount, 2)
  assert.equal(readFileSync(cover, 'utf8'), 'new image')
  await withDb(c => {
    const row = c.prepare("SELECT title, cover_image FROM songs WHERE id='new'").get()
    assert.equal(row.title, 'Ny låt')
    assert.equal(row.cover_image, '/media/uploads/new.webp')
  })
})
