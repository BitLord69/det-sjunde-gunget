export type VideoSortOption = 'default' | 'most_viewed' | 'newest' | 'oldest'
export type AdminYouTubeSortKey = 'views' | 'likes' | 'comments' | 'publishedAt' | 'title' | 'syncedAt'

export interface VideoWithStatsLike {
  id: string
  title: string
  publishedAt?: Date | string | number | null
  sortOrder?: number | null
  youtubeViewCount?: number | null
  youtubeLikeCount?: number | null
  youtubeCommentCount?: number | null
  youtubeStatsSyncedAt?: Date | string | number | null
}

const numberFormatters = new Map<string, Intl.NumberFormat>()

function getNumberFormatter(locale: string): Intl.NumberFormat {
  const tag = locale.startsWith('en') ? 'en-US' : 'sv-SE'
  let fmt = numberFormatters.get(tag)
  if (!fmt) {
    fmt = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 })
    numberFormatters.set(tag, fmt)
  }
  return fmt
}

export function isValidStatNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function hasAnyYouTubeStats(video: {
  youtubeViewCount?: number | null
  youtubeLikeCount?: number | null
  youtubeCommentCount?: number | null
} | null | undefined): boolean {
  if (!video) return false
  return (
    isValidStatNumber(video.youtubeViewCount)
    || isValidStatNumber(video.youtubeLikeCount)
    || isValidStatNumber(video.youtubeCommentCount)
  )
}

export function formatYouTubeCount(value: number | null | undefined, locale: string = 'sv'): string | null {
  if (!isValidStatNumber(value)) return null
  return getNumberFormatter(locale).format(Math.trunc(value))
}

export function formatYouTubeMetricLabel(
  metric: 'views' | 'likes' | 'comments',
  value: number,
  locale: string = 'sv',
): string {
  const formatted = formatYouTubeCount(value, locale) ?? String(value)
  const isSingular = Math.trunc(value) === 1
  const isEn = locale.startsWith('en')

  if (metric === 'views') {
    return isEn
      ? `${formatted} ${isSingular ? 'view' : 'views'}`
      : `${formatted} ${isSingular ? 'visning' : 'visningar'}`
  }
  if (metric === 'likes') {
    return isEn
      ? `${formatted} ${isSingular ? 'like' : 'likes'}`
      : `${formatted} ${isSingular ? 'gilla-markering' : 'gilla-markeringar'}`
  }
  return isEn
    ? `${formatted} ${isSingular ? 'comment' : 'comments'}`
    : `${formatted} ${isSingular ? 'kommentar' : 'kommentarer'}`
}

function toEpochMs(raw: Date | string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null
  if (raw instanceof Date) {
    const t = raw.getTime()
    return Number.isFinite(t) ? t : null
  }
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

function compareStrings(a: string, b: string): number {
  return a.localeCompare(b, 'sv-SE', { sensitivity: 'base' })
}

/**
 * Deterministic, antisymmetric comparator for nullable numeric metrics/timestamps.
 * - Missing (null) values are ALWAYS placed last regardless of sort direction.
 * - Equal non-null values and dual-null pairs return 0 so caller tie-breakers run.
 */
export function compareNullableNumbers(
  a: number | null,
  b: number | null,
  direction: 'asc' | 'desc',
): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  if (a === b) return 0
  return direction === 'desc' ? b - a : a - b
}

export function compareVideos<T extends VideoWithStatsLike>(
  a: T,
  b: T,
  sortBy: Exclude<VideoSortOption, 'default'>,
): number {
  if (sortBy === 'most_viewed') {
    const aViews = isValidStatNumber(a.youtubeViewCount) ? a.youtubeViewCount : null
    const bViews = isValidStatNumber(b.youtubeViewCount) ? b.youtubeViewCount : null
    const viewsCmp = compareNullableNumbers(aViews, bViews, 'desc')
    if (viewsCmp !== 0) return viewsCmp

    const dateCmp = compareNullableNumbers(toEpochMs(a.publishedAt), toEpochMs(b.publishedAt), 'desc')
    if (dateCmp !== 0) return dateCmp

    const titleCmp = compareStrings(a.title, b.title)
    return titleCmp !== 0 ? titleCmp : a.id.localeCompare(b.id)
  }

  const dateCmp = compareNullableNumbers(
    toEpochMs(a.publishedAt),
    toEpochMs(b.publishedAt),
    sortBy === 'newest' ? 'desc' : 'asc',
  )
  if (dateCmp !== 0) return dateCmp

  const aOrder = a.sortOrder ?? 0
  const bOrder = b.sortOrder ?? 0
  if (aOrder !== bOrder) return aOrder - bOrder
  const titleCmp = compareStrings(a.title, b.title)
  return titleCmp !== 0 ? titleCmp : a.id.localeCompare(b.id)
}

/**
 * Pure, deterministic video sorting that never mutates the source array.
 * Missing statistics or dates are always placed after known values.
 */
export function sortVideos<T extends VideoWithStatsLike>(
  items: readonly T[],
  sortBy: VideoSortOption,
): T[] {
  if (sortBy === 'default') {
    return [...items]
  }

  return [...items].sort((a, b) => compareVideos(a, b, sortBy))
}

export function compareAdminYouTubeVideos<T extends VideoWithStatsLike>(
  a: T,
  b: T,
  sortKey: AdminYouTubeSortKey,
  sortDir: 'asc' | 'desc',
): number {
  if (sortKey === 'title') {
    const dir = sortDir === 'desc' ? -1 : 1
    const cmp = compareStrings(a.title, b.title)
    return cmp !== 0 ? cmp * dir : a.id.localeCompare(b.id)
  }

  let aVal: number | null = null
  let bVal: number | null = null
  if (sortKey === 'views') {
    aVal = isValidStatNumber(a.youtubeViewCount) ? a.youtubeViewCount : null
    bVal = isValidStatNumber(b.youtubeViewCount) ? b.youtubeViewCount : null
  } else if (sortKey === 'likes') {
    aVal = isValidStatNumber(a.youtubeLikeCount) ? a.youtubeLikeCount : null
    bVal = isValidStatNumber(b.youtubeLikeCount) ? b.youtubeLikeCount : null
  } else if (sortKey === 'comments') {
    aVal = isValidStatNumber(a.youtubeCommentCount) ? a.youtubeCommentCount : null
    bVal = isValidStatNumber(b.youtubeCommentCount) ? b.youtubeCommentCount : null
  } else if (sortKey === 'publishedAt') {
    aVal = toEpochMs(a.publishedAt)
    bVal = toEpochMs(b.publishedAt)
  } else if (sortKey === 'syncedAt') {
    aVal = toEpochMs(a.youtubeStatsSyncedAt)
    bVal = toEpochMs(b.youtubeStatsSyncedAt)
  }

  const metricCmp = compareNullableNumbers(aVal, bVal, sortDir)
  if (metricCmp !== 0) return metricCmp

  const titleCmp = compareStrings(a.title, b.title)
  return titleCmp !== 0 ? titleCmp : a.id.localeCompare(b.id)
}

export function sortAdminYouTubeVideos<T extends VideoWithStatsLike>(
  items: readonly T[],
  sortKey: AdminYouTubeSortKey,
  sortDir: 'asc' | 'desc',
): T[] {
  return [...items].sort((a, b) => compareAdminYouTubeVideos(a, b, sortKey, sortDir))
}
