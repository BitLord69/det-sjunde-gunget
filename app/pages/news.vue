<script setup lang="ts">
import type { NewsPost } from '~/types'

interface TimelineGroup {
  key: string
  year: number
  monthLabel: string
  shortLabel: string
  monthOnlyLabel: string
  posts: NewsPost[]
}

const PAGE_SIZE = 12

const { t, locale } = useI18n()
const localePath = useLocalePath()
const route = useRoute()

useSeoMeta({
  title: () => `${t('news.page_title')} | Det 7:e Gunget`,
  description: () => t('news.desc'),
})

const { data: newsData, error: newsError } = await useFetch<NewsPost[]>('/api/news', {
  default: () => [],
})

const allPosts = computed(() => newsData.value || [])
const visibleLimit = ref(PAGE_SIZE)
const visiblePosts = computed(() => allPosts.value.slice(0, visibleLimit.value))
const hasMore = computed(() => visibleLimit.value < allPosts.value.length)

const selectedLightbox = ref<{ id?: string; mediaUrl: string; altTextSv?: string | null; captionSv?: string | null } | null>(null)
const highlightedPostId = ref<string | null>(null)
const activeMonthKey = ref<string>('')
const hoveredMonthKey = ref<string | null>(null)
const isScrubbing = ref(false)
const timelineRailRef = ref<HTMLElement | null>(null)
const loadMoreTriggerRef = ref<HTMLElement | null>(null)

const getPostDate = (post: NewsPost) => {
  const raw = post.publishedAt || post.createdAt
  const d = raw ? new Date(raw) : new Date()
  return Number.isNaN(d.getTime()) ? new Date() : d
}

const buildGroups = (list: NewsPost[]): TimelineGroup[] => {
  const map = new Map<string, TimelineGroup>()
  const loc = locale.value === 'en' ? 'en-US' : 'sv-SE'

  for (const post of list) {
    const d = getPostDate(post)
    const year = d.getFullYear()
    const month = String(d.getMonth() + 1).padStart(2, '0')
    const key = `${year}-${month}`

    if (!map.has(key)) {
      const monthName = d.toLocaleDateString(loc, { month: 'long', year: 'numeric' })
      const shortMonth = d.toLocaleDateString(loc, { month: 'short', year: 'numeric' })
      const monthOnly = d.toLocaleDateString(loc, { month: 'short' }).replace(/\.$/, '')
      map.set(key, {
        key,
        year,
        monthLabel: monthName.charAt(0).toUpperCase() + monthName.slice(1),
        shortLabel: shortMonth.charAt(0).toUpperCase() + shortMonth.slice(1),
        monthOnlyLabel: monthOnly.charAt(0).toUpperCase() + monthOnly.slice(1),
        posts: [],
      })
    }
    map.get(key)!.posts.push(post)
  }

  return Array.from(map.values())
}

// Complete timeline index across ALL posts (for the Google Photos-style right scrubber)
const allTimelineGroups = computed(() => buildGroups(allPosts.value))
// Currently rendered posts grouped by month/year
const visibleGroups = computed(() => buildGroups(visiblePosts.value))

const timelineYears = computed(() => {
  const seen = new Set<number>()
  const years: number[] = []
  for (const g of allTimelineGroups.value) {
    if (!seen.has(g.year)) {
      seen.add(g.year)
      years.push(g.year)
    }
  }
  return years
})

const selectedMobileYear = computed(() => {
  const activeGroup = allTimelineGroups.value.find((g) => g.key === activeMonthKey.value)
  return activeGroup?.year ?? timelineYears.value[0] ?? new Date().getFullYear()
})

const monthsForSelectedYear = computed(() =>
  allTimelineGroups.value.filter((g) => g.year === selectedMobileYear.value),
)

const selectMobileYear = (year: number) => {
  const firstInYear = allTimelineGroups.value.find((g) => g.year === year)
  if (firstInYear) {
    void scrollToMonth(firstInYear.key)
  }
}

watch(
  allTimelineGroups,
  (groups) => {
    if (!activeMonthKey.value && groups[0]) {
      activeMonthKey.value = groups[0].key
    }
  },
  { immediate: true },
)

const isFirstOfYear = (idx: number) => {
  if (idx === 0) return true
  const prev = allTimelineGroups.value[idx - 1]
  const curr = allTimelineGroups.value[idx]
  return Boolean(prev && curr && prev.year !== curr.year)
}

const isRightAligned = (postId: string) => {
  const idx = visiblePosts.value.findIndex((p) => p.id === postId)
  return idx >= 0 && idx % 2 === 1
}

const { scrollToElement } = useSmoothScroll()

const loadMore = () => {
  if (!hasMore.value) return
  visibleLimit.value = Math.min(allPosts.value.length, visibleLimit.value + PAGE_SIZE)
}

const scrollToMonth = async (groupKey: string) => {
  const targetIdx = allPosts.value.findIndex((p) => {
    const d = getPostDate(p)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` === groupKey
  })
  if (targetIdx >= 0 && targetIdx >= visibleLimit.value) {
    visibleLimit.value = Math.min(allPosts.value.length, targetIdx + PAGE_SIZE)
    await nextTick()
  }
  activeMonthKey.value = groupKey
  scrollToElement(`month-${groupKey}`, 96)
}

const scrubAtPointer = (clientY: number) => {
  const rail = timelineRailRef.value
  if (!rail || allTimelineGroups.value.length === 0) return
  const rect = rail.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(0.9999, (clientY - rect.top) / Math.max(1, rect.height)))
  const idx = Math.floor(ratio * allTimelineGroups.value.length)
  const target = allTimelineGroups.value[idx]
  if (target) {
    hoveredMonthKey.value = target.key
    if (isScrubbing.value) {
      void scrollToMonth(target.key)
    }
  }
}

const onRailPointerDown = (e: PointerEvent) => {
  isScrubbing.value = true
  ;(e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId)
  scrubAtPointer(e.clientY)
}

const onRailPointerMove = (e: PointerEvent) => {
  scrubAtPointer(e.clientY)
}

const onRailPointerUp = () => {
  isScrubbing.value = false
}

const updateActiveMonthOnScroll = () => {
  if (isScrubbing.value) return
  for (const group of visibleGroups.value) {
    const el = document.getElementById(`month-${group.key}`)
    if (!el) continue
    const rect = el.getBoundingClientRect()
    if (rect.top <= 180 && rect.bottom > 80) {
      activeMonthKey.value = group.key
      break
    }
  }
}

let loadObserver: IntersectionObserver | null = null

const scrollToHashPostIfNeeded = async () => {
  const hash = route.hash
  if (!hash || !hash.startsWith('#post-')) return
  const targetId = hash.slice('#post-'.length)
  const idx = allPosts.value.findIndex((p) => p.id === targetId)
  if (idx >= 0) {
    if (idx >= visibleLimit.value) {
      visibleLimit.value = Math.min(allPosts.value.length, idx + PAGE_SIZE)
      await nextTick()
    }
    const targetPost = allPosts.value[idx]
    if (targetPost) {
      const d = getPostDate(targetPost)
      activeMonthKey.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    }
    highlightedPostId.value = targetId
    const el = document.getElementById(`post-${targetId}`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    setTimeout(() => {
      if (highlightedPostId.value === targetId) highlightedPostId.value = null
    }, 3500)
  }
}

watch(() => route.hash, () => {
  void scrollToHashPostIfNeeded()
})

onMounted(() => {
  void scrollToHashPostIfNeeded()
  window.addEventListener('scroll', updateActiveMonthOnScroll, { passive: true })
  if (typeof IntersectionObserver !== 'undefined' && loadMoreTriggerRef.value) {
    loadObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          loadMore()
        }
      },
      { rootMargin: '250px' },
    )
    loadObserver.observe(loadMoreTriggerRef.value)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', updateActiveMonthOnScroll)
  loadObserver?.disconnect()
})
</script>

<template>
  <div class="relative mx-auto max-w-7xl px-6 lg:px-10 lg:pr-24 py-8 sm:py-12 space-y-8">
    <!-- Header -->
    <div class="flex flex-col md:flex-row md:items-end justify-between pb-4 border-b border-primary/20 gap-4">
      <div>
        <span class="text-xs font-bold uppercase tracking-[0.25em] text-secondary">{{ t('news.section_tag') }}</span>
        <h1 class="text-4xl sm:text-5xl font-heading text-primary mt-1 text-gritty pb-1">
          {{ t('news.page_title') }}
        </h1>
        <p class="text-sm sm:text-base text-base-content/75 max-w-2xl mt-1.5">
          {{ t('news.desc') }}
        </p>
      </div>
      <NuxtLink :to="localePath('/')" class="group btn btn-outline btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 self-start md:self-auto">
        <Icon name="tabler:arrow-left" class="w-3.5 h-3.5 shrink-0 transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />
        <span>{{ t('news.back_home') }}</span>
      </NuxtLink>
    </div>

    <!-- Error State -->
    <div v-if="newsError" class="stage-card p-8 rounded-3xl text-center max-w-xl mx-auto border border-error/30 text-sm text-error">
      {{ t('news.load_error') }}
    </div>

    <!-- Empty State -->
    <div v-else-if="allPosts.length === 0" class="stage-card p-10 rounded-3xl text-center max-w-xl mx-auto space-y-3 border border-primary/20">
      <span class="text-5xl block">📰</span>
      <h2 class="text-2xl font-heading text-primary">{{ t('news.empty_title') }}</h2>
      <p class="text-sm text-base-content/70">{{ t('news.empty_desc') }}</p>
    </div>

    <template v-else>
      <!-- Mobile / Tablet Two-Tier Timeline Quick-Jump: Mechanical Join for Years & Months (< lg) -->
      <div v-if="allTimelineGroups.length > 1" class="lg:hidden space-y-2.5 bg-base-200/50 p-3 rounded-2xl border border-primary/15">
        <div class="join gunget-join flex-wrap" role="group" :aria-label="locale === 'en' ? 'Filter by year' : 'Välj år'">
          <button
            v-for="year in timelineYears"
            :key="`mob-yr-${year}`"
            type="button"
            class="join-item gunget-join-btn font-mono text-xs px-3 py-1"
            :class="selectedMobileYear === year ? 'gunget-join-active' : ''"
            :aria-pressed="selectedMobileYear === year"
            @click="selectMobileYear(year)"
          >
            {{ year }}
          </button>
        </div>
        <div class="join gunget-join flex-wrap" role="group" :aria-label="locale === 'en' ? 'Jump to month' : 'Hoppa till månad'">
          <button
            v-for="group in monthsForSelectedYear"
            :key="`mob-${group.key}`"
            type="button"
            class="join-item gunget-join-btn font-mono text-xs px-2.5 py-1"
            :class="activeMonthKey === group.key ? 'gunget-join-active' : ''"
            :aria-pressed="activeMonthKey === group.key"
            @click="scrollToMonth(group.key)"
          >
            {{ group.monthOnlyLabel }}
          </button>
        </div>
      </div>

      <!-- Uniform Chronological Timeline Groups -->
      <div class="space-y-10">
        <section
          v-for="group in visibleGroups"
          :id="`month-${group.key}`"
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
              {{ group.posts.length }}
            </span>
          </div>

          <!-- Staggered Single-Post-Per-Line Alternating Left / Right Timeline -->
          <div class="relative flex flex-col gap-6">
            <div class="hidden md:block absolute left-1/2 top-0 bottom-0 w-px bg-primary/15 -translate-x-1/2 pointer-events-none" />
            <article
              v-for="post in group.posts"
              :id="`post-${post.id}`"
              :key="post.id"
              class="stage-card w-full md:w-[58%] lg:w-[54%] relative z-10 rounded-2xl border shadow-lg overflow-hidden flex flex-col scroll-mt-24 transition-all duration-500"
              :class="[
                isRightAligned(post.id) ? 'md:ml-auto' : 'md:mr-auto',
                highlightedPostId === post.id ? 'border-primary ring-2 ring-primary/60 shadow-primary/20' : 'border-primary/25',
              ]"
            >
              <Hover3DCard
                v-if="post.coverImageUrl"
                as="button"
                material="glossy"
                :aria-label="getNewsTitle(post, locale)"
                class="cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                inner-class="aspect-video bg-base-300/60 overflow-hidden border-b border-primary/15"
                @click="selectedLightbox = { id: post.id, mediaUrl: post.coverImageUrl, altTextSv: getNewsTitle(post, locale), captionSv: getNewsTitle(post, locale) }"
              >
                <NuxtImg
                  :src="post.coverImageUrl"
                  :provider="resolveNuxtImgProvider(post.coverImageUrl)"
                  :alt="getNewsTitle(post, locale)"
                  sizes="xs:100vw sm:640px lg:600px"
                  loading="lazy"
                  class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-102"
                />
              </Hover3DCard>

              <div class="p-5 sm:p-6 space-y-3 flex-1 flex flex-col">
                <div class="flex items-center justify-between gap-2 text-xs font-mono text-base-content/65">
                  <span v-if="post.publishedAt">📅 {{ formatNewsDate(post.publishedAt, locale, 'long') }}</span>
                  <span
                    v-if="allPosts[0]?.id === post.id"
                    class="badge badge-primary badge-xs font-bold uppercase tracking-wider"
                  >
                    {{ t('news.latest_badge') }}
                  </span>
                </div>

                <h3 class="text-xl sm:text-2xl font-heading font-bold text-primary leading-snug">
                  {{ getNewsTitle(post, locale) }}
                </h3>

                <p class="text-sm text-base-content/85 leading-relaxed whitespace-pre-line flex-1 wrap-break-word">
                  <template v-for="(seg, sIdx) in parseNewsBodySegments(getNewsBody(post, locale))" :key="sIdx">
                    <a
                      v-if="seg.type === 'link'"
                      :href="seg.href"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="link link-primary underline decoration-primary/60 hover:decoration-primary font-medium break-all"
                    >{{ seg.label }}</a>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </p>
              </div>
            </article>
          </div>
        </section>
      </div>

      <!-- Pagination / Infinite Scroll Footer -->
      <div ref="loadMoreTriggerRef" class="pt-4 flex flex-col items-center gap-3">
        <button
          v-if="hasMore"
          type="button"
          class="btn btn-outline btn-primary btn-sm rounded-full font-bold px-6 cursor-pointer"
          @click="loadMore"
        >
          {{ t('news.load_more') }} ({{ allPosts.length - visiblePosts.length }})
        </button>
      </div>
    </template>

    <!-- Google Photos-inspired Right-Hand Sticky Timeline Scrubber (Desktop >= lg) -->
    <aside
      v-if="allTimelineGroups.length > 1"
      class="hidden lg:flex fixed right-3 xl:right-5 top-1/2 -translate-y-1/2 z-30 select-none"
      :aria-label="t('news.timeline_jump')"
    >
      <div
        ref="timelineRailRef"
        class="relative flex flex-col items-end gap-1.5 py-3 px-2 rounded-2xl bg-base-200/75 backdrop-blur-md border border-primary/20 shadow-xl cursor-ns-resize touch-none"
        @pointerdown="onRailPointerDown"
        @pointermove="onRailPointerMove"
        @pointerup="onRailPointerUp"
        @pointercancel="onRailPointerUp"
        @mouseleave="hoveredMonthKey = null"
      >
        <button
          v-for="(group, idx) in allTimelineGroups"
          :key="`rail-${group.key}`"
          type="button"
          class="group relative flex items-center gap-2 py-0.5 cursor-pointer focus:outline-none"
          :title="group.monthLabel"
          @click.stop="scrollToMonth(group.key)"
        >
          <!-- Hover / Scrub Floating Pill (like Google Photos "Jun 2020" tag) -->
          <span
            v-if="hoveredMonthKey === group.key"
            class="absolute right-full mr-3 px-2.5 py-1 rounded-lg bg-neutral text-primary border border-primary/40 text-xs font-mono font-bold whitespace-nowrap shadow-lg pointer-events-none"
          >
            {{ group.shortLabel }}
          </span>

          <!-- Year label on first month of each year -->
          <span
            v-if="isFirstOfYear(idx)"
            class="text-[10px] font-mono font-bold transition-colors"
            :class="activeMonthKey === group.key ? 'text-primary' : 'text-base-content/55 group-hover:text-primary'"
          >
            {{ group.year }}
          </span>

          <!-- Timeline dot -->
          <span
            class="rounded-full transition-all"
            :class="
              activeMonthKey === group.key
                ? 'w-2.5 h-2.5 bg-primary shadow-[0_0_8px_rgba(226,189,114,0.7)]'
                : 'w-1.5 h-1.5 bg-base-content/35 group-hover:bg-primary group-hover:scale-125'
            "
          />
        </button>
      </div>
    </aside>

    <PhotoLightboxModal v-model="selectedLightbox" />
  </div>
</template>
