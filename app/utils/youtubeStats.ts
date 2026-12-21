export type VideoSortOption = 'default' | 'most_viewed' | 'newest' | 'oldest'

export interface VideoWithStatsLike {
  id: string
  title: string
  publishedAt?: Date | string | number | null
  sortOrder?: number | null
  youtubeViewCount?: number | null
  youtubeLikeCount?: number | null
  youtubeCommentCount?: number | null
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

  return [...items].sort((a, b) => {
    if (sortBy === 'most_viewed') {
      const aViews = isValidStatNumber(a.youtubeViewCount) ? a.youtubeViewCount : null
      const bViews = isValidStatNumber(b.youtubeViewCount) ? b.youtubeViewCount : null
      if (aViews !== null && bViews !== null) {
        const diff = bViews - aViews
        if (diff !== 0) return diff
      } else if (aViews !== null || bViews !== null) {
        return aViews !== null ? -1 : 1
      }
      const aDate = toEpochMs(a.publishedAt)
      const bDate = toEpochMs(b.publishedAt)
      if (aDate !== null && bDate !== null && bDate !== aDate) return bDate - aDate
      if (aDate !== null || bDate !== null) return aDate !== null ? -1 : 1
      const titleCmp = compareStrings(a.title, b.title)
      return titleCmp !== 0 ? titleCmp : a.id.localeCompare(b.id)
    }

    const aDate = toEpochMs(a.publishedAt)
    const bDate = toEpochMs(b.publishedAt)
    if (aDate !== null && bDate !== null && aDate !== bDate) {
      return sortBy === 'newest' ? bDate - aDate : aDate - bDate
    }
    if (aDate !== null || bDate !== null) {
      return aDate !== null ? -1 : 1
    }

    const aOrder = a.sortOrder ?? 0
    const bOrder = b.sortOrder ?? 0
    if (aOrder !== bOrder) return aOrder - bOrder
    const titleCmp = compareStrings(a.title, b.title)
    return titleCmp !== 0 ? titleCmp : a.id.localeCompare(b.id)
  })
}
