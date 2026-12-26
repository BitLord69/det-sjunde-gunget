<script setup lang="ts">
import type { GigItem } from '~/components/GigTicketStub.vue'
import type { LightboxPhoto } from '~/components/PhotoLightboxModal.vue'
import type { GigLinkedPhoto, GigLinkedVideo } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()
const route = useRoute()
const router = useRouter()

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
  isFree?: boolean | null
  notesSv: string | null
  notesEn: string | null
  posterUrl?: string | null
  setlist: string | null
  photoCount?: number
  videoCount?: number
  previewPhotos?: GigLinkedPhoto[]
}

const { data: gigsData, status: gigsStatus, error: gigsError } = await useFetch<{ upcoming: Gig[]; past: Gig[]; all: Gig[] }>('/api/gigs')

const currentTab = ref<'upcoming' | 'past'>('upcoming')
const selectedPastYear = ref<string>('all')
const selectedPastCity = ref<string>('all')

const upcomingGigs = computed(() => gigsData.value?.upcoming || [])
const pastGigs = computed(() => gigsData.value?.past || [])
const confirmedNoUpcomingGigs = computed(() =>
  gigsStatus.value === 'success' && !gigsError.value && upcomingGigs.value.length === 0,
)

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

// Digital Souvenir Ticket Modal State
const selectedSouvenirGig = ref<GigItem | null>(null)
const isSouvenirModalOpen = ref(false)

const openSouvenir = (gig: GigItem) => {
  selectedSouvenirGig.value = gig
  isSouvenirModalOpen.value = true
}

// Schema.org MusicEvents for Google Search Rich Results
const eventsStructuredData = computed(() => {
  return upcomingGigs.value.map((gig) => {
    const offers = buildGigStructuredDataOffers(gig)
    return {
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
      ...(offers ? { offers } : {}),
    }
  })
})

useHead({
  script: [
    {
      type: 'application/ld+json',
      innerHTML: computed(() => JSON.stringify(eventsStructuredData.value).replace(/</g, '\\u003c')),
    },
  ],
})

// ---------------- HYBRID A+B GIG MEDIA DRAWERS, LIGHTBOX, VIDEO MODAL & DEEP LINKS ----------------
type GigPanelTab = 'setlist' | 'photos' | 'videos'
const activeGigPanels = reactive<Record<string, GigPanelTab | null>>({})

interface CachedGigMedia {
  photos: GigLinkedPhoto[]
  videos: GigLinkedVideo[]
}
const gigMediaCache = reactive<Record<string, CachedGigMedia>>({})
const gigMediaLoading = reactive<Record<string, boolean>>({})
const gigMediaError = reactive<Record<string, string | null>>({})

const loadGigMediaIfNeeded = async (gigId: string, force = false): Promise<CachedGigMedia | null> => {
  if (!force && gigMediaCache[gigId]) return gigMediaCache[gigId]
  if (gigMediaLoading[gigId]) return null
  gigMediaLoading[gigId] = true
  gigMediaError[gigId] = null
  try {
    const res = await $fetch<{ gigId: string; photos: GigLinkedPhoto[]; videos: GigLinkedVideo[] }>(
      `/api/gigs/${encodeURIComponent(gigId)}/media`,
    )
    gigMediaCache[gigId] = {
      photos: res.photos || [],
      videos: res.videos || [],
    }
    return gigMediaCache[gigId]
  } catch {
    gigMediaError[gigId] = locale.value === 'en'
      ? 'Could not load photos and videos right now.'
      : 'Kunde inte hämta bilder och videor just nu.'
    return null
  } finally {
    gigMediaLoading[gigId] = false
  }
}

const toggleGigPanel = async (gigId: string, tab: GigPanelTab) => {
  if (activeGigPanels[gigId] === tab) {
    activeGigPanels[gigId] = null
    return
  }
  activeGigPanels[gigId] = tab
  if (tab === 'photos' || tab === 'videos') {
    await loadGigMediaIfNeeded(gigId)
  }
}

// Gig-scoped Photo Lightbox
const activeLightboxPhoto = ref<LightboxPhoto | null>(null)
const activeLightboxPhotos = ref<LightboxPhoto[]>([])

const toLightboxPhoto = (p: GigLinkedPhoto): LightboxPhoto => ({
  id: p.id,
  mediaUrl: p.mediaUrl,
  altTextSv: p.altTextSv || null,
  altTextEn: p.altTextEn || null,
  captionSv: p.captionSv || null,
  captionEn: p.captionEn || null,
})

const openGigPhotoLightbox = async (gig: Gig, clickedPhoto: GigLinkedPhoto) => {
  const initialList = (gigMediaCache[gig.id]?.photos || gig.previewPhotos || [clickedPhoto]).map(toLightboxPhoto)
  activeLightboxPhotos.value = initialList
  activeLightboxPhoto.value = toLightboxPhoto(clickedPhoto)

  if (!gigMediaCache[gig.id] && (gig.photoCount || 0) > (gig.previewPhotos?.length || 0)) {
    const loaded = await loadGigMediaIfNeeded(gig.id)
    if (loaded && activeLightboxPhoto.value?.id === clickedPhoto.id) {
      activeLightboxPhotos.value = loaded.photos.map(toLightboxPhoto)
    }
  }
}

// Consent-gated Gig Video Modal
const activeGigVideo = ref<GigLinkedVideo | null>(null)
const gigVideoModalRef = ref<HTMLElement | null>(null)
const gigVideoCloseBtnRef = ref<HTMLButtonElement | null>(null)
const isGigVideoModalOpen = computed(() => Boolean(activeGigVideo.value))

const closeGigVideoModal = () => {
  activeGigVideo.value = null
}

useModalFocusTrap(isGigVideoModalOpen, gigVideoModalRef, {
  onClose: closeGigVideoModal,
  initialFocusRef: gigVideoCloseBtnRef,
})

// Deep link copy & navigation
const copiedGigLinkId = ref<string | null>(null)
let copiedLinkTimer: ReturnType<typeof setTimeout> | null = null

const copyGigDeepLink = async (gigId: string) => {
  if (!import.meta.client) return
  const targetPath = localePath({ path: '/gigs', query: { gig: gigId } })
  const fullUrl = new URL(targetPath, window.location.origin).toString()
  try {
    await navigator.clipboard.writeText(fullUrl)
  } catch {
    // Clipboard fallback: update URL query so user can copy from address bar
    await router.replace({ query: { ...route.query, gig: gigId } })
  }
  copiedGigLinkId.value = gigId
  if (copiedLinkTimer) clearTimeout(copiedLinkTimer)
  copiedLinkTimer = setTimeout(() => {
    if (copiedGigLinkId.value === gigId) copiedGigLinkId.value = null
  }, 2200)
}

const highlightedGigId = ref<string | null>(null)
const unavailableDeepLinkNotice = ref(false)
let highlightTimer: ReturnType<typeof setTimeout> | null = null

const extractDeepLinkGigId = (): string | null => {
  const q = route.query.gig
  if (typeof q === 'string' && q.trim()) return q.trim()
  if (route.hash && route.hash.startsWith('#gig-')) {
    const h = route.hash.replace(/^#gig-(?:card-)?/, '').trim()
    if (h) return h
  }
  return null
}

const navigateToDeepLinkedGig = async () => {
  if (!import.meta.client) return
  const targetId = extractDeepLinkGigId()
  if (!targetId) {
    unavailableDeepLinkNotice.value = false
    return
  }
  const data = gigsData.value
  if (!data) return

  const inUpcoming = data.upcoming.some((g) => g.id === targetId)
  const inPast = data.past.some((g) => g.id === targetId)

  if (!inUpcoming && !inPast) {
    unavailableDeepLinkNotice.value = true
    return
  }

  unavailableDeepLinkNotice.value = false
  if (inPast) {
    currentTab.value = 'past'
    // Reset filters if they would hide the target gig
    if (!filteredPastGigs.value.some((g) => g.id === targetId)) {
      selectedPastYear.value = 'all'
      selectedPastCity.value = 'all'
    }
  } else {
    currentTab.value = 'upcoming'
  }

  await nextTick()
  await nextTick()

  const targetElId = `gig-card-${targetId}`
  if (document.getElementById(targetElId)) {
    scrollToElement(targetElId, 96)
    highlightedGigId.value = targetId
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      if (highlightedGigId.value === targetId) highlightedGigId.value = null
    }, 3500)
  }
}

watch(
  () => [route.query.gig, route.hash, gigsData.value?.all?.length],
  () => {
    if (import.meta.client) {
      navigateToDeepLinkedGig()
    }
  },
)

onMounted(() => {
  navigateToDeepLinkedGig()
})

onBeforeUnmount(() => {
  if (copiedLinkTimer) clearTimeout(copiedLinkTimer)
  if (highlightTimer) clearTimeout(highlightTimer)
})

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

      <!-- LIVE GIG COUNTDOWN BANNER (consolidated into ticket booth when confirmed no upcoming dates) -->
      <GigCountdownBanner v-if="!confirmedNoUpcomingGigs" :gigs="upcomingGigs" class="max-w-5xl mx-auto" />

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

            <!-- Biljettluckan sign with symmetric spacing from ÖPPEN and optically centred label -->
            <div class="mt-5 sm:mt-6 inline-flex max-w-full items-center justify-center gap-2.5 sm:gap-3.5 px-4 sm:px-7 py-2 sm:py-2.5 rounded-full bg-linear-to-r from-base-300 via-base-200 to-base-300 dark:from-[#1a1310] dark:via-[#3a2618] dark:to-[#1a1310] border-2 border-primary/60 shadow-lg">
              <span class="text-primary text-sm shrink-0" aria-hidden="true">🎫</span>
              <span class="ticket-booth-sign-label font-heading text-base min-[375px]:text-lg sm:text-2xl text-primary dark:text-secondary uppercase tracking-[0.14em] sm:tracking-[0.22em] ps-[0.14em] sm:ps-[0.22em] font-black text-center leading-tight min-[375px]:whitespace-nowrap">
                {{ t('gigs.ticket_booth') }}
              </span>
              <span class="text-primary text-sm shrink-0" aria-hidden="true">🎫</span>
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

          <!-- Unavailable Deep-Link Notice -->
          <div
            v-if="unavailableDeepLinkNotice"
            role="status"
            class="mb-6 p-3.5 rounded-2xl bg-warning/10 border border-warning/35 flex items-center justify-between gap-3 text-xs sm:text-sm"
            data-testid="gig-deeplink-unavailable"
          >
            <span>
              ⚠️ {{ t('gigs.deeplink_unavailable') }}
            </span>
            <button
              type="button"
              class="btn btn-xs btn-ghost rounded-full shrink-0"
              @click="unavailableDeepLinkNotice = false"
            >
              ✕
            </button>
          </div>

          <!-- ======================= -->
          <!-- UPCOMING GIGS AS TICKET STUBS -->
          <!-- ======================= -->
          <div v-if="currentTab === 'upcoming'" class="space-y-6">
            <GigCalendarSubscribe />

            <div v-if="upcomingGigs.length > 0" class="space-y-6">
              <div
                v-for="(gig, idx) in upcomingGigs"
                :id="`gig-card-${gig.id}`"
                :key="gig.id"
                class="scroll-mt-24 rounded-3xl transition-shadow duration-300"
                :class="highlightedGigId === gig.id ? 'ring-2 ring-primary ring-offset-2 ring-offset-base-100' : ''"
              >
                <GigTicketStub
                  :gig="gig"
                  :index="idx"
                  @open-poster="openPoster"
                  @open-souvenir="openSouvenir"
                />
              </div>
            </div>

            <!-- Consolidated No Upcoming Gigs (only when load confirmed empty) -->
            <div v-else-if="confirmedNoUpcomingGigs" class="py-8 sm:py-10 space-y-6">
              <div class="text-center space-y-3.5">
                <h2 class="text-2xl sm:text-3xl font-heading font-bold text-primary">
                  {{ t('gigs.countdown_no_gigs_title') }}
                </h2>
                <p class="text-sm text-base-content/75 max-w-md mx-auto leading-relaxed">
                  {{ t('gigs.countdown_no_gigs_desc') }}
                </p>
                <div class="pt-1">
                  <NuxtLink
                    :to="localePath('/contact')"
                    class="btn btn-outline btn-primary btn-sm rounded-full font-bold px-5"
                  >
                    {{ t('gigs.countdown_book_tip') }}
                  </NuxtLink>
                </div>
              </div>

              <div
                v-if="pastGigs[0]"
                class="max-w-xl mx-auto p-5 rounded-2xl border border-secondary/30 bg-base-200/75 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
              >
                <div class="space-y-1 min-w-0 flex-1 w-full sm:w-auto">
                  <span class="badge badge-secondary badge-xs font-mono font-bold uppercase tracking-wider max-w-full h-auto py-0.5 whitespace-normal text-left">
                    📜 {{ locale === 'en' ? 'Latest show' : 'Senaste spelningen' }}
                  </span>
                  <h3 class="font-heading text-lg text-primary font-bold leading-snug whitespace-normal wrap-break-word">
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

            <!-- Fallback if gigs failed to load -->
            <div v-else-if="gigsError" role="alert" class="py-10 text-center space-y-3">
              <p class="text-sm font-bold text-error">
                {{ locale === 'en' ? 'Could not load upcoming gigs right now.' : 'Kunde inte hämta kommande spelningar just nu.' }}
              </p>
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
                    :id="`gig-card-${gig.id}`"
                    :key="gig.id"
                    data-testid="past-gig-card"
                    :data-gig-id="gig.id"
                    class="scroll-mt-24 w-full md:w-[68%] lg:w-[64%] relative z-10 rounded-xl border bg-base-200/70 hover:bg-base-200/90 transition-all p-4 space-y-3 shadow-md"
                    :class="[
                      isPastGigRightAligned(gig.id) ? 'md:ml-auto' : 'md:mr-auto',
                      highlightedGigId === gig.id ? 'border-primary ring-2 ring-primary/70' : 'border-primary/20',
                    ]"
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

                      <!-- Status Stamp ("Cancelled" or "Played") -->
                      <div
                        class="font-mono font-black text-[10px] uppercase border-2 px-3 py-1 rounded-full transform -rotate-6 shrink-0"
                        :class="
                          gig.status === 'cancelled'
                            ? 'text-error border-error/50 bg-error/10'
                            : 'text-base-content/45 border-base-content/20'
                        "
                      >
                        {{ gig.status === 'cancelled' ? `✕ ${t('gigs.status_cancelled')}` : `✓ ${t('gigs.played')}` }}
                      </div>
                    </div>

                    <!-- Hybrid Option B: Compact Lazy-Loaded 3-Thumbnail Teaser Strip (only when gig has photos) -->
                    <div
                      v-if="gig.previewPhotos && gig.previewPhotos.length > 0"
                      class="flex flex-wrap items-center gap-2 pt-2 border-t border-primary/10"
                      data-testid="gig-photo-teaser-strip"
                    >
                      <button
                        v-for="photo in gig.previewPhotos"
                        :key="photo.id"
                        type="button"
                        class="w-16 h-12 rounded-md overflow-hidden border border-primary/30 hover:border-primary shadow-xs cursor-pointer transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        :aria-label="(locale === 'en' && photo.captionEn ? photo.captionEn : photo.captionSv) || (locale === 'en' && photo.altTextEn ? photo.altTextEn : photo.altTextSv) || t('gigs.media_photos')"
                        @click="openGigPhotoLightbox(gig, photo)"
                      >
                        <NuxtImg
                          :src="photo.mediaUrl"
                          :provider="resolveNuxtImgProvider(photo.mediaUrl)"
                          :alt="(locale === 'en' && photo.altTextEn ? photo.altTextEn : photo.altTextSv) || gig.venue"
                          width="128"
                          height="96"
                          class="w-full h-full object-cover"
                          loading="lazy"
                        />
                      </button>
                      <button
                        v-if="(gig.photoCount || 0) > gig.previewPhotos.length"
                        type="button"
                        class="h-12 px-2.5 rounded-md border border-dashed border-primary/40 bg-base-300/60 hover:border-primary text-primary font-mono text-[11px] font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        @click="toggleGigPanel(gig.id, 'photos')"
                      >
                        +{{ (gig.photoCount || 0) - gig.previewPhotos.length }} {{ t('gigs.media_more_photos') }}
                      </button>
                    </div>

                    <!-- Hybrid Option A: Restrained Mechanical Pushbutton Action Row (no empty actions) + Deep Link -->
                    <div
                      class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-primary/10"
                      data-testid="gig-action-row"
                    >
                      <div
                        v-if="parseGigSetlist(gig.setlist).length > 0 || (gig.photoCount || 0) > 0 || (gig.videoCount || 0) > 0"
                        class="join gunget-join flex-wrap"
                        role="group"
                        :aria-label="locale === 'en' ? `Gig archive content for ${gig.venue}` : `Arkivinnehåll för ${gig.venue}`"
                      >
                        <button
                          v-if="parseGigSetlist(gig.setlist).length > 0"
                          type="button"
                          class="join-item gunget-join-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                          :class="activeGigPanels[gig.id] === 'setlist' ? 'gunget-join-active' : ''"
                          :aria-expanded="activeGigPanels[gig.id] === 'setlist'"
                          data-testid="gig-action-setlist"
                          @click="toggleGigPanel(gig.id, 'setlist')"
                        >
                          <span>📋</span>
                          <span>{{ t('gigs.media_setlist') }}</span>
                          <span class="font-mono text-[11px] opacity-80">({{ parseGigSetlist(gig.setlist).length }})</span>
                        </button>

                        <button
                          v-if="(gig.photoCount || 0) > 0"
                          type="button"
                          class="join-item gunget-join-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                          :class="activeGigPanels[gig.id] === 'photos' ? 'gunget-join-active' : ''"
                          :aria-expanded="activeGigPanels[gig.id] === 'photos'"
                          data-testid="gig-action-photos"
                          @click="toggleGigPanel(gig.id, 'photos')"
                        >
                          <span>📷</span>
                          <span>{{ t('gigs.media_photos') }}</span>
                          <span class="font-mono text-[11px] opacity-80">({{ gig.photoCount }})</span>
                        </button>

                        <button
                          v-if="(gig.videoCount || 0) > 0"
                          type="button"
                          class="join-item gunget-join-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                          :class="activeGigPanels[gig.id] === 'videos' ? 'gunget-join-active' : ''"
                          :aria-expanded="activeGigPanels[gig.id] === 'videos'"
                          data-testid="gig-action-videos"
                          @click="toggleGigPanel(gig.id, 'videos')"
                        >
                          <span>🎬</span>
                          <span>{{ t('gigs.media_videos') }}</span>
                          <span class="font-mono text-[11px] opacity-80">({{ gig.videoCount }})</span>
                        </button>
                      </div>

                      <div class="flex items-center gap-1.5 ml-auto">
                        <button
                          type="button"
                          class="btn btn-ghost btn-xs font-mono text-[11px] text-primary hover:bg-primary/15 border border-primary/30 rounded-lg cursor-pointer"
                          data-testid="past-gig-souvenir-btn"
                          @click="openSouvenir(gig as unknown as GigItem)"
                        >
                          <span aria-hidden="true">🎟️</span>
                          <span>{{ t('gigs.souvenir_btn') }}</span>
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-xs font-mono text-[11px] text-base-content/70 hover:text-primary border border-primary/20 rounded-lg cursor-pointer"
                          :aria-label="locale === 'en' ? `Copy link to ${gig.venue}` : `Kopiera länk till ${gig.venue}`"
                          data-testid="gig-copy-link-btn"
                          @click="copyGigDeepLink(gig.id)"
                        >
                          <span>{{ copiedGigLinkId === gig.id ? '✓' : '🔗' }}</span>
                          <span>{{ copiedGigLinkId === gig.id ? t('gigs.link_copied') : t('gigs.copy_link') }}</span>
                        </button>
                      </div>
                    </div>

                    <!-- Expandable Panel 1: Past Gig Setlist -->
                    <div
                      v-if="activeGigPanels[gig.id] === 'setlist' && parseGigSetlist(gig.setlist).length > 0"
                      class="p-4 rounded-xl bg-base-300/60 border border-primary/20 space-y-3 select-text"
                      data-testid="gig-panel-setlist"
                    >
                      <div class="text-xs font-mono font-bold text-secondary uppercase flex flex-wrap items-center justify-between gap-2">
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

                    <!-- Expandable Panel 2: Connected Photos (Lazy-Loaded on Demand) -->
                    <div
                      v-if="activeGigPanels[gig.id] === 'photos'"
                      class="p-4 rounded-xl bg-base-300/60 border border-primary/20 space-y-3"
                      data-testid="gig-panel-photos"
                    >
                      <div class="text-xs font-mono font-bold text-secondary uppercase flex flex-wrap items-center justify-between gap-2">
                        <span>📷 {{ t('gigs.photos_from_gig', { venue: gig.venue }) }}</span>
                        <span class="text-base-content/65">{{ gig.photoCount }} {{ t('gigs.media_photos_lowercase') }}</span>
                      </div>

                      <div v-if="gigMediaLoading[gig.id]" class="flex items-center gap-2 text-xs text-base-content/70 py-3">
                        <span class="loading loading-spinner loading-xs" />
                        <span>{{ t('gigs.loading_media') }}</span>
                      </div>
                      <div v-else-if="gigMediaError[gig.id]" class="alert alert-warning text-xs py-2">
                        <span>{{ gigMediaError[gig.id] }}</span>
                        <button type="button" class="btn btn-xs btn-ghost" @click="loadGigMediaIfNeeded(gig.id, true)">
                          {{ locale === 'en' ? 'Retry' : 'Försök igen' }}
                        </button>
                      </div>
                      <div v-else class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        <button
                          v-for="photo in (gigMediaCache[gig.id]?.photos || gig.previewPhotos || [])"
                          :key="photo.id"
                          type="button"
                          class="group relative aspect-4/3 rounded-lg overflow-hidden border border-primary/25 hover:border-primary bg-base-100 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          data-testid="gig-drawer-photo-btn"
                          @click="openGigPhotoLightbox(gig, photo)"
                        >
                          <NuxtImg
                            :src="photo.mediaUrl"
                            :provider="resolveNuxtImgProvider(photo.mediaUrl)"
                            :alt="(locale === 'en' && photo.altTextEn ? photo.altTextEn : photo.altTextSv) || gig.venue"
                            width="320"
                            height="240"
                            class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            loading="lazy"
                          />
                          <div
                            v-if="photo.captionSv || photo.captionEn"
                            class="absolute inset-x-0 bottom-0 px-2 py-1 text-[10px] bg-linear-to-t from-black/85 to-transparent text-white truncate"
                          >
                            {{ locale === 'en' && photo.captionEn ? photo.captionEn : photo.captionSv }}
                          </div>
                        </button>
                      </div>
                    </div>

                    <!-- Expandable Panel 3: Connected Videos (Consent-Gated Playback + Cached YouTube Stats) -->
                    <div
                      v-if="activeGigPanels[gig.id] === 'videos'"
                      class="p-4 rounded-xl bg-base-300/60 border border-primary/20 space-y-3"
                      data-testid="gig-panel-videos"
                    >
                      <div class="text-xs font-mono font-bold text-secondary uppercase flex flex-wrap items-center justify-between gap-2">
                        <span>🎬 {{ t('gigs.videos_from_gig', { venue: gig.venue }) }}</span>
                        <span class="text-base-content/65">{{ gig.videoCount }} {{ t('gigs.media_videos_lowercase') }}</span>
                      </div>

                      <div v-if="gigMediaLoading[gig.id]" class="flex items-center gap-2 text-xs text-base-content/70 py-3">
                        <span class="loading loading-spinner loading-xs" />
                        <span>{{ t('gigs.loading_media') }}</span>
                      </div>
                      <div v-else-if="gigMediaError[gig.id]" class="alert alert-warning text-xs py-2">
                        <span>{{ gigMediaError[gig.id] }}</span>
                        <button type="button" class="btn btn-xs btn-ghost" @click="loadGigMediaIfNeeded(gig.id, true)">
                          {{ locale === 'en' ? 'Retry' : 'Försök igen' }}
                        </button>
                      </div>
                      <div v-else class="grid sm:grid-cols-2 gap-3">
                        <button
                          v-for="vid in (gigMediaCache[gig.id]?.videos || [])"
                          :key="vid.id"
                          type="button"
                          class="group rounded-xl overflow-hidden border border-primary/25 hover:border-primary bg-base-100/90 text-left cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          data-testid="gig-drawer-video-btn"
                          @click="activeGigVideo = vid"
                        >
                          <div class="relative aspect-video bg-black overflow-hidden">
                            <img
                              :src="vid.thumbnailUrl || `https://i.ytimg.com/vi/${vid.youtubeId}/hqdefault.jpg`"
                              :alt="vid.title"
                              class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 opacity-85"
                              loading="lazy"
                            >
                            <div class="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/10 transition-colors">
                              <span class="w-10 h-10 rounded-full bg-primary/95 text-primary-content flex items-center justify-center shadow-lg text-sm">
                                ▶
                              </span>
                            </div>
                          </div>
                          <div class="p-2.5 space-y-1">
                            <div class="text-xs font-bold text-primary line-clamp-2">{{ vid.title }}</div>
                            <VideoStatsRow
                              :view-count="vid.youtubeViewCount"
                              :like-count="vid.youtubeLikeCount"
                              :comment-count="vid.youtubeCommentCount"
                            />
                          </div>
                        </button>
                      </div>
                    </div>
                  </article>
                </div>
              </section>
            </div>
            <VintageEmptyState
              v-else
              variant="amp"
              :title="pastGigs.length > 0 ? (locale === 'en' ? 'No past gigs match the selected filter' : 'Inga tidigare spelningar matchar valt filter') : t('gigs.no_past')"
              :description="pastGigs.length > 0 ? (locale === 'en' ? 'Try clearing the year or city filter to see the full archive.' : 'Rensa år- eller stadsfiltret för att se hela spelarkivet.') : undefined"
              :action-label="pastGigs.length > 0 ? (locale === 'en' ? 'Show all gigs' : 'Visa alla gig') : undefined"
              @action="selectedPastYear = 'all'; selectedPastCity = 'all'"
            />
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

      <!-- Digital Souvenir Ticket Modal -->
      <GigSouvenirTicketModal
        v-model="isSouvenirModalOpen"
        :gig="selectedSouvenirGig"
      />

      <!-- Gig-Scoped Photo Lightbox -->
      <PhotoLightboxModal
        v-model="activeLightboxPhoto"
        :photos="activeLightboxPhotos"
        hide-gig-links
      />

      <!-- Consent-Gated Gig Video Player Modal -->
      <Teleport to="body">
        <div
          v-if="activeGigVideo"
          ref="gigVideoModalRef"
          role="dialog"
          aria-modal="true"
          :aria-label="activeGigVideo.title"
          tabindex="-1"
          class="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-6"
          data-testid="gig-video-modal"
          @click.self="closeGigVideoModal"
        >
          <div class="stage-card rounded-3xl border border-primary/40 shadow-2xl max-w-4xl w-full bg-base-100 overflow-hidden flex flex-col space-y-4 p-4 sm:p-6 my-auto max-h-[92vh] overflow-y-auto">
            <div class="flex items-start justify-between border-b border-primary/20 pb-3 gap-3">
              <div class="min-w-0 pr-2 space-y-1">
                <h2 class="font-heading text-lg sm:text-xl text-primary font-bold truncate">
                  {{ activeGigVideo.title }}
                </h2>
                <VideoStatsRow
                  :view-count="activeGigVideo.youtubeViewCount"
                  :like-count="activeGigVideo.youtubeLikeCount"
                  :comment-count="activeGigVideo.youtubeCommentCount"
                  show-attribution
                  size="md"
                />
              </div>
              <button
                ref="gigVideoCloseBtnRef"
                type="button"
                class="btn btn-ghost btn-sm btn-circle text-xl hover:bg-primary/20 shrink-0"
                :aria-label="t('videos.close_video')"
                @click="closeGigVideoModal"
              >
                ✕
              </button>
            </div>
            <div class="w-full">
              <MediaEmbedGated
                :src="`https://www.youtube.com/embed/${activeGigVideo.youtubeId}?autoplay=1&rel=0`"
                :title="activeGigVideo.title"
                provider="youtube"
                :direct-url="activeGigVideo.url"
                iframe-class="w-full aspect-video border-0 rounded-2xl"
                container-class="w-full aspect-video rounded-2xl overflow-hidden bg-black border border-primary/30 shadow-2xl flex items-center justify-center"
              />
            </div>
            <div class="flex justify-end">
              <a
                :href="activeGigVideo.url"
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn-outline btn-secondary btn-xs sm:btn-sm rounded-full font-bold"
              >
                {{ t('videos.watch_on_youtube') }}
              </a>
            </div>
          </div>
        </div>
      </Teleport>
    </div>
  </div>
</template>
