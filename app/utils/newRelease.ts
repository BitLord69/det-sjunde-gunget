import { DEFAULT_TIMELINE_TIMEZONE, getCalendarDateParts } from './timelineGroups'

export const NEW_RELEASE_WINDOW_DAYS = 30
const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_UTC_DAY = 86_400_000

export type NewReleaseState = 'none' | 'scheduled' | 'new' | 'expired'

export interface NewReleaseStatus {
  state: NewReleaseState
  isNew: boolean
  daysSinceRelease: number | null
  daysRemaining: number
  releasedAt: string | null
}

export interface NewReleaseCandidate {
  releasedAt?: string | null
  isActive?: boolean | null
  isPublished?: boolean | null
}

/**
 * Validates and normalizes a strict YYYY-MM-DD calendar date string,
 * rejecting impossible calendar dates (e.g. 2026-02-29, 2026-04-31).
 */
export function normalizeReleaseDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const match = ISO_DATE_ONLY_PATTERN.exec(trimmed)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    return null
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Evaluates whether a song qualifies as a new release (30 calendar days starting on its
 * releasedAt date) in Europe/Stockholm calendar time.
 *
 * - Release day = day 0 (qualifies; 30 days remaining including today).
 * - Final qualifying day = day 29 (qualifies; 1 day remaining).
 * - First expired day = day 30 (does not qualify).
 * - Missing, invalid, future release dates, or unpublished/inactive songs never qualify.
 */
export function getNewReleaseStatus(
  song: NewReleaseCandidate | null | undefined,
  now: Date | string | number = new Date(),
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): NewReleaseStatus {
  if (!song || song.isActive === false || song.isPublished === false) {
    return {
      state: 'none',
      isNew: false,
      daysSinceRelease: null,
      daysRemaining: 0,
      releasedAt: null,
    }
  }

  const normalized = normalizeReleaseDate(song.releasedAt)
  if (!normalized) {
    return {
      state: 'none',
      isNew: false,
      daysSinceRelease: null,
      daysRemaining: 0,
      releasedAt: null,
    }
  }

  const todayParts = getCalendarDateParts(now, timeZone)
  if (!todayParts) {
    return {
      state: 'none',
      isNew: false,
      daysSinceRelease: null,
      daysRemaining: 0,
      releasedAt: normalized,
    }
  }

  const [relYear, relMonth, relDay] = normalized.split('-').map(Number) as [number, number, number]
  const todayUtcDay = Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day)
  const releaseUtcDay = Date.UTC(relYear, relMonth - 1, relDay)
  const daysSinceRelease = Math.round((todayUtcDay - releaseUtcDay) / MS_PER_UTC_DAY)

  if (daysSinceRelease < 0) {
    return {
      state: 'scheduled',
      isNew: false,
      daysSinceRelease,
      daysRemaining: 0,
      releasedAt: normalized,
    }
  }

  if (daysSinceRelease < NEW_RELEASE_WINDOW_DAYS) {
    return {
      state: 'new',
      isNew: true,
      daysSinceRelease,
      daysRemaining: NEW_RELEASE_WINDOW_DAYS - daysSinceRelease,
      releasedAt: normalized,
    }
  }

  return {
    state: 'expired',
    isNew: false,
    daysSinceRelease,
    daysRemaining: 0,
    releasedAt: normalized,
  }
}

export function isSongNewRelease(
  song: NewReleaseCandidate | null | undefined,
  now: Date | string | number = new Date(),
  timeZone = DEFAULT_TIMELINE_TIMEZONE,
): boolean {
  return getNewReleaseStatus(song, now, timeZone).isNew
}
