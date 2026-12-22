/**
 * Pure, deterministic band milestone evaluation, Stockholm anniversary calculation,
 * configuration normalization, and casual Swedish Discord message templates.
 *
 * Zero external AI dependencies; zero YouTube/Spotify milestones (YouTube milestones
 * are intentionally deferred due to YouTube API Services Developer Policies regarding
 * 30-day retention and third-party distribution; Spotify milestones are out of scope).
 */

export type MilestoneCategory =
  | 'completed_gigs'
  | 'unique_venues'
  | 'published_photos'
  | 'release_anniversary'
  | 'first_gig_anniversary'

export const ALL_MILESTONE_CATEGORIES: readonly MilestoneCategory[] = [
  'completed_gigs',
  'unique_venues',
  'published_photos',
  'release_anniversary',
  'first_gig_anniversary',
] as const

export type MilestoneDeliveryStatus =
  | 'suppressed_baseline'
  | 'pending_delivery'
  | 'delivered'
  | 'ambiguous_delivery'
  | 'failed'
  | 'skipped'

export interface BandMilestonesConfig {
  enabled: boolean
  baselineInitializedAt: number | null
  categories: Record<MilestoneCategory, boolean>
  categoryBaselines: Record<MilestoneCategory, number | null>
  thresholds: {
    completed_gigs: number[]
    unique_venues: number[]
    published_photos: number[]
  }
  maxPerRun: number
}

export interface MilestoneGigInput {
  id: string
  date: Date | number | string
  venue: string
  city: string
  status?: string | null
}

export interface MilestoneSongInput {
  id: string
  title: string
  releasedAt?: string | null
}

export interface MilestoneSnapshotInput {
  gigs: MilestoneGigInput[]
  publishedPhotoCount: number
  songs: MilestoneSongInput[]
  stockholmToday: string // YYYY-MM-DD in Europe/Stockholm
}

export interface EvaluatedMilestoneCandidate {
  milestoneKey: string
  category: MilestoneCategory
  thresholdOrYear: number
  subjectId: string | null
  title: string
  message: string
  /** Lower bypassed count thresholds crossed in the same run */
  bypassedByHigherThreshold?: boolean
}

export interface CurrentMilestoneMetrics {
  completedGigCount: number
  cancelledGigCount: number
  uniqueVenueCount: number
  publishedPhotoCount: number
  firstGigDate: string | null
  firstGigVenue: string | null
  firstGigCity: string | null
  firstGigId: string | null
  songsWithReleaseDateCount: number
}

export const STOCKHOLM_TZ = 'Europe/Stockholm'

export const DEFAULT_MILESTONES_CONFIG: BandMilestonesConfig = {
  enabled: false,
  baselineInitializedAt: null,
  categories: {
    completed_gigs: true,
    unique_venues: true,
    published_photos: true,
    release_anniversary: true,
    first_gig_anniversary: true,
  },
  categoryBaselines: {
    completed_gigs: null,
    unique_venues: null,
    published_photos: null,
    release_anniversary: null,
    first_gig_anniversary: null,
  },
  thresholds: {
    completed_gigs: [25, 50, 100, 150, 200],
    unique_venues: [10, 25, 50, 100],
    published_photos: [50, 100, 250, 500],
  },
  maxPerRun: 3,
}

export function formatStockholmIsoDate(input: Date | number | string): string | null {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return input.trim()
  }
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return null

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: STOCKHOLM_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  const day = parts.find((p) => p.type === 'day')?.value
  if (!year || !month || !day) return null
  return `${year}-${month}-${day}`
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/**
 * Checks whether `stockholmToday` (YYYY-MM-DD) is an annual anniversary (>= 1 year)
 * of `originIsoDate` (YYYY-MM-DD).
 * Leap-day rule: an origin date of YYYY-02-29 is celebrated on 02-29 in leap years
 * and on 02-28 in non-leap years.
 */
export function getAnniversaryYears(originIsoDate: string, stockholmToday: string): number | null {
  const originMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(originIsoDate)
  const todayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(stockholmToday)
  if (!originMatch || !todayMatch) return null

  const oYear = Number(originMatch[1])
  const oMonth = Number(originMatch[2])
  const oDay = Number(originMatch[3])

  const tYear = Number(todayMatch[1])
  const tMonth = Number(todayMatch[2])
  const tDay = Number(todayMatch[3])

  const years = tYear - oYear
  if (years < 1) return null

  if (oMonth === 2 && oDay === 29) {
    const targetDay = isLeapYear(tYear) ? 29 : 28
    return tMonth === 2 && tDay === targetDay ? years : null
  }

  return tMonth === oMonth && tDay === oDay ? years : null
}

export function normalizeThresholdList(raw: unknown, fallback: number[]): number[] {
  let values: unknown[]
  if (Array.isArray(raw)) {
    values = raw
  } else if (typeof raw === 'string') {
    values = raw.split(/[,\s;]+/).filter(Boolean)
  } else {
    return [...fallback]
  }

  const parsed = values
    .map((v) => Number.parseInt(String(v).trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 100000)

  const uniqueSorted = Array.from(new Set(parsed)).sort((a, b) => a - b).slice(0, 20)
  return uniqueSorted.length > 0 ? uniqueSorted : [...fallback]
}

export function normalizeMilestonesConfig(raw: unknown): BandMilestonesConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const cats = (input.categories && typeof input.categories === 'object' ? input.categories : {}) as Record<
    string,
    unknown
  >
  const thresh = (input.thresholds && typeof input.thresholds === 'object' ? input.thresholds : {}) as Record<
    string,
    unknown
  >

  const maxPerRunRaw = Number.parseInt(String(input.maxPerRun ?? DEFAULT_MILESTONES_CONFIG.maxPerRun), 10)
  const maxPerRun = Number.isFinite(maxPerRunRaw) ? Math.max(1, Math.min(5, maxPerRunRaw)) : 3

  const baselineRaw = input.baselineInitializedAt
  const baselineInitializedAt =
    typeof baselineRaw === 'number' && Number.isFinite(baselineRaw) && baselineRaw > 0 ? baselineRaw : null

  const categories: Record<MilestoneCategory, boolean> = {
    completed_gigs: cats.completed_gigs !== false,
    unique_venues: cats.unique_venues !== false,
    published_photos: cats.published_photos !== false,
    release_anniversary: cats.release_anniversary !== false,
    first_gig_anniversary: cats.first_gig_anniversary !== false,
  }

  const hasExplicitCategoryBaselines =
    input.categoryBaselines !== undefined &&
    input.categoryBaselines !== null &&
    typeof input.categoryBaselines === 'object'
  const rawCatBaselines = (hasExplicitCategoryBaselines ? input.categoryBaselines : {}) as Record<
    string,
    unknown
  >

  const normalizeCategoryBaseline = (cat: MilestoneCategory): number | null => {
    // A disabled category never retains an active baseline timestamp so re-enabling it
    // always requires fresh historical suppression before dispatch.
    if (!categories[cat]) return null
    if (!hasExplicitCategoryBaselines) {
      // Backward compatibility for legacy stored configs that predate per-category baselines.
      return baselineInitializedAt
    }
    const rawVal = rawCatBaselines[cat]
    return typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0 ? rawVal : null
  }

  const categoryBaselines: Record<MilestoneCategory, number | null> = {
    completed_gigs: normalizeCategoryBaseline('completed_gigs'),
    unique_venues: normalizeCategoryBaseline('unique_venues'),
    published_photos: normalizeCategoryBaseline('published_photos'),
    release_anniversary: normalizeCategoryBaseline('release_anniversary'),
    first_gig_anniversary: normalizeCategoryBaseline('first_gig_anniversary'),
  }

  return {
    enabled: input.enabled === true,
    baselineInitializedAt,
    categories,
    categoryBaselines,
    thresholds: {
      completed_gigs: normalizeThresholdList(thresh.completed_gigs, DEFAULT_MILESTONES_CONFIG.thresholds.completed_gigs),
      unique_venues: normalizeThresholdList(thresh.unique_venues, DEFAULT_MILESTONES_CONFIG.thresholds.unique_venues),
      published_photos: normalizeThresholdList(
        thresh.published_photos,
        DEFAULT_MILESTONES_CONFIG.thresholds.published_photos,
      ),
    },
    maxPerRun,
  }
}

export function computeMilestoneMetrics(input: MilestoneSnapshotInput): CurrentMilestoneMetrics {
  let completedGigCount = 0
  let cancelledGigCount = 0
  const venueKeys = new Set<string>()
  let firstGig: { date: string; venue: string; city: string; id: string } | null = null

  for (const gig of input.gigs) {
    const status = (gig.status || '').toLowerCase()
    if (status === 'cancelled') {
      cancelledGigCount++
      continue
    }

    const gigIsoDate = formatStockholmIsoDate(gig.date)
    const isCompleted = status === 'completed' || (gigIsoDate !== null && gigIsoDate < input.stockholmToday)
    if (!isCompleted) continue

    completedGigCount++

    const venueNorm = `${(gig.venue || '').trim().toLowerCase()}|${(gig.city || '').trim().toLowerCase()}`
    if (venueNorm !== '|') {
      venueKeys.add(venueNorm)
    }

    if (gigIsoDate && (!firstGig || gigIsoDate < firstGig.date)) {
      firstGig = {
        date: gigIsoDate,
        venue: (gig.venue || '').trim(),
        city: (gig.city || '').trim(),
        id: gig.id,
      }
    }
  }

  const songsWithReleaseDateCount = input.songs.filter(
    (s) => typeof s.releasedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.releasedAt.trim()),
  ).length

  return {
    completedGigCount,
    cancelledGigCount,
    uniqueVenueCount: venueKeys.size,
    publishedPhotoCount: Math.max(0, input.publishedPhotoCount),
    firstGigDate: firstGig?.date ?? null,
    firstGigVenue: firstGig?.venue ?? null,
    firstGigCity: firstGig?.city ?? null,
    firstGigId: firstGig?.id ?? null,
    songsWithReleaseDateCount,
  }
}

export function renderMilestoneCopy(params: {
  category: MilestoneCategory
  thresholdOrYear: number
  songTitle?: string
  venue?: string
  city?: string
  originDate?: string
}): { title: string; message: string } {
  const n = params.thresholdOrYear

  switch (params.category) {
    case 'completed_gigs':
      return {
        title: `🎸 NU HAR VI GJORT DET IGEN — ${n} SPELNINGAR!`,
        message: [
          `Det 7:e Gunget har nu genomfört **${n} spelningar**!`,
          '',
          `${n} kvällar med blues, svett, gitarrsträngar och åtminstone några rätt spelade toner.`,
          '',
          'Det här måste ju nästan firas. 🍻',
        ].join('\n'),
      }

    case 'unique_venues':
      return {
        title: `🗺️ ${n} OLIKA SCENER OCH SPELPLATSER!`,
        message: [
          `Vi har nu ställt upp förstärkarna på **${n} olika spelplatser**!`,
          '',
          'Från trånga pubhörn till riktiga scener — och fortfarande har ingen glömt kabelväskan helt och hållet.',
          '',
          'Skål för nya vägar och gamla rörförstärkare! 🎸',
        ].join('\n'),
      }

    case 'published_photos':
      return {
        title: `📸 ${n} PUBLICERADE BILDER I GALLERIET!`,
        message: [
          `Nu ligger det **${n} publicerade fotografier** i Det 7:e Gungets galleri!`,
          '',
          'Svettiga gung-ögonblick, dimmiga scenlampor och bevis på att vi faktiskt kommer ut ur replokalen ibland.',
          '',
          'Kika in i bildarkivet och njut av nostalgin! 🎞️',
        ].join('\n'),
      }

    case 'release_anniversary': {
      const title = params.songTitle || 'Vår låt'
      const yearLabel = n === 1 ? '1 år' : `${n} år`
      return {
        title: `💿 SLÄPPJUBILEUM: "${title}" fyller ${yearLabel}!`,
        message: [
          `Idag är det exakt **${yearLabel}** sedan vi släppte **${title}**${params.originDate ? ` (${params.originDate})` : ''}!`,
          '',
          'Dags att lägga på sjutummaren i jukeboxen och höja volymen ett snäpp till. 🎶',
        ].join('\n'),
      }
    }

    case 'first_gig_anniversary': {
      const yearLabel = n === 1 ? '1 år' : `${n} år`
      const place = [params.venue, params.city].filter(Boolean).join(', ')
      return {
        title: `🎂 ${yearLabel} SEDAN FÖRSTA DOKUMENTERADE SPELNINGEN!`,
        message: [
          `Idag är det **${yearLabel}** sedan vår första dokumenterade spelning${place ? ` på **${place}**` : ''}${params.originDate ? ` (${params.originDate})` : ''}!`,
          '',
          'Vilopulsen ligger fortfarande stabilt i 12-takt. Tack till alla som hängt med längs vägen! 🎸🍻',
        ].join('\n'),
      }
    }
  }
}

export function evaluateMilestoneCandidates(
  input: MilestoneSnapshotInput,
  config: BandMilestonesConfig,
): { metrics: CurrentMilestoneMetrics; candidates: EvaluatedMilestoneCandidate[] } {
  const metrics = computeMilestoneMetrics(input)
  const candidates: EvaluatedMilestoneCandidate[] = []

  // 1. Completed gigs thresholds
  if (config.categories.completed_gigs) {
    const crossed = config.thresholds.completed_gigs.filter((t) => metrics.completedGigCount >= t)
    const highest = crossed[crossed.length - 1]
    for (const t of crossed) {
      const copy = renderMilestoneCopy({ category: 'completed_gigs', thresholdOrYear: t })
      candidates.push({
        milestoneKey: `completed_gigs:${t}`,
        category: 'completed_gigs',
        thresholdOrYear: t,
        subjectId: null,
        title: copy.title,
        message: copy.message,
        bypassedByHigherThreshold: t !== highest,
      })
    }
  }

  // 2. Unique venues thresholds
  if (config.categories.unique_venues) {
    const crossed = config.thresholds.unique_venues.filter((t) => metrics.uniqueVenueCount >= t)
    const highest = crossed[crossed.length - 1]
    for (const t of crossed) {
      const copy = renderMilestoneCopy({ category: 'unique_venues', thresholdOrYear: t })
      candidates.push({
        milestoneKey: `unique_venues:${t}`,
        category: 'unique_venues',
        thresholdOrYear: t,
        subjectId: null,
        title: copy.title,
        message: copy.message,
        bypassedByHigherThreshold: t !== highest,
      })
    }
  }

  // 3. Published gallery photos thresholds
  if (config.categories.published_photos) {
    const crossed = config.thresholds.published_photos.filter((t) => metrics.publishedPhotoCount >= t)
    const highest = crossed[crossed.length - 1]
    for (const t of crossed) {
      const copy = renderMilestoneCopy({ category: 'published_photos', thresholdOrYear: t })
      candidates.push({
        milestoneKey: `published_photos:${t}`,
        category: 'published_photos',
        thresholdOrYear: t,
        subjectId: null,
        title: copy.title,
        message: copy.message,
        bypassedByHigherThreshold: t !== highest,
      })
    }
  }

  // 4. Release anniversaries (Europe/Stockholm)
  if (config.categories.release_anniversary) {
    for (const song of input.songs) {
      if (!song.releasedAt) continue
      const years = getAnniversaryYears(song.releasedAt.trim(), input.stockholmToday)
      if (!years) continue
      const copy = renderMilestoneCopy({
        category: 'release_anniversary',
        thresholdOrYear: years,
        songTitle: song.title,
        originDate: song.releasedAt.trim(),
      })
      candidates.push({
        milestoneKey: `release_anniversary:${song.id}:${years}`,
        category: 'release_anniversary',
        thresholdOrYear: years,
        subjectId: song.id,
        title: copy.title,
        message: copy.message,
      })
    }
  }

  // 5. First documented gig anniversary (Europe/Stockholm)
  if (config.categories.first_gig_anniversary && metrics.firstGigDate) {
    const years = getAnniversaryYears(metrics.firstGigDate, input.stockholmToday)
    if (years) {
      const copy = renderMilestoneCopy({
        category: 'first_gig_anniversary',
        thresholdOrYear: years,
        venue: metrics.firstGigVenue || undefined,
        city: metrics.firstGigCity || undefined,
        originDate: metrics.firstGigDate,
      })
      candidates.push({
        milestoneKey: `first_gig_anniversary:${years}`,
        category: 'first_gig_anniversary',
        thresholdOrYear: years,
        subjectId: metrics.firstGigId,
        title: copy.title,
        message: copy.message,
      })
    }
  }

  return { metrics, candidates }
}

export function buildLocalMilestonePreviews(
  config: BandMilestonesConfig,
  metrics: CurrentMilestoneMetrics,
): Array<{ category: MilestoneCategory; label: string; title: string; message: string }> {
  const nextGigThreshold =
    config.thresholds.completed_gigs.find((t) => t > metrics.completedGigCount) ??
    config.thresholds.completed_gigs[config.thresholds.completed_gigs.length - 1] ??
    50
  const nextVenueThreshold =
    config.thresholds.unique_venues.find((t) => t > metrics.uniqueVenueCount) ??
    config.thresholds.unique_venues[config.thresholds.unique_venues.length - 1] ??
    25
  const nextPhotoThreshold =
    config.thresholds.published_photos.find((t) => t > metrics.publishedPhotoCount) ??
    config.thresholds.published_photos[config.thresholds.published_photos.length - 1] ??
    100

  return [
    {
      category: 'completed_gigs',
      label: 'Genomförda spelningar',
      ...renderMilestoneCopy({ category: 'completed_gigs', thresholdOrYear: nextGigThreshold }),
    },
    {
      category: 'unique_venues',
      label: 'Unika spelplatser',
      ...renderMilestoneCopy({ category: 'unique_venues', thresholdOrYear: nextVenueThreshold }),
    },
    {
      category: 'published_photos',
      label: 'Publicerade foton',
      ...renderMilestoneCopy({ category: 'published_photos', thresholdOrYear: nextPhotoThreshold }),
    },
    {
      category: 'release_anniversary',
      label: 'Låtsläppsjubileum',
      ...renderMilestoneCopy({
        category: 'release_anniversary',
        thresholdOrYear: 1,
        songTitle: 'Exempellåt',
        originDate: '2025-05-01',
      }),
    },
    {
      category: 'first_gig_anniversary',
      label: 'Första dokumenterade spelningen',
      ...renderMilestoneCopy({
        category: 'first_gig_anniversary',
        thresholdOrYear: 1,
        venue: metrics.firstGigVenue || 'Klubben',
        city: metrics.firstGigCity || 'Stockholm',
        originDate: metrics.firstGigDate || '2025-01-01',
      }),
    },
  ]
}
