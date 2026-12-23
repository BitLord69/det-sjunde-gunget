export interface FixedDailyScheduleInfo {
  cronExpression: string
  utcTime: string
  stockholmCurrentTime: string
  stockholmTimeZoneAbbr: string
  stockholmWinterTime: string
  stockholmSummerTime: string
  labelSv: string
}

/**
 * Formats a fixed daily UTC hour/minute into accurate `Europe/Stockholm` local time,
 * automatically reflecting CET (winter, UTC+1) and CEST (summer, UTC+2) at `referenceDate`.
 */
export function formatFixedDailyStockholmSchedule(
  utcHour: number,
  utcMinute: number = 0,
  referenceDate: Date = new Date(),
): FixedDailyScheduleInfo {
  const hh = String(utcHour).padStart(2, '0')
  const mm = String(utcMinute).padStart(2, '0')
  const cronExpression = `${utcMinute} ${utcHour} * * *`
  const utcTime = `${hh}:${mm} UTC`

  const formatForDate = (d: Date) => {
    const parts = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Stockholm',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d)
    const h = parts.find((p) => p.type === 'hour')?.value ?? '00'
    const m = parts.find((p) => p.type === 'minute')?.value ?? '00'
    return `${h}:${m}`
  }

  const getOffsetMinutes = (d: Date): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Europe/Stockholm',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d)
    const year = Number(parts.find((p) => p.type === 'year')?.value ?? d.getUTCFullYear())
    const month = Number(parts.find((p) => p.type === 'month')?.value ?? d.getUTCMonth() + 1)
    const day = Number(parts.find((p) => p.type === 'day')?.value ?? d.getUTCDate())
    let hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0)
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0)
    if (hour === 24) hour = 0
    const asUtc = Date.UTC(year, month - 1, day, hour, minute)
    return Math.round((asUtc - d.getTime()) / 60_000)
  }

  const refUtc = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
      utcHour,
      utcMinute,
      0,
    ),
  )
  const winterSample = new Date(Date.UTC(referenceDate.getUTCFullYear(), 0, 15, utcHour, utcMinute, 0))
  const summerSample = new Date(Date.UTC(referenceDate.getUTCFullYear(), 6, 15, utcHour, utcMinute, 0))

  const stockholmCurrentTime = formatForDate(refUtc)
  const stockholmWinterTime = formatForDate(winterSample)
  const stockholmSummerTime = formatForDate(summerSample)
  const offsetMin = getOffsetMinutes(refUtc)
  const stockholmTimeZoneAbbr = offsetMin >= 120 ? 'CEST' : 'CET'

  const labelSv = `Dagligen kl. ${stockholmCurrentTime} svensk tid (${stockholmTimeZoneAbbr}, ${utcTime}; ${stockholmWinterTime} vintertid / ${stockholmSummerTime} sommartid)`

  return {
    cronExpression,
    utcTime,
    stockholmCurrentTime,
    stockholmTimeZoneAbbr,
    stockholmWinterTime,
    stockholmSummerTime,
    labelSv,
  }
}
