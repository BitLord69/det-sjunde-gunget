import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { db as defaultDb } from '../db/client'
import {
  galleryItems,
  gigGalleryItems,
  gigs,
  gigVideos,
  videos,
} from '../db/schema'
import {
  ContentBadRequestError,
  ContentConflictError,
  ContentNotFoundError,
} from './media/contentTransactions'
import {
  computeNextUpdatedAt,
  parseExpectedUpdatedAtStrict,
} from './optimisticConcurrency'
import { maskExpiredVideoStats } from './youtubeStatsSync'

export interface LinkedGigSummary {
  id: string
  date: Date
  venue: string
  city: string
  status: string | null
}

export interface GigLinkedPhoto {
  id: string
  mediaUrl: string
  captionSv: string | null
  captionEn: string | null
  altTextSv: string
  altTextEn: string | null
  takenAt: Date | null
  subcategoryId: string | null
  sortOrder: number
}

export interface GigLinkedVideo {
  id: string
  youtubeId: string
  title: string
  description: string | null
  descriptionEn: string | null
  url: string
  thumbnailUrl: string | null
  publishedAt: Date | null
  categoryId: string | null
  isActive: boolean
  youtubeViewCount: number | null
  youtubeLikeCount: number | null
  youtubeCommentCount: number | null
  youtubeStatsSyncedAt: Date | null
  sortOrder: number
}

export interface GigMediaSummary {
  photoCount: number
  videoCount: number
  previewPhotos: GigLinkedPhoto[]
}

const PREVIEW_PHOTO_LIMIT = 3
const PHOTO_SUGGESTION_WINDOW_DAYS = 2
const VIDEO_SUGGESTION_WINDOW_DAYS = 7
const STOCKHOLM_TZ = 'Europe/Stockholm'

function toStockholmDayEpoch(value: Date | number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: STOCKHOLM_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = Number(parts.find((p) => p.type === 'year')?.value)
  const month = Number(parts.find((p) => p.type === 'month')?.value)
  const day = Number(parts.find((p) => p.type === 'day')?.value)
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
}

function dedupeStringIds(raw: unknown, fieldName: string): string[] {
  if (!Array.isArray(raw)) {
    throw new ContentBadRequestError(`Ogiltigt fält: ${fieldName} måste vara en lista.`)
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new ContentBadRequestError(`Ogiltigt ID i ${fieldName}.`)
    }
    const id = item.trim()
    if (!seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }
  return result
}

function requireExpectedUpdatedAt(raw: unknown): { timestampMs: number; date: Date } {
  const parsed = parseExpectedUpdatedAtStrict(raw)
  if (parsed.mode === 'omitted') {
    throw new ContentBadRequestError(
      'Versionsstämpel (expectedUpdatedAt) krävs för att uppdatera mediakopplingar. Ladda om sidan och försök igen.',
    )
  }
  return { timestampMs: parsed.timestampMs, date: parsed.date }
}

function symmetricDifference(a: Iterable<string>, b: Iterable<string>): string[] {
  const setA = new Set(a)
  const setB = new Set(b)
  const diff: string[] = []
  for (const id of setA) {
    if (!setB.has(id)) diff.push(id)
  }
  for (const id of setB) {
    if (!setA.has(id)) diff.push(id)
  }
  return diff
}

export async function getPublicGigMediaSummariesMap(
  dbInstance: typeof defaultDb,
): Promise<Map<string, GigMediaSummary>> {
  const summaryMap = new Map<string, GigMediaSummary>()

  const ensureEntry = (gigId: string): GigMediaSummary => {
    let entry = summaryMap.get(gigId)
    if (!entry) {
      entry = { photoCount: 0, videoCount: 0, previewPhotos: [] }
      summaryMap.set(gigId, entry)
    }
    return entry
  }

  const photoRows = await dbInstance
    .select({
      gigId: gigGalleryItems.gigId,
      sortOrder: gigGalleryItems.sortOrder,
      id: galleryItems.id,
      mediaUrl: galleryItems.mediaUrl,
      captionSv: galleryItems.captionSv,
      captionEn: galleryItems.captionEn,
      altTextSv: galleryItems.altTextSv,
      altTextEn: galleryItems.altTextEn,
      takenAt: galleryItems.takenAt,
      subcategoryId: galleryItems.subcategoryId,
    })
    .from(gigGalleryItems)
    .innerJoin(galleryItems, eq(gigGalleryItems.galleryItemId, galleryItems.id))
    .where(eq(galleryItems.category, 'photo'))
    .orderBy(asc(gigGalleryItems.sortOrder), asc(gigGalleryItems.createdAt))

  for (const row of photoRows) {
    const entry = ensureEntry(row.gigId)
    entry.photoCount += 1
    if (entry.previewPhotos.length < PREVIEW_PHOTO_LIMIT) {
      entry.previewPhotos.push({
        id: row.id,
        mediaUrl: row.mediaUrl,
        captionSv: row.captionSv,
        captionEn: row.captionEn,
        altTextSv: row.altTextSv,
        altTextEn: row.altTextEn,
        takenAt: row.takenAt,
        subcategoryId: row.subcategoryId,
        sortOrder: row.sortOrder,
      })
    }
  }

  const videoRows = await dbInstance
    .select({
      gigId: gigVideos.gigId,
    })
    .from(gigVideos)
    .innerJoin(videos, eq(gigVideos.videoId, videos.id))
    .where(eq(videos.isActive, true))

  for (const row of videoRows) {
    const entry = ensureEntry(row.gigId)
    entry.videoCount += 1
  }

  return summaryMap
}

export async function getPublicGigMedia(
  dbInstance: typeof defaultDb,
  gigId: string,
  nowMs = Date.now(),
): Promise<{ gigId: string; photos: GigLinkedPhoto[]; videos: GigLinkedVideo[] }> {
  const existingGig = await dbInstance
    .select({ id: gigs.id })
    .from(gigs)
    .where(eq(gigs.id, gigId))
    .limit(1)

  if (!existingGig[0]) {
    throw new ContentNotFoundError('Spelningen hittades inte.')
  }

  const photos = await dbInstance
    .select({
      id: galleryItems.id,
      mediaUrl: galleryItems.mediaUrl,
      captionSv: galleryItems.captionSv,
      captionEn: galleryItems.captionEn,
      altTextSv: galleryItems.altTextSv,
      altTextEn: galleryItems.altTextEn,
      takenAt: galleryItems.takenAt,
      subcategoryId: galleryItems.subcategoryId,
      sortOrder: gigGalleryItems.sortOrder,
    })
    .from(gigGalleryItems)
    .innerJoin(galleryItems, eq(gigGalleryItems.galleryItemId, galleryItems.id))
    .where(and(eq(gigGalleryItems.gigId, gigId), eq(galleryItems.category, 'photo')))
    .orderBy(asc(gigGalleryItems.sortOrder), asc(gigGalleryItems.createdAt))

  const rawVideos = await dbInstance
    .select({
      id: videos.id,
      youtubeId: videos.youtubeId,
      title: videos.title,
      description: videos.description,
      descriptionEn: videos.descriptionEn,
      url: videos.url,
      thumbnailUrl: videos.thumbnailUrl,
      publishedAt: videos.publishedAt,
      categoryId: videos.categoryId,
      isActive: videos.isActive,
      youtubeViewCount: videos.youtubeViewCount,
      youtubeLikeCount: videos.youtubeLikeCount,
      youtubeCommentCount: videos.youtubeCommentCount,
      youtubeStatsSyncedAt: videos.youtubeStatsSyncedAt,
      sortOrder: gigVideos.sortOrder,
    })
    .from(gigVideos)
    .innerJoin(videos, eq(gigVideos.videoId, videos.id))
    .where(and(eq(gigVideos.gigId, gigId), eq(videos.isActive, true)))
    .orderBy(asc(gigVideos.sortOrder), asc(gigVideos.createdAt))

  return {
    gigId,
    photos,
    videos: rawVideos.map((v) => maskExpiredVideoStats(v, nowMs)),
  }
}

export async function getAdminGigMedia(
  dbInstance: typeof defaultDb,
  gigId: string,
  nowMs = Date.now(),
): Promise<{
  gigId: string
  gigUpdatedAt: string
  photos: GigLinkedPhoto[]
  videos: GigLinkedVideo[]
  suggestions: {
    photos: Omit<GigLinkedPhoto, 'sortOrder'>[]
    videos: Omit<GigLinkedVideo, 'sortOrder'>[]
  }
}> {
  const existingGig = await dbInstance
    .select({ id: gigs.id, date: gigs.date, updatedAt: gigs.updatedAt })
    .from(gigs)
    .where(eq(gigs.id, gigId))
    .limit(1)

  if (!existingGig[0]) {
    throw new ContentNotFoundError('Spelningen hittades inte.')
  }

  const photos = await dbInstance
    .select({
      id: galleryItems.id,
      mediaUrl: galleryItems.mediaUrl,
      captionSv: galleryItems.captionSv,
      captionEn: galleryItems.captionEn,
      altTextSv: galleryItems.altTextSv,
      altTextEn: galleryItems.altTextEn,
      takenAt: galleryItems.takenAt,
      subcategoryId: galleryItems.subcategoryId,
      sortOrder: gigGalleryItems.sortOrder,
    })
    .from(gigGalleryItems)
    .innerJoin(galleryItems, eq(gigGalleryItems.galleryItemId, galleryItems.id))
    .where(eq(gigGalleryItems.gigId, gigId))
    .orderBy(asc(gigGalleryItems.sortOrder), asc(gigGalleryItems.createdAt))

  const rawVideos = await dbInstance
    .select({
      id: videos.id,
      youtubeId: videos.youtubeId,
      title: videos.title,
      description: videos.description,
      descriptionEn: videos.descriptionEn,
      url: videos.url,
      thumbnailUrl: videos.thumbnailUrl,
      publishedAt: videos.publishedAt,
      categoryId: videos.categoryId,
      isActive: videos.isActive,
      youtubeViewCount: videos.youtubeViewCount,
      youtubeLikeCount: videos.youtubeLikeCount,
      youtubeCommentCount: videos.youtubeCommentCount,
      youtubeStatsSyncedAt: videos.youtubeStatsSyncedAt,
      sortOrder: gigVideos.sortOrder,
    })
    .from(gigVideos)
    .innerJoin(videos, eq(gigVideos.videoId, videos.id))
    .where(eq(gigVideos.gigId, gigId))
    .orderBy(asc(gigVideos.sortOrder), asc(gigVideos.createdAt))

  const linkedPhotoIds = new Set(photos.map((p) => p.id))
  const linkedVideoIds = new Set(rawVideos.map((v) => v.id))
  const gigDay = toStockholmDayEpoch(existingGig[0].date)

  const suggestedPhotos: Omit<GigLinkedPhoto, 'sortOrder'>[] = []
  const suggestedVideos: Omit<GigLinkedVideo, 'sortOrder'>[] = []

  if (gigDay !== null) {
    const candidatePhotos = await dbInstance
      .select({
        id: galleryItems.id,
        mediaUrl: galleryItems.mediaUrl,
        captionSv: galleryItems.captionSv,
        captionEn: galleryItems.captionEn,
        altTextSv: galleryItems.altTextSv,
        altTextEn: galleryItems.altTextEn,
        takenAt: galleryItems.takenAt,
        subcategoryId: galleryItems.subcategoryId,
      })
      .from(galleryItems)
      .where(eq(galleryItems.category, 'photo'))
      .orderBy(desc(galleryItems.takenAt), desc(galleryItems.createdAt))

    for (const p of candidatePhotos) {
      if (linkedPhotoIds.has(p.id)) continue
      const photoDay = toStockholmDayEpoch(p.takenAt)
      if (photoDay !== null && Math.abs(photoDay - gigDay) <= PHOTO_SUGGESTION_WINDOW_DAYS) {
        suggestedPhotos.push(p)
        if (suggestedPhotos.length >= 12) break
      }
    }

    const candidateVideos = await dbInstance
      .select({
        id: videos.id,
        youtubeId: videos.youtubeId,
        title: videos.title,
        description: videos.description,
        descriptionEn: videos.descriptionEn,
        url: videos.url,
        thumbnailUrl: videos.thumbnailUrl,
        publishedAt: videos.publishedAt,
        categoryId: videos.categoryId,
        isActive: videos.isActive,
        youtubeViewCount: videos.youtubeViewCount,
        youtubeLikeCount: videos.youtubeLikeCount,
        youtubeCommentCount: videos.youtubeCommentCount,
        youtubeStatsSyncedAt: videos.youtubeStatsSyncedAt,
      })
      .from(videos)
      .orderBy(desc(videos.publishedAt), desc(videos.createdAt))

    for (const v of candidateVideos) {
      if (linkedVideoIds.has(v.id)) continue
      const videoDay = toStockholmDayEpoch(v.publishedAt)
      if (videoDay !== null && Math.abs(videoDay - gigDay) <= VIDEO_SUGGESTION_WINDOW_DAYS) {
        suggestedVideos.push(maskExpiredVideoStats(v, nowMs))
        if (suggestedVideos.length >= 6) break
      }
    }
  }

  return {
    gigId,
    gigUpdatedAt: new Date(existingGig[0].updatedAt).toISOString(),
    photos,
    videos: rawVideos.map((v) => maskExpiredVideoStats(v, nowMs)),
    suggestions: {
      photos: suggestedPhotos,
      videos: suggestedVideos,
    },
  }
}

export async function replaceGigMediaLinks(
  dbInstance: typeof defaultDb,
  input: {
    gigId: string
    galleryItemIds: unknown
    videoIds: unknown
    expectedUpdatedAt?: unknown
  },
  clock: () => Date = () => new Date(),
): Promise<{ gigId: string; photoCount: number; videoCount: number; updatedAt: Date }> {
  const photoIds = dedupeStringIds(input.galleryItemIds, 'galleryItemIds')
  const videoIds = dedupeStringIds(input.videoIds, 'videoIds')
  const expected = requireExpectedUpdatedAt(input.expectedUpdatedAt)
  let nextUpdatedAt = clock()

  await dbInstance.transaction(async (tx) => {
    const existingRows = await tx
      .select({ id: gigs.id, updatedAt: gigs.updatedAt })
      .from(gigs)
      .where(eq(gigs.id, input.gigId))
      .limit(1)

    const existing = existingRows[0]
    if (!existing) {
      throw new ContentNotFoundError('Spelningen hittades inte.')
    }

    const currentMs = new Date(existing.updatedAt).getTime()
    if (currentMs !== expected.timestampMs) {
      throw new ContentConflictError(
        'Spelningen har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        new Date(existing.updatedAt).toISOString(),
      )
    }

    if (photoIds.length > 0) {
      const validPhotos = await tx
        .select({ id: galleryItems.id, category: galleryItems.category })
        .from(galleryItems)
        .where(inArray(galleryItems.id, photoIds))
      const validPhotoIds = new Set(validPhotos.filter((p) => p.category === 'photo').map((p) => p.id))
      const invalid = photoIds.filter((id) => !validPhotoIds.has(id))
      if (invalid.length > 0) {
        throw new ContentBadRequestError('En eller flera valda bilder finns inte i fotogalleriet.')
      }
    }

    if (videoIds.length > 0) {
      const validVideos = await tx
        .select({ id: videos.id })
        .from(videos)
        .where(inArray(videos.id, videoIds))
      const validVideoIds = new Set(validVideos.map((v) => v.id))
      const invalid = videoIds.filter((id) => !validVideoIds.has(id))
      if (invalid.length > 0) {
        throw new ContentBadRequestError('En eller flera valda videor finns inte.')
      }
    }

    const existingPhotoLinks = await tx
      .select({ galleryItemId: gigGalleryItems.galleryItemId })
      .from(gigGalleryItems)
      .where(eq(gigGalleryItems.gigId, input.gigId))

    const existingVideoLinks = await tx
      .select({ videoId: gigVideos.videoId })
      .from(gigVideos)
      .where(eq(gigVideos.gigId, input.gigId))

    nextUpdatedAt = computeNextUpdatedAt(existing.updatedAt, clock().getTime())

    const updated = await tx
      .update(gigs)
      .set({ updatedAt: nextUpdatedAt })
      .where(and(eq(gigs.id, input.gigId), eq(gigs.updatedAt, expected.date)))
      .returning({ id: gigs.id })

    if (updated.length === 0) {
      throw new ContentConflictError(
        'Spelningen har ändrats av en annan administratör. Ladda om sidan och försök igen.',
      )
    }

    await tx.delete(gigGalleryItems).where(eq(gigGalleryItems.gigId, input.gigId))
    if (photoIds.length > 0) {
      await tx.insert(gigGalleryItems).values(
        photoIds.map((galleryItemId, idx) => ({
          id: `ggi-${nanoid(10)}`,
          gigId: input.gigId,
          galleryItemId,
          sortOrder: idx,
          createdAt: nextUpdatedAt,
        })),
      )
    }

    await tx.delete(gigVideos).where(eq(gigVideos.gigId, input.gigId))
    if (videoIds.length > 0) {
      await tx.insert(gigVideos).values(
        videoIds.map((videoId, idx) => ({
          id: `gv-${nanoid(10)}`,
          gigId: input.gigId,
          videoId,
          sortOrder: idx,
          createdAt: nextUpdatedAt,
        })),
      )
    }

    // Invalidate optimistic-concurrency tokens on every photo & video whose link membership changed
    const changedPhotoIds = symmetricDifference(
      existingPhotoLinks.map((l) => l.galleryItemId),
      photoIds,
    )
    if (changedPhotoIds.length > 0) {
      const photoRows = await tx
        .select({ id: galleryItems.id, updatedAt: galleryItems.updatedAt })
        .from(galleryItems)
        .where(inArray(galleryItems.id, changedPhotoIds))
      for (const row of photoRows) {
        await tx
          .update(galleryItems)
          .set({ updatedAt: computeNextUpdatedAt(row.updatedAt, nextUpdatedAt.getTime()) })
          .where(eq(galleryItems.id, row.id))
      }
    }

    const changedVideoIds = symmetricDifference(
      existingVideoLinks.map((l) => l.videoId),
      videoIds,
    )
    if (changedVideoIds.length > 0) {
      const videoRows = await tx
        .select({ id: videos.id, updatedAt: videos.updatedAt })
        .from(videos)
        .where(inArray(videos.id, changedVideoIds))
      for (const row of videoRows) {
        await tx
          .update(videos)
          .set({ updatedAt: computeNextUpdatedAt(row.updatedAt, nextUpdatedAt.getTime()) })
          .where(eq(videos.id, row.id))
      }
    }
  })

  return {
    gigId: input.gigId,
    photoCount: photoIds.length,
    videoCount: videoIds.length,
    updatedAt: nextUpdatedAt,
  }
}

export async function getLinkedGigsByGalleryItemMap(
  dbInstance: typeof defaultDb,
  galleryItemIds?: string[],
): Promise<Map<string, LinkedGigSummary[]>> {
  const map = new Map<string, LinkedGigSummary[]>()
  if (galleryItemIds && galleryItemIds.length === 0) return map

  const baseQuery = dbInstance
    .select({
      galleryItemId: gigGalleryItems.galleryItemId,
      id: gigs.id,
      date: gigs.date,
      venue: gigs.venue,
      city: gigs.city,
      status: gigs.status,
    })
    .from(gigGalleryItems)
    .innerJoin(gigs, eq(gigGalleryItems.gigId, gigs.id))

  const rows = galleryItemIds
    ? await baseQuery.where(inArray(gigGalleryItems.galleryItemId, galleryItemIds)).orderBy(desc(gigs.date))
    : await baseQuery.orderBy(desc(gigs.date))

  for (const row of rows) {
    const list = map.get(row.galleryItemId) ?? []
    list.push({
      id: row.id,
      date: row.date,
      venue: row.venue,
      city: row.city,
      status: row.status,
    })
    map.set(row.galleryItemId, list)
  }

  return map
}

export async function getLinkedGigsByVideoMap(
  dbInstance: typeof defaultDb,
  videoIds?: string[],
): Promise<Map<string, LinkedGigSummary[]>> {
  const map = new Map<string, LinkedGigSummary[]>()
  if (videoIds && videoIds.length === 0) return map

  const baseQuery = dbInstance
    .select({
      videoId: gigVideos.videoId,
      id: gigs.id,
      date: gigs.date,
      venue: gigs.venue,
      city: gigs.city,
      status: gigs.status,
    })
    .from(gigVideos)
    .innerJoin(gigs, eq(gigVideos.gigId, gigs.id))

  const rows = videoIds
    ? await baseQuery.where(inArray(gigVideos.videoId, videoIds)).orderBy(desc(gigs.date))
    : await baseQuery.orderBy(desc(gigs.date))

  for (const row of rows) {
    const list = map.get(row.videoId) ?? []
    list.push({
      id: row.id,
      date: row.date,
      venue: row.venue,
      city: row.city,
      status: row.status,
    })
    map.set(row.videoId, list)
  }

  return map
}

export async function replaceGalleryItemGigLinks(
  dbInstance: typeof defaultDb,
  input: {
    galleryItemId: string
    gigIds: unknown
    expectedUpdatedAt?: unknown
  },
  clock: () => Date = () => new Date(),
): Promise<{ galleryItemId: string; gigIds: string[]; updatedAt: Date }> {
  const targetGigIds = dedupeStringIds(input.gigIds, 'gigIds')
  const expected = requireExpectedUpdatedAt(input.expectedUpdatedAt)
  let nextUpdatedAt = clock()

  await dbInstance.transaction(async (tx) => {
    const itemRows = await tx
      .select({ id: galleryItems.id, category: galleryItems.category, updatedAt: galleryItems.updatedAt })
      .from(galleryItems)
      .where(eq(galleryItems.id, input.galleryItemId))
      .limit(1)

    const item = itemRows[0]
    if (!item) {
      throw new ContentNotFoundError('Bilden hittades inte.')
    }
    if (item.category !== 'photo') {
      throw new ContentBadRequestError('Endast galleribilder kan kopplas till spelningar.')
    }

    const currentMs = new Date(item.updatedAt).getTime()
    if (currentMs !== expected.timestampMs) {
      throw new ContentConflictError(
        'Bilden har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        new Date(item.updatedAt).toISOString(),
      )
    }

    if (targetGigIds.length > 0) {
      const validGigs = await tx
        .select({ id: gigs.id })
        .from(gigs)
        .where(inArray(gigs.id, targetGigIds))
      const validSet = new Set(validGigs.map((g) => g.id))
      if (targetGigIds.some((id) => !validSet.has(id))) {
        throw new ContentBadRequestError('En eller flera valda spelningar finns inte.')
      }
    }

    nextUpdatedAt = computeNextUpdatedAt(item.updatedAt, clock().getTime())
    const updated = await tx
      .update(galleryItems)
      .set({ updatedAt: nextUpdatedAt })
      .where(and(eq(galleryItems.id, input.galleryItemId), eq(galleryItems.updatedAt, expected.date)))
      .returning({ id: galleryItems.id })

    if (updated.length === 0) {
      throw new ContentConflictError(
        'Bilden har ändrats av en annan administratör. Ladda om sidan och försök igen.',
      )
    }

    const existingLinks = await tx
      .select({ id: gigGalleryItems.id, gigId: gigGalleryItems.gigId })
      .from(gigGalleryItems)
      .where(eq(gigGalleryItems.galleryItemId, input.galleryItemId))

    const existingGigSet = new Set(existingLinks.map((l) => l.gigId))
    const targetSet = new Set(targetGigIds)

    const removedLinks = existingLinks.filter((l) => !targetSet.has(l.gigId))
    const toRemove = removedLinks.map((l) => l.id)
    if (toRemove.length > 0) {
      await tx.delete(gigGalleryItems).where(inArray(gigGalleryItems.id, toRemove))
    }

    const toAdd = targetGigIds.filter((gid) => !existingGigSet.has(gid))
    for (const gid of toAdd) {
      const existingForGig = await tx
        .select({ sortOrder: gigGalleryItems.sortOrder })
        .from(gigGalleryItems)
        .where(eq(gigGalleryItems.gigId, gid))
      const nextSort = existingForGig.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1
      await tx.insert(gigGalleryItems).values({
        id: `ggi-${nanoid(10)}`,
        gigId: gid,
        galleryItemId: input.galleryItemId,
        sortOrder: nextSort,
        createdAt: nextUpdatedAt,
      })
    }

    // Invalidate optimistic-concurrency tokens on every affected gig (added & removed)
    const changedGigIds = Array.from(new Set([...removedLinks.map((l) => l.gigId), ...toAdd]))
    if (changedGigIds.length > 0) {
      const gigRows = await tx
        .select({ id: gigs.id, updatedAt: gigs.updatedAt })
        .from(gigs)
        .where(inArray(gigs.id, changedGigIds))
      for (const row of gigRows) {
        await tx
          .update(gigs)
          .set({ updatedAt: computeNextUpdatedAt(row.updatedAt, nextUpdatedAt.getTime()) })
          .where(eq(gigs.id, row.id))
      }
    }
  })

  return {
    galleryItemId: input.galleryItemId,
    gigIds: targetGigIds,
    updatedAt: nextUpdatedAt,
  }
}

export async function replaceVideoGigLinks(
  dbInstance: typeof defaultDb,
  input: {
    videoId: string
    gigIds: unknown
    expectedUpdatedAt?: unknown
  },
  clock: () => Date = () => new Date(),
): Promise<{ videoId: string; gigIds: string[]; updatedAt: Date }> {
  const targetGigIds = dedupeStringIds(input.gigIds, 'gigIds')
  const expected = requireExpectedUpdatedAt(input.expectedUpdatedAt)
  let nextUpdatedAt = clock()

  await dbInstance.transaction(async (tx) => {
    const videoRows = await tx
      .select({ id: videos.id, updatedAt: videos.updatedAt })
      .from(videos)
      .where(eq(videos.id, input.videoId))
      .limit(1)

    const video = videoRows[0]
    if (!video) {
      throw new ContentNotFoundError('Videon hittades inte.')
    }

    const currentMs = new Date(video.updatedAt).getTime()
    if (currentMs !== expected.timestampMs) {
      throw new ContentConflictError(
        'Videon har ändrats av en annan administratör. Ladda om sidan och försök igen.',
        new Date(video.updatedAt).toISOString(),
      )
    }

    if (targetGigIds.length > 0) {
      const validGigs = await tx
        .select({ id: gigs.id })
        .from(gigs)
        .where(inArray(gigs.id, targetGigIds))
      const validSet = new Set(validGigs.map((g) => g.id))
      if (targetGigIds.some((id) => !validSet.has(id))) {
        throw new ContentBadRequestError('En eller flera valda spelningar finns inte.')
      }
    }

    nextUpdatedAt = computeNextUpdatedAt(video.updatedAt, clock().getTime())
    const updated = await tx
      .update(videos)
      .set({ updatedAt: nextUpdatedAt })
      .where(and(eq(videos.id, input.videoId), eq(videos.updatedAt, expected.date)))
      .returning({ id: videos.id })

    if (updated.length === 0) {
      throw new ContentConflictError(
        'Videon har ändrats av en annan administratör. Ladda om sidan och försök igen.',
      )
    }

    const existingLinks = await tx
      .select({ id: gigVideos.id, gigId: gigVideos.gigId })
      .from(gigVideos)
      .where(eq(gigVideos.videoId, input.videoId))

    const existingGigSet = new Set(existingLinks.map((l) => l.gigId))
    const targetSet = new Set(targetGigIds)

    const removedLinks = existingLinks.filter((l) => !targetSet.has(l.gigId))
    const toRemove = removedLinks.map((l) => l.id)
    if (toRemove.length > 0) {
      await tx.delete(gigVideos).where(inArray(gigVideos.id, toRemove))
    }

    const toAdd = targetGigIds.filter((gid) => !existingGigSet.has(gid))
    for (const gid of toAdd) {
      const existingForGig = await tx
        .select({ sortOrder: gigVideos.sortOrder })
        .from(gigVideos)
        .where(eq(gigVideos.gigId, gid))
      const nextSort = existingForGig.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1
      await tx.insert(gigVideos).values({
        id: `gv-${nanoid(10)}`,
        gigId: gid,
        videoId: input.videoId,
        sortOrder: nextSort,
        createdAt: nextUpdatedAt,
      })
    }

    // Invalidate optimistic-concurrency tokens on every affected gig (added & removed)
    const changedGigIds = Array.from(new Set([...removedLinks.map((l) => l.gigId), ...toAdd]))
    if (changedGigIds.length > 0) {
      const gigRows = await tx
        .select({ id: gigs.id, updatedAt: gigs.updatedAt })
        .from(gigs)
        .where(inArray(gigs.id, changedGigIds))
      for (const row of gigRows) {
        await tx
          .update(gigs)
          .set({ updatedAt: computeNextUpdatedAt(row.updatedAt, nextUpdatedAt.getTime()) })
          .where(eq(gigs.id, row.id))
      }
    }
  })

  return {
    videoId: input.videoId,
    gigIds: targetGigIds,
    updatedAt: nextUpdatedAt,
  }
}

export async function bulkAssociateGalleryItemsToGig(
  dbInstance: typeof defaultDb,
  input: {
    gigId: string
    galleryItemIds: unknown
  },
  clock: () => Date = () => new Date(),
): Promise<{ gigId: string; addedCount: number; skippedCount: number; totalPhotoCount: number; updatedAt: Date }> {
  const photoIds = dedupeStringIds(input.galleryItemIds, 'galleryItemIds')
  if (photoIds.length === 0) {
    throw new ContentBadRequestError('Välj minst en bild att koppla.')
  }

  let addedCount = 0
  let skippedCount = 0
  let totalPhotoCount = 0
  let nextUpdatedAt = clock()

  await dbInstance.transaction(async (tx) => {
    const gigRows = await tx
      .select({ id: gigs.id, updatedAt: gigs.updatedAt })
      .from(gigs)
      .where(eq(gigs.id, input.gigId))
      .limit(1)

    const gig = gigRows[0]
    if (!gig) {
      throw new ContentNotFoundError('Spelningen hittades inte.')
    }

    const validPhotos = await tx
      .select({ id: galleryItems.id, category: galleryItems.category, updatedAt: galleryItems.updatedAt })
      .from(galleryItems)
      .where(inArray(galleryItems.id, photoIds))
    const validSet = new Set(validPhotos.filter((p) => p.category === 'photo').map((p) => p.id))
    if (photoIds.some((id) => !validSet.has(id))) {
      throw new ContentBadRequestError('En eller flera valda bilder finns inte i fotogalleriet.')
    }

    const existingLinks = await tx
      .select({ galleryItemId: gigGalleryItems.galleryItemId, sortOrder: gigGalleryItems.sortOrder })
      .from(gigGalleryItems)
      .where(eq(gigGalleryItems.gigId, input.gigId))

    const existingSet = new Set(existingLinks.map((l) => l.galleryItemId))
    let nextSort = existingLinks.reduce((max, l) => Math.max(max, l.sortOrder), -1) + 1
    nextUpdatedAt = computeNextUpdatedAt(gig.updatedAt, clock().getTime())

    const toInsert = photoIds.filter((id) => !existingSet.has(id))
    addedCount = toInsert.length
    skippedCount = photoIds.length - addedCount
    totalPhotoCount = existingLinks.length + addedCount

    if (toInsert.length > 0) {
      await tx.insert(gigGalleryItems).values(
        toInsert.map((galleryItemId) => ({
          id: `ggi-${nanoid(10)}`,
          gigId: input.gigId,
          galleryItemId,
          sortOrder: nextSort++,
          createdAt: nextUpdatedAt,
        })),
      )
      await tx
        .update(gigs)
        .set({ updatedAt: nextUpdatedAt })
        .where(eq(gigs.id, input.gigId))

      // Invalidate optimistic-concurrency tokens on every newly linked photo
      const toInsertSet = new Set(toInsert)
      for (const photo of validPhotos) {
        if (!toInsertSet.has(photo.id)) continue
        await tx
          .update(galleryItems)
          .set({ updatedAt: computeNextUpdatedAt(photo.updatedAt, nextUpdatedAt.getTime()) })
          .where(eq(galleryItems.id, photo.id))
      }
    }
  })

  return {
    gigId: input.gigId,
    addedCount,
    skippedCount,
    totalPhotoCount,
    updatedAt: nextUpdatedAt,
  }
}
