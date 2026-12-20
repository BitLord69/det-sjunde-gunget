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
import {
  getConfiguredOwnedBlobHosts,
  getConfiguredOwnedStorageHosts,
  isTrustedMediaUrl,
} from '../../server/utils/storage/index.ts'
import { LocalMediaStorageProvider } from '../../server/utils/storage/localProvider.ts'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import { resolveMediaIdentity } from '../../server/utils/media/resolver.ts'
import {
  AUTO_OWNERSHIP_PROTECTION_PREFIX,
  checkMediaRegistryAvailability,
  isAutomaticOwnershipProtection,
  isManualAdminProtection,
  MediaRegistryConfigError,
  MediaRegistryStateError,
  registerMediaAsset,
  resolveMediaRegistryMode,
  setMediaAssetProtection,
  validateMediaRegistrySchema,
} from '../../server/utils/media/registry.ts'
import { discoverMediaAssetUsageLocations } from '../../server/utils/media/references.ts'
import { runMediaReconciliation } from '../../server/utils/media/reconciliation.ts'
import {
  saveGalleryItemWithMedia,
  saveNewsPostWithMedia,
  saveSongWithMedia,
} from '../../server/utils/media/contentTransactions.ts'

const STORE_A_HOST = 'store-a.public.blob.vercel-storage.com'
const STORE_B_HOST = 'store-b.public.blob.vercel-storage.com'
const FOREIGN_BLOB_HOST = 'other-project.public.blob.vercel-storage.com'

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
        return async (...args) => wrapTx(await target.transaction(...args))
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return {
    client: proxy,
    getMutatingStatements: () =>
      statements.filter((s) => s.kind === 'INSERT' || s.kind === 'UPDATE' || s.kind === 'DELETE'),
    reset: () => {
      statements.length = 0
    },
  }
}

async function createTempDb(migrate = true) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-phase311-'))
  const dbPath = path.join(dir, 'test.db')
  const rawClient = createClient({ url: pathToFileURL(dbPath).href })
  if (migrate) {
    await migrateDatabase(rawClient, { silent: true })
  }
  const sqlLog = instrumentLibSqlClient(rawClient)
  const db = drizzle(sqlLog.client, { schema })
  return {
    dir,
    rawClient,
    sqlLog,
    db,
    async cleanup() {
      rawClient.close()
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {})
    },
  }
}

// =========================================================================
// R31-01 & R31-02: FAIL-CLOSED OWNERSHIP & TRUST VS OWNERSHIP SEPARATION
// =========================================================================

test('R31-01 & R31-02: Fail-closed ownership rejects empty/malformed/unrelated credentials and never promotes TRUSTED_MEDIA_HOSTS or MEDIA_PUBLIC_BASE_URL to owned', () => {
  const blobUrlA = `https://${STORE_A_HOST}/media/cover.jpg`
  const foreignBlobUrl = `https://${FOREIGN_BLOB_HOST}/media/cover.jpg`
  const trustedCdnUrl = 'https://cdn.example-media.net/photos/live.jpg'
  const ownedCustomUrl = 'https://media.owned-r2.example.net/photos/live.jpg'

  // 1. Empty ownership configuration -> FAIL CLOSED to UNKNOWN_REQUIRES_REVIEW
  const emptyRes = resolveMediaIdentity(blobUrlA, {})
  assert.equal(emptyRes.classification, 'UNKNOWN_REQUIRES_REVIEW')
  assert.equal(emptyRes.isManagedLifecycleEligible, false)
  assert.equal(emptyRes.requiresManualReview, true)
  assert.equal(emptyRes.canonicalUrl, blobUrlA, 'URL readability preserved')

  // 2. Malformed / incomplete ownership configs -> FAIL CLOSED
  const malformedEnv = {
    MEDIA_OWNED_BLOB_HOSTS: '*.blob.vercel-storage.com, https://store-a.public.blob.vercel-storage.com/path, not a host',
    VERCEL_BLOB_STORE_HOST: 'http://store-a.public.blob.vercel-storage.com',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_ab_short', // incomplete/malformed token
  }
  assert.equal(getConfiguredOwnedBlobHosts(malformedEnv).size, 0)
  assert.equal(resolveMediaIdentity(blobUrlA, malformedEnv).classification, 'UNKNOWN_REQUIRES_REVIEW')

  // 3. Trusted-but-unowned Blob & CDN hosts -> trusted for display/processing, NEVER promoted to MANAGED_STORAGE
  const trustedOnlyEnv = {
    TRUSTED_MEDIA_HOSTS: `${STORE_A_HOST}, cdn.example-media.net`,
    MEDIA_PUBLIC_BASE_URL: `https://${FOREIGN_BLOB_HOST}`,
  }
  assert.equal(isTrustedMediaUrl(blobUrlA, trustedOnlyEnv), true)
  assert.equal(isTrustedMediaUrl(trustedCdnUrl, trustedOnlyEnv), true)
  assert.equal(getConfiguredOwnedBlobHosts(trustedOnlyEnv).size, 0)
  assert.equal(getConfiguredOwnedStorageHosts(trustedOnlyEnv).size, 0)
  assert.equal(resolveMediaIdentity(blobUrlA, trustedOnlyEnv).classification, 'UNKNOWN_REQUIRES_REVIEW')
  assert.equal(resolveMediaIdentity(foreignBlobUrl, trustedOnlyEnv).classification, 'UNKNOWN_REQUIRES_REVIEW')
  assert.equal(resolveMediaIdentity(trustedCdnUrl, trustedOnlyEnv).classification, 'EXTERNAL_PROVIDER')
  assert.equal(resolveMediaIdentity(trustedCdnUrl, trustedOnlyEnv).isManagedLifecycleEligible, false)

  // 4. Multiple synthetic project credentials: unrelated *READ_WRITE_TOKEN MUST NOT grant ownership!
  const mixedCredsEnv = {
    OTHER_PROJECT_READ_WRITE_TOKEN: 'vercel_blob_rw_otherproj1234_secretvalue999999',
    UNRELATED_APP_BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_foreign9999_secretvalue888888',
    DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_gungetstore1_secretvalue777777',
    MEDIA_OWNED_STORAGE_HOSTS: 'media.owned-r2.example.net',
  }
  const ownedFromMixed = getConfiguredOwnedBlobHosts(mixedCredsEnv)
  assert.deepEqual([...ownedFromMixed], ['gungetstore1.public.blob.vercel-storage.com'])
  assert.equal(
    resolveMediaIdentity('https://gungetstore1.public.blob.vercel-storage.com/media/a.jpg', mixedCredsEnv).classification,
    'MANAGED_STORAGE',
  )
  assert.equal(
    resolveMediaIdentity('https://otherproj1234.public.blob.vercel-storage.com/media/a.jpg', mixedCredsEnv).classification,
    'UNKNOWN_REQUIRES_REVIEW',
  )
  assert.equal(
    resolveMediaIdentity(ownedCustomUrl, mixedCredsEnv).classification,
    'MANAGED_STORAGE',
  )
})

// =========================================================================
// R31-03: PROVIDER- AND STORE-SCOPED RECONCILIATION
// =========================================================================

test('R31-03: Single-store scan never marks other owned store or local assets as missing or mutates them; empty store retains scope', async () => {
  const env = await createTempDb()
  try {
    const dualOwnedEnv = {
      MEDIA_OWNED_BLOB_HOSTS: `${STORE_A_HOST},${STORE_B_HOST}`,
    }
    const clock = () => new Date('2026-09-01T10:00:00.000Z')

    const providerA = new InMemoryMediaStorageProvider({
      baseUrl: `https://${STORE_A_HOST}`,
      storeNamespace: STORE_A_HOST,
    })

    // Seed 20 referenced objects in Store A
    for (let i = 1; i <= 20; i++) {
      const obj = providerA.seedObject({
        objectKey: `media/store-a-${i}.jpg`,
        contentType: 'image/jpeg',
        data: Buffer.from(`a-${i}`),
      })
      await env.db.insert(schema.songs).values({
        id: `song-a-${i}`,
        title: `Store A Song ${i}`,
        isOriginal: true,
        embedProvider: 'spotify',
        embedUrl: `https://open.spotify.com/track/a${i}`,
        coverImage: obj.publicUrl,
      })
    }

    // Seed 6 referenced objects in Store B (NOT scanned by providerA!)
    for (let i = 1; i <= 6; i++) {
      const urlB = `https://${STORE_B_HOST}/media/store-b-${i}.jpg`
      await env.db.insert(schema.galleryItems).values({
        id: `gal-b-${i}`,
        category: 'photo',
        mediaUrl: urlB,
        altTextSv: `Store B Foto ${i}`,
      })
    }

    // Seed 2 local managed assets coexisting with remote stores
    await env.db.insert(schema.galleryItems).values({
      id: 'gal-local-1',
      category: 'photo',
      mediaUrl: '/media/uploads/local-1.jpg',
      altTextSv: 'Local 1',
    })
    await env.db.insert(schema.galleryItems).values({
      id: 'gal-local-2',
      category: 'photo',
      mediaUrl: '/media/uploads/local-2.jpg',
      altTextSv: 'Local 2',
    })

    // Also pre-register one Store B asset to verify Store A initialize NEVER mutates it
    const preRegB = await registerMediaAsset(
      env.db,
      {
        url: `https://${STORE_B_HOST}/media/store-b-1.jpg`,
        contentType: 'image/jpeg',
        verificationStatus: 'VERIFIED',
        env: dualOwnedEnv,
      },
      clock,
    )
    const preRegBRowBefore = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, preRegB.id)))[0]

    // 1. Dry-run Store A: 20 in-scope, 8 out-of-scope (6 Store B + 2 local), 0 missing!
    env.sqlLog.reset()
    const dryA = await runMediaReconciliation({
      db: env.db,
      provider: providerA,
      mode: 'dry-run',
      clock,
      env: dualOwnedEnv,
    })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0)
    assert.equal(dryA.providerScanComplete, true)
    assert.equal(dryA.providerInventoryScope, 'complete-for-store')
    assert.equal(dryA.inventoryScope.storageProvider, 'vercel-blob')
    assert.equal(dryA.inventoryScope.storeNamespace, STORE_A_HOST)
    assert.equal(dryA.counts.referencedManagedObjects, 28)
    assert.equal(dryA.counts.inScopeReferencedManagedObjects, 20)
    assert.equal(dryA.counts.outOfScopeReferencedManagedObjects, 8)
    assert.equal(dryA.counts.missingReferencedObjects, 0, 'Out-of-scope Store B & local assets MUST NOT be reported missing')
    assert.equal(dryA.counts.unreferencedProviderObjects, 0)

    // 2. Initialize Store A: registers ONLY Store A's 20 assets/refs; Store B's pre-registered asset untouched!
    const initA1 = await runMediaReconciliation({
      db: env.db,
      provider: providerA,
      mode: 'initialize',
      clock,
      env: dualOwnedEnv,
    })
    assert.equal(initA1.writes.assetsInserted, 20)
    assert.equal(initA1.writes.referencesInserted, 20)
    const preRegBRowAfter = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, preRegB.id)))[0]
    assert.equal(preRegBRowAfter.updatedAt.getTime(), preRegBRowBefore.updatedAt.getTime(), 'Out-of-scope Store B asset must not be mutated')
    assert.equal(preRegBRowAfter.lifecycleStatus, preRegBRowBefore.lifecycleStatus)

    // Repeat Store A initialize -> 0 SQL writes!
    env.sqlLog.reset()
    const initA2 = await runMediaReconciliation({
      db: env.db,
      provider: providerA,
      mode: 'initialize',
      clock: () => new Date('2026-09-02T10:00:00.000Z'),
      env: dualOwnedEnv,
    })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0)
    assert.equal(initA2.databaseWritesPerformed, 0)

    // 3. Empty provider listing for Store B retains its intended scope and detects ONLY Store B's 6 missing objects!
    const emptyProviderB = new InMemoryMediaStorageProvider({
      baseUrl: `https://${STORE_B_HOST}`,
      storeNamespace: STORE_B_HOST,
    })
    const emptyBReport = await runMediaReconciliation({
      db: env.db,
      provider: emptyProviderB,
      mode: 'dry-run',
      clock,
      env: dualOwnedEnv,
    })
    assert.equal(emptyBReport.providerScanComplete, true)
    assert.equal(emptyBReport.inventoryScope.storageProvider, 'vercel-blob')
    assert.equal(emptyBReport.inventoryScope.storeNamespace, STORE_B_HOST)
    assert.equal(emptyBReport.counts.inScopeReferencedManagedObjects, 6)
    assert.equal(emptyBReport.counts.missingReferencedObjects, 6)
    assert.equal(emptyBReport.counts.outOfScopeReferencedManagedObjects, 22)

    // 4. Local provider coexisting with remote stores scans ONLY local::local-public
    const isolatedLocalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-local-scope-'))
    try {
      const localProvider = new LocalMediaStorageProvider({
        publicRootDir: isolatedLocalDir,
        defaultPrefix: 'media/uploads',
        publicUrlPrefix: '/',
        storeNamespace: 'local-public',
      })
      const localReport = await runMediaReconciliation({
        db: env.db,
        provider: localProvider,
        mode: 'dry-run',
        clock,
        env: dualOwnedEnv,
      })
      assert.equal(localReport.inventoryScope.storageProvider, 'local')
      assert.equal(localReport.inventoryScope.storeNamespace, 'local-public')
      assert.equal(localReport.counts.inScopeReferencedManagedObjects, 2)
      assert.equal(localReport.counts.outOfScopeReferencedManagedObjects, 26)
      assert.equal(localReport.counts.missingReferencedObjects, 2)
    } finally {
      await fs.rm(isolatedLocalDir, { recursive: true, force: true })
    }
    assert.equal(providerA.counters.deletes, 0)
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// R31-04: OWNERSHIP CLASSIFICATION DRIFT & MANUAL PROTECTION SURVIVAL
// =========================================================================

test('R31-04: Ownership loss auto-protects assets, manual protection survives ownership loss & restoration, and unchanged repeat executes 0 SQL writes', async () => {
  const env = await createTempDb()
  try {
    const ownedEnv = { MEDIA_OWNED_BLOB_HOSTS: STORE_A_HOST }
    const lostOwnershipEnv = {} // Empty -> fail-closed UNKNOWN_REQUIRES_REVIEW
    let now = new Date('2026-10-01T10:00:00.000Z')
    const clock = () => new Date(now.getTime())

    const provider = new InMemoryMediaStorageProvider({
      baseUrl: `https://${STORE_A_HOST}`,
      storeNamespace: STORE_A_HOST,
    })
    const objAuto = provider.seedObject({ objectKey: 'media/auto-asset.jpg', contentType: 'image/jpeg', data: Buffer.from('auto') })
    const objManual = provider.seedObject({ objectKey: 'media/manual-protected.jpg', contentType: 'image/jpeg', data: Buffer.from('man') })

    await saveSongWithMedia(
      env.db,
      { title: 'Drift Song', isOriginal: true, embedProvider: 'spotify', embedUrl: 'https://open.spotify.com/track/d1', coverImage: objAuto.publicUrl },
      { clock, env: ownedEnv },
    )
    const regManual = await registerMediaAsset(
      env.db,
      { url: objManual.publicUrl, contentType: 'image/jpeg', verificationStatus: 'VERIFIED', env: ownedEnv },
      clock,
    )
    // Apply manual administrator protection to objManual
    await setMediaAssetProtection(env.db, regManual.id, { isProtected: true, reason: 'Band archive master' }, clock)

    // 1. Simulate ownership loss -> dry-run reports both drifts with ZERO SQL mutations
    env.sqlLog.reset()
    const driftDry = await runMediaReconciliation({
      db: env.db,
      provider,
      mode: 'dry-run',
      clock,
      env: lostOwnershipEnv,
    })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0)
    assert.equal(driftDry.counts.ownershipDriftAssets, 2)
    assert.ok(driftDry.ownershipDriftItems.every((d) => d.transition === 'managed_to_ambiguous'))

    // 2. Initialize applies safe tightening: both become UNKNOWN_REQUIRES_REVIEW & protected; manual reason preserved!
    now = new Date('2026-10-02T10:00:00.000Z')
    await runMediaReconciliation({
      db: env.db,
      provider,
      mode: 'initialize',
      clock,
      env: lostOwnershipEnv,
    })
    const autoAfterLoss = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.objectKey, 'media/auto-asset.jpg')))[0]
    const manualAfterLoss = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, regManual.id)))[0]

    assert.equal(autoAfterLoss.classification, 'UNKNOWN_REQUIRES_REVIEW')
    assert.equal(autoAfterLoss.isProtected, true)
    assert.equal(isAutomaticOwnershipProtection(autoAfterLoss), true)
    assert.ok(autoAfterLoss.protectionReason.startsWith(AUTO_OWNERSHIP_PROTECTION_PREFIX))
    assert.equal(autoAfterLoss.lifecycleStatus, 'REQUIRES_REVIEW')

    assert.equal(manualAfterLoss.classification, 'UNKNOWN_REQUIRES_REVIEW')
    assert.equal(manualAfterLoss.isProtected, true)
    assert.equal(isManualAdminProtection(manualAfterLoss), true)
    assert.equal(manualAfterLoss.protectionReason, 'Band archive master')
    assert.equal(manualAfterLoss.lifecycleStatus, 'PROTECTED')

    // 3. Ownership restored in config:
    //    a) Without allowOwnershipRestoration -> dry-run reports drift, initialize does NOT silently restore
    const restoreDry = await runMediaReconciliation({ db: env.db, provider, mode: 'dry-run', clock, env: ownedEnv })
    assert.equal(restoreDry.counts.ownershipDriftAssets, 2)
    assert.ok(restoreDry.ownershipDriftItems.every((d) => d.transition === 'ambiguous_to_managed'))

    //    b) Deliberate restoration with allowOwnershipRestoration: true -> auto-protection cleared, manual protection SURVIVES!
    now = new Date('2026-10-03T10:00:00.000Z')
    await runMediaReconciliation({
      db: env.db,
      provider,
      mode: 'initialize',
      allowOwnershipRestoration: true,
      clock,
      env: ownedEnv,
    })
    const autoAfterRestore = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.objectKey, 'media/auto-asset.jpg')))[0]
    const manualAfterRestore = (await env.db.select().from(schema.mediaAssets).where(eq(schema.mediaAssets.id, regManual.id)))[0]

    assert.equal(autoAfterRestore.classification, 'MANAGED_STORAGE')
    assert.equal(autoAfterRestore.isProtected, false)
    assert.equal(autoAfterRestore.protectionReason, null)
    assert.equal(autoAfterRestore.lifecycleStatus, 'ACTIVE')

    assert.equal(manualAfterRestore.classification, 'MANAGED_STORAGE')
    assert.equal(manualAfterRestore.isProtected, true, 'Manual administrator protection MUST survive ownership restoration')
    assert.equal(manualAfterRestore.protectionReason, 'Band archive master')
    assert.equal(manualAfterRestore.lifecycleStatus, 'PROTECTED')

    // 4. Repeat unchanged initialize -> ZERO mutating SQL statements!
    now = new Date('2026-10-04T10:00:00.000Z')
    env.sqlLog.reset()
    const repeat = await runMediaReconciliation({
      db: env.db,
      provider,
      mode: 'initialize',
      allowOwnershipRestoration: true,
      clock,
      env: ownedEnv,
    })
    assert.equal(env.sqlLog.getMutatingStatements().length, 0)
    assert.equal(repeat.databaseWritesPerformed, 0)
  } finally {
    await env.cleanup()
  }
})

// =========================================================================
// R31-05 & R31-08: COMPLETE SCHEMA CONTRACT & INVALID/CONFLICTING CONFIG
// =========================================================================

test('R31-05 & R31-08: Rejects invalid/conflicting registry config and detects missing columns, missing/non-unique indexes, and missing FK constraints', async () => {
  // R31-08: Config validation
  assert.equal(resolveMediaRegistryMode({}), 'auto')
  assert.equal(resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'disabled' }), 'disabled')
  assert.equal(resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'off' }), 'disabled')
  assert.equal(resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'required' }), 'required')
  assert.equal(resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'strict' }), 'required')
  assert.equal(resolveMediaRegistryMode({ MEDIA_REGISTRY_ENABLED: 'false' }), 'disabled')
  assert.equal(resolveMediaRegistryMode({ MEDIA_REGISTRY_ENABLED: 'true' }), 'auto')

  // Unrecognized explicit values MUST throw (never silently fall back to auto!)
  for (const badMode of ['invalid', 'yes', 'maybe', '1', 'true']) {
    assert.throws(
      () => resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: badMode }),
      (err) => err instanceof MediaRegistryConfigError && err.code === 'MEDIA_REGISTRY_INVALID_CONFIG',
    )
  }
  assert.throws(
    () => resolveMediaRegistryMode({ MEDIA_REGISTRY_ENABLED: 'sometimes' }),
    (err) => err instanceof MediaRegistryConfigError && err.code === 'MEDIA_REGISTRY_INVALID_CONFIG',
  )

  // Contradictory combinations MUST throw
  assert.throws(
    () => resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'disabled', MEDIA_REGISTRY_ENABLED: 'true' }),
    (err) => err instanceof MediaRegistryConfigError && err.code === 'MEDIA_REGISTRY_CONFLICTING_CONFIG',
  )
  assert.throws(
    () => resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'required', MEDIA_REGISTRY_ENABLED: 'false' }),
    (err) => err instanceof MediaRegistryConfigError && err.code === 'MEDIA_REGISTRY_CONFLICTING_CONFIG',
  )
  assert.throws(
    () => resolveMediaRegistryMode({ MEDIA_REGISTRY_MODE: 'auto', MEDIA_REGISTRY_ENABLED: '0' }),
    (err) => err instanceof MediaRegistryConfigError && err.code === 'MEDIA_REGISTRY_CONFLICTING_CONFIG',
  )

  // R31-05: Full schema contract catches missing columns, missing unique index, non-unique index, and missing FK
  // 1. Valid migrated DB passes full validation
  const validDb = await createTempDb(true)
  try {
    const res = await validateMediaRegistrySchema(validDb.db, {})
    assert.equal(res.status, 'ready')
    assert.equal(res.available, true)

    // Drop upload_operation_id unique index -> MUST fail full schema validation
    await validDb.rawClient.execute('DROP INDEX media_assets_upload_op_unique')
    await assert.rejects(
      () => validateMediaRegistrySchema(validDb.db, {}),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_PARTIAL_SCHEMA',
    )

    // Recreate as NON-unique index -> MUST still fail!
    await validDb.rawClient.execute('CREATE INDEX media_assets_upload_op_unique ON media_assets (upload_operation_id)')
    await assert.rejects(
      () => validateMediaRegistrySchema(validDb.db, {}),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_PARTIAL_SCHEMA',
    )
  } finally {
    await validDb.cleanup()
  }

  // 2. Missing individual column (e.g. sha256) -> MUST fail
  const missingColDb = await createTempDb(true)
  try {
    await missingColDb.rawClient.execute('DROP INDEX media_assets_sha256_idx')
    await missingColDb.rawClient.execute('ALTER TABLE media_assets DROP COLUMN sha256')
    await assert.rejects(
      () => checkMediaRegistryAvailability(missingColDb.db, {}, { fullSchemaCheck: true }),
      (err) => err instanceof MediaRegistryStateError && /sha256/.test(err.message),
    )
  } finally {
    await missingColDb.cleanup()
  }

  // 3. Missing foreign-key constraint on media_references -> MUST fail
  const missingFkDb = await createTempDb(true)
  try {
    await missingFkDb.rawClient.execute('DROP TABLE media_references')
    await missingFkDb.rawClient.execute(`
      CREATE TABLE media_references (
        id text PRIMARY KEY NOT NULL,
        media_asset_id text NOT NULL,
        entity_type text NOT NULL,
        entity_id text NOT NULL,
        field_name text NOT NULL,
        locale text DEFAULT '' NOT NULL,
        reference_kind text DEFAULT 'direct' NOT NULL,
        created_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
        updated_at integer DEFAULT (unixepoch() * 1000) NOT NULL
      )
    `)
    await missingFkDb.rawClient.execute(
      'CREATE UNIQUE INDEX media_references_unique ON media_references (media_asset_id, entity_type, entity_id, field_name, locale)',
    )
    await assert.rejects(
      () => validateMediaRegistrySchema(missingFkDb.db, {}),
      (err) => err instanceof MediaRegistryStateError && /FOREIGN KEY/i.test(err.message),
    )
  } finally {
    await missingFkDb.cleanup()
  }
})

// =========================================================================
// R31-06: INDEPENDENTLY VERIFIED LIVE MEDIA USAGE DISCOVERY
// =========================================================================

test('R31-06: discoverMediaAssetUsageLocations independently verifies live fields, excludes stale/deleted refs from shared counts, and detects missing registry rows', async () => {
  const env = await createTempDb()
  try {
    const ownedEnv = { MEDIA_OWNED_BLOB_HOSTS: STORE_A_HOST }
    const now = new Date('2026-11-01T12:00:00.000Z')
    const clock = () => new Date(now.getTime())

    const sharedUrl = `https://${STORE_A_HOST}/media/shared-live.jpg`
    const identicalCopyUrl = `https://${STORE_A_HOST}/media/shared-copy.jpg`
    const sharedSha = '9'.repeat(64)

    const sharedReg = await registerMediaAsset(
      env.db,
      { url: sharedUrl, contentType: 'image/jpeg', sha256: sharedSha, verificationStatus: 'VERIFIED', env: ownedEnv },
      clock,
    )
    const copyReg = await registerMediaAsset(
      env.db,
      { url: identicalCopyUrl, contentType: 'image/jpeg', sha256: sharedSha, verificationStatus: 'VERIFIED', env: ownedEnv },
      clock,
    )

    // 1. Live direct reference (song) + live embedded reference (draft news)
    const songLive = await saveSongWithMedia(
      env.db,
      { title: 'Live Song', isOriginal: true, embedProvider: 'spotify', embedUrl: 'https://open.spotify.com/track/l1', coverImage: sharedUrl },
      { clock, env: ownedEnv },
    )
    const newsLive = await saveNewsPostWithMedia(
      env.db,
      { titleSv: 'Embedded Draft', bodySv: `Foto: ![live](${sharedUrl})`, coverImageUrl: null, publishedAt: null },
      { clock, env: ownedEnv },
    )

    // 2. Stale registry row: parent exists, but field was directly cleared in DB (bypassing route!)
    const songCleared = await saveSongWithMedia(
      env.db,
      { title: 'Cleared Song', isOriginal: true, embedProvider: 'spotify', embedUrl: 'https://open.spotify.com/track/l2', coverImage: sharedUrl },
      { clock, env: ownedEnv },
    )
    await env.db.update(schema.songs).set({ coverImage: null }).where(eq(schema.songs.id, songCleared.id))

    // 3. Stale registry row: parent was deleted directly in DB (bypassing route!)
    const galDeleted = await saveGalleryItemWithMedia(
      env.db,
      { mediaUrl: sharedUrl, captionSv: 'Deleted Gal' },
      { clock, env: ownedEnv },
    )
    await env.db.delete(schema.galleryItems).where(eq(schema.galleryItems.id, galDeleted.id))

    // 4. Genuine live usage MISSING from media_references (inserted directly into DB without hook!)
    await env.db.insert(schema.galleryItems).values({
      id: 'gal-missing-reg',
      category: 'photo',
      mediaUrl: sharedUrl,
      altTextSv: 'Unregistered Live Usage',
    })

    // 5. Identical binary copy used on a separate record
    await saveGalleryItemWithMedia(env.db, { mediaUrl: identicalCopyUrl, captionSv: 'Binary Copy' }, { clock, env: ownedEnv })

    const discovery = await discoverMediaAssetUsageLocations(env.db, sharedReg.id, { now, env: ownedEnv })

    // Actionable verified usage = 3 (songLive + newsLive + gal-missing-reg), NOT 5!
    assert.equal(discovery.verifiedUsageCount, 3)
    assert.equal(discovery.verifiedUsageLocations.length, 3)
    assert.equal(discovery.isSharedAcrossMultipleLocations, true)

    const verifiedSong = discovery.verifiedUsageLocations.find((l) => l.entityId === songLive.id)
    assert.equal(verifiedSong.verificationStatus, 'verified')
    assert.equal(verifiedSong.isDirectReference, true)
    assert.equal(verifiedSong.requiresContextualHandling, false)
    assert.ok(verifiedSong.parentUpdatedAt, 'Exposes parentUpdatedAt for pre-replacement revalidation')

    const verifiedNews = discovery.verifiedUsageLocations.find((l) => l.entityId === newsLive.id)
    assert.equal(verifiedNews.verificationStatus, 'verified')
    assert.equal(verifiedNews.isDirectReference, false)
    assert.equal(verifiedNews.requiresContextualHandling, true)

    // Missing registry row detected & included in live usage
    assert.equal(discovery.missingRegistryReferences.length, 1)
    assert.equal(discovery.missingRegistryReferences[0].entityId, 'gal-missing-reg')
    assert.equal(discovery.missingRegistryReferences[0].verificationStatus, 'missing_registry_reference')

    // Stale registry rows separated cleanly into changed_or_cleared_field & missing_parent
    assert.equal(discovery.staleRegistryReferences.length, 2)
    const staleCleared = discovery.staleRegistryReferences.find((l) => l.entityId === songCleared.id)
    const staleDeleted = discovery.staleRegistryReferences.find((l) => l.entityId === galDeleted.id)
    assert.equal(staleCleared.verificationStatus, 'changed_or_cleared_field')
    assert.equal(staleCleared.parentExists, true)
    assert.equal(staleDeleted.verificationStatus, 'missing_parent')
    assert.equal(staleDeleted.parentExists, false)

    // Separate binary duplicate identity stays completely separate
    assert.deepEqual(discovery.separateBinaryDuplicateAssetIds, [copyReg.id])
  } finally {
    await env.cleanup()
  }
})
