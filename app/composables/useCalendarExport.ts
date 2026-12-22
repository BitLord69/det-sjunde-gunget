import {
  buildSingleGigIcs,
  formatGigAdmissionLines,
  isGigCancelled,
} from '../../shared/utils/icsSerializer'

export interface CalendarGig {
  id?: string
  date: number | string | Date
  venue: string
  city: string
  ticketUrl?: string | null
  status?: string | null
  isFree?: boolean | null
  notesSv?: string | null
  notesEn?: string | null
}

export function useCalendarExport() {
  const { locale } = useI18n()
  const { trackPublicEvent } = usePublicAnalytics()

  const getGoogleCalendarUrl = (gig: CalendarGig) => {
    const d = new Date(gig.date)
    const startTime = d.toISOString().replace(/-|:|\.\d\d\d/g, '')
    // 3 hours duration standard for evening gigs
    const endDate = new Date(d.getTime() + 3 * 60 * 60 * 1000)
    const endTime = endDate.toISOString().replace(/-|:|\.\d\d\d/g, '')

    const loc: 'sv' | 'en' = locale.value === 'en' ? 'en' : 'sv'
    const isEn = loc === 'en'
    const cancelled = isGigCancelled(gig)
    const prefix = cancelled ? (isEn ? '[CANCELLED] ' : '[INSTÄLLT] ') : ''
    const title = encodeURIComponent(`${prefix}Det 7:e Gunget live @ ${gig.venue}`)
    const noteText = (isEn && gig.notesEn ? gig.notesEn : (gig.notesSv || gig.notesEn || '')).trim()
    const admissionLines = formatGigAdmissionLines(gig, loc)

    const detailParts = ['Det 7:e Gunget — Blues & Rock live', ...admissionLines]
    if (noteText) detailParts.push(noteText)
    detailParts.push('https://www.sjundegunget.se')

    const details = encodeURIComponent(detailParts.join('\n\n'))
    const location = encodeURIComponent(`${gig.venue}, ${gig.city}`)

    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${startTime}/${endTime}&details=${details}&location=${location}`
  }

  const generateIcsContent = (gig: CalendarGig) => {
    const loc: 'sv' | 'en' = locale.value === 'en' ? 'en' : 'sv'
    return buildSingleGigIcs(gig, { locale: loc })
  }

  const downloadIcsFile = (gig: CalendarGig) => {
    if (import.meta.server) return
    trackPublicEvent('gig_calendar_export', {
      targetId: gig.id || gig.venue,
      targetLabel: `${gig.venue}, ${gig.city}`,
    })
    const icsContent = generateIcsContent(gig)
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' })
    const url = URL.createObjectURL(blob)

    const dateStr = new Date(gig.date).toISOString().split('T')[0]
    const cleanVenue = gig.venue.toLowerCase().replace(/[^a-z0-9]/g, '-')
    const filename = `det-7e-gunget-${cleanVenue}-${dateStr}.ics`

    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  return {
    getGoogleCalendarUrl,
    downloadIcsFile,
  }
}
