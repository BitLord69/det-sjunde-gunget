<script setup lang="ts">
const { t } = useI18n()
const localePath = useLocalePath()

interface Gig {
  id: string
  date: number | string | Date
  venue: string
  city: string
  ticketUrl: string | null
  status: 'upcoming' | 'sold_out' | 'free' | 'cancelled' | 'completed' | null
  notesSv: string | null
  notesEn: string | null
}

interface Props {
  upcomingGigs: Gig[]
  pastGigs?: Gig[]
}

withDefaults(defineProps<Props>(), {
  pastGigs: () => [],
})

const selectedPosterGig = ref<Gig | null>(null)
const isPosterModalOpen = ref(false)

const openPoster = (gig: any) => {
  selectedPosterGig.value = gig
  isPosterModalOpen.value = true
}
</script>

<template>
  <section id="gigs" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <!-- Section Header -->
    <div class="flex flex-col md:flex-row md:items-end justify-between mb-6 pb-3 border-b border-primary/20 gap-3">
      <div>
        <span class="text-xs font-bold uppercase tracking-[0.25em] text-secondary">{{ t('gigs.section_tag') }}</span>
        <h2 class="text-3xl sm:text-4xl font-heading text-primary mt-1 text-gritty pb-1">
          {{ t('gigs.subtitle') }}
        </h2>
      </div>
      <div class="flex flex-col sm:flex-row sm:items-center gap-4">
        <p class="text-sm text-base-content/70 max-w-md">
          {{ t('gigs.desc') }}
        </p>
        <NuxtLink :to="localePath('/gigs')" class="group btn btn-outline btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 flex-shrink-0">
          <span>{{ t('gigs.all_gigs') }}</span>
          <SectionArrow />
        </NuxtLink>
      </div>
    </div>

    <!-- Upcoming Gigs View (Countdown + Poster Grid + Archive Teaser) -->
    <template v-if="upcomingGigs.length > 0">
      <GigCountdownBanner :gigs="upcomingGigs" class="mb-6" />

      <div class="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        <GigCard
          v-for="(gig, index) in upcomingGigs"
          :key="gig.id"
          :gig="gig"
          :featured="index === 0"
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
    <div v-else class="stage-card p-6 sm:p-8 rounded-2xl border border-primary/20 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
      <div class="flex items-start gap-4">
        <span class="text-3xl sm:text-4xl flex-shrink-0 mt-0.5">🎸</span>
        <div class="space-y-1.5">
          <h3 class="text-xl sm:text-2xl font-heading text-primary font-bold">{{ t('gigs.new_dates_soon') }}</h3>
          <p class="text-sm text-base-content/75 max-w-2xl">
            {{ t('gigs.no_upcoming') }}
          </p>
          <p v-if="pastGigs.length > 0" class="text-xs font-mono text-secondary pt-1">
            📜 {{ t('gigs.latest_played', { venue: pastGigs[0]?.venue, city: pastGigs[0]?.city }) }}
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-3 flex-shrink-0">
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

    <!-- Vintage Gig Poster Studio Modal -->
    <GigPosterModal
      v-model="isPosterModalOpen"
      :gig="selectedPosterGig"
    />
  </section>
</template>
