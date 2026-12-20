import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { getPayloadFromClientToken } from '@vercel/blob/client'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import { migrateDatabase } from '../../scripts/migrate-database.mjs'
import {
  BlobConfigError,
  getBlobToken,
  requireProjectBlobConfig,
  resolveProjectBlobConfig,
} from '../../server/utils/blob.ts'
import {
  BlobUploadHandlerError,
  processVercelBlobUploadRequest,
} from '../../server/utils/blobUploadHandler.ts'
import { DirectUploadValidationError } from '../../server/utils/directUploadPolicy.ts'
import {
  getConfiguredOwnedBlobHosts,
  isTrustedMediaUrl,
  resolveMediaStorageProvider,
} from '../../server/utils/storage/index.ts'
import { VercelBlobStorageProvider } from '../../server/utils/storage/vercelBlobProvider.ts'
import { InMemoryMediaStorageProvider } from '../../server/utils/storage/memoryProvider.ts'
import { resolveMediaIdentity } from '../../server/utils/media/resolver.ts'
import {
  isAutomaticOwnershipProtection,
  isManualAdminProtection,
  MediaRegistryStateError,
  registerMediaAsset,
  setMediaAssetProtection,
  validateMediaRegistrySchema,
} from '../../server/utils/media/registry.ts'
import { discoverMediaAssetUsageLocations } from '../../server/utils/media/references.ts'
import { runMediaReconciliation } from '../../server/utils/media/reconciliation.ts'
import {
  saveNewsPostWithMedia,
  saveSongWithMedia,
} from '../../server/utils/media/contentTransactions.ts'

// Exclusively synthetic, non-secret test tokens & hostnames
const SYNTHETIC_STORE_A_ID = 'gungetstorea'
const SYNTHETIC_STORE_A_HOST = `${SYNTHETIC_STORE_A_ID}.public.blob.vercel-storage.com`
const SYNTHETIC_TOKEN_A = `vercel_blob_rw_${SYNTHETIC_STORE_A_ID}_syntheticsecretA123456`
const SYNTHETIC_TOKEN_A_ALT = `vercel_blob_rw_${SYNTHETIC_STORE_A_ID}_differentsecretA999999`

const SYNTHETIC_STORE_B_ID = 'gungetstoreb'
const SYNTHETIC_STORE_B_HOST = `${SYNTHETIC_STORE_B_ID}.public.blob.vercel-storage.com`
const SYNTHETIC_TOKEN_B = `vercel_blob_rw_${SYNTHETIC_STORE_B_ID}_syntheticsecretB123456`

const SYNTHETIC_FOREIGN_TOKEN = 'vercel_blob_rw_otherproj99_foreignsecret987654321'
const SYNTHETIC_CUSTOM_HOST = 'cdn.gunget-media.example'

function signVercelCallbackBody(body, token) {
  return crypto.createHmac('sha256', token).update(JSON.stringify(body)).digest('hex')
}

function createFakeIncomingRequest(headers = {}, url = '/api/admin/blob-upload') {
  return {
    url,
    method: 'POST',
    headers,
  }
}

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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gunget-phase32a-'))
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
// F311-01: Authoritative project-scoped Blob credential selection & isolation
// =========================================================================

test('F311-01: public store alias uses the same strict credential and ownership checks', () => {
  const key = 'DetSjundeGunget_Public_READ_WRITE_TOKEN'
  const env = { [key]: SYNTHETIC_TOKEN_A }
  assert.equal(requireProjectBlobConfig(env).sourceVar, key)
  assert.equal(getBlobToken(env), SYNTHETIC_TOKEN_A)
  assert.equal(resolveMediaStorageProvider(env).providerId, 'vercel-blob')
  assert.ok(getConfiguredOwnedBlobHosts(env).has(SYNTHETIC_STORE_A_HOST))
  assert.equal(getBlobToken({ ['OTHER_' + key]: SYNTHETIC_TOKEN_A }), undefined)
  assert.equal(resolveProjectBlobConfig({ [key]: 'bad' }).errorCode, 'BLOB_TOKEN_MALFORMED')
  assert.equal(resolveProjectBlobConfig({ ...env, BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A }).sourceVar, 'BLOB_READ_WRITE_TOKEN')
  for (const extra of [
    { BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_B },
    { VERCEL_BLOB_STORE_HOST: SYNTHETIC_STORE_B_HOST },
    { MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_B_HOST },
  ]) {
    assert.equal(resolveProjectBlobConfig({ ...env, ...extra }).errorCode, 'BLOB_CONFIG_CONFLICT')
  }
})

test('F311-01: project-scoped credential selector ignores unrelated *READ_WRITE_TOKEN vars and supports legitimate Gunget vars', async () => {
  // 1. Unrelated project token ONLY -> must be completely ignored
  const foreignOnlyEnv = {
    UNRELATED_PROJECT_READ_WRITE_TOKEN: SYNTHETIC_FOREIGN_TOKEN,
    OTHER_APP_BLOB_READ_WRITE_TOKEN: SYNTHETIC_FOREIGN_TOKEN,
  }
  const foreignCfg = resolveProjectBlobConfig(foreignOnlyEnv)
  assert.equal(foreignCfg.status, 'unconfigured')
  assert.equal(foreignCfg.token, undefined)
  assert.equal(getBlobToken(foreignOnlyEnv), undefined)
  assert.equal(getConfiguredOwnedBlobHosts(foreignOnlyEnv).size, 0)

  const foreignProvider = new VercelBlobStorageProvider(foreignOnlyEnv)
  assert.equal(foreignProvider.isAvailable(), false)
  assert.deepEqual(foreignProvider.getInventoryScope(), {
    storageProvider: 'vercel-blob',
    storeNamespace: null,
  })
  assert.equal(resolveMediaStorageProvider(foreignOnlyEnv).providerId, 'local')

  // 2. Mixed-case DetSjundeGunget_READ_WRITE_TOKEN (Vercel store-prefixed compatibility)
  const mixedCaseEnv = {
    UNRELATED_PROJECT_READ_WRITE_TOKEN: SYNTHETIC_FOREIGN_TOKEN,
    DetSjundeGunget_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
  }
  const mixedCfg = resolveProjectBlobConfig(mixedCaseEnv)
  assert.equal(mixedCfg.status, 'configured')
  assert.equal(mixedCfg.token, SYNTHETIC_TOKEN_A)
  assert.equal(mixedCfg.storeId, SYNTHETIC_STORE_A_ID)
  assert.equal(mixedCfg.storeNamespace, SYNTHETIC_STORE_A_HOST)
  assert.equal(mixedCfg.sourceVar, 'DetSjundeGunget_READ_WRITE_TOKEN')
  assert.equal(getBlobToken(mixedCaseEnv), SYNTHETIC_TOKEN_A)

  const providerA = new VercelBlobStorageProvider(mixedCaseEnv)
  assert.equal(providerA.isAvailable(), true)
  assert.deepEqual(providerA.getInventoryScope(), {
    storageProvider: 'vercel-blob',
    storeNamespace: SYNTHETIC_STORE_A_HOST,
  })
  assert.deepEqual(await providerA.healthCheck(), { ok: true, provider: 'vercel-blob' })
  assert.equal(resolveMediaStorageProvider(mixedCaseEnv).providerId, 'vercel-blob')

  // Ownership resolver agrees with provider scope and rejects foreign store
  const ownedHosts = getConfiguredOwnedBlobHosts(mixedCaseEnv)
  assert.equal(ownedHosts.has(SYNTHETIC_STORE_A_HOST), true)
  assert.equal(ownedHosts.has('otherproj99.public.blob.vercel-storage.com'), false)
  assert.equal(
    resolveMediaIdentity(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, mixedCaseEnv)?.classification,
    'MANAGED_STORAGE',
  )
  assert.equal(
    resolveMediaIdentity('https://otherproj99.public.blob.vercel-storage.com/media/a.jpg', mixedCaseEnv)?.classification,
    'UNKNOWN_REQUIRES_REVIEW',
  )

  // 3. Duplicate identical token across BLOB_READ_WRITE_TOKEN & DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN -> allowed, deterministic priority
  const sameTokenMultiEnv = {
    DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
  }
  const sameCfg = resolveProjectBlobConfig(sameTokenMultiEnv)
  assert.equal(sameCfg.status, 'configured')
  assert.equal(sameCfg.sourceVar, 'BLOB_READ_WRITE_TOKEN')

  // 4. E2E_LOCAL_STORAGE=1 disables Blob in non-production
  const e2eEnv = {
    NODE_ENV: 'test',
    E2E_LOCAL_STORAGE: '1',
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
  }
  assert.equal(resolveProjectBlobConfig(e2eEnv).status, 'disabled_e2e')
  assert.equal(getBlobToken(e2eEnv), undefined)
  assert.equal(new VercelBlobStorageProvider(e2eEnv).isAvailable(), false)
})

test('F311-01: rejects malformed, conflicting, and ambiguous Blob configurations safely without leaking secrets', async () => {
  // 1. Conflicting store IDs across project-scoped vars
  const conflictingStoresEnv = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    DETSJUNDEGUNGET_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_B,
  }
  const conflict1 = resolveProjectBlobConfig(conflictingStoresEnv)
  assert.equal(conflict1.status, 'conflict')
  assert.equal(conflict1.errorCode, 'BLOB_CONFIG_CONFLICT')
  assert.equal(getBlobToken(conflictingStoresEnv), undefined)
  assert.equal(getConfiguredOwnedBlobHosts(conflictingStoresEnv).size, 0, 'Conflicting stores must fail closed')
  assert.equal(
    isTrustedMediaUrl(`https://${SYNTHETIC_STORE_A_HOST}/media/a.jpg`, conflictingStoresEnv),
    false,
    'isTrustedMediaUrl must fail closed on conflicting Blob config (never auto-trust arbitrary Blob stores)',
  )
  assert.equal(
    isTrustedMediaUrl('https://attacker-store.public.blob.vercel-storage.com/media/a.jpg', conflictingStoresEnv),
    false,
  )
  assert.equal(new VercelBlobStorageProvider(conflictingStoresEnv).isAvailable(), false)
  assert.deepEqual(new VercelBlobStorageProvider(conflictingStoresEnv).getInventoryScope(), {
    storageProvider: 'vercel-blob',
    storeNamespace: null,
  })
  assert.equal(conflict1.reason?.includes(SYNTHETIC_TOKEN_A), false)
  assert.equal(conflict1.reason?.includes(SYNTHETIC_TOKEN_B), false)

  // 2. Distinct token secrets for the same store ID -> ambiguous conflict
  const conflictingSecretsEnv = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    DETSJUNDEGUNGET_BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A_ALT,
  }
  const conflict2 = resolveProjectBlobConfig(conflictingSecretsEnv)
  assert.equal(conflict2.status, 'conflict')
  assert.equal(conflict2.errorCode, 'BLOB_CONFIG_CONFLICT')
  assert.equal(conflict2.reason?.includes('syntheticsecretA'), false)
  assert.equal(conflict2.reason?.includes('differentsecretA'), false)

  // 3. Token store conflicts with VERCEL_BLOB_STORE_HOST
  const hostConflictEnv = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    VERCEL_BLOB_STORE_HOST: SYNTHETIC_STORE_B_HOST,
  }
  const conflict3 = resolveProjectBlobConfig(hostConflictEnv)
  assert.equal(conflict3.status, 'conflict')
  assert.equal(conflict3.errorCode, 'BLOB_CONFIG_CONFLICT')
  assert.equal(getConfiguredOwnedBlobHosts(hostConflictEnv).size, 0)

  // 4. Token store excluded from explicit MEDIA_OWNED_BLOB_HOSTS
  const ownedConflictEnv = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_B_HOST,
  }
  const conflict4 = resolveProjectBlobConfig(ownedConflictEnv)
  assert.equal(conflict4.status, 'conflict')
  assert.equal(conflict4.errorCode, 'BLOB_CONFIG_CONFLICT')
  assert.equal(getConfiguredOwnedBlobHosts(ownedConflictEnv).size, 0)

  // 5. Malformed project-scoped token -> fail closed, no secret leakage
  const malformedSecret = 'not-a-valid-token-SECRETVALUE123456'
  const malformedEnv = { BLOB_READ_WRITE_TOKEN: malformedSecret }
  const invalid1 = resolveProjectBlobConfig(malformedEnv)
  assert.equal(invalid1.status, 'invalid')
  assert.equal(invalid1.errorCode, 'BLOB_TOKEN_MALFORMED')
  assert.equal(invalid1.reason?.includes(malformedSecret), false)
  assert.throws(
    () => requireProjectBlobConfig(malformedEnv),
    (err) => err instanceof BlobConfigError && err.code === 'BLOB_TOKEN_MALFORMED' && !err.message.includes(malformedSecret),
  )

  // 6. Malformed VERCEL_BLOB_STORE_HOST -> fail closed
  const malformedHostEnv = {
    BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    VERCEL_BLOB_STORE_HOST: '*.blob.vercel-storage.com',
  }
  const invalid2 = resolveProjectBlobConfig(malformedHostEnv)
  assert.equal(invalid2.status, 'invalid')
  assert.equal(invalid2.errorCode, 'BLOB_STORE_HOST_MALFORMED')
  const health = await new VercelBlobStorageProvider(malformedHostEnv).healthCheck()
  assert.equal(health.ok, false)
  assert.equal(health.reason?.includes(SYNTHETIC_TOKEN_A), false)
})

// =========================================================================
// F311-02: Referenced unknown-ownership assets excluded from orphan lists
// =========================================================================

test('F311-02: referenced UNKNOWN_REQUIRES_REVIEW objects are NEVER classified as unreferenced cleanup candidates', async () => {
  const envDb = await createTempDb(true)
  try {
    const provider = new InMemoryMediaStorageProvider({
      providerId: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
    })

    const usedUpload = await provider.upload({
      objectKey: 'media/used-ambiguous.jpg',
      data: Buffer.from('used-image-bytes'),
      contentType: 'image/jpeg',
    })
    const unusedUpload = await provider.upload({
      objectKey: 'media/unused-ambiguous.jpg',
      data: Buffer.from('unused-image-bytes'),
      contentType: 'image/jpeg',
    })

    // Save a live song referencing usedUpload.publicUrl while ownership env is EMPTY (ambiguous!)
    const unownedEnv = {}
    await saveSongWithMedia(envDb.db, {
      title: 'Ambiguous Ownership Blues',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic1',
      coverImage: usedUpload.publicUrl,
    }, { env: unownedEnv })

    const report = await runMediaReconciliation({
      db: envDb.db,
      provider,
      mode: 'dry-run',
      env: unownedEnv,
      scope: { storageProvider: 'vercel-blob', storeNamespace: SYNTHETIC_STORE_A_HOST },
    })

    assert.equal(report.providerScanComplete, true)
    assert.equal(report.databaseWritesPerformed, 0)
    // Referenced unknown-ownership object MUST NOT appear in unreferencedProviderKeys
    assert.equal(report.unreferencedProviderKeys.length, 0)
    assert.equal(report.counts.unreferencedProviderObjects, 0)
    // It IS reported under inScopeReferencedUnknownKeys
    assert.equal(report.inScopeReferencedUnknownKeys.length, 1)
    assert.equal(report.counts.inScopeReferencedUnknownObjects, 1)
    assert.ok(report.inScopeReferencedUnknownKeys[0].endsWith('media/used-ambiguous.jpg'))
    // Even the unreferenced ambiguous-ownership object is separated from ordinary cleanup candidates
    assert.equal(report.unreferencedUnknownProviderKeys.length, 1)
    assert.ok(report.unreferencedUnknownProviderKeys[0].endsWith('media/unused-ambiguous.jpg'))
    assert.equal(unusedUpload.objectKey, 'media/unused-ambiguous.jpg')
  } finally {
    await envDb.cleanup()
  }
})

// =========================================================================
// F311-03: Custom storage ownership loss, restoration & manual protection
// =========================================================================

test('F311-03: custom storage ownership loss and restoration preserve historical relationships and manual admin protection with zero-write idempotency', async () => {
  const envDb = await createTempDb(true)
  try {
    const ownedCustomEnv = { MEDIA_OWNED_STORAGE_HOSTS: SYNTHETIC_CUSTOM_HOST }
    const unownedCustomEnv = {}
    const customProvider = new InMemoryMediaStorageProvider({
      providerId: 'configured-media',
      storeNamespace: SYNTHETIC_CUSTOM_HOST,
      baseUrl: `https://${SYNTHETIC_CUSTOM_HOST}`,
    })

    const autoAssetUpload = await customProvider.upload({
      objectKey: 'media/custom-auto.jpg',
      data: Buffer.from('custom-auto-bytes'),
      contentType: 'image/jpeg',
    })
    const manualAssetUpload = await customProvider.upload({
      objectKey: 'media/custom-manual.jpg',
      data: Buffer.from('custom-manual-bytes'),
      contentType: 'image/jpeg',
    })

    // Register & attach both custom-storage assets while owned
    await saveSongWithMedia(envDb.db, {
      title: 'Custom Host Song 1',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic-custom-1',
      coverImage: autoAssetUpload.publicUrl,
    }, { env: ownedCustomEnv })
    await saveSongWithMedia(envDb.db, {
      title: 'Custom Host Song 2',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic-custom-2',
      coverImage: manualAssetUpload.publicUrl,
    }, { env: ownedCustomEnv })

    // Initialize under owned custom config
    const initOwned = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'initialize',
      env: ownedCustomEnv,
    })
    assert.equal(initOwned.providerScanComplete, true)

    const assetsBefore = await envDb.db.select().from(schema.mediaAssets)
    const autoBefore = assetsBefore.find((a) => a.objectKey === 'media/custom-auto.jpg')
    const manualBefore = assetsBefore.find((a) => a.objectKey === 'media/custom-manual.jpg')
    assert.ok(autoBefore && manualBefore)
    assert.equal(autoBefore.classification, 'MANAGED_STORAGE')
    assert.equal(manualBefore.classification, 'MANAGED_STORAGE')

    // Apply explicit manual administrator protection to the second asset
    await setMediaAssetProtection(envDb.db, manualBefore.id, {
      isProtected: true,
      reason: 'Band archive master photo',
    })

    // 1. Lose custom ownership (MEDIA_OWNED_STORAGE_HOSTS removed) -> dry-run detects managed_to_external with 0 writes
    envDb.sqlLog.reset()
    const dryLoss = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'dry-run',
      env: unownedCustomEnv,
    })
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0)
    assert.equal(dryLoss.counts.ownershipDriftAssets, 2)
    assert.equal(dryLoss.ownershipDriftItems.every((d) => d.transition === 'managed_to_external'), true)
    assert.equal(dryLoss.ownershipDriftItems.every((d) => d.identityChanged === true), true)
    assert.equal(dryLoss.counts.obsoleteRegistryReferences, 0, 'Historical refs must not be flagged obsolete on ownership loss')
    assert.equal(dryLoss.counts.unreferencedProviderObjects, 0)

    // 2. Initialize after ownership loss -> tightens to EXTERNAL_PROVIDER, preserves manual protection & historical refs
    const initLoss = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'initialize',
      env: unownedCustomEnv,
    })
    assert.equal(initLoss.writes.referencesDeleted, 0, 'Historical media_references must be preserved')
    assert.equal(
      initLoss.counts.unregisteredProviderObjects,
      0,
      'Registered custom-storage assets must not be falsely flagged as unregistered after ownership loss',
    )

    // Ordinary CMS save while custom ownership is lost must preserve historical media_references & REQUIRES_REVIEW
    const [song1Row] = await envDb.db
      .select()
      .from(schema.songs)
      .where(eq(schema.songs.coverImage, autoAssetUpload.publicUrl))
    assert.ok(song1Row)
    await saveSongWithMedia(envDb.db, {
      id: song1Row.id,
      title: 'Custom Host Song 1 (Edited During Ownership Loss)',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic-custom-1',
      coverImage: autoAssetUpload.publicUrl,
      expectedUpdatedAt: song1Row.updatedAt.toISOString(),
    }, { env: unownedCustomEnv })
    const refsAfterCmsEdit = await envDb.db.select().from(schema.mediaReferences)
    assert.equal(refsAfterCmsEdit.length, 2, 'CMS edit during ownership loss must preserve historical relationships')
    const [autoAfterCmsEdit] = await envDb.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, autoBefore.id))
    assert.equal(autoAfterCmsEdit?.lifecycleStatus, 'REQUIRES_REVIEW')
    assert.equal(autoAfterCmsEdit?.unreferencedSince, null)

    const assetsAfterLoss = await envDb.db.select().from(schema.mediaAssets)
    const refsAfterLoss = await envDb.db.select().from(schema.mediaReferences)
    assert.equal(refsAfterLoss.length, 2, 'Both historical relationships remain intact in SQLite')

    const autoAfterLoss = assetsAfterLoss.find((a) => a.id === autoBefore.id)
    const manualAfterLoss = assetsAfterLoss.find((a) => a.id === manualBefore.id)
    assert.equal(autoAfterLoss?.classification, 'EXTERNAL_PROVIDER')
    assert.equal(isAutomaticOwnershipProtection(autoAfterLoss), true)
    assert.equal(autoAfterLoss?.lifecycleStatus, 'REQUIRES_REVIEW')

    assert.equal(manualAfterLoss?.classification, 'EXTERNAL_PROVIDER')
    assert.equal(isManualAdminProtection(manualAfterLoss), true)
    assert.equal(manualAfterLoss?.protectionReason, 'Band archive master photo')
    assert.equal(manualAfterLoss?.lifecycleStatus, 'PROTECTED')

    // 3. Repeat initialize under unowned env executes ZERO mutating SQL statements
    envDb.sqlLog.reset()
    const initLossRepeat = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'initialize',
      env: unownedCustomEnv,
    })
    assert.equal(initLossRepeat.databaseWritesPerformed, 0)
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0)

    // 4. Restore custom ownership -> initialize WITHOUT allowOwnershipRestoration fails closed (no restoration)
    envDb.sqlLog.reset()
    const initRestoreBlocked = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'initialize',
      env: ownedCustomEnv,
      allowOwnershipRestoration: false,
    })
    assert.equal(initRestoreBlocked.databaseWritesPerformed, 0)
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0)
    assert.equal(initRestoreBlocked.counts.ownershipDriftAssets, 2)
    assert.equal(initRestoreBlocked.ownershipDriftItems.every((d) => d.transition === 'external_to_managed'), true)

    // 5. Restore custom ownership WITH explicit allowOwnershipRestoration: true
    const initRestored = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'initialize',
      env: ownedCustomEnv,
      allowOwnershipRestoration: true,
    })
    assert.equal(initRestored.writes.referencesDeleted, 0)
    assert.equal(initRestored.counts.ownershipDriftAssets, 0)

    const assetsRestored = await envDb.db.select().from(schema.mediaAssets)
    const refsRestored = await envDb.db.select().from(schema.mediaReferences)
    assert.equal(refsRestored.length, 2, 'Historical relationships remain intact after restoration')

    const autoRestored = assetsRestored.find((a) => a.id === autoBefore.id)
    const manualRestored = assetsRestored.find((a) => a.id === manualBefore.id)
    assert.equal(autoRestored?.classification, 'MANAGED_STORAGE')
    assert.equal(Boolean(autoRestored?.isProtected), false, 'Auto protection cleared upon restoration')
    assert.equal(autoRestored?.lifecycleStatus, 'ACTIVE')

    assert.equal(manualRestored?.classification, 'MANAGED_STORAGE')
    assert.equal(isManualAdminProtection(manualRestored), true, 'Manual admin protection MUST be preserved')
    assert.equal(manualRestored?.protectionReason, 'Band archive master photo')
    assert.equal(manualRestored?.lifecycleStatus, 'PROTECTED')

    // 6. Repeat initialize after restoration executes ZERO mutating SQL statements
    envDb.sqlLog.reset()
    const initRestoredRepeat = await runMediaReconciliation({
      db: envDb.db,
      provider: customProvider,
      mode: 'initialize',
      env: ownedCustomEnv,
      allowOwnershipRestoration: true,
    })
    assert.equal(initRestoredRepeat.databaseWritesPerformed, 0)
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0)

    // 7. Identity change from stored `external` -> `configured-media` on restoration
    const externalOnlyUrl = `https://${SYNTHETIC_CUSTOM_HOST}/media/pre-existing-external.jpg`
    const regExt = await registerMediaAsset(envDb.db, {
      url: externalOnlyUrl,
      env: unownedCustomEnv,
    })
    assert.ok(regExt)
    const restoredViaRegister = await registerMediaAsset(envDb.db, {
      url: externalOnlyUrl,
      allowOwnershipRestoration: true,
      env: ownedCustomEnv,
    })
    assert.equal(restoredViaRegister?.id, regExt.id, 'Identity continuity preserves existing asset ID')
    const [updatedExtRow] = await envDb.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, regExt.id))
    assert.equal(updatedExtRow?.storageProvider, 'configured-media')
    assert.equal(updatedExtRow?.classification, 'MANAGED_STORAGE')
  } finally {
    await envDb.cleanup()
  }
})

// =========================================================================
// F311-04: Discover live URL usage even when media_assets record is absent
// =========================================================================

test('F311-04: discoverMediaAssetUsageLocations discovers live URL usage when registry asset record is absent and distinguishes all 4 states', async () => {
  const envDb = await createTempDb(true)
  try {
    const ownedEnv = { MEDIA_OWNED_BLOB_HOSTS: SYNTHETIC_STORE_A_HOST }
    const now = new Date('2026-12-16T12:00:00.000Z')

    // 1. Missing asset record WITH genuine live usage (2 locations: song + news post)
    const unregisteredUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/unregistered-live.jpg`
    await envDb.db.insert(schema.songs).values({
      id: 'song-unreg-1',
      title: 'Unregistered Cover Song',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic-unreg-1',
      coverImage: unregisteredUrl,
      sortOrder: 1,
      createdAt: now,
      updatedAt: now,
    })
    await envDb.db.insert(schema.newsPosts).values({
      id: 'news-unreg-1',
      titleSv: 'Nyhet med oregistrerad bild',
      bodySv: `Se bilden här: ![bild](${unregisteredUrl})`,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    })

    const missingAssetDiscovery = await discoverMediaAssetUsageLocations(envDb.db, unregisteredUrl, {
      now,
      env: ownedEnv,
    })
    assert.equal(missingAssetDiscovery.asset, null)
    assert.equal(missingAssetDiscovery.registryStatus, 'missing_asset_record')
    assert.equal(missingAssetDiscovery.usageState, 'in_use_missing_asset_record')
    assert.equal(missingAssetDiscovery.verifiedUsageCount, 2)
    assert.equal(missingAssetDiscovery.isSharedAcrossMultipleLocations, true)
    assert.equal(missingAssetDiscovery.missingRegistryReferences.length, 2)
    assert.equal(
      missingAssetDiscovery.verifiedUsageLocations.every((u) => u.verificationStatus === 'missing_asset_record'),
      true,
    )

    // 2. Missing asset record with NO live usage (genuinely unused URL)
    const unusedUnregUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/genuinely-unused.jpg`
    const unusedUnregDiscovery = await discoverMediaAssetUsageLocations(envDb.db, unusedUnregUrl, {
      now,
      env: ownedEnv,
    })
    assert.equal(unusedUnregDiscovery.asset, null)
    assert.equal(unusedUnregDiscovery.registryStatus, 'missing_asset_record')
    assert.equal(unusedUnregDiscovery.usageState, 'unused')
    assert.equal(unusedUnregDiscovery.verifiedUsageCount, 0)

    // 3. Nonexistent raw ID -> not_found + unused
    const notFoundDiscovery = await discoverMediaAssetUsageLocations(envDb.db, 'med-nonexistent999', {
      now,
      env: ownedEnv,
    })
    assert.equal(notFoundDiscovery.asset, null)
    assert.equal(notFoundDiscovery.registryStatus, 'not_found')
    assert.equal(notFoundDiscovery.usageState, 'unused')

    // 4. Registered asset with missing relationship row -> in_use_missing_references
    const missingRefUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/missing-ref-only.jpg`
    const regMissingRef = await registerMediaAsset(envDb.db, { url: missingRefUrl, env: ownedEnv })
    assert.ok(regMissingRef)
    await envDb.db.insert(schema.songs).values({
      id: 'song-missing-ref',
      title: 'Song Missing Registry Ref',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic-missing-ref',
      coverImage: missingRefUrl,
      sortOrder: 2,
      createdAt: now,
      updatedAt: now,
    })
    const missingRefDiscovery = await discoverMediaAssetUsageLocations(envDb.db, missingRefUrl, {
      now,
      env: ownedEnv,
    })
    assert.equal(missingRefDiscovery.registryStatus, 'present')
    assert.equal(missingRefDiscovery.usageState, 'in_use_missing_references')
    assert.equal(missingRefDiscovery.verifiedUsageCount, 1)
    assert.equal(missingRefDiscovery.missingRegistryReferences[0]?.verificationStatus, 'missing_registry_reference')

    // 5. Registered asset with stale relationship only -> unused_with_stale_references
    const staleUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/stale-only.jpg`
    const regStale = await registerMediaAsset(envDb.db, { url: staleUrl, env: ownedEnv })
    assert.ok(regStale)
    await envDb.db.insert(schema.mediaReferences).values({
      id: 'mref-stale-1',
      mediaAssetId: regStale.id,
      entityType: 'song',
      entityId: 'song-deleted-ghost',
      fieldName: 'cover_image',
      locale: '',
      referenceKind: 'direct',
      createdAt: now,
      updatedAt: now,
    })
    const staleDiscovery = await discoverMediaAssetUsageLocations(envDb.db, regStale.id, {
      now,
      env: ownedEnv,
    })
    assert.equal(staleDiscovery.registryStatus, 'present')
    assert.equal(staleDiscovery.usageState, 'unused_with_stale_references')
    assert.equal(staleDiscovery.verifiedUsageCount, 0)
    assert.equal(staleDiscovery.staleRegistryReferences.length, 1)
    assert.equal(staleDiscovery.staleRegistryReferences[0]?.verificationStatus, 'missing_parent')

    // 6. Registered asset with genuine synced relationship -> in_use_registered
    const registeredUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/fully-registered.jpg`
    await saveNewsPostWithMedia(envDb.db, {
      titleSv: 'Registrerad bild',
      bodySv: 'Text',
      coverImageUrl: registeredUrl,
      publishedAt: now,
    }, { env: ownedEnv })
    const regDiscovery = await discoverMediaAssetUsageLocations(envDb.db, registeredUrl, {
      now,
      env: ownedEnv,
    })
    assert.equal(regDiscovery.registryStatus, 'present')
    assert.equal(regDiscovery.usageState, 'in_use_registered')
    assert.equal(regDiscovery.verifiedUsageCount, 1)
  } finally {
    await envDb.cleanup()
  }
})

// =========================================================================
// F311-05: Partial unique indexes must NOT satisfy full-table uniqueness
// =========================================================================

test('F311-05: validateMediaRegistrySchema rejects partial unique indexes on media_assets and media_references', async () => {
  const envDb = await createTempDb(true)
  try {
    // Baseline full schema passes
    const ok = await validateMediaRegistrySchema(envDb.db)
    assert.equal(ok.available, true)

    // Replace full unique index media_assets_identity_unique with a PARTIAL unique index
    await envDb.rawClient.execute('DROP INDEX media_assets_identity_unique')
    await envDb.rawClient.execute(
      'CREATE UNIQUE INDEX media_assets_identity_unique ON media_assets (storage_provider, store_namespace, object_key) WHERE is_protected = 0',
    )

    await assert.rejects(
      () => validateMediaRegistrySchema(envDb.db),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_PARTIAL_SCHEMA',
    )

    // Restore media_assets_identity_unique and test partial unique index on media_references_unique
    await envDb.rawClient.execute('DROP INDEX media_assets_identity_unique')
    await envDb.rawClient.execute(
      'CREATE UNIQUE INDEX media_assets_identity_unique ON media_assets (storage_provider, store_namespace, object_key)',
    )
    await envDb.rawClient.execute('DROP INDEX media_references_unique')
    await envDb.rawClient.execute(
      "CREATE UNIQUE INDEX media_references_unique ON media_references (media_asset_id, entity_type, entity_id, field_name, locale) WHERE entity_type != 'admin'",
    )

    await assert.rejects(
      () => validateMediaRegistrySchema(envDb.db),
      (err) => err instanceof MediaRegistryStateError && err.code === 'MEDIA_REGISTRY_PARTIAL_SCHEMA',
    )
  } finally {
    await envDb.cleanup()
  }
})

// =========================================================================
// Section 2: Vercel Blob upload token & completion callback authentication
// Exercises the REAL installed @vercel/blob/client `handleUpload()` SDK
// with synthetic project credentials and real HMAC-SHA256 signatures.
// =========================================================================

test('Phase 3.2A: token generation enforces admin auth & pathname policy using real @vercel/blob/client SDK', async () => {
  const envDb = await createTempDb(true)
  try {
    const projectEnv = {
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
      VERCEL_BLOB_CALLBACK_URL: 'https://www.sjundegunget.se',
    }
    const tokenBody = {
      type: 'blob.generate-client-token',
      payload: {
        pathname: 'media/gig-poster.jpg',
        multipart: false,
        clientPayload: JSON.stringify({ uploadOperationId: 'op-phase32a-001' }),
      },
    }

    // 1. Unauthenticated caller -> rejected 401 BEFORE token generation
    const authError = Object.assign(new Error('Unauthorized'), { statusCode: 401 })
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: tokenBody,
          request: createFakeIncomingRequest(),
          requireAdminAuth: async () => {
            throw authError
          },
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err?.statusCode === 401,
    )

    // 2. Authenticated admin -> real SDK issues signed client token with preserved constraints
    let adminAuthChecks = 0
    const res = await processVercelBlobUploadRequest({
      body: tokenBody,
      request: createFakeIncomingRequest(),
      requireAdminAuth: async () => {
        adminAuthChecks += 1
        return { id: 'admin-1', email: 'janis@example.com' }
      },
      db: envDb.db,
      env: projectEnv,
    })
    assert.equal(res.type, 'blob.generate-client-token')
    assert.ok(typeof res.clientToken === 'string' && res.clientToken.startsWith(`vercel_blob_client_${SYNTHETIC_STORE_A_ID}_`))
    assert.equal(adminAuthChecks, 1, 'Admin auth verified once per token request without redundant second DB lookup')

    // Decode the genuine SDK-issued client token payload to verify preserved policies
    const decoded = getPayloadFromClientToken(res.clientToken)
    assert.equal(decoded.maximumSizeInBytes, 50 * 1024 * 1024)
    assert.equal(decoded.addRandomSuffix, true)
    assert.ok(Array.isArray(decoded.allowedContentTypes) && decoded.allowedContentTypes.includes('image/jpeg'))
    assert.equal(decoded.allowedContentTypes.includes('image/svg+xml'), false)
    const tokenPayload = JSON.parse(decoded.onUploadCompleted?.tokenPayload || '{}')
    assert.equal(tokenPayload.uploadOperationId, 'op-phase32a-001')

    // 3. Disallowed pathname / extension still rejected with DirectUploadValidationError
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: {
            type: 'blob.generate-client-token',
            payload: { pathname: 'media/malicious.svg', multipart: false, clientPayload: null },
          },
          request: createFakeIncomingRequest(),
          requireAdminAuth: async () => ({ id: 'admin-1' }),
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof DirectUploadValidationError && err.statusCode === 415,
    )
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: {
            type: 'blob.generate-client-token',
            payload: { pathname: '../outside/escape.jpg', multipart: false, clientPayload: null },
          },
          request: createFakeIncomingRequest(),
          requireAdminAuth: async () => ({ id: 'admin-1' }),
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof DirectUploadValidationError && err.statusCode === 400,
    )
  } finally {
    await envDb.cleanup()
  }
})

test('Phase 3.2A: completion callbacks authenticate via real SDK HMAC-SHA256 without admin cookies and reject invalid/unsigned/unsupported requests', async () => {
  const envDb = await createTempDb(true)
  try {
    const projectEnv = {
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }
    const completedUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/callback-photo-abc123.jpg`
    const validCallbackBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: completedUrl,
          downloadUrl: `${completedUrl}?download=1`,
          pathname: 'media/callback-photo-abc123.jpg',
          contentType: 'image/jpeg',
          contentDisposition: 'inline; filename="callback-photo-abc123.jpg"',
        },
        tokenPayload: JSON.stringify({ uploadOperationId: 'op-callback-1' }),
      },
    }

    const unauthenticatedAdminCheck = async () => {
      throw Object.assign(new Error('No admin session cookie'), { statusCode: 401 })
    }

    // 1. Missing x-vercel-signature -> 401, zero DB writes
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: validCallbackBody,
          request: createFakeIncomingRequest({}),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 401 && err.code === 'MISSING_CALLBACK_SIGNATURE',
    )

    // 2. Malformed non-hex / odd-length signature -> 401
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: validCallbackBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': 'not-hex!' }),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 401 && err.code === 'INVALID_CALLBACK_SIGNATURE',
    )

    // 3. Wrong-token HMAC signature -> rejected by real SDK verifyCallbackSignature -> 401
    const wrongSig = signVercelCallbackBody(validCallbackBody, SYNTHETIC_TOKEN_B)
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: validCallbackBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': wrongSig }),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 401 && err.code === 'INVALID_CALLBACK_SIGNATURE',
    )

    // 4. Unsupported event type -> 400
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: { type: 'blob.generate-presigned-url', payload: { pathname: 'media/a.jpg' } },
          request: createFakeIncomingRequest({}),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 400 && err.code === 'UNSUPPORTED_UPLOAD_EVENT',
    )

    // 5. Valid signature for WRONG Blob store URL -> rejected 400 CALLBACK_STORE_MISMATCH
    const foreignStoreBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: `https://${SYNTHETIC_STORE_B_HOST}/media/foreign.jpg`,
          downloadUrl: `https://${SYNTHETIC_STORE_B_HOST}/media/foreign.jpg?download=1`,
          pathname: 'media/foreign.jpg',
          contentType: 'image/jpeg',
          contentDisposition: 'inline',
        },
        tokenPayload: null,
      },
    }
    const foreignStoreSig = signVercelCallbackBody(foreignStoreBody, SYNTHETIC_TOKEN_A)
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: foreignStoreBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': foreignStoreSig }),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 400 && err.code === 'CALLBACK_STORE_MISMATCH',
    )

    // 5b. Valid signature with pathname/URL mismatch -> rejected 400 CALLBACK_PATHNAME_MISMATCH
    const mismatchPathBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: `https://${SYNTHETIC_STORE_A_HOST}/media/actual-object.jpg`,
          downloadUrl: `https://${SYNTHETIC_STORE_A_HOST}/media/actual-object.jpg?download=1`,
          pathname: 'media/different-reported.jpg',
          contentType: 'image/jpeg',
          contentDisposition: 'inline',
        },
        tokenPayload: null,
      },
    }
    const mismatchPathSig = signVercelCallbackBody(mismatchPathBody, SYNTHETIC_TOKEN_A)
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: mismatchPathBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': mismatchPathSig }),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof BlobUploadHandlerError && err.statusCode === 400 && err.code === 'CALLBACK_PATHNAME_MISMATCH',
    )

    // 5c. Valid signature with disallowed extension (.svg) -> rejected 415 DirectUploadValidationError
    const svgBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: `https://${SYNTHETIC_STORE_A_HOST}/media/evil.svg`,
          downloadUrl: `https://${SYNTHETIC_STORE_A_HOST}/media/evil.svg?download=1`,
          pathname: 'media/evil.svg',
          contentType: 'image/svg+xml',
          contentDisposition: 'inline',
        },
        tokenPayload: null,
      },
    }
    const svgSig = signVercelCallbackBody(svgBody, SYNTHETIC_TOKEN_A)
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: svgBody,
          request: createFakeIncomingRequest({ 'x-vercel-signature': svgSig }),
          requireAdminAuth: unauthenticatedAdminCheck,
          db: envDb.db,
          env: projectEnv,
        }),
      (err) => err instanceof DirectUploadValidationError && err.statusCode === 415,
    )

    // Confirm ZERO rows were written by all rejected attempts above
    const rowsBeforeValid = await envDb.db.select().from(schema.mediaAssets)
    assert.equal(rowsBeforeValid.length, 0)

    // 6. Legitimate signed completion callback WITHOUT admin cookies -> 200 ok + persisted in SQLite!
    const validSig = signVercelCallbackBody(validCallbackBody, SYNTHETIC_TOKEN_A)
    const okRes = await processVercelBlobUploadRequest({
      body: validCallbackBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': validSig }),
      requireAdminAuth: unauthenticatedAdminCheck,
      db: envDb.db,
      env: projectEnv,
    })
    assert.deepEqual(okRes, { type: 'blob.upload-completed', response: 'ok' })

    // Independently verify persisted DB row
    const rowsAfterValid = await envDb.db.select().from(schema.mediaAssets)
    assert.equal(rowsAfterValid.length, 1)
    assert.equal(rowsAfterValid[0]?.canonicalUrl, completedUrl)
    assert.equal(rowsAfterValid[0]?.storageProvider, 'vercel-blob')
    assert.equal(rowsAfterValid[0]?.storeNamespace, SYNTHETIC_STORE_A_HOST)
    assert.equal(rowsAfterValid[0]?.classification, 'MANAGED_STORAGE')
    assert.equal(rowsAfterValid[0]?.uploadOperationId, 'op-callback-1')
    assert.equal(rowsAfterValid[0]?.verificationStatus, 'UNVERIFIED')
    assert.equal(rowsAfterValid[0]?.lifecycleStatus, 'UPLOADED_UNVERIFIED')

    // 7. Duplicate callback -> safely idempotent with ZERO SQL mutations
    envDb.sqlLog.reset()
    const dupRes = await processVercelBlobUploadRequest({
      body: validCallbackBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': validSig }),
      requireAdminAuth: unauthenticatedAdminCheck,
      db: envDb.db,
      env: projectEnv,
    })
    assert.deepEqual(dupRes, { type: 'blob.upload-completed', response: 'ok' })
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0, 'Duplicate callback must execute 0 SQL writes')
  } finally {
    await envDb.cleanup()
  }
})

test('Phase 3.2A: concurrent and delayed completion callbacks preserve verified metadata, active references, and manual protection', async () => {
  const envDb = await createTempDb(true)
  try {
    const projectEnv = {
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
    }
    const unauthenticatedAdminCheck = async () => {
      throw Object.assign(new Error('No admin session'), { statusCode: 401 })
    }

    // 1. Concurrent callbacks for a brand-new upload -> both succeed, exactly 1 asset row created
    const concurrentUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/concurrent-upload-01.png`
    const concurrentBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: concurrentUrl,
          downloadUrl: `${concurrentUrl}?download=1`,
          pathname: 'media/concurrent-upload-01.png',
          contentType: 'image/png',
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({ uploadOperationId: 'op-concurrent-1' }),
      },
    }
    const concurrentSig = signVercelCallbackBody(concurrentBody, SYNTHETIC_TOKEN_A)
    const [r1, r2] = await Promise.all([
      processVercelBlobUploadRequest({
        body: concurrentBody,
        request: createFakeIncomingRequest({ 'x-vercel-signature': concurrentSig }),
        requireAdminAuth: unauthenticatedAdminCheck,
        db: envDb.db,
        env: projectEnv,
      }),
      processVercelBlobUploadRequest({
        body: concurrentBody,
        request: createFakeIncomingRequest({ 'x-vercel-signature': concurrentSig }),
        requireAdminAuth: unauthenticatedAdminCheck,
        db: envDb.db,
        env: projectEnv,
      }),
    ])
    assert.deepEqual(r1, { type: 'blob.upload-completed', response: 'ok' })
    assert.deepEqual(r2, { type: 'blob.upload-completed', response: 'ok' })

    const concurrentRows = await envDb.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.objectKey, 'media/concurrent-upload-01.png'))
    assert.equal(concurrentRows.length, 1)

    // 2. Delayed callback arriving AFTER post-upload verification + active content attachment + manual protection
    const verifiedUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/verified-before-callback.jpg`
    const verifiedReg = await registerMediaAsset(envDb.db, {
      url: verifiedUrl,
      contentType: 'image/jpeg',
      detectedMediaType: 'image/jpeg',
      sizeBytes: 123456,
      sha256: 'a'.repeat(64),
      width: 1200,
      height: 800,
      verificationStatus: 'VERIFIED',
      lifecycleStatus: 'PENDING_ATTACHMENT',
      uploadOperationId: 'op-delayed-1',
      env: projectEnv,
    })
    assert.ok(verifiedReg)

    await saveSongWithMedia(envDb.db, {
      title: 'Delayed Callback Song',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/synthetic-delayed',
      coverImage: verifiedUrl,
    }, { env: projectEnv })
    await setMediaAssetProtection(envDb.db, verifiedReg.id, {
      isProtected: true,
      reason: 'Verified album master',
    })

    const delayedBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: verifiedUrl,
          downloadUrl: `${verifiedUrl}?download=1`,
          pathname: 'media/verified-before-callback.jpg',
          contentType: 'application/octet-stream', // less specific than verified image/jpeg
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({ uploadOperationId: 'op-delayed-1' }),
      },
    }
    const delayedSig = signVercelCallbackBody(delayedBody, SYNTHETIC_TOKEN_A)

    envDb.sqlLog.reset()
    const delayedRes = await processVercelBlobUploadRequest({
      body: delayedBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': delayedSig }),
      requireAdminAuth: unauthenticatedAdminCheck,
      db: envDb.db,
      env: projectEnv,
    })
    assert.deepEqual(delayedRes, { type: 'blob.upload-completed', response: 'ok' })
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0, 'Delayed callback must execute 0 SQL writes')

    // Independently verify verified metadata, protection, and active reference are completely intact
    const [assetAfterDelayed] = await envDb.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, verifiedReg.id))
    assert.equal(assetAfterDelayed?.verificationStatus, 'VERIFIED')
    assert.equal(assetAfterDelayed?.contentType, 'image/jpeg')
    assert.equal(assetAfterDelayed?.width, 1200)
    assert.equal(assetAfterDelayed?.height, 800)
    assert.equal(assetAfterDelayed?.sizeBytes, 123456)
    assert.equal(assetAfterDelayed?.sha256, 'a'.repeat(64))
    assert.equal(assetAfterDelayed?.lifecycleStatus, 'PROTECTED')
    assert.equal(isManualAdminProtection(assetAfterDelayed), true)
    assert.equal(assetAfterDelayed?.protectionReason, 'Verified album master')

    const refsAfterDelayed = await envDb.db
      .select()
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.mediaAssetId, verifiedReg.id))
    assert.equal(refsAfterDelayed.length, 1)

    // 3. Delayed UNVERIFIED callback arriving after verificationStatus === 'MISMATCH' preserves inspected metadata
    const mismatchUrl = `https://${SYNTHETIC_STORE_A_HOST}/media/disguised-png-as-jpg.jpg`
    const mismatchReg = await registerMediaAsset(envDb.db, {
      url: mismatchUrl,
      contentType: 'image/png', // real Sharp-inspected MIME
      detectedMediaType: 'image/png',
      sizeBytes: 54321,
      width: 640,
      height: 480,
      verificationStatus: 'MISMATCH',
      lifecycleStatus: 'PENDING_ATTACHMENT',
      uploadOperationId: 'op-mismatch-1',
      env: projectEnv,
    })
    assert.ok(mismatchReg)

    const delayedMismatchBody = {
      type: 'blob.upload-completed',
      payload: {
        blob: {
          url: mismatchUrl,
          downloadUrl: `${mismatchUrl}?download=1`,
          pathname: 'media/disguised-png-as-jpg.jpg',
          contentType: 'image/jpeg', // misleading client/Blob MIME
          contentDisposition: 'inline',
        },
        tokenPayload: JSON.stringify({ uploadOperationId: 'op-mismatch-1' }),
      },
    }
    const delayedMismatchSig = signVercelCallbackBody(delayedMismatchBody, SYNTHETIC_TOKEN_A)
    envDb.sqlLog.reset()
    const delayedMismatchRes = await processVercelBlobUploadRequest({
      body: delayedMismatchBody,
      request: createFakeIncomingRequest({ 'x-vercel-signature': delayedMismatchSig }),
      requireAdminAuth: unauthenticatedAdminCheck,
      db: envDb.db,
      env: projectEnv,
    })
    assert.deepEqual(delayedMismatchRes, { type: 'blob.upload-completed', response: 'ok' })
    assert.equal(envDb.sqlLog.getMutatingStatements().length, 0)
    const [mismatchAfter] = await envDb.db
      .select()
      .from(schema.mediaAssets)
      .where(eq(schema.mediaAssets.id, mismatchReg.id))
    assert.equal(mismatchAfter?.verificationStatus, 'MISMATCH')
    assert.equal(mismatchAfter?.contentType, 'image/png', 'Inspected MIME on MISMATCH asset must not be overwritten')
  } finally {
    await envDb.cleanup()
  }
})

test('Phase 3.2A: conflicting Blob config fails closed on upload handler without leaking secrets, and reconciliation preserves rollback & cross-store isolation', async () => {
  const envDb = await createTempDb(true)
  try {
    const conflictingEnv = {
      BLOB_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_A,
      DETSJUNDEGUNGET_READ_WRITE_TOKEN: SYNTHETIC_TOKEN_B,
    }
    await assert.rejects(
      () =>
        processVercelBlobUploadRequest({
          body: {
            type: 'blob.generate-client-token',
            payload: { pathname: 'media/a.jpg', multipart: false, clientPayload: null },
          },
          request: createFakeIncomingRequest(),
          requireAdminAuth: async () => ({ id: 'admin-1' }),
          db: envDb.db,
          env: conflictingEnv,
        }),
      (err) =>
        err instanceof BlobUploadHandlerError
        && err.statusCode === 500
        && err.code === 'BLOB_CONFIG_CONFLICT'
        && !err.message.includes(SYNTHETIC_TOKEN_A)
        && !err.message.includes(SYNTHETIC_TOKEN_B),
    )

    // Cross-store isolation + atomic rollback on injected transaction failure
    const multiStoreEnv = {
      MEDIA_OWNED_BLOB_HOSTS: `${SYNTHETIC_STORE_A_HOST},${SYNTHETIC_STORE_B_HOST}`,
    }
    const providerA = new InMemoryMediaStorageProvider({
      providerId: 'vercel-blob',
      storeNamespace: SYNTHETIC_STORE_A_HOST,
      baseUrl: `https://${SYNTHETIC_STORE_A_HOST}`,
    })
    const upA = await providerA.upload({
      objectKey: 'media/store-a-item.jpg',
      data: Buffer.from('store-a-bytes'),
      contentType: 'image/jpeg',
    })
    const storeBUrl = `https://${SYNTHETIC_STORE_B_HOST}/media/store-b-item.jpg`
    await saveSongWithMedia(envDb.db, {
      title: 'Store B Song',
      isOriginal: true,
      embedProvider: 'spotify',
      embedUrl: 'https://open.spotify.com/track/store-b',
      coverImage: storeBUrl,
    }, { env: multiStoreEnv })

    // Injected failure during Store A initialize must roll back Store A writes atomically
    await assert.rejects(
      () =>
        runMediaReconciliation({
          db: envDb.db,
          provider: providerA,
          mode: 'initialize',
          env: multiStoreEnv,
          afterInitializeWritesHook: async () => {
            throw new Error('Injected rollback failure')
          },
        }),
      /Injected rollback failure/,
    )
    const assetsAfterRollback = await envDb.db.select().from(schema.mediaAssets)
    assert.equal(
      assetsAfterRollback.some((a) => a.objectKey === upA.objectKey),
      false,
      'Rolled-back Store A initialize must leave 0 Store A assets in DB',
    )
    assert.equal(
      assetsAfterRollback.some((a) => a.storeNamespace === SYNTHETIC_STORE_B_HOST),
      true,
      'Store B asset must remain untouched by Store A rollback',
    )

    // Successful Store A initialize keeps Store B completely untouched & out-of-scope
    const initA = await runMediaReconciliation({
      db: envDb.db,
      provider: providerA,
      mode: 'initialize',
      env: multiStoreEnv,
    })
    assert.equal(initA.counts.outOfScopeReferencedManagedObjects, 1)
    assert.equal(initA.counts.missingReferencedObjects, 0)
  } finally {
    await envDb.cleanup()
  }
})
