/**
 * Shared client-safe RFC 5545 iCalendar serializer & Gig event semantics helpers
 * for Det 7:e Gunget.
 *
 * Used by both `server/utils/gigCalendarFeed.ts` and `app/composables/useCalendarExport.ts`
 * plus public gig views so admission, cancellation, sold-out, and ICS escaping/folding
 * stay 100% consistent across all outputs.
 */

export interface GigEventSemanticsInput {
  id?: string
  date: Date | number | string
  venue: string
  city: string
  ticketUrl?: string | null
  status?: string | null
  isFree?: boolean | null
  notesSv?: string | null
  notesEn?: string | null
}

const DEFAULT_GIG_DURATION_MS = 3 * 60 * 60 * 1000
const DEFAULT_SITE_URL = 'https://www.sjundegunget.se'

export function isGigCancelled(gig: Pick<GigEventSemanticsInput, 'status'>): boolean {
  return gig.status === 'cancelled'
}

export function isGigSoldOut(gig: Pick<GigEventSemanticsInput, 'status'>): boolean {
  return gig.status === 'sold_out'
}

export function isGigFreeAdmission(gig: Pick<GigEventSemanticsInput, 'isFree' | 'status'>): boolean {
  return Boolean(gig.isFree || gig.status === 'free')
}

export function hasValidTicketUrl(ticketUrl?: string | null): ticketUrl is string {
  return typeof ticketUrl === 'string' && ticketUrl.trim().length > 0 && ticketUrl.trim() !== '#'
}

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

export function formatGigAdmissionLines(
  gig: Pick<GigEventSemanticsInput, 'status' | 'isFree' | 'ticketUrl'>,
  locale: 'sv' | 'en' = 'sv',
): string[] {
  const isEn = locale === 'en'
  if (isGigCancelled(gig)) {
    return [isEn ? 'NOTE: This show has been cancelled.' : 'OBS: Denna spelning är inställd.']
  }

  const lines: string[] = []
  const free = isGigFreeAdmission(gig)
  const trimmedUrl = hasValidTicketUrl(gig.ticketUrl) ? gig.ticketUrl.trim() : null

  if (isGigSoldOut(gig)) {
    lines.push(isEn ? 'Status: Sold out' : 'Status: Utsålt')
  }

  if (free) {
    if (trimmedUrl) {
      lines.push(
        isEn
          ? `Admission: Free entry (Registration / info: ${trimmedUrl})`
          : `Entré: Fri entré (Anmälan / info: ${trimmedUrl})`,
      )
    } else {
      lines.push(isEn ? 'Admission: Free entry' : 'Entré: Fri entré')
    }
  } else if (trimmedUrl) {
    lines.push(isEn ? `Tickets: ${trimmedUrl}` : `Biljetter: ${trimmedUrl}`)
  } else {
    lines.push(isEn ? 'Admission: Tickets at door' : 'Entré: Biljetter i dörren')
  }

  return lines
}

export function buildSingleGigIcs(
  gig: GigEventSemanticsInput,
  options: { locale?: 'sv' | 'en'; now?: Date; siteUrl?: string } = {},
): string {
  const locale = options.locale === 'en' ? 'en' : 'sv'
  const isEn = locale === 'en'
  const now = options.now ?? new Date()
  const siteUrl = (options.siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '')

  const startDate = gig.date instanceof Date ? gig.date : new Date(gig.date)
  const endDate = new Date(startDate.getTime() + DEFAULT_GIG_DURATION_MS)
  const cancelled = isGigCancelled(gig)

  const summaryPrefix = cancelled ? (isEn ? '[CANCELLED] ' : '[INSTÄLLT] ') : ''
  const summary = `${summaryPrefix}Det 7:e Gunget live @ ${gig.venue}`
  const location = `${gig.venue}, ${gig.city}`
  const notes = (isEn && gig.notesEn ? gig.notesEn : (gig.notesSv || gig.notesEn || '')).trim()

  const descParts: string[] = ['Det 7:e Gunget — Blues & Rock live']
  descParts.push(...formatGigAdmissionLines(gig, locale))
  if (notes) descParts.push(notes)
  const gigUrl = gig.id ? `${siteUrl}/gigs?gig=${encodeURIComponent(gig.id)}` : siteUrl
  descParts.push(isEn ? `More info: ${gigUrl}` : `Mer info: ${gigUrl}`)

  const uid = `gig-${gig.id || startDate.getTime()}@sjundegunget.se`

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Det 7:e Gunget//Band Gigs Calendar//SV',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatIcsUtcDateTime(now)}`,
    `DTSTART:${formatIcsUtcDateTime(startDate)}`,
    `DTEND:${formatIcsUtcDateTime(endDate)}`,
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(location)}`,
    `URL:${gigUrl}`,
    `DESCRIPTION:${escapeIcsText(descParts.join('\n\n'))}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ]

  return `${lines.map((line) => foldIcsLine(line)).join('\r\n')}\r\n`
}

export function buildGigStructuredDataOffers(
  gig: Pick<GigEventSemanticsInput, 'status' | 'isFree' | 'ticketUrl'>,
): Record<string, string> | undefined {
  if (isGigCancelled(gig)) {
    return undefined
  }

  const availability = isGigSoldOut(gig)
    ? 'https://schema.org/SoldOut'
    : 'https://schema.org/InStock'
  const free = isGigFreeAdmission(gig)
  const trimmedUrl = hasValidTicketUrl(gig.ticketUrl) ? gig.ticketUrl.trim() : null

  if (free) {
    return {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'SEK',
      ...(trimmedUrl ? { url: trimmedUrl } : {}),
      availability,
    }
  }

  if (trimmedUrl) {
    return {
      '@type': 'Offer',
      url: trimmedUrl,
      availability,
    }
  }

  // Paid-at-door with unknown price: omit offers rather than fabricating price=0
  return undefined
}
