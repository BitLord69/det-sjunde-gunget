<script setup lang="ts">
const { t, locale } = useI18n()
const localePath = useLocalePath()

interface Gig {
  id: string
  date: number | string | Date
  venue: string
  city: string
  ticketUrl?: string | null
  posterUrl?: string | null
  status?: 'upcoming' | 'sold_out' | 'free' | 'cancelled' | 'completed' | string | null
  isFree?: boolean | null
  notesSv?: string | null
  notesEn?: string | null
}

interface Props {
  upcomingGigs: Gig[]
  pastGigs?: Gig[]
}

const props = withDefaults(defineProps<Props>(), {
  pastGigs: () => [],
})

const featuredGigId = computed(() => {
  const firstActive = props.upcomingGigs.find((g) => g.status !== 'cancelled')
  return firstActive?.id ?? null
})

const selectedPosterGig = ref<Gig | null>(null)
const isPosterModalOpen = ref(false)

const openPoster = (gig: Gig) => {
  selectedPosterGig.value = gig
  isPosterModalOpen.value = true
}
</script>

<template>
  <section id="gigs" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <SectionHeader
      :tag="t('gigs.section_tag')"
      :title="t('gigs.subtitle')"
      :description="t('gigs.desc')"
      :cta-label="t('gigs.all_gigs')"
      :cta-to="localePath('/gigs')"
    />

    <!-- Upcoming Gigs View (Countdown + Poster Grid + Archive Teaser) -->
    <template v-if="upcomingGigs.length > 0">
      <GigCountdownBanner :gigs="upcomingGigs" class="mb-6" />

      <div class="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        <GigCard
          v-for="gig in upcomingGigs"
          :key="gig.id"
          :gig="gig"
          :featured="gig.id === featuredGigId"
          @open-poster="openPoster"
        />
      </div>

      <div v-if="pastGigs.length > 0" class="mt-6 p-4 bg-base-200/50 rounded-2xl border border-primary/10 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <span class="text-2xl">📜</span>
          <div>
            <span class="font-bold text-sm text-base-content block">{{ t('gigs.archive_title') }}</span>
            <span class="text-xs text-base-content/60">{{ t('gigs.latest_played', { venue: pastGigs[0]?.venue, city: pastGigs[0]?.city }) }}</span>
          </div>
        </div>
        <a href="#contact" class="group btn btn-outline btn-sm btn-secondary rounded-full px-4 inline-flex items-center gap-1.5">
          <span>{{ t('gigs.book_for_event') }}</span>
          <SectionArrow />
        </a>
      </div>
    </template>

    <!-- Cohesive Empty State (when no upcoming gigs are booked) -->
    <div v-else class="space-y-4">
      <div class="stage-card p-6 sm:p-8 rounded-2xl border border-primary/20 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div class="flex items-start gap-4">
          <span class="text-3xl sm:text-4xl shrink-0 mt-0.5">🎸</span>
          <div class="space-y-1.5">
            <h3 class="text-xl sm:text-2xl font-heading text-primary font-bold">{{ t('gigs.new_dates_soon') }}</h3>
            <p class="text-sm text-base-content/75 max-w-2xl">
              {{ t('gigs.no_upcoming') }}
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-3 shrink-0">
          <NuxtLink v-if="pastGigs.length > 0" :to="localePath('/gigs')" class="group btn btn-outline btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5">
            <span>{{ t('gigs.archive_title') }}</span>
            <SectionArrow />
          </NuxtLink>
          <a href="#contact" class="group btn btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 shadow-md shadow-primary/20">
            <span>{{ t('gigs.book_for_event') }}</span>
            <SectionArrow />
          </a>
        </div>
      </div>

      <!-- Visual Latest Show Spotlight Card -->
      <div
        v-if="pastGigs[0]"
        class="stage-card p-5 sm:p-6 rounded-2xl border border-secondary/25 bg-base-200/70 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5"
      >
        <div class="flex items-start sm:items-center gap-4 w-full sm:w-auto sm:flex-1 max-w-full min-w-0">
          <button
            v-if="pastGigs[0].posterUrl"
            type="button"
            class="tooltip tooltip-top w-16 h-20 rounded-xl overflow-hidden border border-primary/30 shadow-md shrink-0 hover:scale-105 transition-transform cursor-pointer"
            :data-tip="locale === 'en' ? 'Open gig poster' : 'Öppna konsertaffisch'"
            :aria-label="locale === 'en' ? 'Open gig poster' : 'Öppna konsertaffisch'"
            @click="openPoster(pastGigs[0])"
          >
            <NuxtImg :src="pastGigs[0].posterUrl" :provider="resolveNuxtImgProvider(pastGigs[0].posterUrl)" :alt="pastGigs[0].venue" class="w-full h-full object-cover" loading="lazy" />
          </button>
          <div
            v-else
            class="w-16 h-16 rounded-xl bg-base-300/90 border border-primary/20 flex flex-col items-center justify-center shrink-0 font-mono text-primary"
          >
            <span class="text-lg font-black leading-none">{{ formatGigDateInStockholm(pastGigs[0].date, locale).day }}</span>
            <span class="text-[10px] uppercase tracking-wider opacity-80">{{ formatCalendarDate(pastGigs[0].date, locale, { month: 'short' }) }}</span>
          </div>
          <div class="min-w-0 flex-1 space-y-1">
            <span class="badge badge-secondary badge-xs font-mono font-bold uppercase tracking-wider max-w-full h-auto py-0.5 whitespace-normal text-left">
              📜 {{ locale === 'en' ? 'Latest show' : 'Senaste spelningen' }}
            </span>
            <h4 class="font-heading text-lg sm:text-xl text-primary font-bold leading-snug whitespace-normal wrap-break-word">
              {{ pastGigs[0].venue }} · {{ pastGigs[0].city }}
            </h4>
            <p v-if="pastGigs[0].notesSv || pastGigs[0].notesEn" class="text-xs text-base-content/75 line-clamp-2 wrap-break-word">
              {{ locale === 'en' && pastGigs[0].notesEn ? pastGigs[0].notesEn : pastGigs[0].notesSv }}
            </p>
          </div>
        </div>
        <NuxtLink
          :to="localePath('/gigs')"
          class="group btn btn-outline btn-secondary btn-sm rounded-full font-bold px-4 max-w-full shrink-0 inline-flex items-center gap-1.5"
        >
          <span>{{ locale === 'en' ? 'See previous gigs' : 'Se tidigare spelningar' }}</span>
          <SectionArrow />
        </NuxtLink>
      </div>
    </div>

    <!-- Vintage Gig Poster Studio Modal -->
    <GigPosterModal
      v-model="isPosterModalOpen"
      :gig="selectedPosterGig"
    />
  </section>
</template>
