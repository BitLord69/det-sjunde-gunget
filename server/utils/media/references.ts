import { and, eq, inArray, ne } from 'drizzle-orm'
import {
  admins,
  bandMembers,
  epkDocuments,
  fanSubmissions,
  galleryItems,
  gigs,
  mediaAssets,
  mediaReferences,
  newsPosts,
  siteSettings,
  songs,
  videos,
  voiceMemos,
} from '../../db/schema'
import {
  extractEmbeddedMediaUrls,
  resolveMediaIdentity,
  type MediaClassification,
  type ResolvedMediaIdentity,
} from './resolver'
import type {
  DrizzleExecutor,
  MediaEntityType,
  MediaReferenceKind,
  SyncFieldReferenceInput,
} from './registry'

export interface DiscoveredAppReference {
  entityType: MediaEntityType
  entityId: string
  fieldName: string
  locale: string
  referenceKind: MediaReferenceKind
  rawUrl: string
  identity: ResolvedMediaIdentity
}

export interface ApplicationMediaSnapshot {
  references: DiscoveredAppReference[]
  /** Set of `${entityType}::${entityId}` for every currently existing parent entity across all 11 tables */
  existingParents: Set<string>
}

export type MediaPublicationStatus =
  | 'published'
  | 'draft'
  | 'scheduled'
  | 'inactive'
  | 'pending'
  | 'rejected'
  | 'internal'

export type MediaUsageVerificationStatus =
  | 'verified'
  | 'missing_asset_record'
  | 'missing_registry_reference'
  | 'changed_or_cleared_field'
  | 'missing_parent'
  | 'unverified_or_unsupported'

export type MediaUsageRegistryStatus = 'present' | 'missing_asset_record' | 'not_found'

export type MediaAssetUsageState =
  | 'in_use_registered'
  | 'in_use_missing_asset_record'
  | 'in_use_missing_references'
  | 'unused_with_stale_references'
  | 'unused'

export interface MediaUsageLocation {
  referenceId: string | null
  mediaAssetId: string | null
  identityKey: string
  canonicalUrl: string
  entityType: MediaEntityType
  entityId: string
  fieldName: string
  locale: string
  referenceKind: MediaReferenceKind
  publicationStatus: MediaPublicationStatus
  entityLabel: string | null
  parentExists: boolean
  parentUpdatedAt: string | null
  isDirectReference: boolean
  /** True for embedded Markdown/HTML/JSON references requiring contextual replacement & preview */
  requiresContextualHandling: boolean
  verificationStatus: MediaUsageVerificationStatus
}

export interface MediaAssetUsageDiscovery {
  asset: {
    id: string
    identityKey: string
    canonicalUrl: string
    storageProvider: string
    storeNamespace: string
    objectKey: string
    sha256: string | null
    lifecycleStatus: string
    isProtected: boolean
  } | null
  /** Distinguishes registered assets from missing registry asset records and unresolvable IDs (F311-04) */
  registryStatus: MediaUsageRegistryStatus
  /** High-level classification separating missing asset records, missing/stale relationships, and unused assets (F311-04) */
  usageState: MediaAssetUsageState
  /** Resolved URL identity even when no media_assets registry row exists yet */
  resolvedIdentity: {
    identityKey: string
    canonicalUrl: string
    storageProvider: string
    storeNamespace: string
    objectKey: string
    classification: MediaClassification
  } | null
  /** Actionable verified current usage locations (backwards-compatible alias of `verifiedUsageLocations`) */
  usageLocations: MediaUsageLocation[]
  /** Verified genuine current usage (includes live references present in DB even if missing from registry) */
  verifiedUsageLocations: MediaUsageLocation[]
  /** Stale registry rows where the parent was deleted or the field was changed/cleared */
  staleRegistryReferences: MediaUsageLocation[]
  /** Genuine live application usage missing a corresponding media_references row */
  missingRegistryReferences: MediaUsageLocation[]
  /** Any registry rows whose entity type or field is unsupported/unverified */
  unverifiedUsageLocations: MediaUsageLocation[]
  verifiedUsageCount: number
  /** True ONLY when >1 verified genuine current usage location references this exact asset */
  isSharedAcrossMultipleLocations: boolean
  /**
   * Separate media assets that share the same SHA-256 checksum at distinct URLs/keys.
   * Exposed separately so future shared-photo replacement NEVER collapses separate identical-copy identities.
   */
  separateBinaryDuplicateAssetIds: string[]
}

const DIRECT_REFERENCE_FIELDS = new Set([
  'cover_image',
  'audio_url',
  'embed_url',
  'poster_url',
  'cover_image_url',
  'photo_url',
  'media_url',
  'file_url',
  'url',
  'thumbnail_url',
  'avatar_url',
])

// =========================================================================
// AUTHORITATIVE PER-ENTITY MEDIA SLOT BUILDERS
// Shared by BOTH ongoing route synchronization AND full-DB reconciliation
// so discovery and runtime sync can never drift apart.
// =========================================================================

export function buildSongMediaSlots(song: {
  id: string
  coverImage?: string | null
  audioUrl?: string | null
  embedUrl?: string | null
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'song',
      entityId: song.id,
      fieldName: 'cover_image',
      locale: '',
      referenceKind: 'direct',
      urls: [song.coverImage ?? null],
    },
    {
      entityType: 'song',
      entityId: song.id,
      fieldName: 'audio_url',
      locale: '',
      referenceKind: 'direct',
      urls: [song.audioUrl ?? null],
    },
    {
      entityType: 'song',
      entityId: song.id,
      fieldName: 'embed_url',
      locale: '',
      referenceKind: 'direct',
      urls: [song.embedUrl ?? null],
    },
  ]
}

export function buildGigMediaSlots(
  gig: {
    id: string
    posterUrl?: string | null
    notesSv?: string | null
    notesEn?: string | null
  },
  options: { includePoster?: boolean; includeNotes?: boolean } = {},
): SyncFieldReferenceInput[] {
  const includePoster = options.includePoster !== false
  const includeNotes = options.includeNotes !== false
  const slots: SyncFieldReferenceInput[] = []

  if (includePoster) {
    slots.push({
      entityType: 'gig',
      entityId: gig.id,
      fieldName: 'poster_url',
      locale: '',
      referenceKind: 'direct',
      urls: [gig.posterUrl ?? null],
    })
  }
  if (includeNotes) {
    slots.push(
      {
        entityType: 'gig',
        entityId: gig.id,
        fieldName: 'notes_sv',
        locale: 'sv',
        referenceKind: 'embedded',
        urls: extractEmbeddedMediaUrls(gig.notesSv),
      },
      {
        entityType: 'gig',
        entityId: gig.id,
        fieldName: 'notes_en',
        locale: 'en',
        referenceKind: 'embedded',
        urls: extractEmbeddedMediaUrls(gig.notesEn),
      },
    )
  }
  return slots
}

export function buildNewsPostMediaSlots(
  post: {
    id: string
    coverImageUrl?: string | null
    bodySv?: string | null
    bodyEn?: string | null
    publishedAt?: Date | null
  },
  now: Date = new Date(),
): SyncFieldReferenceInput[] {
  const isDraftOrUnpublished = !post.publishedAt || post.publishedAt.getTime() > now.getTime()
  return [
    {
      entityType: 'news_post',
      entityId: post.id,
      fieldName: 'cover_image_url',
      locale: '',
      referenceKind: isDraftOrUnpublished ? 'draft' : 'direct',
      urls: [post.coverImageUrl ?? null],
    },
    {
      entityType: 'news_post',
      entityId: post.id,
      fieldName: 'body_sv',
      locale: 'sv',
      referenceKind: isDraftOrUnpublished ? 'draft' : 'embedded',
      urls: extractEmbeddedMediaUrls(post.bodySv),
    },
    {
      entityType: 'news_post',
      entityId: post.id,
      fieldName: 'body_en',
      locale: 'en',
      referenceKind: isDraftOrUnpublished ? 'draft' : 'embedded',
      urls: extractEmbeddedMediaUrls(post.bodyEn),
    },
  ]
}

export function buildBandMemberMediaSlots(member: {
  id: string
  photoUrl?: string | null
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'band_member',
      entityId: member.id,
      fieldName: 'photo_url',
      locale: '',
      referenceKind: 'direct',
      urls: [member.photoUrl ?? null],
    },
  ]
}

export function buildGalleryItemMediaSlots(item: {
  id: string
  mediaUrl?: string | null
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'gallery_item',
      entityId: item.id,
      fieldName: 'media_url',
      locale: '',
      referenceKind: 'direct',
      urls: [item.mediaUrl ?? null],
    },
  ]
}

export function buildEpkDocumentMediaSlots(doc: {
  id: string
  fileUrl?: string | null
  isActive: boolean
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'epk_document',
      entityId: doc.id,
      fieldName: 'file_url',
      locale: '',
      referenceKind: doc.isActive ? 'direct' : 'unpublished',
      urls: [doc.fileUrl ?? null],
    },
  ]
}

export function buildVoiceMemoMediaSlots(memo: {
  id: string
  audioUrl?: string | null
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'voice_memo',
      entityId: memo.id,
      fieldName: 'audio_url',
      locale: '',
      referenceKind: 'direct',
      urls: [memo.audioUrl ?? null],
    },
  ]
}

export function buildFanSubmissionMediaSlots(sub: {
  id: string
  mediaUrl?: string | null
  status: string
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'fan_submission',
      entityId: sub.id,
      fieldName: 'media_url',
      locale: '',
      referenceKind: sub.status === 'approved' ? 'direct' : 'unpublished',
      urls: [sub.mediaUrl ?? null],
    },
  ]
}

export function buildVideoMediaSlots(video: {
  id: string
  url?: string | null
  thumbnailUrl?: string | null
  isActive: boolean
}): SyncFieldReferenceInput[] {
  const kind: MediaReferenceKind = video.isActive ? 'direct' : 'unpublished'
  return [
    {
      entityType: 'video',
      entityId: video.id,
      fieldName: 'url',
      locale: '',
      referenceKind: kind,
      urls: [video.url ?? null],
    },
    {
      entityType: 'video',
      entityId: video.id,
      fieldName: 'thumbnail_url',
      locale: '',
      referenceKind: kind,
      urls: [video.thumbnailUrl ?? null],
    },
  ]
}

export function buildSiteSettingMediaSlots(setting: {
  key: string
  value?: string | null
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'site_setting',
      entityId: setting.key,
      fieldName: 'value',
      locale: '',
      referenceKind: 'embedded',
      urls: extractEmbeddedMediaUrls(setting.value),
    },
  ]
}

export function buildAdminMediaSlots(admin: {
  id: string
  avatarUrl?: string | null
}): SyncFieldReferenceInput[] {
  return [
    {
      entityType: 'admin',
      entityId: admin.id,
      fieldName: 'avatar_url',
      locale: '',
      referenceKind: 'direct',
      urls: [admin.avatarUrl ?? null],
    },
  ]
}

/**
 * Discovers all media references AND existing parent entity IDs across all 11
 * authoritative application tables. Never reads `media_assets` or `media_references`
 * as application usage.
 */
export async function discoverApplicationMediaSnapshot(
  executor: DrizzleExecutor,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Promise<ApplicationMediaSnapshot> {
  const references: DiscoveredAppReference[] = []
  const existingParents = new Set<string>()

  const appendSlots = (slots: SyncFieldReferenceInput[]) => {
    for (const slot of slots) {
      const seenKeysInSlot = new Set<string>()
      for (const rawUrl of slot.urls) {
        const identity = resolveMediaIdentity(rawUrl, env)
        if (!identity) continue
        if (seenKeysInSlot.has(identity.identityKey)) continue
        seenKeysInSlot.add(identity.identityKey)
        references.push({
          entityType: slot.entityType,
          entityId: slot.entityId,
          fieldName: slot.fieldName,
          locale: slot.locale ?? '',
          referenceKind: slot.referenceKind ?? 'direct',
          rawUrl: rawUrl!.trim(),
          identity,
        })
      }
    }
  }

  // 1. Songs
  const songRows = await executor.select().from(songs)
  for (const s of songRows) {
    existingParents.add(`song::${s.id}`)
    appendSlots(buildSongMediaSlots(s))
  }

  // 2. Gigs
  const gigRows = await executor.select().from(gigs)
  for (const g of gigRows) {
    existingParents.add(`gig::${g.id}`)
    appendSlots(buildGigMediaSlots(g))
  }

  // 3. News posts (including drafts and scheduled posts)
  const newsRows = await executor.select().from(newsPosts)
  for (const n of newsRows) {
    existingParents.add(`news_post::${n.id}`)
    appendSlots(buildNewsPostMediaSlots(n, now))
  }

  // 4. Band members
  const memberRows = await executor.select().from(bandMembers)
  for (const m of memberRows) {
    existingParents.add(`band_member::${m.id}`)
    appendSlots(buildBandMemberMediaSlots(m))
  }

  // 5. Gallery items
  const galleryRows = await executor.select().from(galleryItems)
  for (const g of galleryRows) {
    existingParents.add(`gallery_item::${g.id}`)
    appendSlots(buildGalleryItemMediaSlots(g))
  }

  // 6. EPK documents
  const epkRows = await executor.select().from(epkDocuments)
  for (const e of epkRows) {
    existingParents.add(`epk_document::${e.id}`)
    appendSlots(buildEpkDocumentMediaSlots(e))
  }

  // 7. Voice memos
  const memoRows = await executor.select().from(voiceMemos)
  for (const v of memoRows) {
    existingParents.add(`voice_memo::${v.id}`)
    appendSlots(buildVoiceMemoMediaSlots(v))
  }

  // 8. Fan submissions (pending, approved, and rejected are all protected until explicitly deleted)
  const fanRows = await executor.select().from(fanSubmissions)
  for (const f of fanRows) {
    existingParents.add(`fan_submission::${f.id}`)
    appendSlots(buildFanSubmissionMediaSlots(f))
  }

  // 9. Videos
  const videoRows = await executor.select().from(videos)
  for (const v of videoRows) {
    existingParents.add(`video::${v.id}`)
    appendSlots(buildVideoMediaSlots(v))
  }

  // 10. Site settings
  const settingRows = await executor.select().from(siteSettings)
  for (const st of settingRows) {
    existingParents.add(`site_setting::${st.key}`)
    appendSlots(buildSiteSettingMediaSlots(st))
  }

  // 11. Admins avatars
  const adminRows = await executor.select({ id: admins.id, avatarUrl: admins.avatarUrl }).from(admins)
  for (const a of adminRows) {
    existingParents.add(`admin::${a.id}`)
    appendSlots(buildAdminMediaSlots(a))
  }

  return { references, existingParents }
}

const SUPPORTED_ENTITY_TYPES = new Set<string>([
  'song',
  'gig',
  'news_post',
  'band_member',
  'gallery_item',
  'epk_document',
  'voice_memo',
  'fan_submission',
  'site_setting',
  'video',
  'admin',
])

/**
 * Discovers AND independently verifies actual live usage locations for a specific media asset
 * (by `assetId` or URL) using the authoritative shared reference builders (R31-06).
 *
 * Distinguishes:
 * - Verified current usage (present in live content field)
 * - Stale registry relationships (deleted parent OR changed/cleared field)
 * - Missing registry relationships (genuine live content usage missing from media_references)
 * - Embedded references requiring contextual handling (`requiresContextualHandling: true`)
 * - Unverified or unsupported entity types
 *
 * Strictly read-only. Only verified genuine current usage contributes to `verifiedUsageCount`
 * and `isSharedAcrossMultipleLocations`. Never collapses separate identical-copy assets
 * (same SHA-256 at distinct URLs) or independently generated artwork into the same usage list.
 */
export async function discoverMediaAssetUsageLocations(
  executor: DrizzleExecutor,
  assetIdOrUrl: string,
  options: { now?: Date; env?: NodeJS.ProcessEnv; snapshot?: ApplicationMediaSnapshot } = {},
): Promise<MediaAssetUsageDiscovery> {
  const now = options.now ?? new Date()
  const env = options.env ?? process.env

  let assetRow: typeof mediaAssets.$inferSelect | undefined
  let resolvedInput: ResolvedMediaIdentity | null = null

  const byId = await executor
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.id, assetIdOrUrl))
    .limit(1)
  assetRow = byId[0]

  if (!assetRow) {
    const candidate = resolveMediaIdentity(assetIdOrUrl, env)
    if (candidate && candidate.storeNamespace !== 'malformed') {
      resolvedInput = candidate
      const byIdentity = await executor
        .select()
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.storageProvider, candidate.storageProvider),
            eq(mediaAssets.storeNamespace, candidate.storeNamespace),
            eq(mediaAssets.objectKey, candidate.objectKey),
          ),
        )
        .limit(1)
      assetRow = byIdentity[0]

      if (!assetRow && (candidate.storageProvider === 'external' || candidate.storageProvider === 'configured-media')) {
        const alternateProvider = candidate.storageProvider === 'external' ? 'configured-media' : 'external'
        const byAlternate = await executor
          .select()
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.storageProvider, alternateProvider),
              eq(mediaAssets.storeNamespace, candidate.storeNamespace),
              eq(mediaAssets.objectKey, candidate.objectKey),
            ),
          )
          .limit(1)
        assetRow = byAlternate[0]
      }
    }
  }

  // Unresolvable non-URL ID with no registry row -> genuinely not found
  if (!assetRow && !resolvedInput) {
    return {
      asset: null,
      registryStatus: 'not_found',
      usageState: 'unused',
      resolvedIdentity: null,
      usageLocations: [],
      verifiedUsageLocations: [],
      staleRegistryReferences: [],
      missingRegistryReferences: [],
      unverifiedUsageLocations: [],
      verifiedUsageCount: 0,
      isSharedAcrossMultipleLocations: false,
      separateBinaryDuplicateAssetIds: [],
    }
  }

  const identityKey = assetRow
    ? `${assetRow.storageProvider}::${assetRow.storeNamespace}::${assetRow.objectKey}`
    : resolvedInput!.identityKey
  const canonicalUrl = assetRow ? assetRow.canonicalUrl : resolvedInput!.canonicalUrl
  const targetStoreNamespace = assetRow ? assetRow.storeNamespace : resolvedInput!.storeNamespace
  const targetObjectKey = assetRow ? assetRow.objectKey : resolvedInput!.objectKey
  const targetStorageProvider = assetRow ? assetRow.storageProvider : resolvedInput!.storageProvider

  // 1. Read stored registry references for this asset (empty when registry asset record is absent)
  const refs = assetRow
    ? await executor
      .select()
      .from(mediaReferences)
      .where(eq(mediaReferences.mediaAssetId, assetRow.id))
    : []

  // 2. Independently discover actual live application references via authoritative shared builders (F311-04)
  // Only share within a single read phase. Never reuse a snapshot across writes.
  const liveSnapshot = options.snapshot ?? await discoverApplicationMediaSnapshot(executor, env, now)
  const liveBySlot = new Map<string, DiscoveredAppReference>()
  for (const liveRef of liveSnapshot.references) {
    const exactMatch = liveRef.identity.identityKey === identityKey
    const customStorageMatch =
      (targetStorageProvider === 'configured-media' || targetStorageProvider === 'external')
      && (liveRef.identity.storageProvider === 'configured-media' || liveRef.identity.storageProvider === 'external')
      && liveRef.identity.storeNamespace === targetStoreNamespace
      && liveRef.identity.objectKey === targetObjectKey
    if (!exactMatch && !customStorageMatch) continue
    const slotKey = `${liveRef.entityType}::${liveRef.entityId}::${liveRef.fieldName}::${liveRef.locale}`
    liveBySlot.set(slotKey, liveRef)
  }

  // 3. Separate binary duplicates (distinct asset IDs sharing the same SHA-256)
  let separateBinaryDuplicateAssetIds: string[] = []
  if (assetRow?.sha256) {
    const dupRows = await executor
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(and(eq(mediaAssets.sha256, assetRow.sha256), ne(mediaAssets.id, assetRow.id)))
    separateBinaryDuplicateAssetIds = dupRows.map((d) => d.id).sort()
  }

  // 4. Collect all parent IDs from both registry refs and live matches for batched metadata lookup
  const idsByType = new Map<MediaEntityType, Set<string>>()
  const collectId = (entityType: string, entityId: string) => {
    if (!SUPPORTED_ENTITY_TYPES.has(entityType)) return
    const t = entityType as MediaEntityType
    const set = idsByType.get(t) ?? new Set<string>()
    set.add(entityId)
    idsByType.set(t, set)
  }
  for (const ref of refs) collectId(ref.entityType, ref.entityId)
  for (const liveRef of liveBySlot.values()) collectId(liveRef.entityType, liveRef.entityId)

  const parentMeta = new Map<
    string,
    { label: string | null; publicationStatus: MediaPublicationStatus; updatedAt: string | null }
  >()
  const iso = (d: Date | null | undefined): string | null => (d instanceof Date ? d.toISOString() : null)

  const songIds = [...(idsByType.get('song') ?? [])]
  if (songIds.length > 0) {
    const rows = await executor
      .select({ id: songs.id, title: songs.title, updatedAt: songs.updatedAt })
      .from(songs)
      .where(inArray(songs.id, songIds))
    for (const r of rows) {
      parentMeta.set(`song::${r.id}`, { label: r.title, publicationStatus: 'published', updatedAt: iso(r.updatedAt) })
    }
  }

  const gigIds = [...(idsByType.get('gig') ?? [])]
  if (gigIds.length > 0) {
    const rows = await executor
      .select({ id: gigs.id, venue: gigs.venue, city: gigs.city, updatedAt: gigs.updatedAt })
      .from(gigs)
      .where(inArray(gigs.id, gigIds))
    for (const r of rows) {
      parentMeta.set(`gig::${r.id}`, {
        label: `${r.venue}, ${r.city}`,
        publicationStatus: 'published',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const newsIds = [...(idsByType.get('news_post') ?? [])]
  if (newsIds.length > 0) {
    const rows = await executor
      .select({
        id: newsPosts.id,
        titleSv: newsPosts.titleSv,
        publishedAt: newsPosts.publishedAt,
        updatedAt: newsPosts.updatedAt,
      })
      .from(newsPosts)
      .where(inArray(newsPosts.id, newsIds))
    for (const r of rows) {
      const pubStatus: MediaPublicationStatus = !r.publishedAt
        ? 'draft'
        : r.publishedAt.getTime() > now.getTime()
          ? 'scheduled'
          : 'published'
      parentMeta.set(`news_post::${r.id}`, {
        label: r.titleSv,
        publicationStatus: pubStatus,
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const memberIds = [...(idsByType.get('band_member') ?? [])]
  if (memberIds.length > 0) {
    const rows = await executor
      .select({ id: bandMembers.id, name: bandMembers.name, updatedAt: bandMembers.updatedAt })
      .from(bandMembers)
      .where(inArray(bandMembers.id, memberIds))
    for (const r of rows) {
      parentMeta.set(`band_member::${r.id}`, {
        label: r.name,
        publicationStatus: 'published',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const galleryIds = [...(idsByType.get('gallery_item') ?? [])]
  if (galleryIds.length > 0) {
    const rows = await executor
      .select({
        id: galleryItems.id,
        captionSv: galleryItems.captionSv,
        altTextSv: galleryItems.altTextSv,
        updatedAt: galleryItems.updatedAt,
      })
      .from(galleryItems)
      .where(inArray(galleryItems.id, galleryIds))
    for (const r of rows) {
      parentMeta.set(`gallery_item::${r.id}`, {
        label: r.captionSv || r.altTextSv,
        publicationStatus: 'published',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const epkIds = [...(idsByType.get('epk_document') ?? [])]
  if (epkIds.length > 0) {
    const rows = await executor
      .select({
        id: epkDocuments.id,
        titleSv: epkDocuments.titleSv,
        isActive: epkDocuments.isActive,
        updatedAt: epkDocuments.updatedAt,
      })
      .from(epkDocuments)
      .where(inArray(epkDocuments.id, epkIds))
    for (const r of rows) {
      parentMeta.set(`epk_document::${r.id}`, {
        label: r.titleSv,
        publicationStatus: r.isActive ? 'published' : 'inactive',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const memoIds = [...(idsByType.get('voice_memo') ?? [])]
  if (memoIds.length > 0) {
    const rows = await executor
      .select({ id: voiceMemos.id, title: voiceMemos.title, updatedAt: voiceMemos.updatedAt })
      .from(voiceMemos)
      .where(inArray(voiceMemos.id, memoIds))
    for (const r of rows) {
      parentMeta.set(`voice_memo::${r.id}`, {
        label: r.title,
        publicationStatus: 'internal',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const fanIds = [...(idsByType.get('fan_submission') ?? [])]
  if (fanIds.length > 0) {
    const rows = await executor
      .select({
        id: fanSubmissions.id,
        caption: fanSubmissions.caption,
        status: fanSubmissions.status,
        updatedAt: fanSubmissions.updatedAt,
      })
      .from(fanSubmissions)
      .where(inArray(fanSubmissions.id, fanIds))
    for (const r of rows) {
      const pubStatus: MediaPublicationStatus =
        r.status === 'approved' ? 'published' : r.status === 'rejected' ? 'rejected' : 'pending'
      parentMeta.set(`fan_submission::${r.id}`, {
        label: r.caption || `Fan submission ${r.id}`,
        publicationStatus: pubStatus,
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const videoIds = [...(idsByType.get('video') ?? [])]
  if (videoIds.length > 0) {
    const rows = await executor
      .select({ id: videos.id, title: videos.title, isActive: videos.isActive, updatedAt: videos.updatedAt })
      .from(videos)
      .where(inArray(videos.id, videoIds))
    for (const r of rows) {
      parentMeta.set(`video::${r.id}`, {
        label: r.title,
        publicationStatus: r.isActive ? 'published' : 'inactive',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const settingKeys = [...(idsByType.get('site_setting') ?? [])]
  if (settingKeys.length > 0) {
    const rows = await executor
      .select({ key: siteSettings.key, updatedAt: siteSettings.updatedAt })
      .from(siteSettings)
      .where(inArray(siteSettings.key, settingKeys))
    for (const r of rows) {
      parentMeta.set(`site_setting::${r.key}`, {
        label: r.key,
        publicationStatus: 'internal',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  const adminIds = [...(idsByType.get('admin') ?? [])]
  if (adminIds.length > 0) {
    const rows = await executor
      .select({ id: admins.id, name: admins.name, updatedAt: admins.updatedAt })
      .from(admins)
      .where(inArray(admins.id, adminIds))
    for (const r of rows) {
      parentMeta.set(`admin::${r.id}`, {
        label: r.name,
        publicationStatus: 'internal',
        updatedAt: iso(r.updatedAt),
      })
    }
  }

  // 5. Reconcile registry references against live verified content slots
  const verifiedUsageLocations: MediaUsageLocation[] = []
  const staleRegistryReferences: MediaUsageLocation[] = []
  const missingRegistryReferences: MediaUsageLocation[] = []
  const unverifiedUsageLocations: MediaUsageLocation[] = []

  const seenRegistrySlots = new Set<string>()
  const sortKey = (loc: MediaUsageLocation) =>
    `${loc.entityType}:${loc.entityId}:${loc.fieldName}:${loc.locale}`

  for (const ref of refs) {
    const slotKey = `${ref.entityType}::${ref.entityId}::${ref.fieldName}::${ref.locale}`
    seenRegistrySlots.add(slotKey)

    if (!SUPPORTED_ENTITY_TYPES.has(ref.entityType)) {
      unverifiedUsageLocations.push({
        referenceId: ref.id,
        mediaAssetId: assetRow ? assetRow.id : null,
        identityKey,
        canonicalUrl,
        entityType: ref.entityType as MediaEntityType,
        entityId: ref.entityId,
        fieldName: ref.fieldName,
        locale: ref.locale,
        referenceKind: ref.referenceKind as MediaReferenceKind,
        publicationStatus: 'inactive',
        entityLabel: null,
        parentExists: false,
        parentUpdatedAt: null,
        isDirectReference: false,
        requiresContextualHandling: true,
        verificationStatus: 'unverified_or_unsupported',
      })
      continue
    }

    const parentKey = `${ref.entityType}::${ref.entityId}`
    const meta = parentMeta.get(parentKey)
    const liveMatch = liveBySlot.get(slotKey)
    const parentExists = liveSnapshot.existingParents.has(parentKey)
    const effectiveKind = (liveMatch?.referenceKind ?? ref.referenceKind) as MediaReferenceKind
    const isDirectReference = DIRECT_REFERENCE_FIELDS.has(ref.fieldName) && effectiveKind !== 'embedded'

    if (liveMatch && parentExists) {
      verifiedUsageLocations.push({
        referenceId: ref.id,
        mediaAssetId: assetRow ? assetRow.id : null,
        identityKey,
        canonicalUrl,
        entityType: ref.entityType as MediaEntityType,
        entityId: ref.entityId,
        fieldName: ref.fieldName,
        locale: ref.locale,
        referenceKind: effectiveKind,
        publicationStatus: meta?.publicationStatus ?? 'published',
        entityLabel: meta?.label ?? null,
        parentExists: true,
        parentUpdatedAt: meta?.updatedAt ?? null,
        isDirectReference,
        requiresContextualHandling: !isDirectReference,
        verificationStatus: 'verified',
      })
    } else if (!parentExists) {
      staleRegistryReferences.push({
        referenceId: ref.id,
        mediaAssetId: assetRow ? assetRow.id : null,
        identityKey,
        canonicalUrl,
        entityType: ref.entityType as MediaEntityType,
        entityId: ref.entityId,
        fieldName: ref.fieldName,
        locale: ref.locale,
        referenceKind: ref.referenceKind as MediaReferenceKind,
        publicationStatus: 'inactive',
        entityLabel: null,
        parentExists: false,
        parentUpdatedAt: null,
        isDirectReference,
        requiresContextualHandling: !isDirectReference,
        verificationStatus: 'missing_parent',
      })
    } else {
      staleRegistryReferences.push({
        referenceId: ref.id,
        mediaAssetId: assetRow ? assetRow.id : null,
        identityKey,
        canonicalUrl,
        entityType: ref.entityType as MediaEntityType,
        entityId: ref.entityId,
        fieldName: ref.fieldName,
        locale: ref.locale,
        referenceKind: ref.referenceKind as MediaReferenceKind,
        publicationStatus: meta?.publicationStatus ?? 'published',
        entityLabel: meta?.label ?? null,
        parentExists: true,
        parentUpdatedAt: meta?.updatedAt ?? null,
        isDirectReference,
        requiresContextualHandling: !isDirectReference,
        verificationStatus: 'changed_or_cleared_field',
      })
    }
  }

  // 6. Detect genuine live application usage missing from media_references (or missing media_assets entirely — F311-04)
  for (const [slotKey, liveRef] of liveBySlot.entries()) {
    if (seenRegistrySlots.has(slotKey)) continue
    const parentKey = `${liveRef.entityType}::${liveRef.entityId}`
    const meta = parentMeta.get(parentKey)
    const isDirectReference = DIRECT_REFERENCE_FIELDS.has(liveRef.fieldName) && liveRef.referenceKind !== 'embedded'
    const missingLoc: MediaUsageLocation = {
      referenceId: null,
      mediaAssetId: assetRow ? assetRow.id : null,
      identityKey,
      canonicalUrl,
      entityType: liveRef.entityType,
      entityId: liveRef.entityId,
      fieldName: liveRef.fieldName,
      locale: liveRef.locale,
      referenceKind: liveRef.referenceKind,
      publicationStatus: meta?.publicationStatus ?? 'published',
      entityLabel: meta?.label ?? null,
      parentExists: true,
      parentUpdatedAt: meta?.updatedAt ?? null,
      isDirectReference,
      requiresContextualHandling: !isDirectReference,
      verificationStatus: assetRow ? 'missing_registry_reference' : 'missing_asset_record',
    }
    missingRegistryReferences.push(missingLoc)
    verifiedUsageLocations.push(missingLoc)
  }

  verifiedUsageLocations.sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
  staleRegistryReferences.sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
  missingRegistryReferences.sort((a, b) => sortKey(a).localeCompare(sortKey(b)))
  unverifiedUsageLocations.sort((a, b) => sortKey(a).localeCompare(sortKey(b)))

  const registryStatus: MediaUsageRegistryStatus = assetRow ? 'present' : 'missing_asset_record'
  const usageState: MediaAssetUsageState = !assetRow
    ? (verifiedUsageLocations.length > 0 ? 'in_use_missing_asset_record' : 'unused')
    : verifiedUsageLocations.length > 0
      ? (missingRegistryReferences.length > 0 ? 'in_use_missing_references' : 'in_use_registered')
      : (staleRegistryReferences.length > 0 ? 'unused_with_stale_references' : 'unused')

  const resolvedNow = resolvedInput ?? resolveMediaIdentity(canonicalUrl, env)

  return {
    asset: assetRow
      ? {
          id: assetRow.id,
          identityKey,
          canonicalUrl: assetRow.canonicalUrl,
          storageProvider: assetRow.storageProvider,
          storeNamespace: assetRow.storeNamespace,
          objectKey: assetRow.objectKey,
          sha256: assetRow.sha256,
          lifecycleStatus: assetRow.lifecycleStatus,
          isProtected: Boolean(assetRow.isProtected),
        }
      : null,
    registryStatus,
    usageState,
    resolvedIdentity: resolvedNow
      ? {
          identityKey: resolvedNow.identityKey,
          canonicalUrl: resolvedNow.canonicalUrl,
          storageProvider: resolvedNow.storageProvider,
          storeNamespace: resolvedNow.storeNamespace,
          objectKey: resolvedNow.objectKey,
          classification: resolvedNow.classification,
        }
      : null,
    usageLocations: verifiedUsageLocations,
    verifiedUsageLocations,
    staleRegistryReferences,
    missingRegistryReferences,
    unverifiedUsageLocations,
    verifiedUsageCount: verifiedUsageLocations.length,
    isSharedAcrossMultipleLocations: verifiedUsageLocations.length > 1,
    separateBinaryDuplicateAssetIds,
  }
}
