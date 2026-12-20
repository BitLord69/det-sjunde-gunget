<script setup lang="ts">
import type { NewsPost } from '~/types'

const { t, locale } = useI18n()
const localePath = useLocalePath()

const { data: newsData, error: newsError } = await useFetch<NewsPost[]>('/api/news?limit=5', {
  default: () => [],
})

const posts = computed(() => (newsData.value || []).slice(0, 5))
// Append a clone of the first post so wrapping from last -> first glides continuously right-to-left
const renderedSlides = computed(() => {
  if (posts.value.length <= 1) return posts.value
  return [...posts.value, posts.value[0]!]
})

const trackIndex = ref(0)
const isTransitioning = ref(true)
let snapTimeout: ReturnType<typeof setTimeout> | null = null

const activeIndex = computed(() => {
  const len = posts.value.length
  if (len === 0) return 0
  return ((trackIndex.value % len) + len) % len
})

const currentPost = computed(() => posts.value[activeIndex.value] ?? null)

const clearSnapTimeout = () => {
  if (snapTimeout) {
    clearTimeout(snapTimeout)
    snapTimeout = null
  }
}

const snapSilentlyTo = (targetIndex: number) => {
  clearSnapTimeout()
  isTransitioning.value = false
  trackIndex.value = targetIndex
  if (import.meta.client) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        isTransitioning.value = true
      })
    })
  }
}

const nextSlide = () => {
  const len = posts.value.length
  if (len <= 1) return
  clearSnapTimeout()
  if (trackIndex.value >= len) {
    snapSilentlyTo(0)
    return
  }
  isTransitioning.value = true
  trackIndex.value += 1
  if (trackIndex.value === len) {
    snapTimeout = setTimeout(() => {
      snapSilentlyTo(0)
    }, 1050)
  }
}

const prevSlide = () => {
  const len = posts.value.length
  if (len <= 1) return
  clearSnapTimeout()
  if (trackIndex.value <= 0) {
    isTransitioning.value = false
    trackIndex.value = len
    if (import.meta.client) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          isTransitioning.value = true
          trackIndex.value = len - 1
        })
      })
    }
    return
  }
  isTransitioning.value = true
  trackIndex.value -= 1
}

const goToSlide = (idx: number) => {
  clearSnapTimeout()
  isTransitioning.value = true
  trackIndex.value = idx
}

let swipeStartX = 0
const onTouchStart = (e: TouchEvent) => {
  swipeStartX = e.changedTouches[0]?.clientX ?? 0
}
const onTouchEnd = (e: TouchEvent) => {
  const dx = (e.changedTouches[0]?.clientX ?? 0) - swipeStartX
  if (Math.abs(dx) > 40) {
    if (dx < 0) nextSlide()
    else prevSlide()
  }
}
const onPointerDown = (e: PointerEvent) => {
  if (e.pointerType === 'mouse') swipeStartX = e.clientX
}
const onPointerUp = (e: PointerEvent) => {
  if (e.pointerType !== 'mouse') return
  const dx = e.clientX - swipeStartX
  if (Math.abs(dx) > 50) {
    if (dx < 0) nextSlide()
    else prevSlide()
  }
}
const getFirstLinePreview = (post: NewsPost) => {
  const lines = getNewsBody(post, locale.value)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return ''
  return lines.length > 1 ? `${lines[0]}...` : lines[0]!
}

const isAutoPaused = ref(false)
const isInteracting = ref(false)
let autoTimer: ReturnType<typeof setInterval> | null = null

const stopAutoRotate = () => {
  if (autoTimer) {
    clearInterval(autoTimer)
    autoTimer = null
  }
}

const startAutoRotate = () => {
  stopAutoRotate()
  if (!import.meta.client || posts.value.length <= 1 || isAutoPaused.value || isInteracting.value) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  autoTimer = setInterval(() => {
    nextSlide()
  }, 7000)
}

watch([() => posts.value.length, isAutoPaused, isInteracting], () => {
  startAutoRotate()
})

onMounted(() => {
  startAutoRotate()
})

onBeforeUnmount(() => {
  stopAutoRotate()
  clearSnapTimeout()
})
</script>

<template>
  <section id="news" class="mx-auto max-w-7xl px-6 lg:px-10 scroll-mt-24">
    <SectionHeader
      :tag="t('news.section_tag')"
      :title="t('news.subtitle')"
      :description="t('news.desc')"
      :cta-label="t('news.all_news')"
      :cta-to="localePath('/news')"
    />

    <!-- Fetch Error State -->
    <div v-if="newsError" class="stage-card p-6 rounded-2xl text-center max-w-xl mx-auto border border-error/30 text-sm text-error">
      {{ t('news.load_error') }}
    </div>

    <!-- Hero Carousel Card (Last 5 Posts, Swipeable) -->
    <div
      v-else-if="currentPost"
      role="region"
      aria-roledescription="carousel"
      class="relative stage-card rounded-3xl border border-primary/30 shadow-2xl overflow-hidden select-none touch-pan-y focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      tabindex="0"
      :aria-label="t('news.carousel_label')"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd"
      @pointerdown="onPointerDown"
      @pointerup="onPointerUp"
      @mouseenter="isInteracting = true"
      @mouseleave="isInteracting = false"
      @focusin="isInteracting = true"
      @focusout="isInteracting = false"
      @keydown.left.prevent="prevSlide"
      @keydown.right.prevent="nextSlide"
    >
      <!-- DaisyUI Carousel Track (cloned first slide for seamless right-to-left infinite loop) -->
      <div class="overflow-hidden">
        <div
          class="flex motion-reduce:transition-none"
          :class="isTransitioning ? 'transition-transform duration-1000 ease-[cubic-bezier(0.22,1,0.36,1)]' : 'transition-none'"
          :style="{ transform: `translateX(-${trackIndex * 100}%)` }"
        >
          <div
            v-for="(post, idx) in renderedSlides"
            :key="`${post.id}-${idx}`"
            :inert="idx !== activeIndex || idx >= posts.length"
            :aria-hidden="idx !== activeIndex || idx >= posts.length ? 'true' : undefined"
            class="carousel-item w-full shrink-0 grid items-stretch lg:h-[180px]"
            :class="post.coverImageUrl ? 'lg:grid-cols-[320px_1fr] xl:grid-cols-[360px_1fr]' : ''"
          >
            <!-- Compact Image Side (only rendered when coverImageUrl exists) -->
            <div
              v-if="post.coverImageUrl"
              class="relative bg-base-300/70 h-[180px] sm:h-[200px] lg:h-full overflow-hidden flex items-center justify-center border-b lg:border-b-0 lg:border-r border-primary/20"
            >
              <NuxtImg
                :src="post.coverImageUrl"
                :provider="resolveNuxtImgProvider(post.coverImageUrl)"
                :alt="getNewsTitle(post, locale)"
                sizes="xs:100vw sm:480px lg:360px"
                class="w-full h-full object-cover pointer-events-none"
              />

              <!-- Top-left Counter Badge -->
              <div
                v-if="posts.length > 1"
                class="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-neutral/85 text-neutral-content text-[11px] font-mono font-bold border border-primary/30 backdrop-blur-xs"
              >
                {{ (idx % posts.length) + 1 }} / {{ posts.length }}
              </div>
            </div>

            <!-- Text Content Side -->
            <div class="p-5 sm:p-6 flex flex-col justify-center gap-2 h-full min-w-0">
              <div class="space-y-2 min-w-0">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="badge badge-primary badge-sm font-bold uppercase tracking-wider">
                      {{ t('news.latest_badge') }}
                    </span>
                    <span v-if="post.publishedAt" class="text-base-content/65">
                      📅 {{ formatNewsDate(post.publishedAt, locale, 'short') }}
                    </span>
                  </div>
                  <span
                    v-if="!post.coverImageUrl && posts.length > 1"
                    class="text-[11px] font-mono text-base-content/60"
                  >
                    {{ (idx % posts.length) + 1 }} / {{ posts.length }}
                  </span>
                </div>

                <NuxtLink :to="localePath(`/news#post-${post.id}`)" class="block group/title">
                  <h3 class="text-xl sm:text-2xl lg:text-3xl font-heading font-bold text-primary leading-tight truncate group-hover/title:underline">
                    {{ getNewsTitle(post, locale) }}
                  </h3>
                </NuxtLink>

                <p class="text-sm sm:text-base text-base-content/80 leading-relaxed line-clamp-1">
                  {{ getFirstLinePreview(post) }}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Single Accessible Footer Controls Bar (never duplicated across cloned slides & preserves focus) -->
      <div class="px-5 sm:px-6 py-3.5 border-t border-primary/15 bg-base-200/40 flex flex-wrap items-center justify-between gap-3">
        <NuxtLink
          :to="localePath(`/news#post-${currentPost.id}`)"
          class="group btn btn-primary btn-sm rounded-full font-bold px-4 inline-flex items-center gap-1.5 shadow-md shadow-primary/20"
        >
          <span>{{ t('news.read_more') }}</span>
          <SectionArrow />
        </NuxtLink>

        <div v-if="posts.length > 1" class="flex items-center gap-2.5">
          <button
            type="button"
            class="btn btn-circle btn-xs sm:btn-sm no-animation btn-outline border-primary/40 hover:btn-primary cursor-pointer"
            :aria-label="t('news.prev')"
            @click.stop="prevSlide"
          >
            ←
          </button>

          <div class="flex items-center gap-1.5" role="tablist" :aria-label="t('news.carousel_label')">
            <button
              v-for="(dotPost, dotIdx) in posts"
              :key="dotPost.id"
              type="button"
              role="tab"
              :aria-selected="dotIdx === activeIndex"
              :aria-label="`${dotIdx + 1}: ${getNewsTitle(dotPost, locale)}`"
              class="h-2.5 rounded-full transition-all cursor-pointer"
              :class="dotIdx === activeIndex ? 'w-7 bg-primary' : 'w-2.5 bg-base-content/25 hover:bg-primary/60'"
              @click.stop="goToSlide(dotIdx)"
            />
          </div>

          <button
            type="button"
            class="btn btn-circle btn-xs sm:btn-sm no-animation btn-outline border-primary/40 hover:btn-primary cursor-pointer"
            :aria-label="t('news.next')"
            @click.stop="nextSlide"
          >
            →
          </button>

          <button
            type="button"
            class="tooltip tooltip-left btn btn-circle btn-xs sm:btn-sm no-animation btn-ghost text-base-content/70 hover:text-primary cursor-pointer"
            :aria-pressed="isAutoPaused"
            :aria-label="locale === 'en' ? (isAutoPaused ? 'Resume news rotation' : 'Pause news rotation') : (isAutoPaused ? 'Återuppta nyhetskarusell' : 'Pausa nyhetskarusell')"
            :data-tip="locale === 'en' ? (isAutoPaused ? 'Resume auto-rotate' : 'Pause auto-rotate') : (isAutoPaused ? 'Starta automatisk växling' : 'Pausa automatisk växling')"
            @click.stop="isAutoPaused = !isAutoPaused"
          >
            {{ isAutoPaused ? '▶' : '⏸' }}
          </button>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div v-else class="stage-card p-8 rounded-2xl text-center max-w-xl mx-auto space-y-3 border border-primary/20">
      <span class="text-4xl">📰</span>
      <h3 class="text-xl font-heading text-primary">{{ t('news.empty_title') }}</h3>
      <p class="text-sm text-base-content/70">
        {{ t('news.empty_desc') }}
      </p>
    </div>
  </section>
</template>
