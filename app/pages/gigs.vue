<script setup lang="ts">
import type { GigItem } from '~/components/GigTicketStub.vue'

const { t, locale } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: () => `${t('seo.gigs_title')}`,
  description: () => t('seo.gigs_desc'),
  ogTitle: () => `${t('seo.gigs_og_title')}`,
  ogDescription: () => t('seo.gigs_og_desc'),
  ogImage: '/media/og/og-share.jpg',
})

interface Gig {
  id: string
  date: number | string
  venue: string
  city: string
  ticketUrl: string | null
  status: 'upcoming' | 'sold_out' | 'free' | 'cancelled' | 'completed' | null
  notesSv: string | null
  notesEn: string | null
  posterUrl?: string | null
  setlist: string | null
}

const { data: gigsData } = await useFetch<{ upcoming: Gig[]; past: Gig[]; all: Gig[] }>('/api/gigs')

const currentTab = ref<'upcoming' | 'past'>('upcoming')
const selectedPastYear = ref<string>('all')
const selectedPastCity = ref<string>('all')

const upcomingGigs = computed(() => gigsData.value?.upcoming || [])
const pastGigs = computed(() => gigsData.value?.past || [])

const pastYears = computed(() => {
  const years = new Set<number>()
  for (const g of pastGigs.value) {
    const y = getCalendarYear(g.date)
    if (y !== null) years.add(y)
  }
  return Array.from(years).sort((a, b) => b - a)
})

const pastCities = computed(() => {
  const cities = new Set<string>()
  for (const g of pastGigs.value) {
    const c = (g.city || '').trim()
    if (c) cities.add(c)
  }
  return Array.from(cities).sort((a, b) => a.localeCompare(b, locale.value === 'en' ? 'en' : 'sv'))
})

const filteredPastGigs = computed(() => {
  return pastGigs.value.filter((g) => {
    if (selectedPastYear.value !== 'all') {
      const y = getCalendarYear(g.date)
      if (y === null || String(y) !== selectedPastYear.value) {
        return false
      }
    }
    if (selectedPastCity.value !== 'all' && (g.city || '').trim() !== selectedPastCity.value) {
      return false
    }
    return true
  })
})

const pastGigGroups = computed(() =>
  groupItemsByMonth(filteredPastGigs.value, (g) => g.date, locale.value),
)

const activePastMonthKey = ref('')
const { scrollToElement, cancel: cancelSmoothScroll, isScrolling } = useSmoothScroll()
let programmaticTargetKey: string | null = null
let scrollSpyRaf = 0

watch(
  pastGigGroups,
  (groups) => {
    cancelSmoothScroll()
    programmaticTargetKey = null
    if (groups.length === 0) {
      activePastMonthKey.value = ''
      return
    }
    if (!groups.some((g) => g.key === activePastMonthKey.value)) {
      activePastMonthKey.value = groups[0]!.key
    }
  },
  { immediate: true },
)

watch(currentTab, () => {
  cancelSmoothScroll()
  programmaticTargetKey = null
})

const rightAlignedPastGigIds = computed(() => {
  const ids = new Set<string>()
  let idx = 0
  for (const group of pastGigGroups.value) {
    for (const g of group.items) {
      if (idx % 2 === 1) ids.add(g.id)
      idx += 1
    }
  }
  return ids
})

const isPastGigRightAligned = (gigId: string) => rightAlignedPastGigIds.value.has(gigId)

const updateActivePastMonthNow = () => {
  if (currentTab.value !== 'past' || isScrolling.value || programmaticTargetKey !== null) return
  const sections = pastGigGroups.value
    .map((group) => {
      const el = document.getElementById(`gig-month-${group.key}`)
      if (!el) return null
      const rect = el.getBoundingClientRect()
      return { key: group.key, top: rect.top, bottom: rect.bottom }
    })
    .filter((s): s is { key: string; top: number; bottom: number } => s !== null)

  const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4
  const resolved = resolveActiveTimelineGroupKey(sections, {
    anchorY: 200,
    atBottom,
    viewportHeight: window.innerHeight,
  })
  if (resolved) {
    activePastMonthKey.value = resolved
  }
}

const scheduleActivePastMonthUpdate = () => {
  if (scrollSpyRaf) return
  scrollSpyRaf = window.requestAnimationFrame(() => {
    scrollSpyRaf = 0
    updateActivePastMonthNow()
  })
}

const scrollToPastMonth = async (groupKey: string) => {
  activePastMonthKey.value = groupKey
  programmaticTargetKey = groupKey
  // Wait for any reactive layout change (e.g. mobile month bar height changing on year switch)
  // before measuring the destination element's position.
  await nextTick()
  if (programmaticTargetKey !== groupKey) return
  scrollToElement(
    `gig-month-${groupKey}`,
    96,
    () => {
      programmaticTargetKey = null
    },
    () => {
      programmaticTargetKey = null
      scheduleActivePastMonthUpdate()
    },
  )
}

onMounted(() => {
  window.addEventListener('scroll', scheduleActivePastMonthUpdate, { passive: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', scheduleActivePastMonthUpdate)
  if (scrollSpyRaf) {
    window.cancelAnimationFrame(scrollSpyRaf)
    scrollSpyRaf = 0
  }
})

// Vintage Poster Studio Modal State
const selectedPosterGig = ref<GigItem | null>(null)
const isPosterModalOpen = ref(false)

const openPoster = (gig: GigItem) => {
  selectedPosterGig.value = gig
  isPosterModalOpen.value = true
}

// Schema.org MusicEvents for Google Search Rich Results
const eventsStructuredData = computed(() => {
  return upcomingGigs.value.map(gig => ({
    '@context': 'https://schema.org',
    '@type': 'MusicEvent',
    name: `Det 7:e Gunget live på ${gig.venue}`,
    startDate: formatCalendarIsoDate(gig.date),
    eventStatus: gig.status === 'cancelled' ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: {
      '@type': 'Place',
      name: gig.venue,
      address: {
        '@type': 'PostalAddress',
        addressLocality: gig.city,
        addressCountry: 'SE',
      },
    },
    performer: {
      '@type': 'MusicGroup',
      name: 'Det 7:e Gunget',
      url: 'https://det7egunget.se',
    },
    offers: gig.ticketUrl ? {
      '@type': 'Offer',
      url: gig.ticketUrl,
      availability: gig.status === 'sold_out' ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
    } : {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'SEK',
      availability: 'https://schema.org/InStock',
    },
  }))
})

useHead({
  script: [
    {
      type: 'application/ld+json',
      innerHTML: computed(() => JSON.stringify(eventsStructuredData.value).replace(/</g, '\\u003c')),
    },
  ],
})

const expandedSetlists = ref<Set<string>>(new Set())

const toggleGigSetlist = (gigId: string) => {
  if (expandedSetlists.value.has(gigId)) {
    expandedSetlists.value.delete(gigId)
  } else {
    expandedSetlists.value.add(gigId)
  }
}

export interface SetlistTrackItem {
  id?: string
  title?: string
  artist?: string
  isOriginal?: boolean | null
  setName?: string
  duration?: number
}

const parseGigSetlist = (setlistRaw: unknown): SetlistTrackItem[] => {
  if (!setlistRaw) return []
  if (Array.isArray(setlistRaw)) return setlistRaw as SetlistTrackItem[]
  if (typeof setlistRaw === 'string') {
    try {
      const parsed = JSON.parse(setlistRaw)
      return Array.isArray(parsed) ? (parsed as SetlistTrackItem[]) : []
    } catch {
      return []
    }
  }
  return []
}

const groupGigSetlist = (setlistRaw: unknown): Record<string, SetlistTrackItem[]> => {
  const tracks = parseGigSetlist(setlistRaw)
  if (!tracks.length) return {}
  const groups: Record<string, SetlistTrackItem[]> = {}
  for (const track of tracks) {
    const setName = track.setName || 'Set 1'
    if (!groups[setName]) {
      groups[setName] = []
    }
    groups[setName].push(track)
  }
  return groups
}

const formatGigDate = (dateVal: number | string | Date) => formatGigDateInStockholm(dateVal, locale.value)
</script>

<template>
  <div class="relative min-h-screen pb-24 overflow-hidden">
    <!-- Atmospheric Ticket Booth Background -->
    <div class="absolute inset-0 -z-10 pointer-events-none">
      <NuxtImg
        src="/media/brand/ticket_booth_bg.webp"
        alt="Vintage ticket booth"
        class="w-full h-full object-cover opacity-15 filter blur-sm scale-105"
        priority
      />
      <div class="absolute inset-0 bg-linear-to-b from-base-100 via-base-100/90 to-base-100" />
      <div class="absolute top-20 left-1/2 -translate-x-1/2 w-200 h-125 bg-primary/10 rounded-full blur-[140px]" />
      <div class="absolute top-40 right-1/4 w-100 h-100 bg-secondary/10 rounded-full blur-[100px]" />
    </div>

    <div class="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-6 sm:space-y-8">

      <!-- GIGS PAGE HEADER -->
      <PageHeader :title="t('gigs.page_title')" :description="t('gigs.desc')" />

      <!-- LIVE GIG COUNTDOWN BANNER -->
      <GigCountdownBanner :gigs="upcomingGigs" class="max-w-5xl mx-auto" />

      <!-- TICKET BOOTH WINDOW / COUNTER -->
      <div class="max-w-5xl mx-auto">
        <!-- Booth Window Frame -->
        <div class="rounded-4xl sm:rounded-[48px] bg-linear-to-b from-base-200/90 via-base-100 to-base-200 dark:from-[#2a1d15] dark:via-[#1a120c] dark:to-[#0d0907] border-4 border-primary/40 px-4 sm:px-8 pb-4 sm:pb-8 pt-5 sm:pt-6 shadow-2xl dark:shadow-[0_0_60px_rgba(200,121,63,0.2)] relative">
          <!-- Outer glow -->
          <div class="absolute -inset-1 rounded-[34px] sm:rounded-[50px] bg-linear-to-r from-secondary/20 via-primary/30 to-secondary/20 blur-sm pointer-events-none -z-10" />

          <!-- Glass Window Header with "TICKETS" sign -->
          <div class="flex flex-col items-center justify-center mb-6 relative">
            <!-- "OPEN" / "CLOSED" neon badge (above) - dynamic based on active tab -->
            <div
              class="inline-flex items-center gap-2.5 px-5 py-1.5 rounded-full border-2 text-sm sm:text-base font-mono font-black uppercase tracking-[0.2em] transition-all duration-300"
              :class="
                currentTab === 'upcoming'
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 shadow-[0_0_16px_rgba(16,185,129,0.25)]'
                  : 'bg-rose-500/10 border-rose-500/40 text-rose-600 dark:text-rose-400 shadow-[0_0_16px_rgba(244,63,94,0.25)]'
              "
            >
              <span
                class="w-2.5 h-2.5 rounded-full transition-all duration-300"
                :class="
                  currentTab === 'upcoming'
                    ? 'bg-emerald-500 animate-pulse shadow-[0_0_10px_rgba(16,185,129,0.9)]'
                    : 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.9)]'
                "
              />
              <span>{{ currentTab === 'upcoming' ? t('gigs.open') : t('gigs.closed') }}</span>
              <span
                class="w-2.5 h-2.5 rounded-full transition-all duration-300"
                :class="
                  currentTab === 'upcoming'
                    ? 'bg-emerald-500 animate-pulse shadow-[0_0_10px_rgba(16,185,129,0.9)]'
                    : 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.9)]'
                "
              />
            </div>

            <!-- Biljettluckan sign with symmetric spacing from ÖPPEN -->
            <div class="mt-5 sm:mt-6 inline-flex items-center gap-3 px-8 py-2.5 rounded-full bg-linear-to-r from-base-300 via-base-200 to-base-300 dark:from-[#1a1310] dark:via-[#3a2618] dark:to-[#1a1310] border-2 border-primary/60 shadow-lg">
              <span class="text-primary text-sm">🎫</span>
              <span class="font-heading text-xl sm:text-2xl text-primary dark:text-secondary uppercase tracking-[0.25em] font-black">
                {{ t('gigs.ticket_booth') }}
              </span>
              <span class="text-primary text-sm">🎫</span>
            </div>
          </div>

          <!-- Tab Switcher (Upcoming / Past): Vintage Mechanical Join Pushbuttons -->
          <div class="flex items-center justify-center mb-8">
            <div class="join gunget-join" role="group" :aria-label="t('gigs.ticket_booth')">
              <button
                type="button"
                class="join-item gunget-join-btn px-5 py-2.5 text-sm"
                :class="currentTab === 'upcoming' ? 'gunget-join-active' : ''"
                :aria-pressed="currentTab === 'upcoming'"
                @click="currentTab = 'upcoming'"
              >
                🎤 {{ t('gigs.upcoming_tab') }} ({{ upcomingGigs.length }})
              </button>
              <button
                type="button"
                class="join-item gunget-join-btn px-5 py-2.5 text-sm"
                :class="currentTab === 'past' ? 'gunget-join-active' : ''"
                :aria-pressed="currentTab === 'past'"
                @click="currentTab = 'past'"
              >
                📜 {{ t('gigs.past_tab') }} ({{ pastGigs.length }})
              </button>
            </div>
          </div>

          <!-- ======================= -->
          <!-- UPCOMING GIGS AS TICKET STUBS -->
          <!-- ======================= -->
          <div v-if="currentTab === 'upcoming'" class="space-y-6">
            <div v-if="upcomingGigs.length > 0" class="space-y-6">
              <GigTicketStub
                v-for="(gig, idx) in upcomingGigs"
                :key="gig.id"
                :gig="gig"
                :index="idx"
                @open-poster="openPoster"
              />
            </div>

            <!-- No Upcoming Gigs -->
            <div v-else class="py-10 space-y-6">
              <div class="text-center space-y-4">
                <span class="text-5xl">🎸</span>
                <h2 class="text-xl font-heading text-primary">{{ t('gigs.no_confirmed') }}</h2>
                <p class="text-sm text-base-content/70 max-w-md mx-auto">
                  {{ t('gigs.no_upcoming') }}
                </p>
              </div>

              <div
                v-if="pastGigs[0]"
                class="max-w-xl mx-auto p-5 rounded-2xl border border-secondary/30 bg-base-200/75 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
              >
                <div class="space-y-1 min-w-0">
                  <span class="badge badge-secondary badge-xs font-mono font-bold uppercase tracking-wider">
                    📜 {{ locale === 'en' ? 'Latest show' : 'Senaste spelningen' }}
                  </span>
                  <h3 class="font-heading text-lg text-primary font-bold truncate">
                    {{ pastGigs[0].venue }} · {{ pastGigs[0].city }}
                  </h3>
                  <p class="text-xs font-mono text-base-content/65">
                    {{ formatGigDate(pastGigs[0].date).day }} {{ formatGigDate(pastGigs[0].date).month }} {{ formatGigDate(pastGigs[0].date).year }}
                  </p>
                </div>
                <button
                  type="button"
                  class="btn btn-outline btn-secondary btn-sm rounded-full font-bold shrink-0 cursor-pointer"
                  @click="currentTab = 'past'"
                >
                  {{ locale === 'en' ? 'See archive →' : 'Visa arkiv →' }}
                </button>
              </div>
            </div>
          </div>

          <!-- ======================= -->
          <!-- PAST GIGS CHRONOLOGICAL TIMELINE ARCHIVE -->
          <!-- ======================= -->
          <div v-else class="space-y-5">
            <!-- Discoverable Year & City Filters (generated from real past gig data; shown only when >1 option exists) -->
            <div
              v-if="pastGigs.length > 0 && (pastYears.length > 1 || pastCities.length > 1)"
              class="flex flex-col sm:flex-row flex-wrap items-start sm:items-center justify-between gap-3 p-3.5 rounded-2xl bg-base-200/60 border border-primary/20"
            >
              <div v-if="pastYears.length > 1" class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="locale === 'en' ? 'Filter by year' : 'Filtrera efter år'">
                <span class="text-[11px] font-mono uppercase tracking-wider text-secondary font-bold mr-1">
                  {{ locale === 'en' ? 'Year:' : 'År:' }}
                </span>
                <button
                  type="button"
                  class="btn btn-xs rounded-full font-mono cursor-pointer"
                  :class="selectedPastYear === 'all' ? 'btn-primary font-bold' : 'btn-outline border-primary/30'"
                  :aria-pressed="selectedPastYear === 'all'"
                  @click="selectedPastYear = 'all'"
                >
                  {{ locale === 'en' ? 'All' : 'Alla' }}
                </button>
                <button
                  v-for="yr in pastYears"
                  :key="yr"
                  type="button"
                  class="btn btn-xs rounded-full font-mono cursor-pointer"
                  :class="selectedPastYear === String(yr) ? 'btn-primary font-bold' : 'btn-outline border-primary/30'"
                  :aria-pressed="selectedPastYear === String(yr)"
                  @click="selectedPastYear = String(yr)"
                >
                  {{ yr }}
                </button>
              </div>

              <div v-if="pastCities.length > 1" class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="locale === 'en' ? 'Filter by city' : 'Filtrera efter stad'">
                <span class="text-[11px] font-mono uppercase tracking-wider text-secondary font-bold mr-1">
                  {{ locale === 'en' ? 'City:' : 'Stad:' }}
                </span>
                <button
                  type="button"
                  class="btn btn-xs rounded-full font-mono cursor-pointer"
                  :class="selectedPastCity === 'all' ? 'btn-secondary font-bold' : 'btn-outline border-secondary/30'"
                  :aria-pressed="selectedPastCity === 'all'"
                  @click="selectedPastCity = 'all'"
                >
                  {{ locale === 'en' ? 'All' : 'Alla' }}
                </button>
                <button
                  v-for="city in pastCities"
                  :key="city"
                  type="button"
                  class="btn btn-xs rounded-full font-mono cursor-pointer"
                  :class="selectedPastCity === city ? 'btn-secondary font-bold' : 'btn-outline border-secondary/30'"
                  :aria-pressed="selectedPastCity === city"
                  @click="selectedPastCity = city"
                >
                  {{ city }}
                </button>
              </div>
            </div>

            <!-- News-style Timeline Navigator (Mobile/Tablet Join Quick-Jump + Desktop Right Scrubber) -->
            <TimelineNavigator
              :groups="pastGigGroups"
              :active-key="activePastMonthKey"
              :aria-label="locale === 'en' ? 'Past gigs timeline navigation' : 'Tidslinjenavigering för tidigare spelningar'"
              @jump="scrollToPastMonth"
            />

            <!-- News-style Month/Year Grouped Staggered Chronological Timeline -->
            <div v-if="pastGigGroups.length > 0" class="space-y-8">
              <section
                v-for="group in pastGigGroups"
                :id="`gig-month-${group.key}`"
                :key="group.key"
                class="scroll-mt-24 space-y-4"
              >
                <div class="flex items-center gap-3">
                  <h3 class="font-heading text-lg sm:text-xl font-bold text-primary whitespace-nowrap">
                    {{ group.monthLabel }}
                  </h3>
                  <div class="h-px flex-1 bg-primary/20" />
                  <span class="text-xs font-mono text-base-content/55">
                    {{ group.items.length }}
                  </span>
                </div>

                <div class="relative flex flex-col gap-5">
                  <div class="hidden md:block absolute left-1/2 top-0 bottom-0 w-px bg-primary/20 -translate-x-1/2 pointer-events-none" />

                  <article
                    v-for="gig in group.items"
                    :key="gig.id"
                    class="w-full md:w-[68%] lg:w-[64%] relative z-10 rounded-xl border border-primary/20 bg-base-200/70 hover:bg-base-200/90 transition-colors p-4 space-y-3 shadow-md"
                    :class="isPastGigRightAligned(gig.id) ? 'md:ml-auto' : 'md:mr-auto'"
                  >
                    <div class="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                      <!-- Faded date stub -->
                      <div class="bg-base-300 text-base-content/75 text-center px-3.5 py-2 rounded-lg font-mono text-xs font-bold min-w-20 border border-primary/15 shrink-0">
                        <div class="text-lg font-heading font-black text-primary">{{ formatGigDate(gig.date).day }}</div>
                        <div class="text-[10px] tracking-wider">{{ formatGigDate(gig.date).month }} {{ formatGigDate(gig.date).year }}</div>
                      </div>

                      <!-- Optional Poster Thumbnail -->
                      <button
                        v-if="gig.posterUrl"
                        type="button"
                        class="w-12 h-16 rounded-md overflow-hidden border border-primary/35 shadow shrink-0 cursor-pointer hover:scale-105 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        :aria-label="locale === 'en' ? `View poster for ${gig.venue}` : `Visa affisch för ${gig.venue}`"
                        @click="openPoster(gig as unknown as GigItem)"
                      >
                        <NuxtImg
                          :src="gig.posterUrl"
                          :provider="resolveNuxtImgProvider(gig.posterUrl)"
                          :alt="gig.venue"
                          width="96"
                          height="128"
                          class="w-full h-full object-cover"
                          loading="lazy"
                        />
                      </button>

                      <div class="grow min-w-0">
                        <h4 class="font-heading text-lg text-primary font-bold">{{ gig.venue }}</h4>
                        <span class="text-xs font-mono text-secondary font-semibold">{{ gig.city }}</span>
                        <p v-if="gig.notesSv || gig.notesEn" class="text-xs text-base-content/65 italic mt-1">
                          "{{ locale === 'en' && gig.notesEn ? gig.notesEn : gig.notesSv }}"
                        </p>
                      </div>

                      <div class="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          v-if="parseGigSetlist(gig.setlist).length > 0"
                          type="button"
                          class="btn btn-xs btn-outline btn-secondary rounded-full font-bold inline-flex items-center gap-1 cursor-pointer"
                          :aria-expanded="expandedSetlists.has(gig.id)"
                          @click="toggleGigSetlist(gig.id)"
                        >
                          <span class="swap swap-rotate" :class="expandedSetlists.has(gig.id) ? 'swap-active' : ''" aria-hidden="true">
                            <span class="swap-on">▴</span>
                            <span class="swap-off">▾</span>
                          </span>
                          <span>{{ expandedSetlists.has(gig.id) ? t('gigs.hide_setlist') : t('gigs.show_setlist', { count: parseGigSetlist(gig.setlist).length }) }}</span>
                        </button>

                        <!-- "Played" stamp -->
                        <div class="font-mono font-black text-[10px] uppercase text-base-content/45 border-2 border-base-content/20 px-3 py-1 rounded-full transform -rotate-6">
                          ✓ {{ t('gigs.played') }}
                        </div>
                      </div>
                    </div>

                    <!-- Expandable Past Gig Setlist -->
                    <div
                      v-if="expandedSetlists.has(gig.id) && parseGigSetlist(gig.setlist).length > 0"
                      class="p-4 rounded-xl bg-base-300/60 border border-primary/20 space-y-3 select-text"
                    >
                      <div class="text-xs font-mono font-bold text-secondary uppercase flex items-center justify-between">
                        <span>📋 {{ t('gigs.played_setlist', { venue: gig.venue }) }}</span>
                        <span>{{ t('gigs.total_songs', { count: parseGigSetlist(gig.setlist).length }) }}</span>
                      </div>

                      <div class="space-y-3">
                        <div
                          v-for="(setTracks, sName) in groupGigSetlist(gig.setlist)"
                          :key="sName"
                          class="space-y-1.5"
                        >
                          <div class="text-[11px] font-mono font-bold text-primary border-b border-primary/15 pb-0.5">
                            ▶ {{ sName }} {{ t('gigs.songs_count', { count: setTracks.length }) }}
                          </div>
                          <div class="grid sm:grid-cols-2 gap-2 text-xs font-mono">
                            <div
                              v-for="(track, tIdx) in setTracks"
                              :key="tIdx"
                              class="flex items-center justify-between p-1.5 rounded bg-base-100/70"
                            >
                              <span class="truncate">{{ tIdx + 1 }}. {{ track.title }}</span>
                              <NuxtLink
                                v-if="track.isOriginal"
                                :to="localePath('/lyrics')"
                                class="badge badge-xs badge-primary font-bold"
                              >
                                Text
                              </NuxtLink>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </article>
                </div>
              </section>
            </div>
            <div v-else class="p-8 text-center text-sm text-base-content/60">
              {{ pastGigs.length > 0 ? (locale === 'en' ? 'No past gigs match the selected filter.' : 'Inga tidigare spelningar matchar valt filter.') : t('gigs.no_past') }}
            </div>
          </div>
        </div>
      </div>

      <!-- BOOKING CTA STRIP -->
      <div class="max-w-5xl mx-auto stage-card p-8 sm:p-12 rounded-3xl border border-secondary/30 flex flex-col md:flex-row items-center justify-between gap-6 shadow-2xl">
        <div class="space-y-2">
          <h2 class="font-heading text-2xl sm:text-3xl text-primary font-bold">
            {{ t('contact.title') }}
          </h2>
          <p class="text-sm text-base-content/75 max-w-xl">
            {{ t('contact.desc') }}
          </p>
        </div>
        <div class="aura aura-lg text-primary rounded-full inline-block shrink-0">
          <NuxtLink :to="localePath('/contact')" class="btn btn-primary rounded-full px-8 font-bold shadow-lg shadow-primary/20">
            {{ t('contact.send_button') }}
          </NuxtLink>
        </div>
      </div>

      <!-- Vintage Gig Poster Modal -->
      <GigPosterModal
        v-model="isPosterModalOpen"
        :gig="selectedPosterGig"
      />
    </div>
  </div>
</template>
