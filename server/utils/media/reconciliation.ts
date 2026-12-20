import path from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { db as defaultDb } from '../../db/client'
import { mediaAssets, mediaReferences } from '../../db/schema'
import type { MediaStorageProvider, StorageInventoryScope, StorageObjectHead } from '../storage/types'
import {
  resolveMediaIdentity,
  type MediaClassification,
  type ResolvedMediaIdentity,
} from './resolver'
import {
  AUTO_OWNERSHIP_PROTECTION_PREFIX,
  checkMediaRegistryAvailability,
  createEmptyWriteCounts,
  isAutomaticOwnershipProtection,
  isManualAdminProtection,
  registerMediaAsset,
  updateAssetStatusFromLiveReferences,
  type ClockFn,
  type DrizzleExecutor,
  type MediaEntityType,
  type MediaLifecycleStatus,
  type MediaReferenceKind,
  type RegistryWriteCounts,
} from './registry'
import {
  discoverApplicationMediaSnapshot,
  type DiscoveredAppReference,
} from './references'

export interface BinaryDuplicateGroup {
  sha256: string
  objectIdentities: string[]
  objectCount: number
  singleObjectBytes: number
  redundantBytesEstimate: number
}

export interface MimeMismatchFinding {
  identityKey: string
  canonicalUrl: string
  extension: string
  declaredContentType: string
  reason: string
}

export interface MissingRegistryReferenceFinding {
  entityType: MediaEntityType
  entityId: string
  fieldName: string
  locale: string
  expectedReferenceKind: MediaReferenceKind
  identityKey: string
}

export interface ObsoleteRegistryReferenceFinding {
  referenceId: string
  mediaAssetId: string
  identityKey: string
  entityType: string
  entityId: string
  fieldName: string
  locale: string
  reason: 'deleted_parent' | 'cleared_field' | 'wrong_asset_association'
}

export interface MismatchedReferenceKindFinding {
  referenceId: string
  mediaAssetId: string
  identityKey: string
  entityType: string
  entityId: string
  fieldName: string
  locale: string
  actualReferenceKind: string
  expectedReferenceKind: MediaReferenceKind
}

export interface OwnershipDriftFinding {
  mediaAssetId: string
  identityKey: string
  canonicalUrl: string
  storedClassification: string
  resolvedClassification: MediaClassification
  storedStorageProvider: string
  resolvedStorageProvider: string
  identityChanged: boolean
  transition:
    | 'managed_to_ambiguous'
    | 'ambiguous_to_managed'
    | 'managed_to_external'
    | 'external_to_managed'
  hasManualProtection: boolean
  hasAutomaticProtection: boolean
  inScannedScope: boolean
  proposedAction:
    | 'reclassify_ambiguous_and_auto_protect'
    | 'reclassify_ambiguous_keep_manual_protection'
    | 'reclassify_external_and_auto_protect'
    | 'reclassify_external_keep_manual_protection'
    | 'restore_managed_clear_auto_protection'
    | 'restore_managed_keep_manual_protection'
  reason?: string
}

export interface InventoryScopeSummary {
  storageProvider: string | null
  storeNamespace: string | null
  prefix: string | null
  paginationComplete: boolean
  completeForScope: boolean
}

export interface RegistrySnapshotCounts {
  registeredAssetsCount: number
  registeredReferencesCount: number
  missingRegistryReferences: number
  obsoleteRegistryReferences: number
  mismatchedReferenceKinds: number
  inconsistentLifecycleAssets: number
  ownershipDriftAssets: number
  pendingUploads: number
  protectedAssets: number
}

export interface ReconciliationReport {
  mode: 'dry-run' | 'initialize'
  executedAt: string
  providerScanComplete: boolean
  providerInventoryScope: 'complete-for-store' | 'prefix-limited' | 'incomplete' | 'ambiguous'
  inventoryScope: InventoryScopeSummary
  providerError?: string
  databaseWritesPerformed: number
  writes: RegistryWriteCounts
  providerMutationsPerformed: number
  beforeCounts: RegistrySnapshotCounts
  afterCounts: RegistrySnapshotCounts
  counts: {
    providerObjectsTotal: number
    appReferencesTotal: number
    referencedManagedObjects: number
    inScopeReferencedManagedObjects: number
    inScopeReferencedUnknownObjects: number
    outOfScopeReferencedManagedObjects: number
    unreferencedProviderObjects: number
    unreferencedUnknownProviderObjects: number
    missingReferencedObjects: number
    unregisteredProviderObjects: number
    registeredAssetsCount: number
    registeredReferencesCount: number
    missingRegistryReferences: number
    obsoleteRegistryReferences: number
    mismatchedReferenceKinds: number
    inconsistentLifecycleAssets: number
    ownershipDriftAssets: number
    sharedManagedObjects: number
    staticAppReferences: number
    externalProviderReferences: number
    unknownReviewReferences: number
    pendingUploads: number
    protectedAssets: number
    binaryDuplicateGroups: number
    mimeMismatches: number
  }
  referencedManagedKeys: string[]
  inScopeReferencedManagedKeys: string[]
  inScopeReferencedUnknownKeys: string[]
  outOfScopeReferencedManagedKeys: string[]
  unreferencedProviderKeys: string[]
  unreferencedUnknownProviderKeys: string[]
  missingReferencedKeys: string[]
  unregisteredProviderKeys: string[]
  sharedManagedKeys: Array<{ identityKey: string; referenceCount: number; entities: string[] }>
  unknownReviewItems: Array<{ rawUrl: string; entityType: string; entityId: string; fieldName: string; reason?: string }>
  missingRegistryReferenceItems: MissingRegistryReferenceFinding[]
  obsoleteRegistryReferenceItems: ObsoleteRegistryReferenceFinding[]
  mismatchedReferenceKindItems: MismatchedReferenceKindFinding[]
  ownershipDriftItems: OwnershipDriftFinding[]
  pendingAssetIds: string[]
  protectedAssetIds: string[]
  binaryDuplicates: BinaryDuplicateGroup[]
  mimeMismatches: MimeMismatchFinding[]
  registryInconsistencies: string[]
}

const EXPECTED_MIME_BY_EXT: Record<string, string[]> = {
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.png': ['image/png'],
  '.webp': ['image/webp'],
  '.gif': ['image/gif'],
  '.avif': ['image/avif'],
  '.mp3': ['audio/mpeg', 'audio/mp3'],
  '.wav': ['audio/wav', 'audio/x-wav', 'audio/wave'],
  '.ogg': ['audio/ogg'],
  '.m4a': ['audio/mp4', 'audio/x-m4a'],
  '.pdf': ['application/pdf'],
}

function matchesInventoryScope(
  target: { storageProvider: string; storeNamespace: string },
  scope: { storageProvider: string | null; storeNamespace: string | null },
): boolean {
  if (!scope.storageProvider || !scope.storeNamespace) return false
  if (target.storageProvider === scope.storageProvider && target.storeNamespace === scope.storeNamespace) {
    return true
  }
  // F311-03: Custom storage providers transitioning between `configured-media` and `external`
  // still share the exact storeNamespace hostname for scope attribution.
  if (
    target.storeNamespace === scope.storeNamespace
    && ((target.storageProvider === 'external' && scope.storageProvider === 'configured-media')
      || (target.storageProvider === 'configured-media' && scope.storageProvider === 'external'))
  ) {
    return true
  }
  return false
}

/**
 * Discovers all media references across the entire application database using the
 * authoritative shared reference model in `server/utils/media/references.ts`.
 * Never reads `media_assets` or `media_references` as application usage.
 */
export async function discoverApplicationMediaReferences(
  dbInstance: DrizzleExecutor,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Promise<DiscoveredAppReference[]> {
  const snapshot = await discoverApplicationMediaSnapshot(dbInstance, env, now)
  return snapshot.references
}

interface RegistryAuditResult {
  counts: RegistrySnapshotCounts
  registeredByKey: Map<string, typeof mediaAssets.$inferSelect>
  missingRegistryReferenceItems: MissingRegistryReferenceFinding[]
  obsoleteRegistryReferenceItems: ObsoleteRegistryReferenceFinding[]
  mismatchedReferenceKindItems: MismatchedReferenceKindFinding[]
  ownershipDriftItems: OwnershipDriftFinding[]
  pendingAssetIds: string[]
  protectedAssetIds: string[]
  registryInconsistencies: string[]
}

async function auditRegistryAgainstExpected(
  executor: DrizzleExecutor,
  appRefs: DiscoveredAppReference[],
  existingParents: Set<string>,
  env: NodeJS.ProcessEnv,
  scope: { storageProvider: string | null; storeNamespace: string | null },
): Promise<RegistryAuditResult> {
  const existingAssets = await executor.select().from(mediaAssets)
  const existingRefs = await executor.select().from(mediaReferences)

  const registeredByKey = new Map<string, typeof mediaAssets.$inferSelect>()
  const registeredCustomByNsKey = new Map<string, typeof mediaAssets.$inferSelect>()
  const assetById = new Map<string, typeof mediaAssets.$inferSelect>()
  for (const a of existingAssets) {
    const key = `${a.storageProvider}::${a.storeNamespace}::${a.objectKey}`
    registeredByKey.set(key, a)
    assetById.set(a.id, a)
    if (a.storageProvider === 'configured-media' || a.storageProvider === 'external') {
      registeredCustomByNsKey.set(`${a.storeNamespace}::${a.objectKey}`, a)
    }
  }

  // Build exact expected tracked reference set (MANAGED_STORAGE + UNKNOWN_REQUIRES_REVIEW,
  // plus existing custom-storage assets that transitioned to EXTERNAL_PROVIDER so historical
  // relationships are preserved across ownership loss — F311-03).
  const expectedByComposite = new Map<string, DiscoveredAppReference>()
  const expectedSlotsWithAssets = new Map<string, Set<string>>()
  for (const ref of appRefs) {
    let effectiveIdentityKey = ref.identity.identityKey
    if (ref.identity.classification === 'EXTERNAL_PROVIDER') {
      const existingCustom = registeredCustomByNsKey.get(
        `${ref.identity.storeNamespace}::${ref.identity.objectKey}`,
      )
      if (!existingCustom) continue
      effectiveIdentityKey = `${existingCustom.storageProvider}::${existingCustom.storeNamespace}::${existingCustom.objectKey}`
    } else if (
      ref.identity.classification !== 'MANAGED_STORAGE'
      && ref.identity.classification !== 'UNKNOWN_REQUIRES_REVIEW'
    ) {
      continue
    } else if (ref.identity.storageProvider === 'configured-media') {
      const existingCustom = registeredCustomByNsKey.get(
        `${ref.identity.storeNamespace}::${ref.identity.objectKey}`,
      )
      if (existingCustom && existingCustom.storageProvider === 'external') {
        effectiveIdentityKey = `${existingCustom.storageProvider}::${existingCustom.storeNamespace}::${existingCustom.objectKey}`
      }
    }
    const slotKey = `${ref.entityType}::${ref.entityId}::${ref.fieldName}::${ref.locale}`
    const compositeKey = `${slotKey}::${effectiveIdentityKey}`
    expectedByComposite.set(compositeKey, ref)
    const set = expectedSlotsWithAssets.get(slotKey) ?? new Set<string>()
    set.add(effectiveIdentityKey)
    expectedSlotsWithAssets.set(slotKey, set)
  }

  const actualByComposite = new Map<string, { ref: typeof mediaReferences.$inferSelect; identityKey: string }>()
  const refCountByAssetId = new Map<string, number>()

  for (const r of existingRefs) {
    refCountByAssetId.set(r.mediaAssetId, (refCountByAssetId.get(r.mediaAssetId) || 0) + 1)
    const asset = assetById.get(r.mediaAssetId)
    const identityKey = asset
      ? `${asset.storageProvider}::${asset.storeNamespace}::${asset.objectKey}`
      : `unknown-asset::${r.mediaAssetId}`
    const compositeKey = `${r.entityType}::${r.entityId}::${r.fieldName}::${r.locale}::${identityKey}`
    actualByComposite.set(compositeKey, { ref: r, identityKey })
  }

  const missingRegistryReferenceItems: MissingRegistryReferenceFinding[] = []
  const obsoleteRegistryReferenceItems: ObsoleteRegistryReferenceFinding[] = []
  const mismatchedReferenceKindItems: MismatchedReferenceKindFinding[] = []

  for (const [compositeKey, expected] of expectedByComposite.entries()) {
    const actual = actualByComposite.get(compositeKey)
    if (!actual) {
      missingRegistryReferenceItems.push({
        entityType: expected.entityType,
        entityId: expected.entityId,
        fieldName: expected.fieldName,
        locale: expected.locale,
        expectedReferenceKind: expected.referenceKind,
        identityKey: expected.identity.identityKey,
      })
    } else if (actual.ref.referenceKind !== expected.referenceKind) {
      mismatchedReferenceKindItems.push({
        referenceId: actual.ref.id,
        mediaAssetId: actual.ref.mediaAssetId,
        identityKey: actual.identityKey,
        entityType: actual.ref.entityType,
        entityId: actual.ref.entityId,
        fieldName: actual.ref.fieldName,
        locale: actual.ref.locale,
        actualReferenceKind: actual.ref.referenceKind,
        expectedReferenceKind: expected.referenceKind,
      })
    }
  }

  for (const [compositeKey, actual] of actualByComposite.entries()) {
    if (expectedByComposite.has(compositeKey)) continue
    const parentKey = `${actual.ref.entityType}::${actual.ref.entityId}`
    const slotKey = `${actual.ref.entityType}::${actual.ref.entityId}::${actual.ref.fieldName}::${actual.ref.locale}`
    let reason: 'deleted_parent' | 'cleared_field' | 'wrong_asset_association'
    if (!existingParents.has(parentKey)) {
      reason = 'deleted_parent'
    } else if ((expectedSlotsWithAssets.get(slotKey)?.size ?? 0) > 0) {
      reason = 'wrong_asset_association'
    } else {
      reason = 'cleared_field'
    }
    obsoleteRegistryReferenceItems.push({
      referenceId: actual.ref.id,
      mediaAssetId: actual.ref.mediaAssetId,
      identityKey: actual.identityKey,
      entityType: actual.ref.entityType,
      entityId: actual.ref.entityId,
      fieldName: actual.ref.fieldName,
      locale: actual.ref.locale,
      reason,
    })
  }

  // Asset lifecycle, pending, protection, and R31-04 ownership drift audit
  const pendingAssetIds: string[] = []
  const protectedAssetIds: string[] = []
  const registryInconsistencies: string[] = []
  const ownershipDriftItems: OwnershipDriftFinding[] = []

  for (const a of existingAssets) {
    const key = `${a.storageProvider}::${a.storeNamespace}::${a.objectKey}`
    const manualProtected = isManualAdminProtection(a)
    const autoProtected = isAutomaticOwnershipProtection(a)

    if (a.isProtected) {
      protectedAssetIds.push(a.id)
    }
    if (
      a.lifecycleStatus === 'PENDING_UPLOAD'
      || a.lifecycleStatus === 'UPLOADED_UNVERIFIED'
      || a.lifecycleStatus === 'PENDING_ATTACHMENT'
    ) {
      pendingAssetIds.push(a.id)
    }

    // R31-04 / F311-03: Detect disagreement between stored classification and current ownership resolution
    const resolvedNow = resolveMediaIdentity(a.canonicalUrl, env)
    if (resolvedNow && resolvedNow.classification !== a.classification) {
      const inScannedScope = matchesInventoryScope(a, scope)
      const identityChanged = resolvedNow.storageProvider !== a.storageProvider
      if (a.classification === 'MANAGED_STORAGE' && resolvedNow.classification === 'UNKNOWN_REQUIRES_REVIEW') {
        ownershipDriftItems.push({
          mediaAssetId: a.id,
          identityKey: key,
          canonicalUrl: a.canonicalUrl,
          storedClassification: a.classification,
          resolvedClassification: resolvedNow.classification,
          storedStorageProvider: a.storageProvider,
          resolvedStorageProvider: resolvedNow.storageProvider,
          identityChanged,
          transition: 'managed_to_ambiguous',
          hasManualProtection: manualProtected,
          hasAutomaticProtection: autoProtected,
          inScannedScope,
          proposedAction: manualProtected
            ? 'reclassify_ambiguous_keep_manual_protection'
            : 'reclassify_ambiguous_and_auto_protect',
          reason: resolvedNow.reason,
        })
      } else if (a.classification === 'UNKNOWN_REQUIRES_REVIEW' && resolvedNow.classification === 'MANAGED_STORAGE') {
        ownershipDriftItems.push({
          mediaAssetId: a.id,
          identityKey: key,
          canonicalUrl: a.canonicalUrl,
          storedClassification: a.classification,
          resolvedClassification: resolvedNow.classification,
          storedStorageProvider: a.storageProvider,
          resolvedStorageProvider: resolvedNow.storageProvider,
          identityChanged,
          transition: 'ambiguous_to_managed',
          hasManualProtection: manualProtected,
          hasAutomaticProtection: autoProtected,
          inScannedScope,
          proposedAction: manualProtected
            ? 'restore_managed_keep_manual_protection'
            : 'restore_managed_clear_auto_protection',
          reason: 'Ownership configuration now explicitly covers this storage namespace',
        })
      } else if (a.classification === 'MANAGED_STORAGE' && resolvedNow.classification === 'EXTERNAL_PROVIDER') {
        ownershipDriftItems.push({
          mediaAssetId: a.id,
          identityKey: key,
          canonicalUrl: a.canonicalUrl,
          storedClassification: a.classification,
          resolvedClassification: resolvedNow.classification,
          storedStorageProvider: a.storageProvider,
          resolvedStorageProvider: resolvedNow.storageProvider,
          identityChanged,
          transition: 'managed_to_external',
          hasManualProtection: manualProtected,
          hasAutomaticProtection: autoProtected,
          inScannedScope,
          proposedAction: manualProtected
            ? 'reclassify_external_keep_manual_protection'
            : 'reclassify_external_and_auto_protect',
          reason: resolvedNow.reason || 'Custom storage host is no longer declared as owned',
        })
      } else if (a.classification === 'EXTERNAL_PROVIDER' && resolvedNow.classification === 'MANAGED_STORAGE') {
        ownershipDriftItems.push({
          mediaAssetId: a.id,
          identityKey: key,
          canonicalUrl: a.canonicalUrl,
          storedClassification: a.classification,
          resolvedClassification: resolvedNow.classification,
          storedStorageProvider: a.storageProvider,
          resolvedStorageProvider: resolvedNow.storageProvider,
          identityChanged,
          transition: 'external_to_managed',
          hasManualProtection: manualProtected,
          hasAutomaticProtection: autoProtected,
          inScannedScope,
          proposedAction: manualProtected
            ? 'restore_managed_keep_manual_protection'
            : 'restore_managed_clear_auto_protection',
          reason: 'Custom storage host ownership configuration has been restored',
        })
      }
    }

    const refCount = refCountByAssetId.get(a.id) || 0
    if (manualProtected && a.lifecycleStatus !== 'PROTECTED') {
      registryInconsistencies.push(
        `Asset ${a.id} (${a.objectKey}) has manual protection but lifecycleStatus is ${a.lifecycleStatus}.`,
      )
    }
    if (!a.isProtected && a.lifecycleStatus === 'ACTIVE' && refCount === 0 && a.classification === 'MANAGED_STORAGE') {
      registryInconsistencies.push(
        `Asset ${a.id} (${a.objectKey}) is ACTIVE in registry but has 0 media_references rows.`,
      )
    }
    if (!a.isProtected && (a.lifecycleStatus === 'UNREFERENCED' || a.lifecycleStatus === 'RETENTION_ELIGIBLE') && refCount > 0) {
      registryInconsistencies.push(
        `Asset ${a.id} (${a.objectKey}) is ${a.lifecycleStatus} in registry but has ${refCount} active media_references rows.`,
      )
    }
    if (!a.isProtected && refCount > 0 && a.classification === 'MANAGED_STORAGE' && a.lifecycleStatus !== 'ACTIVE') {
      if (a.lifecycleStatus !== 'UNREFERENCED' && a.lifecycleStatus !== 'RETENTION_ELIGIBLE') {
        registryInconsistencies.push(
          `Asset ${a.id} (${a.objectKey}) has ${refCount} active media_references rows but lifecycleStatus is ${a.lifecycleStatus}.`,
        )
      }
    }
  }

  return {
    counts: {
      registeredAssetsCount: existingAssets.length,
      registeredReferencesCount: existingRefs.length,
      missingRegistryReferences: missingRegistryReferenceItems.length,
      obsoleteRegistryReferences: obsoleteRegistryReferenceItems.length,
      mismatchedReferenceKinds: mismatchedReferenceKindItems.length,
      inconsistentLifecycleAssets: registryInconsistencies.length,
      ownershipDriftAssets: ownershipDriftItems.length,
      pendingUploads: pendingAssetIds.length,
      protectedAssets: protectedAssetIds.length,
    },
    registeredByKey,
    missingRegistryReferenceItems,
    obsoleteRegistryReferenceItems,
    mismatchedReferenceKindItems,
    ownershipDriftItems,
    pendingAssetIds: pendingAssetIds.sort(),
    protectedAssetIds: protectedAssetIds.sort(),
    registryInconsistencies,
  }
}

const EMPTY_SNAPSHOT_COUNTS: RegistrySnapshotCounts = {
  registeredAssetsCount: 0,
  registeredReferencesCount: 0,
  missingRegistryReferences: 0,
  obsoleteRegistryReferences: 0,
  mismatchedReferenceKinds: 0,
  inconsistentLifecycleAssets: 0,
  ownershipDriftAssets: 0,
  pendingUploads: 0,
  protectedAssets: 0,
}

/**
 * Provider- and store-scoped non-destructive inventory & reconciliation engine (R31-03 / R31-04 / R31-05).
 *
 * - Strictly separates application-wide reference discovery from provider-specific physical inventory verification.
 * - Never reports out-of-scope store references as missing or orphans, and never mutates out-of-scope
 *   assets/references during single-store initialization.
 * - Preserves intended scope even when a provider listing returns 0 objects.
 * - Defaults to strictly read-only `mode: 'dry-run'` (0 SQL mutations).
 * - Explicit `mode: 'initialize'` runs in a single transaction, validates the full schema contract,
 *   applies safe ownership tightening (`managed_to_ambiguous`), requires explicit
 *   `allowOwnershipRestoration: true` for `ambiguous_to_managed`, never removes manual admin protection,
 *   and executes ZERO modifying SQL statements on an unchanged repeat run.
 */
export async function runMediaReconciliation(options: {
  db: typeof defaultDb
  provider: MediaStorageProvider
  mode?: 'dry-run' | 'initialize'
  prefix?: string
  pageLimit?: number
  scope?: Partial<StorageInventoryScope>
  /** Deliberate opt-in to restore UNKNOWN_REQUIRES_REVIEW -> MANAGED_STORAGE when ownership is restored (R31-04). */
  allowOwnershipRestoration?: boolean
  clock?: ClockFn
  env?: NodeJS.ProcessEnv
  /** Test-only hook invoked inside the `initialize` transaction before commit to verify atomic rollback. */
  afterInitializeWritesHook?: (tx: DrizzleExecutor) => Promise<void>
}): Promise<ReconciliationReport> {
  const mode = options.mode ?? 'dry-run'
  const clock = options.clock ?? (() => new Date())
  const now = clock()
  const env = options.env ?? process.env
  const normalizedPrefix = options.prefix?.trim() ? options.prefix.trim() : null
  const isPrefixLimited = Boolean(normalizedPrefix)

  const writes = createEmptyWriteCounts()
  const providerMutationsPerformed = 0

  // 1. Validate complete material schema contract at reconciliation boundary (R31-05)
  const availability = await checkMediaRegistryAvailability(options.db, env, { fullSchemaCheck: true })
  const registryReady = availability.available

  // 2. Application-wide reference discovery (distinct from provider-specific inventory)
  const initialSnapshot = await discoverApplicationMediaSnapshot(options.db, env, now)
  let appRefs = initialSnapshot.references
  let existingParents = initialSnapshot.existingParents

  // 3. Establish intended inventory scope BEFORE listing (so empty stores retain scope!)
  const providerDeclaredScope = options.provider.getInventoryScope?.(env)
  let scopeStorageProvider: string | null =
    options.scope?.storageProvider ?? providerDeclaredScope?.storageProvider ?? null
  let scopeStoreNamespace: string | null =
    options.scope?.storeNamespace ?? providerDeclaredScope?.storeNamespace ?? null

  // 4. Enumerate provider inventory via pagination (strictly read-only)
  const providerObjects = new Map<string, { head: StorageObjectHead; identity: ResolvedMediaIdentity }>()
  const observedScopes = new Set<string>()
  let rawListingCompleted = false
  let providerError: string | undefined

  if (!options.provider.isAvailable()) {
    providerError = `Storage provider "${options.provider.providerId}" is not configured or missing credentials.`
  } else if (!options.provider.listObjects) {
    providerError = `Storage provider "${options.provider.providerId}" does not support listObjects.`
  } else {
    try {
      let cursor: string | undefined
      let safetyPages = 0
      const MAX_PAGES = 1000
      while (safetyPages < MAX_PAGES) {
        safetyPages += 1
        const page = await options.provider.listObjects({
          prefix: normalizedPrefix ?? undefined,
          cursor,
          limit: options.pageLimit ?? 500,
        })
        for (const obj of page.objects) {
          const id = resolveMediaIdentity(obj.publicUrl, env)
          if (id) {
            observedScopes.add(`${id.storageProvider}::${id.storeNamespace}`)
            providerObjects.set(id.identityKey, { head: obj, identity: id })
          }
        }
        if (!page.hasMore) {
          rawListingCompleted = Boolean(page.complete)
          if (!rawListingCompleted) {
            providerError = 'Provider reported incomplete inventory listing.'
          }
          break
        }
        if (!page.nextCursor) {
          rawListingCompleted = false
          providerError = 'Provider pagination returned hasMore=true without nextCursor.'
          break
        }
        cursor = page.nextCursor
      }
      if (safetyPages >= MAX_PAGES && !rawListingCompleted && !providerError) {
        providerError = `Provider pagination exceeded safety limit (${MAX_PAGES} pages).`
      }
    } catch (err: unknown) {
      rawListingCompleted = false
      providerError = err instanceof Error ? err.message : 'Provider listing failed'
    }
  }

  // Infer scope from observed objects ONLY if not declared and all objects share one unambiguous scope
  let scopeAmbiguous = false
  if ((!scopeStorageProvider || !scopeStoreNamespace) && observedScopes.size === 1) {
    const [only] = [...observedScopes]
    const sepIdx = only!.indexOf('::')
    if (sepIdx !== -1) {
      scopeStorageProvider = only!.slice(0, sepIdx)
      scopeStoreNamespace = only!.slice(sepIdx + 2)
    }
  }
  if (observedScopes.size > 1) {
    scopeAmbiguous = true
    if (!providerError) {
      providerError = `Provider listing returned objects from multiple storage scopes (${[...observedScopes].join(', ')}); cannot establish single-store completeness.`
    }
  } else if (rawListingCompleted && (!scopeStorageProvider || !scopeStoreNamespace)) {
    scopeAmbiguous = true
    if (!providerError) {
      providerError = 'Provider inventory scope (storageProvider + storeNamespace) could not be established unambiguously.'
    }
  } else if (scopeStorageProvider && scopeStoreNamespace && observedScopes.size === 1) {
    const [only] = [...observedScopes]
    const sepIdx = only!.indexOf('::')
    const obsProvider = sepIdx !== -1 ? only!.slice(0, sepIdx) : ''
    const obsNamespace = sepIdx !== -1 ? only!.slice(sepIdx + 2) : ''
    if (!matchesInventoryScope({ storageProvider: obsProvider, storeNamespace: obsNamespace }, { storageProvider: scopeStorageProvider, storeNamespace: scopeStoreNamespace })) {
      scopeAmbiguous = true
      if (!providerError) {
        providerError = `Provider objects belong to ${only}, which does not match declared scope ${scopeStorageProvider}::${scopeStoreNamespace}.`
      }
    }
  }

  const resolvedScope = {
    storageProvider: scopeStorageProvider,
    storeNamespace: scopeStoreNamespace,
  }

  // Complete-for-store requires clean pagination, no prefix filter, and unambiguous scope
  const providerScanComplete = rawListingCompleted && !isPrefixLimited && !scopeAmbiguous
  const providerInventoryScope: 'complete-for-store' | 'prefix-limited' | 'incomplete' | 'ambiguous' =
    providerScanComplete
      ? 'complete-for-store'
      : scopeAmbiguous
        ? 'ambiguous'
        : rawListingCompleted && isPrefixLimited
          ? 'prefix-limited'
          : 'incomplete'

  if (isPrefixLimited && rawListingCompleted && !providerError) {
    providerError = `Prefix-limited listing ("${normalizedPrefix}") is not a complete store inventory; orphan, missing-object, and full initialization mutations are disabled.`
  }

  const inventoryScope: InventoryScopeSummary = {
    storageProvider: scopeStorageProvider,
    storeNamespace: scopeStoreNamespace,
    prefix: normalizedPrefix,
    paginationComplete: rawListingCompleted,
    completeForScope: providerScanComplete,
  }

  // 5. Before-audit (strictly read-only)
  const beforeAudit: RegistryAuditResult | null = registryReady
    ? await auditRegistryAgainstExpected(options.db, appRefs, existingParents, env, resolvedScope)
    : null
  const beforeCounts: RegistrySnapshotCounts = beforeAudit ? beforeAudit.counts : { ...EMPTY_SNAPSHOT_COUNTS }

  // 6. Optional explicit `initialize` mode (transactional, store-scoped, idempotent, zero writes when unchanged)
  if (mode === 'initialize' && registryReady && providerScanComplete) {
    await options.db.transaction(async (tx) => {
      const txAvailability = await checkMediaRegistryAvailability(tx, env, { fullSchemaCheck: true })
      if (!txAvailability.available) return

      const txSnapshot = await discoverApplicationMediaSnapshot(tx, env, now)
      appRefs = txSnapshot.references
      existingParents = txSnapshot.existingParents

      // 6a. Register/update all discovered in-scope provider objects idempotently
      const assetIdByIdentityKey = new Map<string, string>()
      for (const [identityKey, entry] of providerObjects.entries()) {
        if (!matchesInventoryScope(entry.identity, resolvedScope)) continue
        const reg = await registerMediaAsset(
          tx,
          {
            url: entry.head.publicUrl,
            storageProvider: entry.identity.storageProvider,
            storeNamespace: entry.identity.storeNamespace,
            objectKey: entry.identity.objectKey,
            contentType: entry.head.contentType,
            sizeBytes: entry.head.sizeBytes,
            sha256: entry.head.sha256,
            verificationStatus: entry.head.sha256 ? 'VERIFIED' : 'UNVERIFIED',
            allowOwnershipRestoration: Boolean(options.allowOwnershipRestoration),
            env,
          },
          clock,
        )
        if (reg) {
          assetIdByIdentityKey.set(identityKey, reg.id)
          if (reg.action === 'inserted') {
            writes.assetsInserted += 1
            writes.totalMutatingStatements += 1
          } else if (reg.action === 'updated') {
            writes.assetsUpdated += 1
            writes.totalMutatingStatements += 1
          } else {
            writes.assetsUnchanged += 1
          }
        }
      }

      // 6b. Build expected reference set STRICTLY for in-scope tracked references (protecting out-of-scope stores
      // and preserving historical relationships across custom-storage ownership loss — F311-03).
      const preExistingAssetsInTx = await tx.select().from(mediaAssets)
      const existingCustomByNsKey = new Map<string, typeof mediaAssets.$inferSelect>()
      for (const existingAsset of preExistingAssetsInTx) {
        if (existingAsset.storageProvider === 'configured-media' || existingAsset.storageProvider === 'external') {
          existingCustomByNsKey.set(`${existingAsset.storeNamespace}::${existingAsset.objectKey}`, existingAsset)
        }
      }

      const expectedRefMap = new Map<
        string,
        {
          mediaAssetId: string
          entityType: MediaEntityType
          entityId: string
          fieldName: string
          locale: string
          referenceKind: MediaReferenceKind
        }
      >()

      for (const ref of appRefs) {
        if (!matchesInventoryScope(ref.identity, resolvedScope)) {
          continue
        }
        let assetId = assetIdByIdentityKey.get(ref.identity.identityKey)
        if (ref.identity.classification === 'EXTERNAL_PROVIDER') {
          const existingCustom = existingCustomByNsKey.get(
            `${ref.identity.storeNamespace}::${ref.identity.objectKey}`,
          )
          if (!existingCustom) continue
          assetId = existingCustom.id
          assetIdByIdentityKey.set(ref.identity.identityKey, assetId)
        } else if (
          ref.identity.classification !== 'MANAGED_STORAGE'
          && ref.identity.classification !== 'UNKNOWN_REQUIRES_REVIEW'
        ) {
          continue
        }

        if (!assetId) {
          const reg = await registerMediaAsset(
            tx,
            {
              url: ref.identity.canonicalUrl,
              storageProvider: ref.identity.storageProvider,
              storeNamespace: ref.identity.storeNamespace,
              objectKey: ref.identity.objectKey,
              allowOwnershipRestoration: Boolean(options.allowOwnershipRestoration),
              env,
            },
            clock,
          )
          if (!reg) continue
          assetId = reg.id
          assetIdByIdentityKey.set(ref.identity.identityKey, assetId)
          if (reg.action === 'inserted') {
            writes.assetsInserted += 1
            writes.totalMutatingStatements += 1
          } else if (reg.action === 'updated') {
            writes.assetsUpdated += 1
            writes.totalMutatingStatements += 1
          } else {
            writes.assetsUnchanged += 1
          }
        }

        const key = `${assetId}::${ref.entityType}::${ref.entityId}::${ref.fieldName}::${ref.locale}`
        expectedRefMap.set(key, {
          mediaAssetId: assetId,
          entityType: ref.entityType,
          entityId: ref.entityId,
          fieldName: ref.fieldName,
          locale: ref.locale,
          referenceKind: ref.referenceKind,
        })
      }

      // 6c. Identify all in-scope existing assets so out-of-scope assets/refs are NEVER touched
      const allAssetsInTx = await tx.select().from(mediaAssets)
      const inScopeAssetIds = new Set<string>()
      const inScopeAssets: Array<typeof mediaAssets.$inferSelect> = []
      for (const asset of allAssetsInTx) {
        if (matchesInventoryScope(asset, resolvedScope)) {
          inScopeAssetIds.add(asset.id)
          inScopeAssets.push(asset)
        }
      }

      // 6d. Diff exact expected vs actual media_references ONLY for in-scope assets
      const currentRefs = await tx.select().from(mediaReferences)
      const currentInScopeRefMap = new Map<string, typeof mediaReferences.$inferSelect>()
      for (const r of currentRefs) {
        if (!inScopeAssetIds.has(r.mediaAssetId)) continue
        const key = `${r.mediaAssetId}::${r.entityType}::${r.entityId}::${r.fieldName}::${r.locale}`
        currentInScopeRefMap.set(key, r)
      }

      const refIdsToDelete: string[] = []
      const detachedAssetIds = new Set<string>()
      for (const [key, current] of currentInScopeRefMap.entries()) {
        if (!expectedRefMap.has(key)) {
          refIdsToDelete.push(current.id)
          detachedAssetIds.add(current.mediaAssetId)
        }
      }

      if (refIdsToDelete.length > 0) {
        await tx.delete(mediaReferences).where(inArray(mediaReferences.id, refIdsToDelete))
        writes.referencesDeleted += refIdsToDelete.length
        writes.totalMutatingStatements += 1
      }

      const referencedInScopeAssetIds = new Set<string>()
      for (const [key, expected] of expectedRefMap.entries()) {
        referencedInScopeAssetIds.add(expected.mediaAssetId)
        const current = currentInScopeRefMap.get(key)
        if (!current) {
          await tx.insert(mediaReferences).values({
            id: `mref-${nanoid(10)}`,
            mediaAssetId: expected.mediaAssetId,
            entityType: expected.entityType,
            entityId: expected.entityId,
            fieldName: expected.fieldName,
            locale: expected.locale,
            referenceKind: expected.referenceKind,
            createdAt: now,
            updatedAt: now,
          })
          writes.referencesInserted += 1
          writes.totalMutatingStatements += 1
        } else if (current.referenceKind !== expected.referenceKind) {
          await tx
            .update(mediaReferences)
            .set({
              referenceKind: expected.referenceKind,
              updatedAt: now,
            })
            .where(eq(mediaReferences.id, current.id))
          writes.referencesUpdated += 1
          writes.totalMutatingStatements += 1
        } else {
          writes.referencesUnchanged += 1
        }
      }

      // 6e. Reconcile ownership drift & lifecycle status ONLY for in-scope assets (zero no-op writes!)
      const refreshedInScopeAssets = inScopeAssetIds.size > 0
        ? await tx.select().from(mediaAssets).where(inArray(mediaAssets.id, [...inScopeAssetIds]))
        : []

      for (const asset of refreshedInScopeAssets) {
        const resolvedNow = resolveMediaIdentity(asset.canonicalUrl, env)
        const manualProtected = isManualAdminProtection(asset)
        const autoProtected = isAutomaticOwnershipProtection(asset)
        const hasRefs = referencedInScopeAssetIds.has(asset.id)

        // Check R31-04 / F311-03 ownership classification drift (including custom storage providers)
        let nextClassification = asset.classification
        let nextStorageProvider = asset.storageProvider
        let nextIsProtected = Boolean(asset.isProtected)
        let nextProtectionReason = asset.protectionReason
        let forceLifecycleCheck = false

        if (
          asset.classification === 'MANAGED_STORAGE'
          && (resolvedNow?.classification === 'UNKNOWN_REQUIRES_REVIEW' || resolvedNow?.classification === 'EXTERNAL_PROVIDER')
        ) {
          // Ownership lost -> always tighten immediately to protect from managed retention
          nextClassification = resolvedNow.classification
          nextIsProtected = true
          if (!manualProtected) {
            const defaultReason = resolvedNow.classification === 'EXTERNAL_PROVIDER'
              ? 'Custom storage ownership lost'
              : 'Ambiguous ownership'
            nextProtectionReason = `${AUTO_OWNERSHIP_PROTECTION_PREFIX}${resolvedNow.reason || defaultReason}`
          }
          forceLifecycleCheck = true
        } else if (
          (asset.classification === 'UNKNOWN_REQUIRES_REVIEW' || asset.classification === 'EXTERNAL_PROVIDER')
          && resolvedNow?.classification === 'MANAGED_STORAGE'
          && options.allowOwnershipRestoration === true
        ) {
          // Deliberate ownership restoration -> never remove manual admin protection
          nextClassification = 'MANAGED_STORAGE'
          if (asset.storageProvider === 'external' && resolvedNow.storageProvider === 'configured-media') {
            const existingConfigured = refreshedInScopeAssets.some(
              (other) =>
                other.id !== asset.id
                && other.storageProvider === 'configured-media'
                && other.storeNamespace === asset.storeNamespace
                && other.objectKey === asset.objectKey,
            )
            if (!existingConfigured) {
              nextStorageProvider = 'configured-media'
            }
          }
          if (autoProtected) {
            nextIsProtected = false
            nextProtectionReason = null
          }
          forceLifecycleCheck = true
        }

        if (
          nextClassification !== asset.classification
          || nextStorageProvider !== asset.storageProvider
          || nextIsProtected !== Boolean(asset.isProtected)
          || nextProtectionReason !== asset.protectionReason
        ) {
          const nextLifecycle: MediaLifecycleStatus = manualProtected
            ? 'PROTECTED'
            : (nextClassification === 'UNKNOWN_REQUIRES_REVIEW' || nextClassification === 'EXTERNAL_PROVIDER')
              ? 'REQUIRES_REVIEW'
              : hasRefs
                ? 'ACTIVE'
                : asset.verificationStatus === 'VERIFIED'
                  ? 'PENDING_ATTACHMENT'
                  : 'UPLOADED_UNVERIFIED'

          await tx
            .update(mediaAssets)
            .set({
              storageProvider: nextStorageProvider,
              classification: nextClassification,
              isProtected: nextIsProtected,
              protectionReason: nextProtectionReason,
              lifecycleStatus: nextLifecycle,
              unreferencedSince: null,
              retentionEligibleAt: null,
              updatedAt: now,
            })
            .where(eq(mediaAssets.id, asset.id))
          writes.assetsUpdated += 1
          writes.totalMutatingStatements += 1
          continue
        }

        if (hasRefs) {
          const nextStatus: MediaLifecycleStatus = manualProtected
            ? 'PROTECTED'
            : (asset.classification === 'UNKNOWN_REQUIRES_REVIEW' || asset.classification === 'EXTERNAL_PROVIDER')
              ? 'REQUIRES_REVIEW'
              : asset.isProtected
                ? 'PROTECTED'
                : 'ACTIVE'
          if (
            asset.lifecycleStatus !== nextStatus
            || asset.unreferencedSince !== null
            || asset.retentionEligibleAt !== null
          ) {
            await tx
              .update(mediaAssets)
              .set({
                lifecycleStatus: nextStatus,
                unreferencedSince: null,
                retentionEligibleAt: null,
                updatedAt: now,
              })
              .where(eq(mediaAssets.id, asset.id))
            writes.assetsUpdated += 1
            writes.totalMutatingStatements += 1
          }
        } else if (
          forceLifecycleCheck
          || detachedAssetIds.has(asset.id)
          || asset.lifecycleStatus === 'ACTIVE'
          || (manualProtected && asset.lifecycleStatus !== 'PROTECTED')
        ) {
          const mutated = await updateAssetStatusFromLiveReferences(tx, asset.id, now)
          if (mutated) {
            writes.assetsUpdated += 1
            writes.totalMutatingStatements += 1
          }
        }
      }

      if (options.afterInitializeWritesHook) {
        await options.afterInitializeWritesHook(tx)
      }
    })
  }

  // 7. Post-state audit (reuse beforeAudit in dry-run for 0 extra queries)
  const afterAudit: RegistryAuditResult | null =
    mode === 'initialize' && registryReady && providerScanComplete
      ? await auditRegistryAgainstExpected(options.db, appRefs, existingParents, env, resolvedScope)
      : beforeAudit
  const afterCounts: RegistrySnapshotCounts = afterAudit ? afterAudit.counts : { ...EMPTY_SNAPSHOT_COUNTS }
  const registeredByKey = afterAudit ? afterAudit.registeredByKey : new Map<string, typeof mediaAssets.$inferSelect>()
  const registeredCustomByNsKey = new Map<string, typeof mediaAssets.$inferSelect>()
  for (const asset of registeredByKey.values()) {
    if (asset.storageProvider === 'configured-media' || asset.storageProvider === 'external') {
      registeredCustomByNsKey.set(`${asset.storeNamespace}::${asset.objectKey}`, asset)
    }
  }
  const findRegisteredAsset = (key: string, identity: ResolvedMediaIdentity) => {
    const direct = registeredByKey.get(key)
    if (direct) return direct
    if (identity.storageProvider === 'configured-media' || identity.storageProvider === 'external') {
      return registeredCustomByNsKey.get(`${identity.storeNamespace}::${identity.objectKey}`)
    }
    return undefined
  }

  // 8. Index application-wide references by classification and partition by inventory scope (R31-03 / F311-02)
  // Genuine application usage is tracked INDEPENDENTLY of ownership classification so referenced
  // objects with UNKNOWN_REQUIRES_REVIEW or drifted ownership NEVER appear as unreferenced cleanup candidates.
  const managedRefsByKey = new Map<string, DiscoveredAppReference[]>()
  const inScopeManagedRefsByKey = new Map<string, DiscoveredAppReference[]>()
  const inScopeReferencedAnyByKey = new Map<string, DiscoveredAppReference[]>()
  const inScopeReferencedAnyByNsKey = new Set<string>()
  const inScopeReferencedUnknownKeysSet = new Set<string>()
  const outOfScopeManagedRefsByKey = new Map<string, DiscoveredAppReference[]>()
  const staticRefs: DiscoveredAppReference[] = []
  const externalRefs: DiscoveredAppReference[] = []
  const unknownRefs: DiscoveredAppReference[] = []

  for (const ref of appRefs) {
    const cls: MediaClassification = ref.identity.classification
    const inScope = matchesInventoryScope(ref.identity, resolvedScope)
    if (inScope) {
      const anyList = inScopeReferencedAnyByKey.get(ref.identity.identityKey) || []
      anyList.push(ref)
      inScopeReferencedAnyByKey.set(ref.identity.identityKey, anyList)
      inScopeReferencedAnyByNsKey.add(`${ref.identity.storeNamespace}::${ref.identity.objectKey}`)
    }

    if (cls === 'MANAGED_STORAGE') {
      const list = managedRefsByKey.get(ref.identity.identityKey) || []
      list.push(ref)
      managedRefsByKey.set(ref.identity.identityKey, list)

      if (inScope) {
        const inList = inScopeManagedRefsByKey.get(ref.identity.identityKey) || []
        inList.push(ref)
        inScopeManagedRefsByKey.set(ref.identity.identityKey, inList)
      } else {
        const outList = outOfScopeManagedRefsByKey.get(ref.identity.identityKey) || []
        outList.push(ref)
        outOfScopeManagedRefsByKey.set(ref.identity.identityKey, outList)
      }
    } else if (cls === 'APPLICATION_STATIC') {
      staticRefs.push(ref)
    } else if (cls === 'EXTERNAL_PROVIDER') {
      externalRefs.push(ref)
      if (inScope) {
        inScopeReferencedUnknownKeysSet.add(ref.identity.identityKey)
      }
    } else {
      unknownRefs.push(ref)
      if (inScope) {
        inScopeReferencedUnknownKeysSet.add(ref.identity.identityKey)
      }
    }
  }

  // 9. Compare provider vs IN-SCOPE references ONLY when providerScanComplete (R31-03 / F311-02)
  const referencedManagedKeys = [...managedRefsByKey.keys()]
  const inScopeReferencedManagedKeys = [...inScopeManagedRefsByKey.keys()]
  const inScopeReferencedUnknownKeys = [...inScopeReferencedUnknownKeysSet]
  const outOfScopeReferencedManagedKeys = [...outOfScopeManagedRefsByKey.keys()]
  const unreferencedProviderKeys: string[] = []
  const unreferencedUnknownProviderKeys: string[] = []
  const missingReferencedKeys: string[] = []
  const unregisteredProviderKeys: string[] = []

  if (providerScanComplete) {
    for (const key of inScopeManagedRefsByKey.keys()) {
      if (!providerObjects.has(key)) {
        missingReferencedKeys.push(key)
      }
    }

    for (const [key, entry] of providerObjects.entries()) {
      if (!matchesInventoryScope(entry.identity, resolvedScope)) continue
      const nsKey = `${entry.identity.storeNamespace}::${entry.identity.objectKey}`
      const hasAnyGenuineUsage =
        inScopeManagedRefsByKey.has(key)
        || inScopeReferencedAnyByKey.has(key)
        || inScopeReferencedAnyByNsKey.has(nsKey)

      if (!hasAnyGenuineUsage) {
        if (entry.identity.classification === 'MANAGED_STORAGE') {
          unreferencedProviderKeys.push(key)
        } else {
          // Non-managed / ambiguous ownership objects are NEVER classified as ordinary cleanup candidates
          unreferencedUnknownProviderKeys.push(key)
        }
      }
      if (registryReady && !findRegisteredAsset(key, entry.identity)) {
        unregisteredProviderKeys.push(key)
      }
    }
  }

  // 10. Shared managed objects (application-wide, referenced by >1 distinct record/field/locale)
  const sharedManagedKeys: Array<{ identityKey: string; referenceCount: number; entities: string[] }> = []
  for (const [key, refs] of managedRefsByKey.entries()) {
    const uniqueEntities = [...new Set(refs.map((r) => `${r.entityType}:${r.entityId}:${r.fieldName}${r.locale ? `:${r.locale}` : ''}`))]
    if (uniqueEntities.length > 1) {
      sharedManagedKeys.push({
        identityKey: key,
        referenceCount: uniqueEntities.length,
        entities: uniqueEntities,
      })
    }
  }

  // 11. Binary duplicate grouping by SHA-256 (distinct object identities, no double-counting)
  const bySha = new Map<string, Array<{ identityKey: string; sizeBytes: number }>>()
  for (const [key, entry] of providerObjects.entries()) {
    const sha = entry.head.sha256 || findRegisteredAsset(key, entry.identity)?.sha256
    if (!sha) continue
    const list = bySha.get(sha) || []
    list.push({ identityKey: key, sizeBytes: entry.head.sizeBytes })
    bySha.set(sha, list)
  }
  const binaryDuplicates: BinaryDuplicateGroup[] = []
  for (const [sha256, entries] of bySha.entries()) {
    if (entries.length > 1) {
      const singleBytes = entries[0]?.sizeBytes ?? 0
      binaryDuplicates.push({
        sha256,
        objectIdentities: entries.map((e) => e.identityKey),
        objectCount: entries.length,
        singleObjectBytes: singleBytes,
        redundantBytesEstimate: singleBytes * (entries.length - 1),
      })
    }
  }

  // 12. Historical MIME vs extension mismatch detection (read-only, non-destructive)
  const mimeMismatches: MimeMismatchFinding[] = []
  for (const [key, entry] of providerObjects.entries()) {
    const ext = path.extname(entry.identity.objectKey).toLowerCase()
    const expectedMimes = EXPECTED_MIME_BY_EXT[ext]
    const declared = (entry.head.contentType || '').toLowerCase().split(';')[0]?.trim() || ''
    if (expectedMimes && declared && declared !== 'application/octet-stream' && !expectedMimes.includes(declared)) {
      mimeMismatches.push({
        identityKey: key,
        canonicalUrl: entry.identity.canonicalUrl,
        extension: ext,
        declaredContentType: declared,
        reason: `Extension ${ext} expects ${expectedMimes.join(' or ')}, provider reports ${declared}`,
      })
    }
  }

  return {
    mode,
    executedAt: now.toISOString(),
    providerScanComplete,
    providerInventoryScope,
    inventoryScope,
    providerError,
    databaseWritesPerformed: writes.totalMutatingStatements,
    writes,
    providerMutationsPerformed,
    beforeCounts,
    afterCounts,
    counts: {
      providerObjectsTotal: providerObjects.size,
      appReferencesTotal: appRefs.length,
      referencedManagedObjects: referencedManagedKeys.length,
      inScopeReferencedManagedObjects: inScopeReferencedManagedKeys.length,
      inScopeReferencedUnknownObjects: inScopeReferencedUnknownKeys.length,
      outOfScopeReferencedManagedObjects: outOfScopeReferencedManagedKeys.length,
      unreferencedProviderObjects: unreferencedProviderKeys.length,
      unreferencedUnknownProviderObjects: unreferencedUnknownProviderKeys.length,
      missingReferencedObjects: missingReferencedKeys.length,
      unregisteredProviderObjects: unregisteredProviderKeys.length,
      registeredAssetsCount: afterCounts.registeredAssetsCount,
      registeredReferencesCount: afterCounts.registeredReferencesCount,
      missingRegistryReferences: afterCounts.missingRegistryReferences,
      obsoleteRegistryReferences: afterCounts.obsoleteRegistryReferences,
      mismatchedReferenceKinds: afterCounts.mismatchedReferenceKinds,
      inconsistentLifecycleAssets: afterCounts.inconsistentLifecycleAssets,
      ownershipDriftAssets: afterCounts.ownershipDriftAssets,
      sharedManagedObjects: sharedManagedKeys.length,
      staticAppReferences: staticRefs.length,
      externalProviderReferences: externalRefs.length,
      unknownReviewReferences: unknownRefs.length,
      pendingUploads: afterCounts.pendingUploads,
      protectedAssets: afterCounts.protectedAssets,
      binaryDuplicateGroups: binaryDuplicates.length,
      mimeMismatches: mimeMismatches.length,
    },
    referencedManagedKeys: referencedManagedKeys.sort(),
    inScopeReferencedManagedKeys: inScopeReferencedManagedKeys.sort(),
    inScopeReferencedUnknownKeys: inScopeReferencedUnknownKeys.sort(),
    outOfScopeReferencedManagedKeys: outOfScopeReferencedManagedKeys.sort(),
    unreferencedProviderKeys: unreferencedProviderKeys.sort(),
    unreferencedUnknownProviderKeys: unreferencedUnknownProviderKeys.sort(),
    missingReferencedKeys: missingReferencedKeys.sort(),
    unregisteredProviderKeys: unregisteredProviderKeys.sort(),
    sharedManagedKeys,
    unknownReviewItems: unknownRefs.map((r) => ({
      rawUrl: r.rawUrl,
      entityType: r.entityType,
      entityId: r.entityId,
      fieldName: r.fieldName,
      reason: r.identity.reason,
    })),
    missingRegistryReferenceItems: afterAudit?.missingRegistryReferenceItems ?? [],
    obsoleteRegistryReferenceItems: afterAudit?.obsoleteRegistryReferenceItems ?? [],
    mismatchedReferenceKindItems: afterAudit?.mismatchedReferenceKindItems ?? [],
    ownershipDriftItems: afterAudit?.ownershipDriftItems ?? [],
    pendingAssetIds: afterAudit?.pendingAssetIds ?? [],
    protectedAssetIds: afterAudit?.protectedAssetIds ?? [],
    binaryDuplicates,
    mimeMismatches,
    registryInconsistencies: afterAudit?.registryInconsistencies ?? [],
  }
}
