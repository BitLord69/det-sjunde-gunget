<script setup lang="ts">
import type { NewsPost } from '~/types'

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
const loadMoreTriggerRef = ref<HTMLElement | null>(null)

// Complete timeline index across ALL posts (for the Google Photos-style right scrubber)
const allTimelineGroups = computed(() =>
  groupItemsByMonth(allPosts.value, (post) => post.publishedAt || post.createdAt, locale.value),
)
// Currently rendered posts grouped by month/year
const visibleGroups = computed(() =>
  groupItemsByMonth(visiblePosts.value, (post) => post.publishedAt || post.createdAt, locale.value),
)

const { scrollToElement, cancel: cancelSmoothScroll, isScrolling } = useSmoothScroll()
let programmaticTargetKey: string | null = null
let scrollSpyRaf = 0
let highlightTimer: ReturnType<typeof setTimeout> | null = null

watch(
  allTimelineGroups,
  (groups) => {
    cancelSmoothScroll()
    programmaticTargetKey = null
    if (groups.length === 0) {
      activeMonthKey.value = ''
      return
    }
    if (!groups.some((g) => g.key === activeMonthKey.value)) {
      activeMonthKey.value = groups[0]!.key
    }
  },
  { immediate: true },
)

const rightAlignedPostIds = computed(() => {
  const ids = new Set<string>()
  visiblePosts.value.forEach((p, idx) => {
    if (idx % 2 === 1) ids.add(p.id)
  })
  return ids
})

const isRightAligned = (postId: string) => rightAlignedPostIds.value.has(postId)

const loadMore = () => {
  if (!hasMore.value) return
  visibleLimit.value = Math.min(allPosts.value.length, visibleLimit.value + PAGE_SIZE)
}

const updateActiveMonthNow = () => {
  if (isScrolling.value || programmaticTargetKey !== null) return
  const sections = visibleGroups.value
    .map((group) => {
      const el = document.getElementById(`month-${group.key}`)
      if (!el) return null
      const rect = el.getBoundingClientRect()
      return { key: group.key, top: rect.top, bottom: rect.bottom }
    })
    .filter((s): s is { key: string; top: number; bottom: number } => s !== null)

  const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4
  const resolved = resolveActiveTimelineGroupKey(sections, {
    anchorY: 180,
    atBottom,
    viewportHeight: window.innerHeight,
  })
  if (resolved) {
    activeMonthKey.value = resolved
  }
}

const scheduleActiveMonthUpdate = () => {
  if (scrollSpyRaf) return
  scrollSpyRaf = window.requestAnimationFrame(() => {
    scrollSpyRaf = 0
    updateActiveMonthNow()
  })
}

const scrollToMonth = async (groupKey: string) => {
  const targetGroup = allTimelineGroups.value.find((g) => g.key === groupKey)
  const firstPostId = targetGroup?.items[0]?.id
  const targetIdx = firstPostId ? allPosts.value.findIndex((p) => p.id === firstPostId) : -1
  if (targetIdx >= 0 && targetIdx >= visibleLimit.value) {
    visibleLimit.value = Math.min(allPosts.value.length, targetIdx + PAGE_SIZE)
  }
  activeMonthKey.value = groupKey
  programmaticTargetKey = groupKey
  // Wait for newly revealed posts and any mobile month-bar height change before measuring target position.
  await nextTick()
  if (programmaticTargetKey !== groupKey) return
  scrollToElement(
    `month-${groupKey}`,
    96,
    () => {
      programmaticTargetKey = null
    },
    () => {
      programmaticTargetKey = null
      scheduleActiveMonthUpdate()
    },
  )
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
    const matchingGroup = allTimelineGroups.value.find((g) => g.items.some((p) => p.id === targetId))
    if (matchingGroup) {
      activeMonthKey.value = matchingGroup.key
    }
    highlightedPostId.value = targetId
    const el = document.getElementById(`post-${targetId}`)
    if (el) {
      const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      el.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'center' })
    }
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      if (highlightedPostId.value === targetId) highlightedPostId.value = null
      highlightTimer = null
    }, 3500)
  }
}

watch(() => route.hash, () => {
  void scrollToHashPostIfNeeded()
})

onMounted(() => {
  void scrollToHashPostIfNeeded()
  window.addEventListener('scroll', scheduleActiveMonthUpdate, { passive: true })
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
  window.removeEventListener('scroll', scheduleActiveMonthUpdate)
  if (scrollSpyRaf) {
    window.cancelAnimationFrame(scrollSpyRaf)
    scrollSpyRaf = 0
  }
  if (highlightTimer) {
    clearTimeout(highlightTimer)
    highlightTimer = null
  }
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
      <!-- Unified Mobile Quick-Jump & Desktop Sticky Timeline Scrubber -->
      <TimelineNavigator
        :groups="allTimelineGroups"
        :active-key="activeMonthKey"
        :aria-label="t('news.timeline_jump')"
        @jump="scrollToMonth"
      />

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
              {{ group.items.length }}
            </span>
          </div>

          <!-- Staggered Single-Post-Per-Line Alternating Left / Right Timeline -->
          <div class="relative flex flex-col gap-6">
            <div class="hidden md:block absolute left-1/2 top-0 bottom-0 w-px bg-primary/15 -translate-x-1/2 pointer-events-none" />
            <article
              v-for="post in group.items"
              :id="`post-${post.id}`"
              :key="post.id"
              class="stage-card w-full md:w-[58%] lg:w-[54%] relative z-10 rounded-2xl border shadow-lg flex flex-col scroll-mt-24 transition-all duration-500"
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
                inner-class="aspect-video bg-base-300/60 overflow-hidden rounded-t-2xl border-b border-primary/15"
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

    <PhotoLightboxModal v-model="selectedLightbox" />
  </div>
</template>
