import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_TIMELINE_TIMEZONE,
  findNearestTimelineMarker,
  formatCalendarDate,
  formatCalendarIsoDate,
  formatGigDateInStockholm,
  getCalendarDateParts,
  getCalendarYear,
  getMobileTimelineMonths,
  getMobileTimelineYears,
  groupItemsByMonth,
  parseTimelineDate,
  resolveActiveTimelineGroupKey,
  resolveSelectedMobileYear,
} from '../../app/utils/timelineGroups.ts'
import { formatNewsDate } from '../../app/utils/news.ts'

test('groupItemsByMonth groups chronologically newest-first across multiple months and years', () => {
  const items = [
    { id: '1', date: '2024-03-10' },
    { id: '2', date: '2025-11-05' },
    { id: '3', date: '2025-11-20' },
    { id: '4', date: '2025-01-15' },
  ]

  const groups = groupItemsByMonth(items, (i) => i.date, 'sv')
  assert.deepEqual(
    groups.map((g) => ({ key: g.key, year: g.year, ids: g.items.map((x) => x.id) })),
    [
      { key: '2025-11', year: 2025, ids: ['3', '2'] },
      { key: '2025-01', year: 2025, ids: ['4'] },
      { key: '2024-03', year: 2024, ids: ['1'] },
    ],
  )
})

test('groupItemsByMonth handles mixed dated, pre-1970, undated, and invalid dates deterministically', () => {
  const items = [
    { id: 'missing-null', date: null },
    { id: 'missing-undef', date: undefined },
    { id: 'empty-str', date: '' },
    { id: 'zero', date: 0 },
    { id: 'invalid-str', date: 'not-a-date' },
    { id: 'invalid-cal', date: '2025-02-30' },
    { id: 'pre1970', date: '1969-07-20' },
    { id: 'dated-2025', date: '2025-05-12' },
  ]

  const svGroups = groupItemsByMonth(items, (i) => i.date, 'sv')
  assert.deepEqual(
    svGroups.map((g) => g.key),
    ['2025-05', '1969-07', 'undated'],
  )
  assert.equal(svGroups[2]?.year, 0)
  assert.equal(svGroups[2]?.monthLabel, 'Arkiv')
  assert.equal(svGroups[2]?.shortLabel, 'Arkiv')
  assert.equal(svGroups[2]?.monthOnlyLabel, 'Arkiv')
  assert.equal(svGroups[2]?.items.length, 6)

  const enGroups = groupItemsByMonth(items, (i) => i.date, 'en')
  assert.equal(enGroups[2]?.monthLabel, 'Archive')
  assert.equal(enGroups[2]?.shortLabel, 'Archive')
  assert.equal(enGroups[2]?.monthOnlyLabel, 'Archive')
})

test('groupItemsByMonth handles empty, single-group, and undated-only collections', () => {
  assert.deepEqual(groupItemsByMonth([], () => null, 'sv'), [])

  const single = groupItemsByMonth([{ id: 'only', date: '2025-08-01' }], (i) => i.date, 'en')
  assert.equal(single.length, 1)
  assert.equal(single[0]?.key, '2025-08')
  assert.match(single[0]?.monthLabel || '', /August 2025/i)

  const undatedOnly = groupItemsByMonth(
    [{ id: 'u1', date: null }, { id: 'u2', date: '' }],
    (i) => i.date,
    'en',
  )
  assert.equal(undatedOnly.length, 1)
  assert.equal(undatedOnly[0]?.key, 'undated')
  assert.equal(undatedOnly[0]?.year, 0)
  assert.equal(undatedOnly[0]?.monthLabel, 'Archive')
  assert.equal(undatedOnly[0]?.items.length, 2)
})

test('groupItemsByMonth keeps date-only and UTC boundary timestamps consistent in Europe/Stockholm', () => {
  // 2025-01-31T23:30:00Z is 2025-02-01 00:30 in Europe/Stockholm (CET, UTC+1)
  const items = [
    { id: 'boundary-utc', date: '2025-01-31T23:30:00.000Z' },
    { id: 'date-only', date: '2025-02-01' },
  ]
  const groups = groupItemsByMonth(items, (i) => i.date, 'sv')
  assert.equal(groups.length, 1)
  assert.equal(groups[0]?.key, '2025-02')
  assert.equal(groups[0]?.items.length, 2)
})

test('mobile year and month selectors keep Archive (year 0) accessible without activating a dated year', () => {
  const groups = groupItemsByMonth(
    [
      { id: 'a', date: '2025-06-01' },
      { id: 'b', date: '2025-03-01' },
      { id: 'c', date: '2024-12-01' },
      { id: 'u', date: null },
    ],
    (i) => i.date,
    'sv',
  )

  const svYears = getMobileTimelineYears(groups, 'sv')
  assert.deepEqual(svYears, [
    { year: 2025, label: '2025' },
    { year: 2024, label: '2024' },
    { year: 0, label: 'Arkiv' },
  ])

  const enYears = getMobileTimelineYears(groups, 'en')
  assert.equal(enYears[2]?.label, 'Archive')

  // Selecting undated must keep year === 0, never coerce to 2025
  const selectedForUndated = resolveSelectedMobileYear(groups, 'undated', 'sv')
  assert.equal(selectedForUndated, 0)

  const monthsForUndated = getMobileTimelineMonths(groups, selectedForUndated)
  assert.deepEqual(monthsForUndated.map((g) => g.key), ['undated'])

  // Invalid/stale activeKey falls back to first available year
  const selectedForStale = resolveSelectedMobileYear(groups, '2020-01', 'sv')
  assert.equal(selectedForStale, 2025)
  assert.deepEqual(
    getMobileTimelineMonths(groups, selectedForStale).map((g) => g.key),
    ['2025-06', '2025-03'],
  )

  // Empty groups resolve to null
  assert.equal(resolveSelectedMobileYear([], '', 'sv'), null)
})

test('findNearestTimelineMarker maps pointer Y accurately across variable marker heights and gaps', () => {
  // Variable heights: first-of-year taller (28px), normal dots (16px), active taller (24px), with gaps
  const markers = [
    { key: '2025-12', top: 100, bottom: 128 },
    { key: '2025-11', top: 134, bottom: 150 },
    { key: '2025-10', top: 156, bottom: 180 },
    { key: '2024-12', top: 186, bottom: 214 },
    { key: 'undated', top: 220, bottom: 244 },
  ]

  // Exact hits
  assert.equal(findNearestTimelineMarker(markers, 102), '2025-12')
  assert.equal(findNearestTimelineMarker(markers, 142), '2025-11')
  assert.equal(findNearestTimelineMarker(markers, 175), '2025-10')
  assert.equal(findNearestTimelineMarker(markers, 200), '2024-12')
  assert.equal(findNearestTimelineMarker(markers, 232), 'undated')

  // Above top and below bottom clamp to first / last
  assert.equal(findNearestTimelineMarker(markers, 40), '2025-12')
  assert.equal(findNearestTimelineMarker(markers, 400), 'undated')

  // Gap between 2025-11 (center 142) and 2025-10 (center 168): y=152 is closer to 142
  assert.equal(findNearestTimelineMarker(markers, 152), '2025-11')
  assert.equal(findNearestTimelineMarker([], 150), null)
})

test('resolveActiveTimelineGroupKey handles top, middle, and bottom-of-page accuracy', () => {
  const sections = [
    { key: '2025-12', top: -600, bottom: -200 },
    { key: '2025-11', top: -180, bottom: 150 },
    { key: '2025-10', top: 170, bottom: 420 },
    { key: 'undated', top: 440, bottom: 620 },
  ]

  // Normal mid-page: 2025-10 spans anchorY 200
  assert.equal(
    resolveActiveTimelineGroupKey(sections, { anchorY: 200, atBottom: false, viewportHeight: 800 }),
    '2025-10',
  )

  // Bottom of page: last visible section ('undated') wins even though its top (440) > anchorY (200)
  assert.equal(
    resolveActiveTimelineGroupKey(sections, { anchorY: 200, atBottom: true, viewportHeight: 800 }),
    'undated',
  )

  // Above all sections: first section wins
  const belowFold = [
    { key: '2025-12', top: 320, bottom: 600 },
    { key: '2025-11', top: 620, bottom: 900 },
  ]
  assert.equal(
    resolveActiveTimelineGroupKey(belowFold, { anchorY: 200, atBottom: false, viewportHeight: 800 }),
    '2025-12',
  )
})

test('calendar date utilities agree across Dec 31 / Jan 1, month boundaries, DST transitions, and date-only values', () => {
  assert.equal(DEFAULT_TIMELINE_TIMEZONE, 'Europe/Stockholm')

  // 1. Dec 31 / Jan 1 UTC boundary: 2024-12-31T23:30:00Z is 2025-01-01 00:30 CET in Stockholm
  const newYearBoundary = '2024-12-31T23:30:00.000Z'
  assert.equal(getCalendarYear(newYearBoundary), 2025)
  assert.deepEqual(getCalendarDateParts(newYearBoundary), { year: 2025, month: 1, day: 1 })
  assert.equal(formatCalendarIsoDate(newYearBoundary), '2025-01-01')

  const nyGroups = groupItemsByMonth([{ id: 'ny', date: newYearBoundary }], (x) => x.date, 'en')
  assert.equal(nyGroups[0]?.key, '2025-01')
  assert.equal(nyGroups[0]?.year, 2025)

  const nyGig = formatGigDateInStockholm(newYearBoundary, 'en')
  assert.equal(nyGig.year, 2025)
  assert.equal(nyGig.day, '1')
  assert.equal(nyGig.isoDate, '2025-01-01')
  assert.match(nyGig.month, /^JAN/i)

  const nyNews = formatNewsDate(newYearBoundary, 'en', 'long')
  assert.match(nyNews, /January 1, 2025/)

  // 2. Date-only value remains stable across every visitor timezone (Stockholm, UTC, LA, Tokyo)
  const dateOnly = '2025-01-01'
  for (const tz of ['Europe/Stockholm', 'UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
    assert.deepEqual(getCalendarDateParts(dateOnly, tz), { year: 2025, month: 1, day: 1 })
    assert.equal(getCalendarYear(dateOnly, tz), 2025)
    assert.equal(formatCalendarIsoDate(dateOnly, tz), '2025-01-01')
    const grouped = groupItemsByMonth([{ id: 'd', date: dateOnly }], (x) => x.date, 'en', tz)
    assert.equal(grouped[0]?.key, '2025-01')
  }

  // 3. Swedish spring-forward DST boundary: 2025-03-30 01:00 UTC -> 03:00 CEST (UTC+2)
  //    And 2025-03-31T22:30:00Z is 2025-04-01 00:30 CEST in Stockholm (month boundary under CEST!)
  const cestMonthBoundary = '2025-03-31T22:30:00.000Z'
  assert.deepEqual(getCalendarDateParts(cestMonthBoundary), { year: 2025, month: 4, day: 1 })
  assert.equal(groupItemsByMonth([{ id: 'cest', date: cestMonthBoundary }], (x) => x.date, 'sv')[0]?.key, '2025-04')
  assert.equal(formatGigDateInStockholm(cestMonthBoundary, 'sv').time, '00:30')

  // 4. Swedish fall-back DST boundary: 2025-10-26 01:00 UTC -> 02:00 CET (UTC+1)
  //    2025-10-31T22:30:00Z is 2025-10-31 23:30 CET (still October!), whereas 2025-10-31T23:30:00Z is 2025-11-01 00:30 CET
  const cetStillOct = '2025-10-31T22:30:00.000Z'
  const cetNov = '2025-10-31T23:30:00.000Z'
  assert.equal(groupItemsByMonth([{ id: 'oct', date: cetStillOct }], (x) => x.date, 'sv')[0]?.key, '2025-10')
  assert.equal(groupItemsByMonth([{ id: 'nov', date: cetNov }], (x) => x.date, 'sv')[0]?.key, '2025-11')

  // 5. Explicit timezone comparison: same instant grouped in different explicit timezones
  assert.equal(getCalendarYear(newYearBoundary, 'America/Los_Angeles'), 2024)
  assert.equal(getCalendarYear(newYearBoundary, 'UTC'), 2024)
  assert.equal(getCalendarYear(newYearBoundary, 'Europe/Stockholm'), 2025)
  assert.equal(getCalendarYear(newYearBoundary, 'Asia/Tokyo'), 2025)

  // 6. Null, missing, invalid, and undated records return null / empty safely
  for (const invalid of [null, undefined, '', 0, 'invalid', '2025-02-30']) {
    assert.equal(parseTimelineDate(invalid), null)
    assert.equal(getCalendarDateParts(invalid), null)
    assert.equal(getCalendarYear(invalid), null)
    assert.equal(formatCalendarIsoDate(invalid), '')
    assert.equal(formatCalendarDate(invalid, 'sv'), '')
    assert.equal(formatNewsDate(invalid, 'en'), '')
  }
})

test('groupItemsByMonth reuses Intl.DateTimeFormat across large item sets without per-item construction', () => {
  const originalDateTimeFormat = Intl.DateTimeFormat
  let constructionCount = 0

  // Proxy Intl.DateTimeFormat to count fresh constructions
  const CountingDateTimeFormat = new Proxy(originalDateTimeFormat, {
    construct(target, args, newTarget) {
      constructionCount += 1
      return Reflect.construct(target, args, newTarget)
    },
  })

  Intl.DateTimeFormat = CountingDateTimeFormat
  try {
    const items = Array.from({ length: 120 }, (_, i) => {
      const year = 2026 - Math.floor(i / 12)
      const month = String(12 - (i % 12)).padStart(2, '0')
      return { id: `item-${i}`, date: `${year}-${month}-15T12:00:00.000Z` }
    })

    // Use a fresh timezone string to avoid pre-warmed cache from earlier tests
    const groups = groupItemsByMonth(items, (x) => x.date, 'sv', 'Europe/Oslo')
    assert.equal(groups.length, 120)
    // At most 4 formatters (yearMonth, long, short, monthOnly) — never 120!
    assert.ok(constructionCount <= 4, `Expected <= 4 Intl.DateTimeFormat constructions, got ${constructionCount}`)
  } finally {
    Intl.DateTimeFormat = originalDateTimeFormat
  }
})
