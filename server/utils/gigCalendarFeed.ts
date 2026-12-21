/**
 * RFC 5545 Public Subscribable iCalendar (.ics) Feed Builder for Det 7:e Gunget
 *
 * Conventions:
 * - Permanent UID per gig: `gig-<id>@sjundegunget.se` (matches client-side useCalendarExport)
 * - 3-hour default gig duration (matches established useCalendarExport convention)
 * - UTC timestamps derived from authoritative gig millisecond timestamps (DST-safe across Europe/Stockholm)
 * - Monotonic SEQUENCE derived from `updatedAt` epoch seconds so updates replace in-place without duplicates
 * - Includes upcoming gigs (date >= now - 24h, non-completed) plus recently cancelled gigs (within 30 days)
 *   so existing subscribers reliably receive STATUS:CANCELLED updates
 * - RFC 5545 §3.1 UTF-8 octet-safe line folding at 75 octets and §3.3.11 text escaping
 */

export interface CalendarFeedGig {
  id: string
  date: Date | number | string
  venue: string
  city: string
  ticketUrl?: string | null
  status?: string | null
  isFree?: boolean | null
  notesSv?: string | null
  notesEn?: string | null
  updatedAt?: Date | number | string | null
}

export interface CalendarFeedOptions {
  siteUrl?: string
  now?: Date
}

const DEFAULT_GIG_DURATION_MS = 3 * 60 * 60 * 1000
const UPCOMING_GRACE_WINDOW_MS = 24 * 60 * 60 * 1000
const CANCELLED_RETENTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_SITE_URL = 'https://www.sjundegunget.se'

export function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

/**
 * Folds a single iCalendar content line to <= 75 UTF-8 octets per RFC 5545 §3.1
 * without splitting multi-byte UTF-8 characters (Å/Ä/Ö, emojis).
 */
export function foldIcsLine(line: string, maxOctets = 75): string {
  const encoder = new TextEncoder()
  if (encoder.encode(line).length <= maxOctets) return line

  const out: string[] = []
  let current = ''
  let currentBytes = 0
  let limit = maxOctets

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length
    if (currentBytes + chBytes > limit && current.length > 0) {
      out.push(current)
      current = ` ${ch}`
      currentBytes = 1 + chBytes
      limit = maxOctets
    } else {
      current += ch
      currentBytes += chBytes
    }
  }
  if (current.length > 0) out.push(current)
  return out.join('\r\n')
}

export function formatIcsUtcDateTime(value: Date | number | string): string {
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) {
    throw new Error('Invalid date supplied to formatIcsUtcDateTime')
  }
  const yyyy = String(d.getUTCFullYear()).padStart(4, '0')
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const min = String(d.getUTCMinutes()).padStart(2, '0')
  const ss = String(d.getUTCSeconds()).padStart(2, '0')
  return `${yyyy}${mm}${dd}T${hh}${min}${ss}Z`
}

export function computeEventSequence(updatedAt: Date | number | string | null | undefined): number {
  if (updatedAt === null || updatedAt === undefined) return 0
  const d = updatedAt instanceof Date ? updatedAt : new Date(updatedAt)
  const ms = d.getTime()
  if (!Number.isFinite(ms) || ms <= 0) return 0
  return Math.max(0, Math.floor(ms / 1000))
}

export function isGigIncludedInCalendarFeed(gig: CalendarFeedGig, nowMs: number): boolean {
  const gigDate = gig.date instanceof Date ? gig.date : new Date(gig.date)
  const gigMs = gigDate.getTime()
  if (!Number.isFinite(gigMs)) return false

  if (gig.status === 'cancelled') {
    return gigMs >= nowMs - CANCELLED_RETENTION_WINDOW_MS
  }

  if (gig.status === 'completed') {
    return false
  }

  return gigMs >= nowMs - UPCOMING_GRACE_WINDOW_MS
}

export function buildGigsCalendarFeed(
  gigsList: CalendarFeedGig[],
  options: CalendarFeedOptions = {},
): string {
  const now = options.now ?? new Date()
  const nowMs = now.getTime()
  const siteUrl = (options.siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '')
  const dtstamp = formatIcsUtcDateTime(now)

  const eligible = gigsList
    .filter((gig) => isGigIncludedInCalendarFeed(gig, nowMs))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Det 7:e Gunget//Live Gigs Calendar//SV',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText('Det 7:e Gunget — Spelningar')}`,
    `X-WR-CALDESC:${escapeIcsText('Kommande spelningar med Det 7:e Gunget — Blues och rock med glimt i ögat.')}`,
    'X-WR-TIMEZONE:Europe/Stockholm',
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
  ]

  for (const gig of eligible) {
    const startDate = gig.date instanceof Date ? gig.date : new Date(gig.date)
    const endDate = new Date(startDate.getTime() + DEFAULT_GIG_DURATION_MS)
    const isCancelled = gig.status === 'cancelled'
    const isSoldOut = gig.status === 'sold_out'
    const isFree = Boolean(gig.isFree || gig.status === 'free')

    const gigUrl = `${siteUrl}/gigs?gig=${encodeURIComponent(gig.id)}`
    const summaryPrefix = isCancelled ? '[INSTÄLLT] ' : ''
    const summary = `${summaryPrefix}Det 7:e Gunget live @ ${gig.venue}`
    const location = `${gig.venue}, ${gig.city}`

    const descParts: string[] = ['Det 7:e Gunget — Blues & Rock live']
    if (isCancelled) {
      descParts.push('OBS: Denna spelning är inställd.')
    } else {
      if (isSoldOut) descParts.push('Status: Utsålt')
      if (isFree) descParts.push('Entré: Fri entré')
      else if (gig.ticketUrl && gig.ticketUrl !== '#') descParts.push(`Biljetter: ${gig.ticketUrl}`)
      else descParts.push('Entré: Biljetter i dörren')
    }

    const notes = (gig.notesSv || gig.notesEn || '').trim()
    if (notes) {
      descParts.push(notes)
    }
    descParts.push(`Mer info: ${gigUrl}`)

    const sequence = computeEventSequence(gig.updatedAt)

    lines.push('BEGIN:VEVENT')
    lines.push(`UID:gig-${gig.id}@sjundegunget.se`)
    lines.push(`DTSTAMP:${dtstamp}`)
    lines.push(`DTSTART:${formatIcsUtcDateTime(startDate)}`)
    lines.push(`DTEND:${formatIcsUtcDateTime(endDate)}`)
    lines.push(`SEQUENCE:${sequence}`)
    lines.push(`STATUS:${isCancelled ? 'CANCELLED' : 'CONFIRMED'}`)
    lines.push(`SUMMARY:${escapeIcsText(summary)}`)
    lines.push(`LOCATION:${escapeIcsText(location)}`)
    lines.push(`URL:${gigUrl}`)
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n\n'))}`)
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')

  return `${lines.map((line) => foldIcsLine(line)).join('\r\n')}\r\n`
}
