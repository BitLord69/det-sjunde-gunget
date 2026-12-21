export interface MonthTimelineGroup<T> {
  key: string
  year: number
  monthLabel: string
  shortLabel: string
  monthOnlyLabel: string
  items: T[]
}

/**
 * Groups dated items into chronological YYYY-MM buckets (newest first),
 * matching the News page timeline navigation model.
 */
export function groupItemsByMonth<T>(
  items: readonly T[],
  getDate: (item: T) => Date | string | number | null | undefined,
  locale: string,
): MonthTimelineGroup<T>[] {
  const loc = locale === 'en' ? 'en-US' : 'sv-SE'
  const sorted = [...items].sort((a, b) => {
    const da = getDate(a)
    const db = getDate(b)
    const ta = da ? new Date(da).getTime() : 0
    const tb = db ? new Date(db).getTime() : 0
    return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta)
  })

  const map = new Map<string, MonthTimelineGroup<T>>()

  for (const item of sorted) {
    const raw = getDate(item)
    const parsed = raw ? new Date(raw) : null
    const valid = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null

    const year = valid ? valid.getFullYear() : 0
    const month = valid ? String(valid.getMonth() + 1).padStart(2, '0') : '00'
    const key = valid ? `${year}-${month}` : 'undated'

    if (!map.has(key)) {
      if (valid) {
        const monthName = valid.toLocaleDateString(loc, { month: 'long', year: 'numeric' })
        const shortMonth = valid.toLocaleDateString(loc, { month: 'short', year: 'numeric' })
        const monthOnly = valid.toLocaleDateString(loc, { month: 'short' }).replace(/\.$/, '')
        map.set(key, {
          key,
          year,
          monthLabel: monthName.charAt(0).toUpperCase() + monthName.slice(1),
          shortLabel: shortMonth.charAt(0).toUpperCase() + shortMonth.slice(1),
          monthOnlyLabel: monthOnly.charAt(0).toUpperCase() + monthOnly.slice(1),
          items: [],
        })
      } else {
        const fallback = locale === 'en' ? 'Archive' : 'Arkiv'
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

    map.get(key)!.items.push(item)
  }

  return Array.from(map.values())
}
