export interface TimelineNavGroup {
  key: string
  year: number
  monthLabel: string
  shortLabel: string
  monthOnlyLabel: string
}

export interface MonthTimelineGroup<T> extends TimelineNavGroup {
  items: T[]
}

export interface TimelineMarkerRect {
  key: string
  top: number
  bottom: number
}

export interface MobileTimelineYearTab {
  year: number
  label: string
}

export const DEFAULT_TIMELINE_TIMEZONE = 'Europe/Stockholm'
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MAX_FORMATTER_CACHE_SIZE = 24

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getBoundedDateTimeFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`
  const existing = formatterCache.get(key)
  if (existing) return existing

  if (formatterCache.size >= MAX_FORMATTER_CACHE_SIZE) {
    const oldestKey = formatterCache.keys().next().value
    if (oldestKey !== undefined) {
      formatterCache.delete(oldestKey)
    }
  }

  const formatter = new Intl.DateTimeFormat(locale, options)
  formatterCache.set(key, formatter)
  return formatter
}

function capitalizeFirst(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value
}

export function getUndatedArchiveLabel(locale: string): string {
  return locale === 'en' ? 'Archive' : 'Arkiv'
}

/**
 * Parses a date input into a valid Date or null.
 * Treats null, undefined, empty strings, numeric 0, and unparseable values as undated.
 * Date-only strings (YYYY-MM-DD) are anchored at UTC noon so they never shift calendar days
 * across time zones.
 */
export function parseTimelineDate(raw: Date | string | number | null | undefined): Date | null {
  if (raw === null || raw === undefined || raw === '' || raw === 0) return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const dateOnlyMatch = DATE_ONLY_PATTERN.exec(trimmed)
    if (dateOnlyMatch) {
      const year = Number(dateOnlyMatch[1])
      const month = Number(dateOnlyMatch[2])
      const day = Number(dateOnlyMatch[3])
      // Construct at UTC noon so date-only strings never shift days in any timezone
      const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0))
      if (
        d.getUTCFullYear() === year
        && d.getUTCMonth() === month - 1
        && d.getUTCDate() === day
      ) {
        return d
      }
      return null
    }
  }
  const d = raw instanceof Date ? new Date(raw.getTime()) : new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

function extractYearMonthFromParts(
  date: Date,
  formatter: Intl.DateTimeFormat,
): { year: number; month: number } {
  const parts = formatter.formatToParts(date)
  let year = Number.NaN
  let month = Number.NaN
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
  }
  return { year, month }
}

/**
 * Extracts calendar year, month (1-12), and day (1-31) in the target time zone
 * (default Europe/Stockholm) using date-only-safe parsing.
 */
export function getCalendarDateParts(
  raw: Date | string | number | null | undefined,
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): { year: number; month: number; day: number } | null {
  const parsed = parseTimelineDate(raw)
  if (!parsed) return null

  const formatter = getBoundedDateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = formatter.formatToParts(parsed)
  let year = Number.NaN
  let month = Number.NaN
  let day = Number.NaN
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
    else if (part.type === 'day') day = Number(part.value)
  }
  if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) return null
  return { year, month, day }
}

/**
 * Extracts the calendar year in the target time zone (default Europe/Stockholm).
 */
export function getCalendarYear(
  raw: Date | string | number | null | undefined,
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): number | null {
  const parts = getCalendarDateParts(raw, timeZone)
  return parts ? parts.year : null
}

/**
 * Formats a calendar date as YYYY-MM-DD in the target time zone (default Europe/Stockholm).
 */
export function formatCalendarIsoDate(
  raw: Date | string | number | null | undefined,
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): string {
  const parts = getCalendarDateParts(raw, timeZone)
  if (!parts) return ''
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

/**
 * Formats a calendar date using an explicit time zone (default Europe/Stockholm)
 * and date-only-safe parsing so SSR, client, filters, and timelines agree everywhere.
 */
export function formatCalendarDate(
  raw: Date | string | number | null | undefined,
  locale = 'sv',
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' },
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): string {
  const parsed = parseTimelineDate(raw)
  if (!parsed) return ''
  const loc = locale === 'en' ? 'en-US' : 'sv-SE'
  const formatter = getBoundedDateTimeFormat(loc, { ...options, timeZone })
  return formatter.format(parsed)
}

export interface FormattedGigDateParts {
  day: string
  month: string
  year: number | ''
  weekday: string
  shortWeekday: string
  time: string
  full: string
  isoDate: string
}

/**
 * Formats Swedish gig date and venue-local time consistently in Europe/Stockholm.
 */
export function formatGigDateInStockholm(
  raw: Date | string | number | null | undefined,
  locale = 'sv',
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): FormattedGigDateParts {
  const parsed = parseTimelineDate(raw)
  const parts = getCalendarDateParts(parsed, timeZone)
  if (!parsed || !parts) {
    return {
      day: '',
      month: '',
      year: '',
      weekday: '',
      shortWeekday: '',
      time: '',
      full: '',
      isoDate: '',
    }
  }
  const loc = locale === 'en' ? 'en-US' : 'sv-SE'
  return {
    day: getBoundedDateTimeFormat(loc, { day: 'numeric', timeZone }).format(parsed),
    month: getBoundedDateTimeFormat(loc, { month: 'short', timeZone }).format(parsed).toUpperCase(),
    year: parts.year,
    weekday: getBoundedDateTimeFormat(loc, { weekday: 'long', timeZone }).format(parsed),
    shortWeekday: getBoundedDateTimeFormat(loc, { weekday: 'short', timeZone }).format(parsed),
    time: getBoundedDateTimeFormat(loc, { hour: '2-digit', minute: '2-digit', timeZone }).format(parsed),
    full: getBoundedDateTimeFormat(loc, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone,
    }).format(parsed),
    isoDate: `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`,
  }
}

/**
 * Groups dated items into chronological YYYY-MM buckets (newest first),
 * with undated or invalid dates placed last in an Archive/Arkiv bucket.
 * Uses an explicit timezone (default Europe/Stockholm) for SSR/client consistency.
 */
export function groupItemsByMonth<T>(
  items: readonly T[],
  getDate: (item: T) => Date | string | number | null | undefined,
  locale: string,
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): MonthTimelineGroup<T>[] {
  const loc = locale === 'en' ? 'en-US' : 'sv-SE'
  const withDates = items.map((item, originalIndex) => {
    const parsed = parseTimelineDate(getDate(item))
    return {
      item,
      parsed,
      time: parsed ? parsed.getTime() : Number.NEGATIVE_INFINITY,
      originalIndex,
    }
  })

  withDates.sort((a, b) => {
    if (b.time !== a.time) return b.time - a.time
    return a.originalIndex - b.originalIndex
  })

  const yearMonthFormatter = getBoundedDateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  })
  const longFormatter = getBoundedDateTimeFormat(loc, {
    month: 'long',
    year: 'numeric',
    timeZone,
  })
  const shortFormatter = getBoundedDateTimeFormat(loc, {
    month: 'short',
    year: 'numeric',
    timeZone,
  })
  const monthOnlyFormatter = getBoundedDateTimeFormat(loc, {
    month: 'short',
    timeZone,
  })

  const map = new Map<string, MonthTimelineGroup<T>>()

  for (const entry of withDates) {
    const valid = entry.parsed
    let year = 0
    let key = 'undated'

    if (valid) {
      const ym = extractYearMonthFromParts(valid, yearMonthFormatter)
      year = ym.year
      key = `${ym.year}-${String(ym.month).padStart(2, '0')}`
    }

    if (!map.has(key)) {
      if (valid) {
        const monthName = longFormatter.format(valid)
        const shortMonth = shortFormatter.format(valid)
        const monthOnly = monthOnlyFormatter.format(valid).replace(/\.$/, '')
        map.set(key, {
          key,
          year,
          monthLabel: capitalizeFirst(monthName),
          shortLabel: capitalizeFirst(shortMonth),
          monthOnlyLabel: capitalizeFirst(monthOnly),
          items: [],
        })
      } else {
        const fallback = getUndatedArchiveLabel(locale)
        map.set(key, {
          key,
          year: 0,
          monthLabel: fallback,
          shortLabel: fallback,
          monthOnlyLabel: fallback,
          items: [],
        })
      }
    }

    map.get(key)!.items.push(entry.item)
  }

  return Array.from(map.values())
}

/**
 * Builds mobile year selector tabs, including the Archive/Arkiv tab (year === 0)
 * when undated groups are present alongside dated groups.
 */
export function getMobileTimelineYears(
  groups: readonly TimelineNavGroup[],
  locale: string,
): MobileTimelineYearTab[] {
  const seen = new Set<number>()
  const dated: MobileTimelineYearTab[] = []
  let hasUndated = false

  for (const g of groups) {
    if (g.year > 0) {
      if (!seen.has(g.year)) {
        seen.add(g.year)
        dated.push({ year: g.year, label: String(g.year) })
      }
    } else {
      hasUndated = true
    }
  }

  if (hasUndated) {
    dated.push({ year: 0, label: getUndatedArchiveLabel(locale) })
  }

  return dated
}

/**
 * Resolves the active mobile year tab without coercing year 0 (Archive) to a dated year.
 */
export function resolveSelectedMobileYear(
  groups: readonly TimelineNavGroup[],
  activeKey: string,
  locale: string,
): number | null {
  const activeGroup = groups.find((g) => g.key === activeKey)
  if (activeGroup) return activeGroup.year
  const tabs = getMobileTimelineYears(groups, locale)
  return tabs[0]?.year ?? null
}

/**
 * Returns the month groups belonging to the selected mobile year (including year 0 for Archive).
 */
export function getMobileTimelineMonths(
  groups: readonly TimelineNavGroup[],
  selectedYear: number | null,
): TimelineNavGroup[] {
  if (selectedYear === null) return [...groups]
  return groups.filter((g) => g.year === selectedYear)
}

/**
 * Finds the exact hit or nearest rendered marker for a pointer Y coordinate
 * using actual DOM rects rather than assuming uniform marker spacing.
 */
export function findNearestTimelineMarker(
  markers: readonly TimelineMarkerRect[],
  pointerY: number,
): string | null {
  if (markers.length === 0) return null

  let nearestKey: string | null = null
  let nearestDistance = Number.POSITIVE_INFINITY

  for (const marker of markers) {
    if (pointerY >= marker.top && pointerY <= marker.bottom) {
      return marker.key
    }
    const center = (marker.top + marker.bottom) / 2
    const distance = Math.abs(pointerY - center)
    if (distance < nearestDistance) {
      nearestDistance = distance
      nearestKey = marker.key
    }
  }

  return nearestKey
}

/**
 * Resolves the active timeline group key from rendered section bounding rects,
 * accurately handling top-of-page, mid-page, and bottom-of-page scroll states.
 */
export function resolveActiveTimelineGroupKey(
  sections: readonly TimelineMarkerRect[],
  options: { anchorY?: number; atBottom?: boolean; viewportHeight?: number } = {},
): string | null {
  if (sections.length === 0) return null

  const anchorY = options.anchorY ?? 180
  const viewportHeight = options.viewportHeight ?? 900

  if (options.atBottom) {
    // When scrolled to the bottom of the page, activate the last section visible in the viewport
    for (let i = sections.length - 1; i >= 0; i -= 1) {
      const s = sections[i]!
      if (s.top < viewportHeight && s.bottom > 0) {
        return s.key
      }
    }
    return sections[sections.length - 1]!.key
  }

  // Prefer a section currently spanning the anchor line
  for (const s of sections) {
    if (s.top <= anchorY && s.bottom >= anchorY) {
      return s.key
    }
  }

  // Otherwise pick the last section whose top has passed the anchor line
  let lastPassed: string | null = null
  for (const s of sections) {
    if (s.top <= anchorY) {
      lastPassed = s.key
    }
  }
  if (lastPassed) return lastPassed

  return sections[0]!.key
}
