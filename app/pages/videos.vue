<script setup lang="ts">
import type { VideoCategory, VideoItem } from '~/types'
import { hasAnyYouTubeStats, sortVideos, type VideoSortOption } from '~/utils/youtubeStats'

const { t, locale } = useI18n()
const localePath = useLocalePath()

useSeoMeta({
  title: computed(() => `${t('videos.title')} | Det 7:e Gunget`),
  description: computed(() => t('videos.desc')),
  ogTitle: computed(() => `${t('videos.title')} — Det 7:e Gunget`),
  ogDescription: computed(() => t('videos.desc')),
})

const [{ data: videosList, pending: isLoading }, { data: videoCategories }] = await Promise.all([
  useFetch<VideoItem[]>('/api/videos', { default: () => [] }),
  useFetch<VideoCategory[]>('/api/videos/categories', { default: () => [] }),
])

const { trackEvent } = usePublicAnalytics()
const selectedVideo = ref<VideoItem | null>(null)
const modalCloseBtn = ref<HTMLButtonElement | null>(null)
let lastFocusedElement: HTMLElement | null = null

const playVideo = (video: VideoItem) => {
  if (import.meta.client && document.activeElement instanceof HTMLElement) {
    lastFocusedElement = document.activeElement
  }
  selectedVideo.value = video
  trackEvent('video_play', video.title, video.id)
  nextTick(() => {
    modalCloseBtn.value?.focus()
  })
}

const closePlayer = () => {
  selectedVideo.value = null
  nextTick(() => {
    lastFocusedElement?.focus()
    lastFocusedElement = null
  })
}

const handleModalKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && selectedVideo.value) {
    e.preventDefault()
    closePlayer()
  }
}

const getVideoDescription = (video: VideoItem) =>
  locale.value === 'en' && video.descriptionEn ? video.descriptionEn : video.description

const searchQuery = ref('')
const selectedCategory = ref<string>('all')
const videoViewMode = ref<'grid' | 'timeline'>('grid')
const gridSortOption = ref<VideoSortOption>('default')

const visibleCategories = computed(() => {
  const usedIds = new Set<string>()
  for (const v of videosList.value || []) {
    if (v.categoryId) usedIds.add(v.categoryId)
  }
  return (videoCategories.value || []).filter((cat) => usedIds.has(cat.id))
})

const categoryLabelById = computed(() => {
  const map = new Map<string, string>()
  for (const cat of videoCategories.value || []) {
    map.set(cat.id, locale.value === 'en' ? cat.nameEn : cat.nameSv)
  }
  return map
})

watch(visibleCategories, (cats) => {
  if (selectedCategory.value !== 'all' && !cats.some((c) => c.id === selectedCategory.value)) {
    selectedCategory.value = 'all'
  }
})

const hasActiveFilters = computed(() => selectedCategory.value !== 'all' || searchQuery.value.trim().length > 0)

const resetFilters = () => {
  selectedCategory.value = 'all'
  searchQuery.value = ''
}

const filteredVideos = computed(() => {
  let list = videosList.value || []
  if (selectedCategory.value !== 'all') {
    list = list.filter((v) => v.categoryId === selectedCategory.value)
  }
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return list
  return list.filter(
    (v) =>
      v.title.toLowerCase().includes(query) ||
      (v.description && v.description.toLowerCase().includes(query)) ||
      (v.descriptionEn && v.descriptionEn.toLowerCase().includes(query)),
  )
})

const sortedGridVideos = computed(() => sortVideos(filteredVideos.value, gridSortOption.value))

const anyVisibleVideoHasStats = computed(() =>
  filteredVideos.value.some((v) => hasAnyYouTubeStats(v)),
)

const videoTimelineGroups = computed(() =>
  groupItemsByMonth(filteredVideos.value, (v) => v.publishedAt, locale.value),
)

const activeVideoMonthKey = ref('')
const { scrollToElement, cancel: cancelSmoothScroll, isScrolling } = useSmoothScroll()
let programmaticTargetKey: string | null = null
let scrollSpyRaf = 0

watch(
  videoTimelineGroups,
  (groups) => {
    cancelSmoothScroll()
    programmaticTargetKey = null
    if (groups.length === 0) {
      activeVideoMonthKey.value = ''
      return
    }
    if (!groups.some((g) => g.key === activeVideoMonthKey.value)) {
      activeVideoMonthKey.value = groups[0]!.key
    }
  },
  { immediate: true },
)

watch(videoViewMode, () => {
  cancelSmoothScroll()
  programmaticTargetKey = null
})

const rightAlignedVideoIds = computed(() => {
  const ids = new Set<string>()
  let idx = 0
  for (const group of videoTimelineGroups.value) {
    for (const v of group.items) {
      if (idx % 2 === 1) ids.add(v.id)
      idx += 1
    }
  }
  return ids
})

const formatVideoDate = (raw: Date | string | number | null | undefined, month: 'short' | 'long' = 'short') =>
  formatCalendarDate(raw, locale.value, { year: 'numeric', month, day: 'numeric' })

const isVideoRightAligned = (videoId: string) => rightAlignedVideoIds.value.has(videoId)

const updateActiveVideoMonthNow = () => {
  if (videoViewMode.value !== 'timeline' || isScrolling.value || programmaticTargetKey !== null) return
  const sections = videoTimelineGroups.value
    .map((group) => {
      const el = document.getElementById(`video-month-${group.key}`)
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
    activeVideoMonthKey.value = resolved
  }
}

const scheduleActiveVideoMonthUpdate = () => {
  if (scrollSpyRaf) return
  scrollSpyRaf = window.requestAnimationFrame(() => {
    scrollSpyRaf = 0
    updateActiveVideoMonthNow()
  })
}

const scrollToVideoMonth = async (groupKey: string) => {
  activeVideoMonthKey.value = groupKey
  programmaticTargetKey = groupKey
  // Wait for any reactive layout change (e.g. mobile month bar height changing on year switch)
  // before measuring the destination element's position.
  await nextTick()
  if (programmaticTargetKey !== groupKey) return
  scrollToElement(
    `video-month-${groupKey}`,
    96,
    () => {
      programmaticTargetKey = null
    },
    () => {
      programmaticTargetKey = null
      scheduleActiveVideoMonthUpdate()
    },
  )
}

onMounted(() => {
  window.addEventListener('scroll', scheduleActiveVideoMonthUpdate, { passive: true })
  window.addEventListener('keydown', handleModalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', scheduleActiveVideoMonthUpdate)
  window.removeEventListener('keydown', handleModalKeydown)
  if (scrollSpyRaf) {
    window.cancelAnimationFrame(scrollSpyRaf)
    scrollSpyRaf = 0
  }
})
</script>

<template>
  <div class="mx-auto max-w-7xl px-4 sm:px-6 pt-4 sm:pt-6 pb-16 lg:px-10 space-y-8 sm:space-y-10">
    <!-- Header -->
    <PageHeader :title="t('videos.title')" :description="t('videos.desc')" />

    <!-- Controls Bar: Grid / Timeline Mechanical Join + Sort (Grid only) + Search -->
    <div v-if="videosList && videosList.length > 0" class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2.5">
        <div class="join gunget-join self-start text-xs font-bold" role="group" :aria-label="locale === 'en' ? 'Video layout' : 'Videovisning'">
          <button
            type="button"
            class="join-item gunget-join-btn px-3.5 py-1.5"
            :class="videoViewMode === 'grid' ? 'gunget-join-active' : ''"
            :aria-pressed="videoViewMode === 'grid'"
            @click="videoViewMode = 'grid'"
          >
            ▦ {{ locale === 'en' ? 'Grid' : 'Rutnät' }}
          </button>
          <button
            type="button"
            class="join-item gunget-join-btn px-3.5 py-1.5"
            :class="videoViewMode === 'timeline' ? 'gunget-join-active' : ''"
            :aria-pressed="videoViewMode === 'timeline'"
            @click="videoViewMode = 'timeline'"
          >
            📜 {{ locale === 'en' ? 'Timeline' : 'Tidslinje' }}
          </button>
        </div>

        <!-- Compact Grid Sort Control (hidden in Timeline view to preserve chronological order) -->
        <div v-if="videoViewMode === 'grid' && videosList.length > 1" class="inline-flex items-center gap-1.5">
          <label for="video-grid-sort" class="text-[11px] font-mono font-bold text-base-content/70 whitespace-nowrap">
            {{ t('videos.sort_label') }}:
          </label>
          <select
            id="video-grid-sort"
            v-model="gridSortOption"
            class="select select-bordered select-xs bg-base-200/90 border-primary/30 text-xs font-mono font-semibold rounded-lg min-h-8 h-8 pr-7 focus-visible:outline-primary"
            data-testid="video-sort-select"
          >
            <option value="default">{{ t('videos.sort_default') }}</option>
            <option value="most_viewed">{{ t('videos.sort_most_viewed') }}</option>
            <option value="newest">{{ t('videos.sort_newest') }}</option>
            <option value="oldest">{{ t('videos.sort_oldest') }}</option>
          </select>
        </div>
      </div>

      <div v-if="videosList.length > 3" class="relative w-full sm:w-72">
        <input
          v-model="searchQuery"
          type="text"
          :aria-label="locale === 'en' ? 'Search videos' : 'Sök bland videoklipp'"
          :placeholder="locale === 'en' ? 'Search videos...' : 'Sök bland videoklipp...'"
          class="input input-bordered input-sm w-full bg-base-200/90 pl-9 text-xs rounded-full"
        >
        <span class="absolute left-3 top-2 text-xs opacity-50">🔍</span>
      </div>
    </div>

    <!-- Video Category Filter Bar (reuses Phase 1 vintage mechanical join styling) -->
    <CategoryFilterBar
      v-if="visibleCategories.length > 0 || hasActiveFilters"
      v-model="selectedCategory"
      :categories="visibleCategories"
      :show-reset="hasActiveFilters"
      :group-label="locale === 'en' ? 'Filter videos by category' : 'Filtrera videor efter kategori'"
      align="start"
      @reset="resetFilters"
    />

    <!-- Loading Skeleton Grid -->
    <div v-if="isLoading && filteredVideos.length === 0" class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8" aria-busy="true">
      <div v-for="n in 6" :key="n" class="stage-card rounded-2xl border border-primary/20 overflow-hidden p-0 space-y-4">
        <div class="skeleton gunget-skeleton aspect-video w-full rounded-none" />
        <div class="p-5 space-y-3">
          <div class="skeleton gunget-skeleton h-5 w-4/5 rounded" />
          <div class="skeleton gunget-skeleton h-3 w-full rounded" />
          <div class="skeleton gunget-skeleton h-3 w-2/3 rounded" />
        </div>
      </div>
    </div>

    <!-- VIEW A: Videos Grid (unclipped Hover 3D thumbnail) -->
    <div v-else-if="sortedGridVideos.length > 0 && videoViewMode === 'grid'" class="space-y-4">
      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-8">
        <div
          v-for="video in sortedGridVideos"
          :key="video.id"
          role="button"
          tabindex="0"
          class="stage-card rounded-2xl border border-primary/25 flex flex-col bg-base-100/95 hover:border-primary/60 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition-all shadow-lg hover:shadow-2xl group cursor-pointer"
          data-testid="video-grid-card"
          :data-video-id="video.id"
          @click="playVideo(video)"
          @keydown.enter.prevent="playVideo(video)"
          @keydown.space.prevent="playVideo(video)"
        >
          <!-- Video Thumbnail Container with Unclipped Warm Champagne Hover 3D -->
          <Hover3DCard
            material="glossy"
            inner-class="relative aspect-video bg-black/80 overflow-hidden rounded-t-2xl"
          >
            <img
              :src="video.thumbnailUrl || `https://i.ytimg.com/vi/${video.youtubeId}/hqdefault.jpg`"
              :alt="video.title"
              class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
              loading="lazy"
            >
            <!-- Play Overlay Button -->
            <div class="absolute inset-0 bg-black/30 group-hover:bg-black/15 flex items-center justify-center transition-all pointer-events-none">
              <div class="w-14 h-14 rounded-full bg-red-600/90 group-hover:bg-red-600 text-white flex items-center justify-center shadow-2xl transform group-hover:scale-115 transition-transform">
                <span class="text-2xl ml-1">▶</span>
              </div>
            </div>

            <!-- Video Duration / YouTube Label -->
            <div class="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/75 backdrop-blur-sm font-mono text-[11px] text-white/95 font-semibold pointer-events-none">
              YouTube
            </div>
          </Hover3DCard>

          <!-- Video Details -->
          <div class="p-5 flex flex-col grow justify-between space-y-3">
            <div>
              <h3 class="font-heading text-lg font-bold text-primary group-hover:text-secondary transition-colors line-clamp-2 leading-snug">
                {{ video.title }}
              </h3>
              <p v-if="getVideoDescription(video)" class="text-xs text-base-content/75 line-clamp-3 mt-2 leading-relaxed">
                {{ getVideoDescription(video) }}
              </p>
            </div>

            <div class="space-y-2.5">
              <VideoStatsRow
                :view-count="video.youtubeViewCount"
                :like-count="video.youtubeLikeCount"
                :comment-count="video.youtubeCommentCount"
                @click.stop
              />

              <div class="pt-3 border-t border-primary/15 flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-2 flex-wrap min-w-0">
                  <span v-if="video.publishedAt" class="text-base-content/60 font-mono text-[11px]">
                    📅 {{ formatVideoDate(video.publishedAt, 'short') }}
                  </span>
                  <span
                    v-if="video.categoryId && categoryLabelById.get(video.categoryId)"
                    class="badge badge-outline badge-primary badge-xs font-mono text-[10px]"
                  >
                    {{ categoryLabelById.get(video.categoryId) }}
                  </span>
                  <span
                    v-if="video.linkedGigs && video.linkedGigs.length > 0"
                    class="badge badge-secondary/20 text-secondary badge-xs font-mono text-[10px]"
                  >
                    🎸 {{ video.linkedGigs[0]?.venue }}
                  </span>
                </div>
                <span class="text-secondary font-bold inline-flex items-center gap-1 shrink-0">
                  <span>{{ t('videos.play_video') }}</span>
                  <SectionArrow />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <p
        v-if="anyVisibleVideoHasStats"
        class="text-[11px] font-mono text-base-content/55 text-right"
        data-testid="videos-youtube-attribution"
      >
        {{ t('videos.stats_source') }}
      </p>
    </div>

    <!-- VIEW B: News-style Navigable Chronological Timeline -->
    <div v-else-if="videoTimelineGroups.length > 0 && videoViewMode === 'timeline'" class="space-y-8 lg:pr-14">
      <TimelineNavigator
        :groups="videoTimelineGroups"
        :active-key="activeVideoMonthKey"
        :aria-label="locale === 'en' ? 'Video timeline navigation' : 'Tidslinjenavigering för videor'"
        @jump="scrollToVideoMonth"
      />

      <section
        v-for="group in videoTimelineGroups"
        :id="`video-month-${group.key}`"
        :key="group.key"
        class="scroll-mt-24 space-y-4"
      >
        <!-- Month / Year Divider -->
        <div class="flex items-center gap-3">
          <h2 class="font-heading text-xl sm:text-2xl font-bold text-primary whitespace-nowrap">
            {{ group.monthLabel }}
          </h2>
          <div class="h-px flex-1 bg-primary/20" />
          <span class="text-xs font-mono text-base-content/55">
            {{ group.items.length }}
          </span>
        </div>

        <!-- Staggered Alternating Left / Right Timeline -->
        <div class="relative flex flex-col gap-6">
          <div class="hidden md:block absolute left-1/2 top-0 bottom-0 w-px bg-primary/15 -translate-x-1/2 pointer-events-none" />

          <article
            v-for="video in group.items"
            :key="video.id"
            role="button"
            tabindex="0"
            class="stage-card w-full md:w-[62%] lg:w-[58%] relative z-10 rounded-2xl border border-primary/25 hover:border-primary/60 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary bg-base-100/95 p-4 sm:p-5 shadow-lg group cursor-pointer transition-all"
            :class="isVideoRightAligned(video.id) ? 'md:ml-auto' : 'md:mr-auto'"
            data-testid="video-timeline-card"
            :data-video-id="video.id"
            @click="playVideo(video)"
            @keydown.enter.prevent="playVideo(video)"
            @keydown.space.prevent="playVideo(video)"
          >
            <div class="grid grid-cols-1 sm:grid-cols-[210px_1fr] gap-4 items-center">
              <Hover3DCard
                material="glossy"
                inner-class="relative aspect-video bg-black/80 overflow-hidden rounded-xl border border-primary/25"
              >
                <img
                  :src="video.thumbnailUrl || `https://i.ytimg.com/vi/${video.youtubeId}/hqdefault.jpg`"
                  :alt="video.title"
                  class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  loading="lazy"
                >
                <div class="absolute inset-0 bg-black/30 group-hover:bg-black/15 flex items-center justify-center transition-all pointer-events-none">
                  <div class="w-12 h-12 rounded-full bg-red-600/90 group-hover:bg-red-600 text-white flex items-center justify-center shadow-xl transform group-hover:scale-110 transition-transform">
                    <span class="text-xl ml-0.5">▶</span>
                  </div>
                </div>
                <div class="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 font-mono text-[10px] text-white/95 font-semibold pointer-events-none">
                  YouTube
                </div>
              </Hover3DCard>

              <div class="space-y-2 min-w-0">
                <div class="flex flex-wrap items-center gap-2 text-[11px] font-mono text-secondary font-bold">
                  <span v-if="video.publishedAt">
                    📅 {{ formatVideoDate(video.publishedAt, 'short') }}
                  </span>
                  <template v-if="video.categoryId && categoryLabelById.get(video.categoryId)">
                    <span v-if="video.publishedAt" class="opacity-50">•</span>
                    <span class="text-primary">{{ categoryLabelById.get(video.categoryId) }}</span>
                  </template>
                  <span class="opacity-50">•</span>
                  <span>YouTube</span>
                </div>
                <h3 class="font-heading text-lg font-bold text-primary group-hover:text-secondary transition-colors leading-snug">
                  {{ video.title }}
                </h3>
                <p v-if="getVideoDescription(video)" class="text-xs text-base-content/75 line-clamp-3 leading-relaxed">
                  {{ getVideoDescription(video) }}
                </p>
                <VideoStatsRow
                  :view-count="video.youtubeViewCount"
                  :like-count="video.youtubeLikeCount"
                  :comment-count="video.youtubeCommentCount"
                  @click.stop
                />
                <div class="pt-1">
                  <span class="text-xs text-secondary font-bold inline-flex items-center gap-1">
                    <span>{{ t('videos.play_video') }}</span>
                    <SectionArrow />
                  </span>
                </div>
              </div>
            </div>
          </article>
        </div>
      </section>

      <p
        v-if="anyVisibleVideoHasStats"
        class="text-[11px] font-mono text-base-content/55 text-right"
        data-testid="videos-youtube-attribution"
      >
        {{ t('videos.stats_source') }}
      </p>
    </div>

    <!-- Empty Filtered Result -->
    <VintageEmptyState
      v-else-if="!isLoading && hasActiveFilters && (videosList?.length || 0) > 0"
      variant="film-reel"
      :title="locale === 'en' ? 'No videos match your filter' : 'Inga videor matchar ditt filter'"
      :description="locale === 'en' ? 'Try clearing your search or selecting another category.' : 'Prova att rensa sökningen eller välja en annan kategori.'"
      :action-label="locale === 'en' ? 'Clear filters' : 'Rensa filter'"
      class="max-w-xl mx-auto"
      @action="resetFilters"
    />

    <!-- Empty State -->
    <div
      v-else-if="!isLoading"
      class="p-12 sm:p-16 text-center rounded-3xl bg-base-200/50 border border-dashed border-primary/30 space-y-4 max-w-xl mx-auto"
    >
      <span class="text-5xl block">🎬</span>
      <h3 class="font-heading text-xl font-bold text-primary">{{ t('videos.empty') }}</h3>
      <p class="text-xs sm:text-sm text-base-content/70">
        {{ locale === 'en'
          ? 'In the meantime, check out our full video library directly on YouTube!'
          : 'Under tiden kan du kolla in hela vårt videobibliotek direkt på YouTube!' }}
      </p>
      <div class="pt-2">
        <a
          href="https://youtube.com/@det7egunget"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-primary btn-sm rounded-full font-bold px-6 shadow-lg shadow-primary/25"
        >
          {{ t('videos.watch_on_youtube') }}
        </a>
      </div>
    </div>

    <!-- YouTube Channel Callout Banner (Längst ner på sidan) -->
    <div class="stage-card p-6 sm:p-8 rounded-3xl border border-primary/30 flex flex-col sm:flex-row items-center justify-between gap-5 bg-base-100/90 shadow-xl">
      <div class="flex items-center gap-4 text-left">
        <div class="w-14 h-14 rounded-2xl bg-red-600/10 border border-red-500/30 flex items-center justify-center text-3xl shadow-inner shrink-0">
          🎬
        </div>
        <div>
          <span class="badge badge-accent badge-xs font-mono font-bold uppercase tracking-wider mb-1">
            {{ t('videos.channel_sub_badge') }}
          </span>
          <h2 class="font-heading text-lg sm:text-xl text-primary font-bold">
            {{ locale === 'en' ? 'Det 7:e Gunget on YouTube' : 'Det 7:e Gunget på YouTube' }}
          </h2>
          <p class="text-xs text-base-content/70">
            <template v-if="locale === 'en'">
              Follow <code>@det7egunget</code> for the latest clips, song demos, and live performances.
            </template>
            <template v-else>
              Följ kanalen <code>@det7egunget</code> för de senaste klippen, låtutkasten och liveframträdandena.
            </template>
          </p>
        </div>
      </div>
      <a
        href="https://youtube.com/@det7egunget"
        target="_blank"
        rel="noopener noreferrer"
        class="btn btn-outline btn-secondary btn-sm sm:btn-md rounded-full font-bold flex items-center gap-2 shrink-0 shadow-md hover:scale-105 transition-all"
      >
        <span>{{ t('videos.subscribe_channel') }}</span>
      </a>
    </div>

    <!-- Lightbox Video Player Modal (GDPR & Cookie Consent Protected) -->
    <div
      v-if="selectedVideo"
      role="dialog"
      aria-modal="true"
      :aria-label="selectedVideo.title"
      class="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 animate-fade-in"
      data-testid="video-player-modal"
      @click.self="closePlayer"
    >
      <div class="stage-card rounded-3xl border border-primary/40 shadow-2xl max-w-4xl w-full bg-base-100 overflow-hidden flex flex-col space-y-4 p-4 sm:p-6 my-auto max-h-[92vh] overflow-y-auto">
        <!-- Modal Top Bar -->
        <div class="flex items-start justify-between border-b border-primary/20 pb-3 gap-3">
          <div class="min-w-0 pr-2 space-y-1">
            <h2 class="font-heading text-lg sm:text-xl text-primary font-bold truncate">
              {{ selectedVideo.title }}
            </h2>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span v-if="selectedVideo.publishedAt" class="text-[11px] text-base-content/60 font-mono">
                {{ formatVideoDate(selectedVideo.publishedAt, 'long') }}
              </span>
              <VideoStatsRow
                :view-count="selectedVideo.youtubeViewCount"
                :like-count="selectedVideo.youtubeLikeCount"
                :comment-count="selectedVideo.youtubeCommentCount"
                show-attribution
                size="md"
              />
            </div>
          </div>
          <button
            ref="modalCloseBtn"
            type="button"
            class="btn btn-ghost btn-sm btn-circle text-xl hover:bg-primary/20 shrink-0"
            :aria-label="t('videos.close_video')"
            :title="t('videos.close_video')"
            @click="closePlayer"
          >
            ✕
          </button>
        </div>

        <!-- Consent-gated Responsive Video Embed -->
        <div class="w-full">
          <MediaEmbedGated
            :src="`https://www.youtube.com/embed/${selectedVideo.youtubeId}?autoplay=1&rel=0`"
            :title="selectedVideo.title"
            provider="youtube"
            :direct-url="selectedVideo.url"
            iframe-class="w-full aspect-video border-0 rounded-2xl"
            container-class="w-full aspect-video rounded-2xl overflow-hidden bg-black border border-primary/30 shadow-2xl flex items-center justify-center"
          />
        </div>

        <!-- Linked Gigs Reverse Navigation -->
        <div
          v-if="selectedVideo.linkedGigs && selectedVideo.linkedGigs.length > 0"
          class="flex flex-wrap items-center gap-2 pt-1"
          data-testid="video-modal-linked-gigs"
        >
          <span class="text-[11px] font-mono uppercase text-secondary font-bold">
            {{ locale === 'en' ? 'From gig:' : 'Från spelning:' }}
          </span>
          <NuxtLink
            v-for="gig in selectedVideo.linkedGigs"
            :key="gig.id"
            :to="localePath({ path: '/gigs', query: { gig: gig.id } })"
            class="badge badge-outline badge-primary gap-1.5 py-2.5 px-3 text-xs font-mono hover:bg-primary hover:text-primary-content transition-colors"
            @click="closePlayer"
          >
            <span>🎸</span>
            <span>{{ gig.venue }} ({{ formatCalendarIsoDate(gig.date) }})</span>
            <span aria-hidden="true">→</span>
          </NuxtLink>
        </div>

        <!-- Description & Links -->
        <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-2 text-xs text-base-content/80">
          <p v-if="getVideoDescription(selectedVideo)" class="leading-relaxed text-xs sm:text-sm text-base-content/80 max-w-2xl whitespace-pre-line">
            {{ getVideoDescription(selectedVideo) }}
          </p>
          <div class="flex items-center gap-3 shrink-0 self-end sm:self-center">
            <a
              :href="selectedVideo.url"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-outline btn-secondary btn-xs sm:btn-sm rounded-full font-bold flex items-center gap-1.5"
            >
              <span>{{ t('videos.watch_on_youtube') }}</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
